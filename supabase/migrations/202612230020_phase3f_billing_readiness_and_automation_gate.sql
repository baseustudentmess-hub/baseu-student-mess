-- ============================================================================
-- Migration 0020: Phase 3F — Billing Readiness Simulation & Automation Gate
-- Student-Run Mess Committee, BASEU
-- ============================================================================
-- Goals:
--   1. Add explicit `first_automated_billing_month` guard (default 2027-01-01)
--      to `public.portal_settings` so enabling pg_cron before Jan 1, 2027
--      NEVER settles November 2026 reductions or regenerates December 2026 bills.
--   2. Upgrade `public.run_monthly_cron_pipeline` to honor that explicit gate
--      on both Day-1 runs and Day 2..31 recovery retries.
--   3. Add strictly read-only (`STABLE`) RPC:
--      `public.admin_preview_monthly_billing_readiness(DATE)`
--      returning summary KPIs, batch-wise totals, and student-wise billing
--      projections in integer paise using exact combined-benefit cap order:
--      Mess Representative benefit first, then eligible reduction credits.
--   4. Keep pg_cron strictly INACTIVE (zero cron.schedule statements here).
-- ============================================================================

-- 1. Explicit First Permitted Automated Billing Month Gate
ALTER TABLE public.portal_settings
  ADD COLUMN IF NOT EXISTS first_automated_billing_month DATE NOT NULL DEFAULT DATE '2027-01-01';

ALTER TABLE public.portal_settings
  DROP CONSTRAINT IF EXISTS chk_portal_settings_first_auto_month_dom;

ALTER TABLE public.portal_settings
  ADD CONSTRAINT chk_portal_settings_first_auto_month_dom
  CHECK (first_automated_billing_month = date_trunc('month', first_automated_billing_month)::date);

-- 2. Admin RPC to update first automated billing month (audited)
CREATE OR REPLACE FUNCTION public.admin_set_first_automated_billing_month(
  p_billing_month DATE
)
RETURNS DATE
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_month DATE := date_trunc('month', p_billing_month)::date;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may update the automated billing start month.' USING ERRCODE = '42501';
  END IF;

  IF p_billing_month IS NULL THEN
    RAISE EXCEPTION 'Billing month is required.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.portal_settings
  SET first_automated_billing_month = v_month,
      updated_at = now()
  WHERE id = 1;

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, metadata)
  VALUES (
    v_admin_id,
    'set_first_automated_billing_month',
    'portal_settings',
    jsonb_build_object('first_automated_billing_month', v_month)
  );

  RETURN v_month;
END;
$$;

-- 3. Upgrade run_monthly_cron_pipeline with explicit first_automated_billing_month guard
CREATE OR REPLACE FUNCTION public.run_monthly_cron_pipeline(
  p_reference_ts TIMESTAMPTZ DEFAULT now(),
  p_trigger_source TEXT DEFAULT 'pg_cron',
  p_enforce_first_day BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_role TEXT := COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '');
  v_headers TEXT := COALESCE(NULLIF(current_setting('request.headers', true), ''), '');
  v_is_privileged BOOLEAN := (
    v_role = 'service_role'
    OR (
      v_role = ''
      AND v_headers = ''
      AND v_caller_id IS NULL
      AND session_user IN ('postgres', 'supabase_admin')
    )
  );
  v_ist_date DATE := (p_reference_ts AT TIME ZONE 'Asia/Kolkata')::date;
  v_current_month DATE := date_trunc('month', v_ist_date)::date;
  v_prev_month DATE := (v_current_month - INTERVAL '1 month')::date;
  v_first_allowed_month DATE;
  v_job_id UUID;
  v_attempt INTEGER;
  v_settle_res JSONB;
  v_bill_res JSONB;
  v_has_holds BOOLEAN := FALSE;
  v_effective_trigger TEXT := COALESCE(NULLIF(trim(COALESCE(p_trigger_source, '')), ''), 'pg_cron');
  v_is_first_day BOOLEAN := (EXTRACT(DAY FROM v_ist_date) = 1);
  v_already_ok BOOLEAN := FALSE;
  v_needs_recovery BOOLEAN := FALSE;
  v_alert_exists BOOLEAN := FALSE;
BEGIN
  IF NOT v_is_privileged THEN
    IF v_caller_id IS NULL OR NOT public.is_active_admin() THEN
      RAISE EXCEPTION 'Unauthorized scheduled pipeline invocation.' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_effective_trigger NOT IN ('pg_cron', 'admin_manual', 'recovery_retry') THEN
    v_effective_trigger := 'admin_manual';
  END IF;

  SELECT COALESCE(first_automated_billing_month, DATE '2027-01-01')
  INTO v_first_allowed_month
  FROM public.portal_settings
  WHERE id = 1;

  IF v_first_allowed_month IS NULL THEN
    v_first_allowed_month := DATE '2027-01-01';
  END IF;

  -- Explicit safety gate: never settle/bill months prior to first_automated_billing_month
  IF COALESCE(p_enforce_first_day, TRUE) AND v_current_month < v_first_allowed_month THEN
    RETURN jsonb_build_object(
      'skipped', TRUE,
      'reason', 'Before first permitted automated billing month (' || to_char(v_first_allowed_month, 'Mon YYYY') || ')',
      'first_automated_billing_month', v_first_allowed_month,
      'ist_date', v_ist_date,
      'target_month', v_current_month
    );
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.scheduled_job_runs
    WHERE job_name = 'monthly_pipeline'
      AND target_month = v_current_month
      AND status IN ('succeeded', 'succeeded_with_warnings')
  ) INTO v_already_ok;

  IF COALESCE(p_enforce_first_day, TRUE) AND NOT v_is_first_day THEN
    IF v_already_ok THEN
      RETURN jsonb_build_object(
        'skipped', TRUE,
        'reason', 'Current month pipeline already completed in Asia/Kolkata',
        'ist_date', v_ist_date,
        'target_month', v_current_month
      );
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public.scheduled_job_runs
      WHERE job_name = 'monthly_pipeline'
        AND target_month = v_current_month
        AND status = 'failed'
    ) OR (
      EXISTS (SELECT 1 FROM public.reduction_settlement_runs WHERE settlement_month = v_prev_month AND status = 'failed')
    ) OR (
      NOT EXISTS (SELECT 1 FROM public.reduction_settlement_runs WHERE settlement_month = v_prev_month AND status IN ('completed', 'completed_with_holds'))
    ) OR (
      NOT EXISTS (SELECT 1 FROM public.billing_cycles WHERE billing_month = v_current_month)
    ) INTO v_needs_recovery;

    IF NOT v_needs_recovery THEN
      RETURN jsonb_build_object(
        'skipped', TRUE,
        'reason', 'Not 1st day of month and no incomplete current-month pipeline detected',
        'ist_date', v_ist_date,
        'target_month', v_current_month
      );
    END IF;

    v_effective_trigger := 'recovery_retry';
  END IF;

  -- Serialize concurrent pipeline runs for the same target month
  PERFORM pg_advisory_xact_lock(hashtext('pipeline:' || v_current_month::text));

  SELECT COALESCE(MAX(attempt_number), 0) + 1 INTO v_attempt
  FROM public.scheduled_job_runs
  WHERE job_name = 'monthly_pipeline' AND target_month = v_current_month;

  INSERT INTO public.scheduled_job_runs (
    job_name, target_month, trigger_source, status, attempt_number, triggered_by
  )
  VALUES (
    'monthly_pipeline', v_current_month, v_effective_trigger, 'running', v_attempt, v_caller_id
  )
  RETURNING id INTO v_job_id;

  BEGIN
    -- Always finalize previous-month reductions BEFORE generating current-month bills
    v_settle_res := public.admin_settle_month_reductions(v_prev_month, v_effective_trigger, FALSE);
    v_has_holds := COALESCE((v_settle_res->>'held_conflict_dates_count')::int, 0) > 0;
    v_bill_res := public.admin_generate_monthly_billing(v_current_month, NULL, v_effective_trigger);

    UPDATE public.scheduled_job_runs
    SET
      status = CASE WHEN v_has_holds THEN 'succeeded_with_warnings' ELSE 'succeeded' END,
      summary = jsonb_build_object(
        'trigger_source', v_effective_trigger,
        'first_automated_billing_month', v_first_allowed_month,
        'ist_date', v_ist_date,
        'settlement', v_settle_res,
        'billing', v_bill_res
      ),
      completed_at = now()
    WHERE id = v_job_id;

    RETURN jsonb_build_object(
      'job_id', v_job_id,
      'trigger_source', v_effective_trigger,
      'first_automated_billing_month', v_first_allowed_month,
      'status', CASE WHEN v_has_holds THEN 'succeeded_with_warnings' ELSE 'succeeded' END,
      'settlement', v_settle_res,
      'billing', v_bill_res
    );
  EXCEPTION WHEN OTHERS THEN
    UPDATE public.scheduled_job_runs
    SET
      status = 'failed',
      error_message = SQLERRM,
      completed_at = now()
    WHERE id = v_job_id;

    SELECT EXISTS (
      SELECT 1 FROM public.admin_audit_logs
      WHERE action = 'monthly_pipeline_failed'
        AND metadata->>'target_month' = v_current_month::text
        AND metadata->>'error' = SQLERRM
        AND created_at > now() - INTERVAL '12 hours'
    ) INTO v_alert_exists;

    IF NOT v_alert_exists THEN
      INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
      SELECT id, 'monthly_pipeline_failed', 'scheduled_job_runs', v_job_id,
             jsonb_build_object('error', SQLERRM, 'target_month', v_current_month, 'trigger_source', v_effective_trigger)
      FROM public.profiles WHERE role = 'admin' AND account_status = 'active' LIMIT 1;
    END IF;

    RETURN jsonb_build_object('job_id', v_job_id, 'status', 'failed', 'error', SQLERRM, 'trigger_source', v_effective_trigger);
  END;
END;
$$;

-- 4. Strictly Read-Only (`STABLE`) Billing Readiness & Dry-Run Simulation RPC
--    PostgreSQL itself forbids INSERT/UPDATE/DELETE inside a STABLE function.
CREATE OR REPLACE FUNCTION public.admin_preview_monthly_billing_readiness(
  p_billing_month DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_role TEXT := COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '');
  v_headers TEXT := COALESCE(NULLIF(current_setting('request.headers', true), ''), '');
  v_is_privileged BOOLEAN := (
    v_role = 'service_role'
    OR (
      v_role = ''
      AND v_headers = ''
      AND v_admin_id IS NULL
      AND session_user IN ('postgres', 'supabase_admin')
    )
  );
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_target_month DATE := COALESCE(
    date_trunc('month', p_billing_month)::date,
    (v_current_ist_month + INTERVAL '1 month')::date
  );
  v_settlement_month DATE := (v_target_month - INTERVAL '1 month')::date;
  v_month_end DATE := (v_settlement_month + INTERVAL '1 month - 1 day')::date;
  v_first_auto_month DATE;
  v_cron_installed BOOLEAN := FALSE;
  v_cron_active BOOLEAN := FALSE;
  v_fee_cfg public.mess_fee_configurations;
  v_fixed_paise INTEGER;
  v_wallet_paise INTEGER;
  v_daily_paise INTEGER;
  v_total_paise INTEGER;
  v_total_active INTEGER := 0;
  v_inactive_count INTEGER := 0;
  v_registered_reps INTEGER := 0;
  v_active_monthly_reps INTEGER := 0;
  v_existing_accts INTEGER := 0;
  v_pending_apps INTEGER := 0;
  v_open_conflicts INTEGER := 0;
  v_students_json JSONB;
  v_batches_json JSONB;
  v_summary_json JSONB;
BEGIN
  IF NOT v_is_privileged THEN
    IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
      RAISE EXCEPTION 'Only active admins may inspect billing readiness previews.' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT COALESCE(first_automated_billing_month, DATE '2027-01-01')
  INTO v_first_auto_month
  FROM public.portal_settings
  WHERE id = 1;

  v_first_auto_month := COALESCE(v_first_auto_month, DATE '2027-01-01');

  SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') INTO v_cron_installed;
  IF v_cron_installed THEN
    BEGIN
      EXECUTE $q$SELECT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'baseu_monthly_settlement_and_billing_ist' AND active = TRUE)$q$
      INTO v_cron_active;
    EXCEPTION WHEN OTHERS THEN
      v_cron_active := FALSE;
    END;
  END IF;

  SELECT * INTO v_fee_cfg FROM public.resolve_fee_configuration_for_month(v_target_month);
  v_fixed_paise := COALESCE(v_fee_cfg.fixed_charge_paise, 170000);
  v_wallet_paise := COALESCE(v_fee_cfg.monthly_meal_allocation_paise, 300000);
  v_daily_paise := COALESCE(v_fee_cfg.daily_meal_price_paise, 10000);
  v_total_paise := COALESCE(v_fee_cfg.total_monthly_fee_paise, v_fixed_paise + v_wallet_paise);

  SELECT
    count(*) FILTER (WHERE role = 'student' AND account_status = 'active'),
    count(*) FILTER (WHERE role = 'student' AND account_status <> 'active')
  INTO v_total_active, v_inactive_count
  FROM public.profiles;

  SELECT
    count(*) FILTER (WHERE r.status = 'active'),
    count(*) FILTER (WHERE r.status = 'active' AND r.benefit_frequency = 'monthly' AND p.account_status = 'active' AND p.role = 'student')
  INTO v_registered_reps, v_active_monthly_reps
  FROM public.mess_representatives r
  JOIN public.profiles p ON p.id = r.student_id;

  SELECT count(*) INTO v_existing_accts
  FROM public.monthly_accounts
  WHERE billing_month = v_target_month;

  SELECT count(*) INTO v_pending_apps
  FROM public.reduction_request_batches rrb
  WHERE rrb.status = 'pending'
    AND rrb.from_date <= v_month_end
    AND rrb.to_date >= v_settlement_month;

  SELECT count(*) INTO v_open_conflicts
  FROM public.reduction_attendance_conflicts rac
  WHERE rac.affected_billing_month = v_settlement_month
    AND rac.status IN ('pending_review', 'needs_verification');

  -- Student-wise simulation using deterministic policy order:
  -- Rep benefit FIRST (10 x daily meal rate), then reduction credits fill remaining wallet room.
  WITH student_base AS (
    SELECT
      p.id AS student_id,
      p.full_name,
      COALESCE(p.student_roll_no, '') AS roll_no,
      p.batch_id,
      COALESCE(b.name, 'Unassigned') AS batch_name,
      EXISTS (
        SELECT 1 FROM public.mess_representatives r
        WHERE r.student_id = p.id
          AND r.status = 'active'
          AND r.benefit_frequency = 'monthly'
      ) AS is_monthly_rep,
      EXISTS (
        SELECT 1 FROM public.monthly_accounts ma
        WHERE ma.student_id = p.id AND ma.billing_month = v_target_month
      ) AS account_exists,
      (
        SELECT count(*)::int FROM public.reduction_requests rr
        WHERE rr.student_id = p.id
          AND rr.requested_date BETWEEN v_settlement_month AND v_month_end
          AND rr.status = 'pending'
      ) AS pending_days,
      (
        SELECT count(*)::int FROM public.reduction_requests rr
        WHERE rr.student_id = p.id
          AND rr.requested_date BETWEEN v_settlement_month AND v_month_end
          AND rr.status = 'approved'
          AND COALESCE(rr.meal_consumed_disqualified, FALSE) = FALSE
          AND rr.settlement_status IN ('provisional', 'applied')
      ) AS approved_eligible_days,
      (
        SELECT COALESCE(SUM(COALESCE(rr.daily_rate_snapshot_paise, v_daily_paise)), 0)::int
        FROM public.reduction_requests rr
        WHERE rr.student_id = p.id
          AND rr.requested_date BETWEEN v_settlement_month AND v_month_end
          AND rr.status = 'approved'
          AND COALESCE(rr.meal_consumed_disqualified, FALSE) = FALSE
          AND rr.settlement_status IN ('provisional', 'applied')
      ) AS gross_reduction_paise,
      (
        SELECT count(*)::int FROM public.reduction_attendance_conflicts rac
        WHERE rac.student_id = p.id
          AND rac.affected_billing_month = v_settlement_month
          AND rac.status IN ('pending_review', 'needs_verification')
      ) AS held_conflict_days
    FROM public.profiles p
    LEFT JOIN public.batches b ON b.id = p.batch_id
    WHERE p.role = 'student' AND p.account_status = 'active'
  ),
  computed AS (
    SELECT
      sb.*,
      CASE WHEN sb.is_monthly_rep THEN 10 * v_daily_paise ELSE 0 END AS gross_rep_benefit_paise,
      LEAST(v_wallet_paise, CASE WHEN sb.is_monthly_rep THEN 10 * v_daily_paise ELSE 0 END) AS applied_rep_benefit_paise,
      LEAST(
        GREATEST(0, v_wallet_paise - LEAST(v_wallet_paise, CASE WHEN sb.is_monthly_rep THEN 10 * v_daily_paise ELSE 0 END)),
        sb.gross_reduction_paise
      ) AS applied_reduction_paise
    FROM student_base sb
  ),
  finalized AS (
    SELECT
      c.*,
      GREATEST(0, (c.gross_rep_benefit_paise + c.gross_reduction_paise) - (c.applied_rep_benefit_paise + c.applied_reduction_paise)) AS excess_forfeited_paise,
      v_fixed_paise AS expected_fixed_paise,
      v_wallet_paise AS base_wallet_paise,
      GREATEST(0, v_wallet_paise - c.applied_rep_benefit_paise - c.applied_reduction_paise) AS expected_net_wallet_paise,
      v_fixed_paise + GREATEST(0, v_wallet_paise - c.applied_rep_benefit_paise - c.applied_reduction_paise) AS expected_net_total_paise
    FROM computed c
  )
  SELECT
    COALESCE(jsonb_agg(row_to_json(f) ORDER BY f.batch_name ASC, f.roll_no ASC, f.full_name ASC), '[]'::jsonb),
    (
      SELECT COALESCE(jsonb_agg(row_to_json(bg) ORDER BY bg.batch_name ASC), '[]'::jsonb)
      FROM (
        SELECT
          batch_id,
          batch_name,
          count(*)::int AS student_count,
          count(*) FILTER (WHERE is_monthly_rep)::int AS rep_count,
          COALESCE(SUM(pending_days), 0)::int AS pending_days,
          COALESCE(SUM(approved_eligible_days), 0)::int AS approved_eligible_days,
          COALESCE(SUM(held_conflict_days), 0)::int AS held_conflict_days,
          COALESCE(SUM(expected_fixed_paise), 0)::bigint AS expected_fixed_paise,
          COALESCE(SUM(base_wallet_paise), 0)::bigint AS base_wallet_paise,
          COALESCE(SUM(applied_rep_benefit_paise), 0)::bigint AS applied_rep_benefit_paise,
          COALESCE(SUM(applied_reduction_paise), 0)::bigint AS applied_reduction_paise,
          COALESCE(SUM(excess_forfeited_paise), 0)::bigint AS excess_forfeited_paise,
          COALESCE(SUM(expected_net_wallet_paise), 0)::bigint AS expected_net_wallet_paise,
          COALESCE(SUM(expected_net_total_paise), 0)::bigint AS expected_net_total_paise
        FROM finalized
        GROUP BY batch_id, batch_name
      ) bg
    ),
    (
      SELECT jsonb_build_object(
        'total_active_students', v_total_active,
        'eligible_students', count(*)::int,
        'inactive_students', v_inactive_count,
        'registered_mess_reps', v_registered_reps,
        'active_monthly_reps', v_active_monthly_reps,
        'existing_accounts_count', v_existing_accts,
        'pending_reduction_apps', v_pending_apps,
        'approved_provisional_days', COALESCE(SUM(approved_eligible_days), 0)::int,
        'approved_provisional_paise', COALESCE(SUM(gross_reduction_paise), 0)::bigint,
        'unresolved_attendance_conflicts', v_open_conflicts,
        'expected_fixed_paise', COALESCE(SUM(expected_fixed_paise), 0)::bigint,
        'expected_wallet_paise', COALESCE(SUM(base_wallet_paise), 0)::bigint,
        'expected_rep_benefit_paise', COALESCE(SUM(applied_rep_benefit_paise), 0)::bigint,
        'expected_reduction_credit_paise', COALESCE(SUM(applied_reduction_paise), 0)::bigint,
        'expected_excess_forfeited_paise', COALESCE(SUM(excess_forfeited_paise), 0)::bigint,
        'expected_net_wallet_paise', COALESCE(SUM(expected_net_wallet_paise), 0)::bigint,
        'expected_net_billing_paise', COALESCE(SUM(expected_net_total_paise), 0)::bigint
      )
      FROM finalized
    )
  INTO v_students_json, v_batches_json, v_summary_json
  FROM finalized f;

  RETURN jsonb_build_object(
    'is_read_only_simulation', TRUE,
    'simulated_at', now(),
    'billing_month', v_target_month,
    'settlement_month', v_settlement_month,
    'first_automated_billing_month', v_first_auto_month,
    'is_before_first_automated_month', (v_target_month < v_first_auto_month),
    'pg_cron_installed', v_cron_installed,
    'pg_cron_active', v_cron_active,
    'fee_config', jsonb_build_object(
      'fixed_charge_paise', v_fixed_paise,
      'monthly_meal_allocation_paise', v_wallet_paise,
      'daily_meal_price_paise', v_daily_paise,
      'total_monthly_fee_paise', v_total_paise,
      'effective_from', v_fee_cfg.effective_from
    ),
    'summary', v_summary_json,
    'batches', v_batches_json,
    'students', v_students_json
  );
END;
$$;

-- 5. Explicit RPC Privileges
REVOKE ALL ON FUNCTION public.admin_set_first_automated_billing_month(DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_preview_monthly_billing_readiness(DATE) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.admin_set_first_automated_billing_month(DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_preview_monthly_billing_readiness(DATE) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
