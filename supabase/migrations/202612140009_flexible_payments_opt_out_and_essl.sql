-- ============================================================================
-- BASE University Student Mess Portal — Migration 0009
-- Flexible Component Payments, Full-Month Opt-Out & Excess Carry-Forward,
-- and eSSL K21 Pro Attendance Reconciliation Architecture
-- ============================================================================
-- Preserves all existing fee structures, historical months, reduction credit
-- policies (₹100/day), Mess Representative benefits, onboarding, and RLS.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Extend monthly_accounts for Independent Fixed/Wallet Payment Tracking,
--    Full-Month Food Opt-Out, and Indefinite Excess Credit Carry-Forward
-- ----------------------------------------------------------------------------
ALTER TABLE public.monthly_accounts
  ADD COLUMN IF NOT EXISTS fixed_payment_status TEXT NOT NULL DEFAULT 'unpaid',
  ADD COLUMN IF NOT EXISTS wallet_payment_status TEXT NOT NULL DEFAULT 'unpaid',
  ADD COLUMN IF NOT EXISTS fixed_paid_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS wallet_paid_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_full_month_opt_out BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS reduction_credit_adjusted_paise INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS carried_in_excess_credit_paise INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS carried_out_excess_credit_paise INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS attendance_deduction_days INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.monthly_accounts
  DROP CONSTRAINT IF EXISTS chk_monthly_accounts_fixed_pay_status,
  DROP CONSTRAINT IF EXISTS chk_monthly_accounts_wallet_pay_status,
  DROP CONSTRAINT IF EXISTS chk_monthly_accounts_payment_status,
  DROP CONSTRAINT IF EXISTS chk_monthly_accounts_adj_nonneg,
  DROP CONSTRAINT IF EXISTS chk_monthly_accounts_excess_in_nonneg,
  DROP CONSTRAINT IF EXISTS chk_monthly_accounts_excess_out_nonneg,
  DROP CONSTRAINT IF EXISTS chk_monthly_accounts_att_days_nonneg,
  DROP CONSTRAINT IF EXISTS chk_monthly_accounts_reduction_nonneg,
  DROP CONSTRAINT IF EXISTS monthly_accounts_reduction_credit_paise_check;

ALTER TABLE public.monthly_accounts
  ADD CONSTRAINT chk_monthly_accounts_fixed_pay_status
    CHECK (fixed_payment_status IN ('unpaid', 'pending_verification', 'paid', 'failed')),
  ADD CONSTRAINT chk_monthly_accounts_wallet_pay_status
    CHECK (wallet_payment_status IN ('unpaid', 'pending_verification', 'paid', 'failed')),
  ADD CONSTRAINT chk_monthly_accounts_payment_status
    CHECK (payment_status IN ('pending', 'partially_paid', 'pending_verification', 'paid', 'failed')),
  ADD CONSTRAINT chk_monthly_accounts_adj_nonneg CHECK (reduction_credit_adjusted_paise >= 0),
  ADD CONSTRAINT chk_monthly_accounts_excess_in_nonneg CHECK (carried_in_excess_credit_paise >= 0),
  ADD CONSTRAINT chk_monthly_accounts_excess_out_nonneg CHECK (carried_out_excess_credit_paise >= 0),
  ADD CONSTRAINT chk_monthly_accounts_att_days_nonneg CHECK (attendance_deduction_days >= 0),
  ADD CONSTRAINT chk_monthly_accounts_reduction_nonneg CHECK (reduction_credit_paise >= 0);

-- Backfill component payment statuses cleanly from existing account status
UPDATE public.monthly_accounts
SET
  fixed_payment_status = CASE
    WHEN payment_status = 'paid' THEN 'paid'
    WHEN payment_status = 'pending_verification' THEN 'pending_verification'
    WHEN payment_status = 'failed' THEN 'failed'
    ELSE fixed_payment_status
  END,
  wallet_payment_status = CASE
    WHEN payment_status = 'paid' AND NOT is_full_month_opt_out THEN 'paid'
    WHEN payment_status = 'pending_verification' THEN 'pending_verification'
    WHEN payment_status = 'failed' THEN 'failed'
    ELSE wallet_payment_status
  END,
  fixed_paid_at = COALESCE(fixed_paid_at, CASE WHEN payment_status = 'paid' THEN paid_at ELSE NULL END),
  wallet_paid_at = COALESCE(wallet_paid_at, CASE WHEN payment_status = 'paid' AND NOT is_full_month_opt_out THEN paid_at ELSE NULL END);

-- Rebuild computed payable columns so excess credits & full-month adjustments
-- accurately drive amount_payable_paise, fixed_payable_paise, and signed balance.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'monthly_accounts' AND column_name = 'amount_payable_paise'
  ) THEN
    ALTER TABLE public.monthly_accounts DROP COLUMN amount_payable_paise;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'monthly_accounts' AND column_name = 'fixed_payable_paise'
  ) THEN
    ALTER TABLE public.monthly_accounts DROP COLUMN fixed_payable_paise;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'monthly_accounts' AND column_name = 'signed_fixed_balance_paise'
  ) THEN
    ALTER TABLE public.monthly_accounts DROP COLUMN signed_fixed_balance_paise;
  END IF;
END $$;

ALTER TABLE public.monthly_accounts
  ADD COLUMN fixed_payable_paise INTEGER
  GENERATED ALWAYS AS (
    GREATEST(0, fixed_charge_paise - carried_in_excess_credit_paise - reduction_credit_adjusted_paise)
  ) STORED,
  ADD COLUMN signed_fixed_balance_paise INTEGER
  GENERATED ALWAYS AS (
    fixed_charge_paise - carried_in_excess_credit_paise - reduction_credit_adjusted_paise
  ) STORED,
  ADD COLUMN amount_payable_paise INTEGER
  GENERATED ALWAYS AS (
    GREATEST(0, fixed_charge_paise - carried_in_excess_credit_paise - reduction_credit_adjusted_paise)
    + base_food_wallet_paise
  ) STORED;

-- ----------------------------------------------------------------------------
-- 2. Extend payments, payment_receipts & wallet_transactions
-- ----------------------------------------------------------------------------
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS payment_component TEXT NOT NULL DEFAULT 'both',
  ADD COLUMN IF NOT EXISTS fixed_component_paise INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wallet_component_paise INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS chk_payments_component,
  DROP CONSTRAINT IF EXISTS chk_payments_comp_sum;

ALTER TABLE public.payments
  ADD CONSTRAINT chk_payments_component
    CHECK (payment_component IN ('fixed_only', 'wallet_only', 'both')),
  ADD CONSTRAINT chk_payments_comp_sum
    CHECK (fixed_component_paise >= 0 AND wallet_component_paise >= 0);

-- Backfill existing payment breakdown cleanly
UPDATE public.payments p
SET
  fixed_component_paise = CASE
    WHEN p.fixed_component_paise = 0 AND p.wallet_component_paise = 0
      THEN COALESCE((SELECT ma.fixed_charge_paise FROM public.monthly_accounts ma WHERE ma.id = p.monthly_account_id), 170000)
    ELSE p.fixed_component_paise
  END,
  wallet_component_paise = CASE
    WHEN p.fixed_component_paise = 0 AND p.wallet_component_paise = 0
      THEN GREATEST(0, p.amount_paise - COALESCE((SELECT ma.fixed_charge_paise FROM public.monthly_accounts ma WHERE ma.id = p.monthly_account_id), 170000))
    ELSE p.wallet_component_paise
  END
WHERE p.fixed_component_paise = 0 AND p.wallet_component_paise = 0;

ALTER TABLE public.payment_receipts
  ADD COLUMN IF NOT EXISTS payment_component TEXT NOT NULL DEFAULT 'both',
  ADD COLUMN IF NOT EXISTS fixed_component_paise INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wallet_component_paise INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.wallet_transactions
  DROP CONSTRAINT IF EXISTS wallet_transactions_transaction_type_check;

ALTER TABLE public.wallet_transactions
  ADD CONSTRAINT wallet_transactions_transaction_type_check
    CHECK (transaction_type IN (
      'fixed_charge',
      'base_wallet',
      'reduction_credit',
      'representative_benefit',
      'opt_out_wallet_reversal',
      'fixed_charge_credit_adjustment',
      'excess_credit_carry_forward',
      'attendance_reversal',
      'adjustment'
    ));

-- Prevent duplicate reversal for the same reduction_request
CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_tx_attendance_reversal
  ON public.wallet_transactions (reference_id)
  WHERE transaction_type = 'attendance_reversal' AND reference_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_tx_opt_out_reversal
  ON public.wallet_transactions (monthly_account_id)
  WHERE transaction_type = 'opt_out_wallet_reversal';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_tx_fixed_adj
  ON public.wallet_transactions (reference_id)
  WHERE transaction_type = 'fixed_charge_credit_adjustment' AND reference_id IS NOT NULL;

ALTER TABLE public.student_notifications
  DROP CONSTRAINT IF EXISTS student_notifications_notification_type_check;

ALTER TABLE public.student_notifications
  ADD CONSTRAINT student_notifications_notification_type_check
    CHECK (notification_type IN (
      'reduction_submitted',
      'reduction_approved',
      'reduction_rejected',
      'cancellation_requested',
      'cancellation_approved',
      'cancellation_denied',
      'attendance_adjustment'
    ));

-- ----------------------------------------------------------------------------
-- 3. Extend Reduction Requests & Batches for Full-Month Opt-Out & Attendance
-- ----------------------------------------------------------------------------
ALTER TABLE public.reduction_request_batches
  ADD COLUMN IF NOT EXISTS is_full_month_opt_out BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS target_opt_out_month DATE;

ALTER TABLE public.reduction_requests
  ADD COLUMN IF NOT EXISTS applied_to_fixed_charge_month DATE,
  ADD COLUMN IF NOT EXISTS meal_consumed_disqualified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS disqualified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS disqualification_note TEXT;

CREATE OR REPLACE FUNCTION public.is_full_calendar_month_range(
  p_from DATE,
  p_to DATE
)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT p_from IS NOT NULL
    AND p_to IS NOT NULL
    AND p_from = date_trunc('month', p_from)::date
    AND p_to = (date_trunc('month', p_from) + INTERVAL '1 month - 1 day')::date;
$$;

-- ----------------------------------------------------------------------------
-- 4. Atomic Server Recompute: Full-Month Opt-Out & Excess Carry-Forward Chain
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_monthly_account_overall_status(
  p_account_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_acct public.monthly_accounts;
  v_fixed_done BOOLEAN;
  v_wallet_done BOOLEAN;
  v_next_status TEXT;
BEGIN
  SELECT * INTO v_acct FROM public.monthly_accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  v_fixed_done := (v_acct.fixed_payment_status = 'paid' OR v_acct.fixed_payable_paise = 0);
  v_wallet_done := (
    v_acct.is_full_month_opt_out
    OR v_acct.base_food_wallet_paise = 0
    OR v_acct.wallet_payment_status = 'paid'
  );

  IF v_acct.fixed_payment_status = 'pending_verification'
     OR v_acct.wallet_payment_status = 'pending_verification' THEN
    v_next_status := 'pending_verification';
  ELSIF v_fixed_done AND v_wallet_done THEN
    v_next_status := 'paid';
  ELSIF v_acct.fixed_payment_status = 'paid'
     OR (NOT v_acct.is_full_month_opt_out AND v_acct.wallet_payment_status = 'paid') THEN
    v_next_status := 'partially_paid';
  ELSIF v_acct.fixed_payment_status = 'failed'
     OR v_acct.wallet_payment_status = 'failed' THEN
    v_next_status := 'failed';
  ELSE
    v_next_status := 'pending';
  END IF;

  UPDATE public.monthly_accounts
  SET
    fixed_payment_status = CASE
      WHEN v_acct.fixed_payable_paise = 0 AND v_acct.fixed_payment_status <> 'pending_verification'
        THEN 'paid'
      ELSE fixed_payment_status
    END,
    fixed_paid_at = CASE
      WHEN v_acct.fixed_payable_paise = 0 AND fixed_paid_at IS NULL THEN now()
      ELSE fixed_paid_at
    END,
    payment_status = v_next_status,
    paid_at = CASE
      WHEN v_next_status = 'paid' THEN COALESCE(paid_at, fixed_paid_at, wallet_paid_at, now())
      ELSE NULL
    END
  WHERE id = p_account_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.recompute_student_monthly_financials(
  p_student_id UUID,
  p_from_month DATE
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_start_month DATE := date_trunc('month', p_from_month)::date;
  v_acct RECORD;
  v_prev_excess INTEGER := 0;
  v_credit_per_day INTEGER := 10000;
  v_month_end DATE;
  v_expected_days INTEGER;
  v_approved_opt_days INTEGER;
  v_eligible_opt_days INTEGER;
  v_disq_days INTEGER;
  v_is_opt_out BOOLEAN;
  v_opt_out_credit INTEGER;
  v_signed_fixed INTEGER;
  v_next_carried_out INTEGER;
  v_fee public.mess_fee_configurations;
BEGIN
  SELECT COALESCE(reduction_credit_per_day_paise, 10000)
  INTO v_credit_per_day
  FROM public.portal_settings WHERE id = 1;

  -- Check excess credit carried out from the latest month strictly prior to v_start_month
  SELECT COALESCE(carried_out_excess_credit_paise, 0)
  INTO v_prev_excess
  FROM public.monthly_accounts
  WHERE student_id = p_student_id
    AND billing_month < v_start_month
  ORDER BY billing_month DESC
  LIMIT 1;

  v_prev_excess := COALESCE(v_prev_excess, 0);

  FOR v_acct IN
    SELECT *
    FROM public.monthly_accounts
    WHERE student_id = p_student_id
      AND billing_month >= v_start_month
    ORDER BY billing_month ASC
    FOR UPDATE
  LOOP
    v_month_end := (v_acct.billing_month + INTERVAL '1 month - 1 day')::date;
    v_expected_days := EXTRACT(DAY FROM v_month_end)::INTEGER;

    -- Determine whether this month has an approved full-calendar-month opt-out
    SELECT
      COUNT(*) FILTER (WHERE rr.status = 'approved'),
      COUNT(*) FILTER (WHERE rr.status = 'approved' AND NOT COALESCE(rr.meal_consumed_disqualified, FALSE)),
      COUNT(*) FILTER (WHERE rr.status = 'approved' AND COALESCE(rr.meal_consumed_disqualified, FALSE))
    INTO v_approved_opt_days, v_eligible_opt_days, v_disq_days
    FROM public.reduction_requests rr
    LEFT JOIN public.reduction_request_batches rrb ON rrb.id = rr.batch_id
    WHERE rr.student_id = p_student_id
      AND rr.requested_date >= v_acct.billing_month
      AND rr.requested_date <= v_month_end
      AND (
        rrb.is_full_month_opt_out = TRUE
        OR rr.applied_to_fixed_charge_month = v_acct.billing_month
      );

    -- Also qualify automatically if individual approved dates span every calendar day of the month
    IF COALESCE(v_approved_opt_days, 0) < v_expected_days THEN
      PERFORM 1
      FROM public.reduction_requests rr
      WHERE rr.student_id = p_student_id
        AND rr.requested_date >= v_acct.billing_month
        AND rr.requested_date <= v_month_end
        AND rr.status = 'approved'
      HAVING COUNT(DISTINCT rr.requested_date) >= v_expected_days;

      IF FOUND THEN
        SELECT
          COUNT(*) FILTER (WHERE status = 'approved'),
          COUNT(*) FILTER (WHERE status = 'approved' AND NOT COALESCE(meal_consumed_disqualified, FALSE)),
          COUNT(*) FILTER (WHERE status = 'approved' AND COALESCE(meal_consumed_disqualified, FALSE))
        INTO v_approved_opt_days, v_eligible_opt_days, v_disq_days
        FROM public.reduction_requests
        WHERE student_id = p_student_id
          AND requested_date >= v_acct.billing_month
          AND requested_date <= v_month_end;

        v_is_opt_out := TRUE;
      ELSE
        v_is_opt_out := EXISTS (
          SELECT 1
          FROM public.reduction_request_batches rrb
          WHERE rrb.student_id = p_student_id
            AND rrb.status = 'approved'
            AND rrb.is_full_month_opt_out = TRUE
            AND rrb.target_opt_out_month = v_acct.billing_month
        );
      END IF;
    ELSE
      v_is_opt_out := TRUE;
    END IF;

    -- Keep existing opt-out flag if already active
    IF v_acct.is_full_month_opt_out THEN
      v_is_opt_out := TRUE;
    END IF;

    IF v_is_opt_out THEN
      -- Ensure base food wallet is zeroed cleanly with immutable reversal ledger entry
      IF v_acct.base_food_wallet_paise > 0 THEN
        INSERT INTO public.wallet_transactions (
          student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
        )
        VALUES (
          p_student_id,
          v_acct.id,
          'opt_out_wallet_reversal',
          -v_acct.base_food_wallet_paise,
          'Full-month mess reduction food component opt-out (' || to_char(v_acct.billing_month, 'Mon YYYY') || ')',
          NULL
        )
        ON CONFLICT (monthly_account_id) WHERE transaction_type = 'opt_out_wallet_reversal' DO NOTHING;
      END IF;

      -- Eligible credit from non-disqualified approved opt-out days adjusts fixed charges directly
      v_opt_out_credit := COALESCE(v_eligible_opt_days, 0) * v_credit_per_day;
    ELSE
      v_opt_out_credit := 0;
      -- Restore fee-configured base wallet if never opted out
      IF v_acct.base_food_wallet_paise = 0 THEN
        v_fee := public.resolve_fee_configuration_for_month(v_acct.billing_month);
        UPDATE public.monthly_accounts
        SET base_food_wallet_paise = COALESCE(v_fee.monthly_meal_allocation_paise, 300000)
        WHERE id = v_acct.id;
      END IF;
    END IF;

    v_signed_fixed := v_acct.fixed_charge_paise - v_prev_excess - v_opt_out_credit;
    v_next_carried_out := GREATEST(0, -v_signed_fixed);

    UPDATE public.monthly_accounts
    SET
      is_full_month_opt_out = v_is_opt_out,
      base_food_wallet_paise = CASE WHEN v_is_opt_out THEN 0 ELSE base_food_wallet_paise END,
      carried_in_excess_credit_paise = v_prev_excess,
      reduction_credit_adjusted_paise = v_opt_out_credit,
      carried_out_excess_credit_paise = v_next_carried_out,
      attendance_deduction_days = COALESCE(v_disq_days, 0)
    WHERE id = v_acct.id;

    PERFORM public.sync_monthly_account_overall_status(v_acct.id);

    -- Cascade carried-out excess to the subsequent month account
    v_prev_excess := v_next_carried_out;
  END LOOP;
END;
$$;

-- Update ensure_student_monthly_account so newly created months automatically
-- inherit any carried_out_excess_credit_paise from the preceding month!
CREATE OR REPLACE FUNCTION public.ensure_student_monthly_account(
  p_student_id UUID,
  p_billing_month DATE
)
RETURNS public.monthly_accounts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_month DATE := date_trunc('month', p_billing_month)::date;
  v_fee public.mess_fee_configurations;
  v_fixed INTEGER;
  v_wallet INTEGER;
  v_carried_in INTEGER := 0;
  v_carried_out INTEGER := 0;
  v_account public.monthly_accounts;
  v_inserted_rows INTEGER := 0;
BEGIN
  v_fee := public.resolve_fee_configuration_for_month(v_month);
  v_fixed := COALESCE(v_fee.fixed_charge_paise, 170000);
  v_wallet := COALESCE(v_fee.monthly_meal_allocation_paise, 300000);

  SELECT COALESCE(carried_out_excess_credit_paise, 0)
  INTO v_carried_in
  FROM public.monthly_accounts
  WHERE student_id = p_student_id
    AND billing_month < v_month
  ORDER BY billing_month DESC
  LIMIT 1;

  v_carried_in := COALESCE(v_carried_in, 0);
  v_carried_out := GREATEST(0, v_carried_in - v_fixed);

  INSERT INTO public.monthly_accounts (
    student_id,
    billing_month,
    fixed_charge_paise,
    base_food_wallet_paise,
    reduction_credit_paise,
    representative_benefit_paise,
    carried_in_excess_credit_paise,
    carried_out_excess_credit_paise,
    fixed_payment_status,
    fixed_paid_at
  )
  VALUES (
    p_student_id,
    v_month,
    v_fixed,
    v_wallet,
    0,
    0,
    v_carried_in,
    v_carried_out,
    CASE WHEN (v_fixed - v_carried_in) <= 0 THEN 'paid' ELSE 'unpaid' END,
    CASE WHEN (v_fixed - v_carried_in) <= 0 THEN now() ELSE NULL END
  )
  ON CONFLICT (student_id, billing_month) DO NOTHING;

  GET DIAGNOSTICS v_inserted_rows = ROW_COUNT;

  SELECT * INTO v_account
  FROM public.monthly_accounts
  WHERE student_id = p_student_id
    AND billing_month = v_month
  FOR UPDATE;

  IF v_inserted_rows > 0 THEN
    INSERT INTO public.wallet_transactions (
      student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
    )
    VALUES
      (
        p_student_id,
        v_account.id,
        'fixed_charge',
        -v_fixed,
        'Compulsory monthly fixed mess & establishment fee (' || to_char(v_month, 'Mon YYYY') || ')',
        NULL
      ),
      (
        p_student_id,
        v_account.id,
        'base_wallet',
        v_wallet,
        'Monthly base food wallet allocation (' || to_char(v_month, 'Mon YYYY') || ')',
        NULL
      );

    IF v_carried_in > 0 THEN
      INSERT INTO public.wallet_transactions (
        student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
      )
      VALUES (
        p_student_id,
        v_account.id,
        'excess_credit_carry_forward',
        v_carried_in,
        'Excess full-month reduction credit carried forward (' || to_char(v_month, 'Mon YYYY') || ')',
        NULL
      );
    END IF;
  END IF;

  RETURN v_account;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Update Date-Range Submission & Batch Approval for Full-Month Opt-Out
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_date_range_reduction_request(
  p_from_date DATE,
  p_to_date DATE,
  p_reason TEXT DEFAULT NULL,
  p_rules_version TEXT DEFAULT '2026.1',
  p_rules_accepted BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_now_ist TIMESTAMP := (now() AT TIME ZONE 'Asia/Kolkata');
  v_today_ist DATE := v_now_ist::date;
  v_active_rules_version TEXT;
  v_clean_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_total_days INTEGER;
  v_conflict_dates TEXT;
  v_blocked_dates TEXT;
  v_batch public.reduction_request_batches;
  v_seq BIGINT;
  v_code TEXT;
  v_cur_date DATE;
  v_created_rows JSONB;
  v_is_full_month BOOLEAN := public.is_full_calendar_month_range(p_from_date, p_to_date);
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Only active student accounts may submit mess reduction requests.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT COALESCE(p_rules_accepted, FALSE) THEN
    RAISE EXCEPTION 'You must confirm that you will not consume meals and accept the mess reduction rules.'
      USING ERRCODE = '22023';
  END IF;

  SELECT active_rules_version INTO v_active_rules_version
  FROM public.portal_settings
  WHERE id = 1;

  IF COALESCE(p_rules_version, '') <> COALESCE(v_active_rules_version, '2026.1') THEN
    RAISE EXCEPTION 'Outdated rules version (%). Please review and accept the current rules (%).',
      p_rules_version, v_active_rules_version
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_reason IS NOT NULL AND char_length(v_clean_reason) > 400 THEN
    RAISE EXCEPTION 'Reason must be 400 characters or fewer.'
      USING ERRCODE = '22023';
  END IF;

  IF p_from_date IS NULL OR p_to_date IS NULL THEN
    RAISE EXCEPTION 'Both From Date and To Date are required.'
      USING ERRCODE = '22023';
  END IF;

  -- Server-side IST advance-notice deadline check (11:59 PM IST on preceding day)
  IF p_from_date <= v_today_ist THEN
    RAISE EXCEPTION 'Deadline passed: From Date (%) must be tomorrow or later in IST (current IST date: %).',
      to_char(p_from_date, 'DD Mon YYYY'), to_char(v_today_ist, 'YYYY-MM-DD')
      USING ERRCODE = '22023';
  END IF;

  IF p_to_date < p_from_date THEN
    RAISE EXCEPTION 'To Date cannot be earlier than From Date.'
      USING ERRCODE = '22023';
  END IF;

  v_total_days := (p_to_date - p_from_date + 1);
  IF v_total_days < 1 OR v_total_days > 31 THEN
    RAISE EXCEPTION 'A single reduction range must cover between 1 and 31 days (received % days).',
      v_total_days
      USING ERRCODE = '22023';
  END IF;

  -- Reject if any date in range is officially blocked by the committee
  SELECT string_agg(to_char(blocked_date, 'DD Mon YYYY'), ', ' ORDER BY blocked_date)
  INTO v_blocked_dates
  FROM public.reduction_blocked_dates
  WHERE blocked_date BETWEEN p_from_date AND p_to_date;

  IF v_blocked_dates IS NOT NULL THEN
    RAISE EXCEPTION 'Blocked dates in range (%): the Mess Committee has disabled reductions on these dates.',
      v_blocked_dates
      USING ERRCODE = '22023';
  END IF;

  -- Reject if any date overlaps an existing non-cancelled request for this student
  SELECT string_agg(to_char(requested_date, 'DD Mon YYYY'), ', ' ORDER BY requested_date)
  INTO v_conflict_dates
  FROM public.reduction_requests
  WHERE student_id = v_uid
    AND requested_date BETWEEN p_from_date AND p_to_date
    AND status <> 'cancelled';

  IF v_conflict_dates IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate date conflict: you already have requests covering %.',
      v_conflict_dates
      USING ERRCODE = '23505';
  END IF;

  v_seq := nextval('public.reduction_batch_seq');
  v_code := 'RED-' || to_char(v_today_ist, 'YYYYMM') || '-' || lpad(v_seq::text, 5, '0');

  INSERT INTO public.reduction_request_batches (
    request_code,
    student_id,
    from_date,
    to_date,
    total_days,
    potential_credit_paise,
    reason,
    status,
    rules_version,
    rules_accepted_at,
    submitted_at,
    is_full_month_opt_out,
    target_opt_out_month
  )
  VALUES (
    v_code,
    v_uid,
    p_from_date,
    p_to_date,
    v_total_days,
    v_total_days * 10000,
    v_clean_reason,
    'pending',
    COALESCE(v_active_rules_version, '2026.1'),
    now(),
    now(),
    v_is_full_month,
    CASE WHEN v_is_full_month THEN date_trunc('month', p_from_date)::date ELSE NULL END
  )
  RETURNING * INTO v_batch;

  v_cur_date := p_from_date;
  WHILE v_cur_date <= p_to_date LOOP
    INSERT INTO public.reduction_requests (
      batch_id,
      student_id,
      requested_date,
      submitted_at,
      reason,
      status,
      rules_version,
      rules_accepted_at
    )
    VALUES (
      v_batch.id,
      v_uid,
      v_cur_date,
      v_batch.submitted_at,
      v_clean_reason,
      'pending',
      v_batch.rules_version,
      v_batch.rules_accepted_at
    );
    v_cur_date := v_cur_date + 1;
  END LOOP;

  SELECT COALESCE(jsonb_agg(row_to_json(rr) ORDER BY rr.requested_date ASC), '[]'::jsonb)
  INTO v_created_rows
  FROM public.reduction_requests rr
  WHERE rr.batch_id = v_batch.id;

  INSERT INTO public.student_notifications (
    student_id,
    batch_id,
    notification_type,
    title,
    message
  )
  VALUES (
    v_uid,
    v_batch.id,
    'reduction_submitted',
    CASE
      WHEN v_is_full_month THEN 'Full-month reduction (Food Opt-Out) submitted (' || v_code || ')'
      ELSE 'Reduction request submitted (' || v_code || ')'
    END,
    CASE
      WHEN v_is_full_month THEN
        'Full-month request (' || v_total_days || ' days: ' || to_char(p_from_date, 'DD Mon') || ' – ' || to_char(p_to_date, 'DD Mon YYYY')
        || ') submitted. Upon approval, your base food wallet allocation for that month is opted out and credits offset your compulsory fixed charge.'
      ELSE
        v_total_days || ' day(s) from ' || to_char(p_from_date, 'DD Mon YYYY') || ' to ' || to_char(p_to_date, 'DD Mon YYYY')
        || ' queued for Mess Committee verification (potential ₹' || (v_total_days * 100) || ').'
    END
  );

  RETURN jsonb_build_object(
    'batch', row_to_json(v_batch),
    'dates', v_created_rows
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_review_reduction_batch(
  p_batch_id UUID,
  p_decision TEXT,
  p_rejection_reason TEXT DEFAULT NULL,
  p_admin_note TEXT DEFAULT NULL
)
RETURNS public.reduction_request_batches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_batch public.reduction_request_batches;
  v_updated public.reduction_request_batches;
  v_req RECORD;
  v_dest_month DATE;
  v_dest_account public.monthly_accounts;
  v_processed_count INTEGER := 0;
  v_clean_rejection TEXT := trim(COALESCE(p_rejection_reason, ''));
  v_clean_note TEXT := NULLIF(trim(COALESCE(p_admin_note, '')), '');
  v_alloc_summary TEXT := '';
  v_opt_out_month DATE;
  v_opt_out_account public.monthly_accounts;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may review reduction requests.'
      USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid decision (%).', p_decision USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_batch
  FROM public.reduction_request_batches
  WHERE id = p_batch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reduction request batch not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_batch.student_id = v_admin_id THEN
    RAISE EXCEPTION 'Security violation: self-approval is forbidden.' USING ERRCODE = '42501';
  END IF;

  IF v_batch.status NOT IN ('pending', 'cancellation_requested') THEN
    RAISE EXCEPTION 'This batch has already been % and cannot be processed again.', v_batch.status
      USING ERRCODE = '23505';
  END IF;

  IF p_decision = 'rejected' THEN
    IF char_length(v_clean_rejection) < 3 THEN
      RAISE EXCEPTION 'A rejection reason (at least 3 characters) is required.' USING ERRCODE = '22023';
    END IF;

    UPDATE public.reduction_requests
    SET status = 'rejected',
        reviewed_by = v_admin_id,
        reviewed_at = now(),
        rejection_reason = v_clean_rejection,
        admin_note = COALESCE(v_clean_note, admin_note)
    WHERE batch_id = p_batch_id
      AND status = 'pending';

    UPDATE public.reduction_request_batches
    SET status = 'rejected',
        reviewed_by = v_admin_id,
        reviewed_at = now(),
        rejection_reason = v_clean_rejection,
        admin_note = COALESCE(v_clean_note, admin_note)
    WHERE id = p_batch_id
    RETURNING * INTO v_updated;

    INSERT INTO public.admin_audit_logs (
      acting_admin_id, action, target_table, target_id, metadata
    )
    VALUES (
      v_admin_id,
      'reject_reduction_batch',
      'reduction_request_batches',
      v_updated.id,
      jsonb_build_object(
        'request_code', v_updated.request_code,
        'student_id', v_updated.student_id,
        'from_date', v_updated.from_date,
        'to_date', v_updated.to_date,
        'rejection_reason', v_clean_rejection
      )
    );

    INSERT INTO public.student_notifications (
      student_id, batch_id, notification_type, title, message
    )
    VALUES (
      v_updated.student_id,
      v_updated.id,
      'reduction_rejected',
      'Reduction request rejected (' || v_updated.request_code || ')',
      'Your request for ' || to_char(v_updated.from_date, 'DD Mon') || ' – ' || to_char(v_updated.to_date, 'DD Mon YYYY') || ' was rejected: ' || v_clean_rejection
    );

    RETURN v_updated;
  END IF;

  -- Check if this batch represents a full calendar month food opt-out
  IF v_batch.is_full_month_opt_out OR public.is_full_calendar_month_range(v_batch.from_date, v_batch.to_date) THEN
    v_opt_out_month := COALESCE(v_batch.target_opt_out_month, date_trunc('month', v_batch.from_date)::date);
    v_opt_out_account := public.ensure_student_monthly_account(v_batch.student_id, v_opt_out_month);

    UPDATE public.reduction_request_batches
    SET is_full_month_opt_out = TRUE,
        target_opt_out_month = v_opt_out_month
    WHERE id = p_batch_id;

    FOR v_req IN
      SELECT * FROM public.reduction_requests
      WHERE batch_id = p_batch_id
        AND status = 'pending'
      ORDER BY requested_date ASC
      FOR UPDATE
    LOOP
      INSERT INTO public.wallet_transactions (
        student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
      )
      VALUES (
        v_req.student_id,
        v_opt_out_account.id,
        'fixed_charge_credit_adjustment',
        10000,
        'Full-month opt-out credit for ' || to_char(v_req.requested_date, 'DD Mon YYYY')
          || ' [' || v_batch.request_code || '] (offsets ' || to_char(v_opt_out_month, 'Mon YYYY') || ' fixed charge)',
        v_req.id
      )
      ON CONFLICT DO NOTHING;

      UPDATE public.reduction_requests
      SET status = 'approved',
          reviewed_by = v_admin_id,
          reviewed_at = now(),
          rejection_reason = NULL,
          admin_note = COALESCE(v_clean_note, admin_note),
          applied_to_fixed_charge_month = v_opt_out_month
      WHERE id = v_req.id;

      v_processed_count := v_processed_count + 1;
    END LOOP;

    IF v_processed_count = 0 THEN
      RAISE EXCEPTION 'No pending dates found to approve inside batch %.', v_batch.request_code
        USING ERRCODE = '22023';
    END IF;

    UPDATE public.reduction_request_batches
    SET status = 'approved',
        reviewed_by = v_admin_id,
        reviewed_at = now(),
        rejection_reason = NULL,
        admin_note = COALESCE(v_clean_note, admin_note)
    WHERE id = p_batch_id
    RETURNING * INTO v_updated;

    -- Recompute opt-out month & cascade excess credit forward indefinitely
    PERFORM public.recompute_student_monthly_financials(v_updated.student_id, v_opt_out_month);

    SELECT * INTO v_opt_out_account FROM public.monthly_accounts WHERE id = v_opt_out_account.id;

    INSERT INTO public.admin_audit_logs (
      acting_admin_id, action, target_table, target_id, metadata
    )
    VALUES (
      v_admin_id,
      'approve_full_month_opt_out_batch',
      'reduction_request_batches',
      v_updated.id,
      jsonb_build_object(
        'request_code', v_updated.request_code,
        'student_id', v_updated.student_id,
        'opt_out_month', v_opt_out_month,
        'approved_days', v_processed_count,
        'credit_adjusted_paise', v_opt_out_account.reduction_credit_adjusted_paise,
        'fixed_payable_paise', v_opt_out_account.fixed_payable_paise,
        'carried_out_excess_credit_paise', v_opt_out_account.carried_out_excess_credit_paise
      )
    );

    INSERT INTO public.student_notifications (
      student_id, batch_id, notification_type, title, message
    )
    VALUES (
      v_updated.student_id,
      v_updated.id,
      'reduction_approved',
      'Full-Month Opt-Out Approved (' || to_char(v_opt_out_month, 'Mon YYYY') || ')',
      v_processed_count || ' day(s) approved for ' || to_char(v_opt_out_month, 'Mon YYYY')
        || '. Food wallet opted out (₹0). Credits applied against your compulsory fixed charge; remaining fixed payable is ₹'
        || (v_opt_out_account.fixed_payable_paise / 100)
        || CASE WHEN v_opt_out_account.carried_out_excess_credit_paise > 0
             THEN ' with ₹' || (v_opt_out_account.carried_out_excess_credit_paise / 100) || ' excess credit carried forward.'
             ELSE '.'
           END
    );

    RETURN v_updated;
  END IF;

  -- Ordinary Partial Reduction Batch: preserves existing ₹100 next-month food wallet rule
  FOR v_req IN
    SELECT * FROM public.reduction_requests
    WHERE batch_id = p_batch_id
      AND status = 'pending'
    ORDER BY requested_date ASC
    FOR UPDATE
  LOOP
    v_dest_month := public.resolve_credit_billing_month(v_req.requested_date, now());
    v_dest_account := public.ensure_student_monthly_account(v_req.student_id, v_dest_month);

    INSERT INTO public.wallet_transactions (
      student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
    )
    VALUES (
      v_req.student_id,
      v_dest_account.id,
      'reduction_credit',
      10000,
      'Approved 1-day mess reduction credit for ' || to_char(v_req.requested_date, 'DD Mon YYYY')
        || ' [' || v_batch.request_code || '] (credited to ' || to_char(v_dest_month, 'Mon YYYY') || ' food wallet)',
      v_req.id
    );

    UPDATE public.monthly_accounts
    SET reduction_credit_paise = reduction_credit_paise + 10000
    WHERE id = v_dest_account.id;

    UPDATE public.reduction_requests
    SET status = 'approved',
        reviewed_by = v_admin_id,
        reviewed_at = now(),
        rejection_reason = NULL,
        admin_note = COALESCE(v_clean_note, admin_note)
    WHERE id = v_req.id;

    v_processed_count := v_processed_count + 1;
  END LOOP;

  IF v_processed_count = 0 THEN
    RAISE EXCEPTION 'No pending dates found to approve inside batch %.', v_batch.request_code
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.reduction_request_batches
  SET status = 'approved',
      reviewed_by = v_admin_id,
      reviewed_at = now(),
      rejection_reason = NULL,
      admin_note = COALESCE(v_clean_note, admin_note)
  WHERE id = p_batch_id
  RETURNING * INTO v_updated;

  SELECT string_agg(DISTINCT to_char(public.resolve_credit_billing_month(requested_date, now()), 'Mon YYYY'), ' & ')
  INTO v_alloc_summary
  FROM public.reduction_requests
  WHERE batch_id = p_batch_id AND status = 'approved';

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    'approve_reduction_batch',
    'reduction_request_batches',
    v_updated.id,
    jsonb_build_object(
      'request_code', v_updated.request_code,
      'student_id', v_updated.student_id,
      'approved_days', v_processed_count,
      'total_credit_paise', v_processed_count * 10000,
      'allocation_months', v_alloc_summary
    )
  );

  INSERT INTO public.student_notifications (
    student_id, batch_id, notification_type, title, message
  )
  VALUES (
    v_updated.student_id,
    v_updated.id,
    'reduction_approved',
    'Reduction approved: +₹' || (v_processed_count * 100) || ' (' || v_updated.request_code || ')',
    v_processed_count || ' day(s) approved (' || to_char(v_updated.from_date, 'DD Mon') || ' – ' || to_char(v_updated.to_date, 'DD Mon YYYY') || '). ₹' || (v_processed_count * 100) || ' added to your ' || COALESCE(v_alloc_summary, 'next month') || ' food wallet.'
  );

  RETURN v_updated;
END;
$$;

-- Helper: Calculate server-derived payable amount & breakdown for any payment_component
CREATE OR REPLACE FUNCTION public.compute_component_payable(
  p_account public.monthly_accounts,
  p_component TEXT
)
RETURNS TABLE (
  fixed_part_paise INTEGER,
  wallet_part_paise INTEGER,
  total_part_paise INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fixed INTEGER := GREATEST(0, COALESCE(p_account.fixed_payable_paise, p_account.fixed_charge_paise));
  v_wallet INTEGER := CASE WHEN p_account.is_full_month_opt_out THEN 0 ELSE COALESCE(p_account.base_food_wallet_paise, 0) END;
BEGIN
  IF p_component NOT IN ('fixed_only', 'wallet_only', 'both') THEN
    RAISE EXCEPTION 'Invalid payment component: %', p_component USING ERRCODE = '22023';
  END IF;

  IF p_component = 'fixed_only' THEN
    IF p_account.fixed_payment_status = 'paid' OR v_fixed <= 0 THEN
      RAISE EXCEPTION 'Fixed charges for this billing month are already settled or covered by credits.'
        USING ERRCODE = '23505';
    END IF;
    IF p_account.fixed_payment_status = 'pending_verification' THEN
      RAISE EXCEPTION 'A Fixed Charges UPI submission is already awaiting Mess Office verification.'
        USING ERRCODE = '23505';
    END IF;
    fixed_part_paise := v_fixed;
    wallet_part_paise := 0;
    total_part_paise := v_fixed;
    RETURN NEXT;
    RETURN;
  END IF;

  IF p_component = 'wallet_only' THEN
    IF p_account.is_full_month_opt_out OR v_wallet <= 0 THEN
      RAISE EXCEPTION 'Food wallet component is opted out for this billing month.'
        USING ERRCODE = '22023';
    END IF;
    IF p_account.wallet_payment_status = 'paid' THEN
      RAISE EXCEPTION 'Food wallet allocation for this billing month has already been paid.'
        USING ERRCODE = '23505';
    END IF;
    IF p_account.wallet_payment_status = 'pending_verification' THEN
      RAISE EXCEPTION 'A Food Wallet UPI submission is already awaiting Mess Office verification.'
        USING ERRCODE = '23505';
    END IF;
    fixed_part_paise := 0;
    wallet_part_paise := v_wallet;
    total_part_paise := v_wallet;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 'both'
  IF p_account.is_full_month_opt_out OR v_wallet <= 0 THEN
    RAISE EXCEPTION 'Food wallet component is opted out for this month; select Fixed Charges option instead.'
      USING ERRCODE = '22023';
  END IF;
  IF p_account.fixed_payment_status = 'paid' OR p_account.wallet_payment_status = 'paid' OR v_fixed <= 0 THEN
    RAISE EXCEPTION 'One or both components are already paid. Select the unpaid component separately.'
      USING ERRCODE = '23505';
  END IF;
  IF p_account.fixed_payment_status = 'pending_verification' OR p_account.wallet_payment_status = 'pending_verification' THEN
    RAISE EXCEPTION 'A payment submission for this billing month is already awaiting verification.'
      USING ERRCODE = '23505';
  END IF;

  fixed_part_paise := v_fixed;
  wallet_part_paise := v_wallet;
  total_part_paise := v_fixed + v_wallet;
  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.compute_component_payable_by_account(
  p_account_id UUID,
  p_component TEXT
)
RETURNS TABLE (
  fixed_part_paise INTEGER,
  wallet_part_paise INTEGER,
  total_part_paise INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_acct public.monthly_accounts;
BEGIN
  SELECT * INTO v_acct FROM public.monthly_accounts WHERE id = p_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Monthly billing account not found.' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY SELECT * FROM public.compute_component_payable(v_acct, p_component);
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Component-Aware Payment Finalization, UPI Submission & Admin Verification
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._issue_receipt_and_mark_paid(
  p_payment public.payments
)
RETURNS public.payment_receipts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.payment_receipts;
  v_student public.profiles;
  v_account public.monthly_accounts;
  v_seq BIGINT;
  v_receipt_no TEXT;
  v_tx_ref TEXT;
  v_paid_at TIMESTAMPTZ := COALESCE(p_payment.paid_at, now());
  v_created public.payment_receipts;
  v_comp TEXT := COALESCE(p_payment.payment_component, 'both');
  v_fixed_part INTEGER := COALESCE(p_payment.fixed_component_paise, 0);
  v_wallet_part INTEGER := COALESCE(p_payment.wallet_component_paise, 0);
BEGIN
  SELECT * INTO v_existing
  FROM public.payment_receipts
  WHERE payment_id = p_payment.id;

  IF FOUND THEN
    RETURN v_existing;
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = p_payment.student_id;
  SELECT * INTO v_account FROM public.monthly_accounts WHERE id = p_payment.monthly_account_id FOR UPDATE;

  IF v_fixed_part = 0 AND v_wallet_part = 0 THEN
    IF v_comp = 'fixed_only' THEN
      v_fixed_part := p_payment.amount_paise;
    ELSIF v_comp = 'wallet_only' THEN
      v_wallet_part := p_payment.amount_paise;
    ELSE
      v_fixed_part := v_account.fixed_charge_paise;
      v_wallet_part := GREATEST(0, p_payment.amount_paise - v_fixed_part);
    END IF;
  END IF;

  v_seq := nextval('public.receipt_serial_seq');
  v_receipt_no := COALESCE(
    p_payment.receipt_number,
    'BASE-' || to_char(v_account.billing_month, 'YYYYMM') || '-' || lpad(v_seq::text, 5, '0')
  );
  v_tx_ref := COALESCE(
    p_payment.gateway_payment_id,
    p_payment.upi_utr,
    p_payment.payment_reference,
    p_payment.id::text
  );

  UPDATE public.payments
  SET receipt_number = v_receipt_no,
      paid_at = v_paid_at
  WHERE id = p_payment.id;

  UPDATE public.monthly_accounts
  SET
    fixed_payment_status = CASE WHEN v_comp IN ('fixed_only', 'both') THEN 'paid' ELSE fixed_payment_status END,
    fixed_paid_at = CASE WHEN v_comp IN ('fixed_only', 'both') THEN v_paid_at ELSE fixed_paid_at END,
    wallet_payment_status = CASE WHEN v_comp IN ('wallet_only', 'both') THEN 'paid' ELSE wallet_payment_status END,
    wallet_paid_at = CASE WHEN v_comp IN ('wallet_only', 'both') THEN v_paid_at ELSE wallet_paid_at END
  WHERE id = v_account.id;

  PERFORM public.sync_monthly_account_overall_status(v_account.id);

  INSERT INTO public.payment_receipts (
    payment_id,
    student_id,
    monthly_account_id,
    receipt_number,
    student_name,
    student_roll_no,
    billing_month,
    amount_paise,
    payment_method,
    transaction_reference,
    paid_at,
    payment_component,
    fixed_component_paise,
    wallet_component_paise
  )
  VALUES (
    p_payment.id,
    p_payment.student_id,
    v_account.id,
    v_receipt_no,
    v_student.full_name,
    COALESCE(v_student.student_roll_no, 'RESIDENT'),
    v_account.billing_month,
    p_payment.amount_paise,
    p_payment.payment_method,
    v_tx_ref,
    v_paid_at,
    v_comp,
    v_fixed_part,
    v_wallet_part
  )
  RETURNING * INTO v_created;

  RETURN v_created;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_upi_qr_payment(
  p_monthly_account_id UUID,
  p_upi_utr TEXT,
  p_proof_storage_path TEXT DEFAULT NULL,
  p_payment_component TEXT DEFAULT 'both'
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_account public.monthly_accounts;
  v_settings public.portal_settings;
  v_clean_utr TEXT := upper(regexp_replace(trim(COALESCE(p_upi_utr, '')), '\s+', '', 'g'));
  v_comp TEXT := COALESCE(p_payment_component, 'both');
  v_parts RECORD;
  v_created public.payments;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Only active student accounts may submit UPI payments.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_settings FROM public.portal_settings WHERE id = 1;
  IF v_settings.official_upi_id IS NULL AND v_settings.official_upi_qr_url IS NULL THEN
    RAISE EXCEPTION 'Official UPI payment details have not been configured by the Mess Office yet.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_account
  FROM public.monthly_accounts
  WHERE id = p_monthly_account_id
    AND student_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Monthly billing account not found for your profile.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_parts FROM public.compute_component_payable(v_account, v_comp);

  IF char_length(v_clean_utr) < 8 OR char_length(v_clean_utr) > 40 OR v_clean_utr !~ '^[A-Z0-9_-]+$' THEN
    RAISE EXCEPTION 'Enter a valid alphanumeric UPI UTR / transaction reference (8–40 characters).'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.payments
    WHERE lower(upi_utr) = lower(v_clean_utr)
      AND payment_status NOT IN ('failed', 'cancelled', 'rejected')
  ) THEN
    RAISE EXCEPTION 'This UPI transaction reference (UTR) has already been submitted.'
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.payments (
    student_id,
    monthly_account_id,
    amount_paise,
    payment_component,
    fixed_component_paise,
    wallet_component_paise,
    payment_method,
    payment_reference,
    upi_utr,
    proof_storage_path,
    payment_status
  )
  VALUES (
    v_uid,
    v_account.id,
    v_parts.total_part_paise,
    v_comp,
    v_parts.fixed_part_paise,
    v_parts.wallet_part_paise,
    'upi_qr',
    'UTR-' || v_clean_utr,
    v_clean_utr,
    NULLIF(trim(COALESCE(p_proof_storage_path, '')), ''),
    'pending_verification'
  )
  RETURNING * INTO v_created;

  UPDATE public.monthly_accounts
  SET
    fixed_payment_status = CASE WHEN v_comp IN ('fixed_only', 'both') THEN 'pending_verification' ELSE fixed_payment_status END,
    wallet_payment_status = CASE WHEN v_comp IN ('wallet_only', 'both') THEN 'pending_verification' ELSE wallet_payment_status END
  WHERE id = v_account.id;

  PERFORM public.sync_monthly_account_overall_status(v_account.id);

  RETURN v_created;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_verify_upi_payment(
  p_payment_id UUID,
  p_decision TEXT,
  p_rejection_reason TEXT DEFAULT NULL
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_pay public.payments;
  v_updated public.payments;
  v_clean_reason TEXT := trim(COALESCE(p_rejection_reason, ''));
  v_comp TEXT;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may verify payments.'
      USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('verified', 'rejected') THEN
    RAISE EXCEPTION 'Invalid decision (%). Must be verified or rejected.', p_decision
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment record not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_pay.student_id = v_admin_id THEN
    RAISE EXCEPTION 'Security violation: self-verification of payment is forbidden.'
      USING ERRCODE = '42501';
  END IF;

  IF v_pay.payment_status <> 'pending_verification' THEN
    RAISE EXCEPTION 'Payment has already been processed (status: %).', v_pay.payment_status
      USING ERRCODE = '23505';
  END IF;

  v_comp := COALESCE(v_pay.payment_component, 'both');

  IF p_decision = 'rejected' THEN
    IF char_length(v_clean_reason) < 3 THEN
      RAISE EXCEPTION 'A rejection reason (minimum 3 characters) is required.'
        USING ERRCODE = '22023';
    END IF;

    UPDATE public.payments
    SET payment_status = 'rejected',
        verified_by = v_admin_id,
        verified_at = now(),
        rejection_reason = v_clean_reason
    WHERE id = p_payment_id
    RETURNING * INTO v_updated;

    UPDATE public.monthly_accounts
    SET
      fixed_payment_status = CASE WHEN v_comp IN ('fixed_only', 'both') AND fixed_payment_status = 'pending_verification' THEN 'unpaid' ELSE fixed_payment_status END,
      wallet_payment_status = CASE WHEN v_comp IN ('wallet_only', 'both') AND wallet_payment_status = 'pending_verification' THEN 'unpaid' ELSE wallet_payment_status END
    WHERE id = v_pay.monthly_account_id;

    PERFORM public.sync_monthly_account_overall_status(v_pay.monthly_account_id);

    INSERT INTO public.admin_audit_logs (
      acting_admin_id, action, target_table, target_id, metadata
    )
    VALUES (
      v_admin_id,
      'reject_upi_payment',
      'payments',
      v_updated.id,
      jsonb_build_object(
        'student_id', v_updated.student_id,
        'upi_utr', v_updated.upi_utr,
        'payment_component', v_comp,
        'amount_paise', v_updated.amount_paise,
        'rejection_reason', v_clean_reason
      )
    );

    RETURN v_updated;
  END IF;

  UPDATE public.payments
  SET payment_status = 'verified',
      verified_by = v_admin_id,
      verified_at = now(),
      paid_at = COALESCE(paid_at, now()),
      rejection_reason = NULL
  WHERE id = p_payment_id
  RETURNING * INTO v_updated;

  PERFORM public._issue_receipt_and_mark_paid(v_updated);
  SELECT * INTO v_updated FROM public.payments WHERE id = p_payment_id;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    'verify_upi_payment',
    'payments',
    v_updated.id,
    jsonb_build_object(
      'student_id', v_updated.student_id,
      'upi_utr', v_updated.upi_utr,
      'payment_component', v_comp,
      'amount_paise', v_updated.amount_paise,
      'receipt_number', v_updated.receipt_number
    )
  );

  RETURN v_updated;
END;
$$;

GRANT EXECUTE ON FUNCTION public.submit_upi_qr_payment(UUID, TEXT, TEXT, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.compute_component_payable(public.monthly_accounts, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.compute_component_payable(public.monthly_accounts, TEXT) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.compute_component_payable_by_account(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.compute_component_payable_by_account(UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_date_range_reduction_request(DATE, DATE, TEXT, TEXT, BOOLEAN) TO authenticated;
REVOKE ALL ON FUNCTION public.recompute_student_monthly_financials(UUID, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sync_monthly_account_overall_status(UUID) FROM PUBLIC;

-- ----------------------------------------------------------------------------
-- 7. eSSL K21 Pro Hardware Attendance Integration & Deduplicated Adjustments
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.attendance_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_name TEXT NOT NULL,
  device_model TEXT NOT NULL DEFAULT 'eSSL K21 Pro',
  serial_number TEXT NOT NULL UNIQUE,
  location TEXT NOT NULL DEFAULT 'Main Dining Hall',
  integration_mode TEXT NOT NULL DEFAULT 'adms_push'
    CHECK (integration_mode IN ('adms_push', 'lan_pull_bridge', 'usb_csv_import')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_sync_at TIMESTAMPTZ,
  last_sync_status TEXT NOT NULL DEFAULT 'never'
    CHECK (last_sync_status IN ('never', 'success', 'offline', 'failed', 'partial')),
  last_error TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_attendance_devices_updated_at ON public.attendance_devices;
CREATE TRIGGER trg_attendance_devices_updated_at
  BEFORE UPDATE ON public.attendance_devices
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.student_device_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  device_user_id TEXT NOT NULL,
  device_sn TEXT,
  verified_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_device_user_sn UNIQUE (device_user_id, device_sn)
);

CREATE INDEX IF NOT EXISTS idx_student_device_mappings_student
  ON public.student_device_mappings (student_id);

CREATE TABLE IF NOT EXISTS public.attendance_sync_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id UUID REFERENCES public.attendance_devices(id) ON DELETE SET NULL,
  device_sn TEXT,
  sync_source TEXT NOT NULL CHECK (sync_source IN ('adms_push', 'csv_import', 'lan_pull_bridge')),
  status TEXT NOT NULL CHECK (status IN ('success', 'partial', 'offline', 'failed')),
  total_records INTEGER NOT NULL DEFAULT 0,
  new_records INTEGER NOT NULL DEFAULT 0,
  duplicate_records INTEGER NOT NULL DEFAULT 0,
  reduction_conflicts_found INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  triggered_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.mess_attendance_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id UUID REFERENCES public.attendance_devices(id) ON DELETE SET NULL,
  device_sn TEXT NOT NULL,
  device_user_id TEXT NOT NULL,
  student_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  punch_timestamp TIMESTAMPTZ NOT NULL,
  attendance_date DATE NOT NULL,
  verification_mode TEXT,
  punch_state TEXT,
  sync_run_id UUID REFERENCES public.attendance_sync_runs(id) ON DELETE SET NULL,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_mess_attendance_punch UNIQUE (device_sn, device_user_id, punch_timestamp)
);

CREATE INDEX IF NOT EXISTS idx_mess_attendance_student_date
  ON public.mess_attendance_logs (student_id, attendance_date DESC);

CREATE TABLE IF NOT EXISTS public.reduction_attendance_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reduction_request_id UUID NOT NULL UNIQUE REFERENCES public.reduction_requests(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  attendance_log_id UUID NOT NULL REFERENCES public.mess_attendance_logs(id) ON DELETE RESTRICT,
  attendance_date DATE NOT NULL,
  adjustment_type TEXT NOT NULL CHECK (adjustment_type IN ('wallet_credit_reversal', 'fixed_credit_disqualification')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  wallet_transaction_id UUID REFERENCES public.wallet_transactions(id) ON DELETE RESTRICT,
  note TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reduction_att_adj_student
  ON public.reduction_attendance_adjustments (student_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_reduction_att_adj_append_only ON public.reduction_attendance_adjustments;
CREATE TRIGGER trg_reduction_att_adj_append_only
  BEFORE UPDATE OR DELETE ON public.reduction_attendance_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- Atomic Ingestion & Reconciliation RPC (used by Edge Functions & Admin CSV Sync)
CREATE OR REPLACE FUNCTION public.reconcile_attendance_log_entry(
  p_device_sn TEXT,
  p_device_user_id TEXT,
  p_punch_timestamp TIMESTAMPTZ,
  p_verification_mode TEXT DEFAULT NULL,
  p_punch_state TEXT DEFAULT NULL,
  p_sync_run_id UUID DEFAULT NULL,
  p_raw_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_device_id UUID;
  v_student_id UUID;
  v_clean_sn TEXT := trim(COALESCE(p_device_sn, ''));
  v_clean_uid TEXT := trim(COALESCE(p_device_user_id, ''));
  v_att_date DATE := (p_punch_timestamp AT TIME ZONE 'Asia/Kolkata')::date;
  v_log public.mess_attendance_logs;
  v_inserted_rows INTEGER := 0;
  v_req public.reduction_requests;
  v_batch public.reduction_request_batches;
  v_credit_per_day INTEGER := 10000;
  v_dest_month DATE;
  v_dest_acct public.monthly_accounts;
  v_wt_id UUID;
  v_adj_type TEXT;
  v_conflict_created BOOLEAN := FALSE;
BEGIN
  IF v_clean_sn = '' OR v_clean_uid = '' OR p_punch_timestamp IS NULL THEN
    RAISE EXCEPTION 'Invalid attendance punch entry.' USING ERRCODE = '22023';
  END IF;

  SELECT id INTO v_device_id FROM public.attendance_devices WHERE serial_number = v_clean_sn;

  -- Resolve student from explicit mapping first, then verified student_roll_no
  SELECT student_id INTO v_student_id
  FROM public.student_device_mappings
  WHERE upper(device_user_id) = upper(v_clean_uid)
    AND (device_sn IS NULL OR device_sn = v_clean_sn)
  ORDER BY (device_sn IS NOT NULL) DESC
  LIMIT 1;

  IF v_student_id IS NULL THEN
    SELECT id INTO v_student_id
    FROM public.profiles
    WHERE role = 'student'
      AND upper(COALESCE(student_roll_no, '')) = upper(v_clean_uid)
    LIMIT 1;
  END IF;

  INSERT INTO public.mess_attendance_logs (
    device_id, device_sn, device_user_id, student_id, punch_timestamp, attendance_date,
    verification_mode, punch_state, sync_run_id, raw_payload
  )
  VALUES (
    v_device_id, v_clean_sn, v_clean_uid, v_student_id, p_punch_timestamp, v_att_date,
    p_verification_mode, p_punch_state, p_sync_run_id, COALESCE(p_raw_payload, '{}'::jsonb)
  )
  ON CONFLICT (device_sn, device_user_id, punch_timestamp) DO NOTHING;

  GET DIAGNOSTICS v_inserted_rows = ROW_COUNT;

  SELECT * INTO v_log
  FROM public.mess_attendance_logs
  WHERE device_sn = v_clean_sn
    AND device_user_id = v_clean_uid
    AND punch_timestamp = p_punch_timestamp;

  -- Even on duplicate log, never create a duplicate adjustment!
  IF v_student_id IS NOT NULL THEN
    SELECT * INTO v_req
    FROM public.reduction_requests
    WHERE student_id = v_student_id
      AND requested_date = v_att_date
      AND status = 'approved'
      AND COALESCE(meal_consumed_disqualified, FALSE) = FALSE
    FOR UPDATE;

    IF FOUND AND NOT EXISTS (
      SELECT 1 FROM public.reduction_attendance_adjustments WHERE reduction_request_id = v_req.id
    ) THEN
      SELECT COALESCE(reduction_credit_per_day_paise, 10000) INTO v_credit_per_day FROM public.portal_settings WHERE id = 1;
      IF v_req.batch_id IS NOT NULL THEN
        SELECT * INTO v_batch FROM public.reduction_request_batches WHERE id = v_req.batch_id;
      END IF;

      IF v_req.applied_to_fixed_charge_month IS NOT NULL OR COALESCE(v_batch.is_full_month_opt_out, FALSE) THEN
        v_adj_type := 'fixed_credit_disqualification';
        v_dest_month := COALESCE(v_req.applied_to_fixed_charge_month, v_batch.target_opt_out_month, date_trunc('month', v_att_date)::date);
        v_dest_acct := public.ensure_student_monthly_account(v_student_id, v_dest_month);

        INSERT INTO public.wallet_transactions (
          student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
        )
        VALUES (
          v_student_id,
          v_dest_acct.id,
          'attendance_reversal',
          -v_credit_per_day,
          'Attendance punch on ' || to_char(v_att_date, 'DD Mon YYYY') || ' (disqualifies full-month reduction credit)',
          v_req.id
        )
        RETURNING id INTO v_wt_id;

        UPDATE public.reduction_requests
        SET meal_consumed_disqualified = TRUE,
            disqualified_at = now(),
            disqualification_note = 'eSSL K21 Pro meal punch recorded on approved reduction date (' || v_clean_sn || ')'
        WHERE id = v_req.id;

        PERFORM public.recompute_student_monthly_financials(v_student_id, v_dest_month);
      ELSE
        v_adj_type := 'wallet_credit_reversal';
        v_dest_month := public.resolve_credit_billing_month(v_req.requested_date, COALESCE(v_req.reviewed_at, now()));
        v_dest_acct := public.ensure_student_monthly_account(v_student_id, v_dest_month);

        INSERT INTO public.wallet_transactions (
          student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
        )
        VALUES (
          v_student_id,
          v_dest_acct.id,
          'attendance_reversal',
          -v_credit_per_day,
          'Attendance punch on ' || to_char(v_att_date, 'DD Mon YYYY') || ' — ₹100 reduction credit reversed',
          v_req.id
        )
        RETURNING id INTO v_wt_id;

        UPDATE public.monthly_accounts
        SET reduction_credit_paise = GREATEST(0, reduction_credit_paise - v_credit_per_day),
            attendance_deduction_days = attendance_deduction_days + 1
        WHERE id = v_dest_acct.id;

        UPDATE public.reduction_requests
        SET meal_consumed_disqualified = TRUE,
            disqualified_at = now(),
            disqualification_note = 'eSSL K21 Pro meal punch recorded on approved reduction date (' || v_clean_sn || ')'
        WHERE id = v_req.id;
      END IF;

      INSERT INTO public.reduction_attendance_adjustments (
        reduction_request_id, student_id, attendance_log_id, attendance_date,
        adjustment_type, amount_paise, wallet_transaction_id, note
      )
      VALUES (
        v_req.id, v_student_id, v_log.id, v_att_date,
        v_adj_type, v_credit_per_day, v_wt_id,
        'Matched biometric attendance log from device ' || v_clean_sn || ' at ' || to_char(p_punch_timestamp AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY HH24:MI IST')
      );

      INSERT INTO public.student_notifications (
        student_id, batch_id, reduction_request_id, notification_type, title, message
      )
      VALUES (
        v_student_id,
        v_req.batch_id,
        v_req.id,
        'attendance_adjustment',
        'Reduction credit adjusted after mess attendance',
        'A dining punch on ' || to_char(v_att_date, 'DD Mon YYYY') || ' was matched on device ' || v_clean_sn
          || '. The ₹' || (v_credit_per_day / 100) || ' reduction credit for that date has been reversed.'
      );

      v_conflict_created := TRUE;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'is_duplicate', (v_inserted_rows = 0),
    'matched_student_id', v_student_id,
    'conflict_adjusted', v_conflict_created,
    'log_id', v_log.id
  );
END;
$$;

-- Admin RPC for registering/updating an eSSL K21 Pro device
CREATE OR REPLACE FUNCTION public.admin_upsert_attendance_device(
  p_device_name TEXT,
  p_serial_number TEXT,
  p_location TEXT DEFAULT 'Main Dining Hall',
  p_integration_mode TEXT DEFAULT 'adms_push'
)
RETURNS public.attendance_devices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_row public.attendance_devices;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: admin role required.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.attendance_devices (
    device_name, serial_number, location, integration_mode, created_by
  )
  VALUES (
    trim(p_device_name),
    trim(p_serial_number),
    COALESCE(NULLIF(trim(p_location), ''), 'Main Dining Hall'),
    COALESCE(p_integration_mode, 'adms_push'),
    v_admin_id
  )
  ON CONFLICT (serial_number) DO UPDATE
    SET device_name = EXCLUDED.device_name,
        location = EXCLUDED.location,
        integration_mode = EXCLUDED.integration_mode,
        is_active = TRUE
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

-- Admin RPC for recording device sync / offline health and importing authentic CSV/JSON device punches
CREATE OR REPLACE FUNCTION public.admin_sync_attendance_batch(
  p_device_sn TEXT,
  p_sync_source TEXT,
  p_logs JSONB DEFAULT '[]'::jsonb,
  p_offline_error TEXT DEFAULT NULL
)
RETURNS public.attendance_sync_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_device public.attendance_devices;
  v_run public.attendance_sync_runs;
  v_item JSONB;
  v_total INTEGER := 0;
  v_new INTEGER := 0;
  v_dup INTEGER := 0;
  v_conf INTEGER := 0;
  v_res JSONB;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: admin role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_device FROM public.attendance_devices WHERE serial_number = trim(p_device_sn);

  IF p_offline_error IS NOT NULL AND char_length(trim(p_offline_error)) > 0 THEN
    INSERT INTO public.attendance_sync_runs (
      device_id, device_sn, sync_source, status, error_message, triggered_by
    )
    VALUES (
      v_device.id, trim(p_device_sn), p_sync_source, 'offline', trim(p_offline_error), v_admin_id
    )
    RETURNING * INTO v_run;

    IF v_device.id IS NOT NULL THEN
      UPDATE public.attendance_devices
      SET last_sync_at = now(), last_sync_status = 'offline', last_error = trim(p_offline_error)
      WHERE id = v_device.id;
    END IF;
    RETURN v_run;
  END IF;

  INSERT INTO public.attendance_sync_runs (
    device_id, device_sn, sync_source, status, triggered_by
  )
  VALUES (
    v_device.id, trim(p_device_sn), p_sync_source, 'success', v_admin_id
  )
  RETURNING * INTO v_run;

  FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(p_logs, '[]'::jsonb))
  LOOP
    v_total := v_total + 1;
    v_res := public.reconcile_attendance_log_entry(
      trim(p_device_sn),
      v_item->>'device_user_id',
      (v_item->>'punch_timestamp')::timestamptz,
      v_item->>'verification_mode',
      v_item->>'punch_state',
      v_run.id,
      v_item
    );

    IF (v_res->>'is_duplicate')::boolean THEN
      v_dup := v_dup + 1;
    ELSE
      v_new := v_new + 1;
    END IF;
    IF (v_res->>'conflict_adjusted')::boolean THEN
      v_conf := v_conf + 1;
    END IF;
  END LOOP;

  UPDATE public.attendance_sync_runs
  SET total_records = v_total,
      new_records = v_new,
      duplicate_records = v_dup,
      reduction_conflicts_found = v_conf
  WHERE id = v_run.id
  RETURNING * INTO v_run;

  IF v_device.id IS NOT NULL THEN
    UPDATE public.attendance_devices
    SET last_sync_at = now(), last_sync_status = 'success', last_error = NULL
    WHERE id = v_device.id;
  END IF;

  RETURN v_run;
END;
$$;

-- RLS Policies for Attendance & Adjustment Tables
ALTER TABLE public.attendance_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_device_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_sync_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mess_attendance_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reduction_attendance_adjustments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.attendance_devices FROM anon, authenticated;
REVOKE ALL ON public.student_device_mappings FROM anon, authenticated;
REVOKE ALL ON public.attendance_sync_runs FROM anon, authenticated;
REVOKE ALL ON public.mess_attendance_logs FROM anon, authenticated;
REVOKE ALL ON public.reduction_attendance_adjustments FROM anon, authenticated;

GRANT SELECT ON public.attendance_devices TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.student_device_mappings TO authenticated;
GRANT SELECT ON public.attendance_sync_runs TO authenticated;
GRANT SELECT ON public.mess_attendance_logs TO authenticated;
GRANT SELECT ON public.reduction_attendance_adjustments TO authenticated;

DROP POLICY IF EXISTS att_devices_admin_only ON public.attendance_devices;
CREATE POLICY att_devices_admin_only ON public.attendance_devices
  FOR SELECT TO authenticated USING (public.is_active_admin());

DROP POLICY IF EXISTS device_map_admin_only ON public.student_device_mappings;
CREATE POLICY device_map_admin_only ON public.student_device_mappings
  FOR ALL TO authenticated USING (public.is_active_admin()) WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS att_sync_runs_admin_only ON public.attendance_sync_runs;
CREATE POLICY att_sync_runs_admin_only ON public.attendance_sync_runs
  FOR SELECT TO authenticated USING (public.is_active_admin());

DROP POLICY IF EXISTS att_logs_select_own_or_admin ON public.mess_attendance_logs;
CREATE POLICY att_logs_select_own_or_admin ON public.mess_attendance_logs
  FOR SELECT TO authenticated USING (student_id = auth.uid() OR public.is_active_admin());

DROP POLICY IF EXISTS red_att_adj_select_own_or_admin ON public.reduction_attendance_adjustments;
CREATE POLICY red_att_adj_select_own_or_admin ON public.reduction_attendance_adjustments
  FOR SELECT TO authenticated USING (student_id = auth.uid() OR public.is_active_admin());

GRANT EXECUTE ON FUNCTION public.admin_upsert_attendance_device(TEXT, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_sync_attendance_batch(TEXT, TEXT, JSONB, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.reconcile_attendance_log_entry(TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT, UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reconcile_attendance_log_entry(TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT, UUID, JSONB) TO service_role;

-- ----------------------------------------------------------------------------
-- 8. Refresh get_my_mess_history to Include Component Statuses & Excess Credits
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_mess_history(
  p_billing_month DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_selected_month DATE;
  v_curr_cfg public.mess_fee_configurations;
  v_settings RECORD;
  v_months_json JSONB;
  v_tx_json JSONB;
  v_payments_json JSONB;
  v_credit_schedule_json JSONB;
  v_upcoming_fee_json JSONB;
  v_rep_json JSONB;
  v_adj_json JSONB;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Unauthorized: active student session required.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public.ensure_student_monthly_account(v_uid, v_current_ist_month);
  v_curr_cfg := public.resolve_fee_configuration_for_month(v_current_ist_month);
  SELECT reduction_credit_per_day_paise INTO v_settings FROM public.portal_settings WHERE id = 1;

  v_selected_month := COALESCE(date_trunc('month', p_billing_month)::date, v_current_ist_month);

  WITH approved_earned AS (
    SELECT
      date_trunc('month', requested_date)::date AS reduction_month,
      COALESCE(applied_to_fixed_charge_month, public.resolve_credit_billing_month(requested_date, reviewed_at)) AS applied_month,
      COUNT(*) FILTER (WHERE NOT COALESCE(meal_consumed_disqualified, FALSE))::INTEGER AS approved_days,
      (COUNT(*) FILTER (WHERE NOT COALESCE(meal_consumed_disqualified, FALSE)) * COALESCE(v_settings.reduction_credit_per_day_paise, 10000))::INTEGER AS earned_paise
    FROM public.reduction_requests
    WHERE student_id = v_uid
      AND status = 'approved'
    GROUP BY 1, 2
  ),
  wallet_adjustments AS (
    SELECT
      monthly_account_id,
      COALESCE(SUM(CASE WHEN transaction_type = 'adjustment' AND amount_paise < 0 THEN ABS(amount_paise) ELSE 0 END), 0)::INTEGER AS spent_paise,
      COALESCE(SUM(CASE WHEN transaction_type = 'adjustment' THEN amount_paise ELSE 0 END), 0)::INTEGER AS adjustment_net_paise
    FROM public.wallet_transactions
    WHERE student_id = v_uid
    GROUP BY monthly_account_id
  ),
  payment_agg AS (
    SELECT
      monthly_account_id,
      COALESCE(SUM(CASE WHEN payment_status = 'verified' THEN amount_paise ELSE 0 END), 0)::INTEGER AS verified_paid_paise,
      COALESCE(SUM(CASE WHEN payment_status = 'refunded' THEN amount_paise ELSE 0 END), 0)::INTEGER AS refunded_paise,
      BOOL_OR(payment_status = 'pending_verification') AS has_pending_verification,
      BOOL_OR(payment_status = 'failed') AS has_failed_payment
    FROM public.payments
    WHERE student_id = v_uid
    GROUP BY monthly_account_id
  ),
  account_rows AS (
    SELECT
      ma.id AS monthly_account_id,
      ma.billing_month,
      ma.fixed_charge_paise,
      ma.base_food_wallet_paise,
      ma.reduction_credit_paise AS credits_applied_paise,
      ma.representative_benefit_paise,
      ma.is_full_month_opt_out,
      ma.reduction_credit_adjusted_paise,
      ma.carried_in_excess_credit_paise,
      ma.carried_out_excess_credit_paise,
      ma.fixed_payable_paise,
      ma.signed_fixed_balance_paise,
      ma.fixed_payment_status,
      ma.wallet_payment_status,
      ma.attendance_deduction_days,
      (public.resolve_fee_configuration_for_month(ma.billing_month)).daily_meal_price_paise AS daily_meal_price_paise,
      ma.total_monthly_fee_paise,
      ma.amount_payable_paise,
      ma.due_date,
      ma.paid_at,
      COALESCE(ae_curr.approved_days, 0) AS approved_reduction_days_in_month,
      COALESCE(ae_curr.earned_paise, 0) AS reduction_credits_earned_paise,
      ae_curr.applied_month AS earned_credits_destination_month,
      COALESCE(ae_applied.approved_days, 0) AS applied_credit_source_days,
      ae_applied.reduction_month AS applied_credit_source_month,
      COALESCE(wa.spent_paise, 0) AS amount_spent_paise,
      GREATEST(0, ma.total_food_wallet_paise + COALESCE(wa.adjustment_net_paise, 0))::INTEGER AS remaining_wallet_paise,
      GREATEST(0, COALESCE(pa.verified_paid_paise, 0) - COALESCE(pa.refunded_paise, 0))::INTEGER AS amount_paid_paise,
      GREATEST(0, ma.amount_payable_paise - GREATEST(0, COALESCE(pa.verified_paid_paise, 0) - COALESCE(pa.refunded_paise, 0)))::INTEGER AS outstanding_paise,
      CASE
        WHEN ma.payment_status = 'paid' OR (ma.amount_payable_paise > 0 AND GREATEST(0, COALESCE(pa.verified_paid_paise, 0) - COALESCE(pa.refunded_paise, 0)) >= ma.amount_payable_paise) OR (ma.fixed_payable_paise = 0 AND ma.is_full_month_opt_out) THEN 'Paid'
        WHEN GREATEST(0, COALESCE(pa.verified_paid_paise, 0) - COALESCE(pa.refunded_paise, 0)) > 0 THEN 'Partially Paid'
        WHEN (ma.payment_status = 'failed' OR COALESCE(pa.has_failed_payment, FALSE)) AND NOT COALESCE(pa.has_pending_verification, FALSE) THEN 'Failed'
        ELSE 'Pending'
      END AS computed_payment_status,
      ma.payment_status AS account_payment_status
    FROM public.monthly_accounts ma
    LEFT JOIN approved_earned ae_curr ON ae_curr.reduction_month = ma.billing_month
    LEFT JOIN approved_earned ae_applied ON ae_applied.applied_month = ma.billing_month
    LEFT JOIN wallet_adjustments wa ON wa.monthly_account_id = ma.id
    LEFT JOIN payment_agg pa ON pa.monthly_account_id = ma.id
    WHERE ma.student_id = v_uid
    ORDER BY ma.billing_month DESC
  )
  SELECT COALESCE(jsonb_agg(row_to_json(account_rows)), '[]'::jsonb)
  INTO v_months_json
  FROM account_rows;

  WITH combined_tx AS (
    SELECT
      'wt-' || wt.id::text AS id,
      wt.created_at AS transaction_date,
      ma.billing_month,
      wt.description,
      CASE
        WHEN wt.transaction_type = 'base_wallet' THEN 'wallet_allocation'
        WHEN wt.transaction_type = 'reduction_credit' THEN 'reduction_credit'
        WHEN wt.transaction_type = 'representative_benefit' THEN 'representative_benefit'
        WHEN wt.transaction_type = 'fixed_charge' THEN 'fixed_charge'
        ELSE 'adjustment'
      END AS category,
      CASE WHEN wt.amount_paise >= 0 THEN 'credit' ELSE 'debit' END AS direction,
      ABS(wt.amount_paise)::INTEGER AS amount_paise,
      wt.reference_id::text AS reference_number,
      'posted'::TEXT AS status,
      'wallet_transactions'::TEXT AS source_table
    FROM public.wallet_transactions wt
    JOIN public.monthly_accounts ma ON ma.id = wt.monthly_account_id
    WHERE wt.student_id = v_uid

    UNION ALL

    SELECT
      'pay-' || p.id::text AS id,
      COALESCE(p.paid_at, p.verified_at, p.created_at) AS transaction_date,
      ma.billing_month,
      CASE
        WHEN p.payment_status = 'refunded' THEN 'Mess fee refund (' || replace(p.payment_method, '_', ' ') || ')'
        WHEN p.payment_component = 'fixed_only' THEN 'Fixed Charges payment (' || replace(p.payment_method, '_', ' ') || ')'
        WHEN p.payment_component = 'wallet_only' THEN 'Food Wallet payment (' || replace(p.payment_method, '_', ' ') || ')'
        ELSE 'Monthly mess payment (' || replace(p.payment_method, '_', ' ') || ')'
      END AS description,
      CASE WHEN p.payment_status = 'refunded' THEN 'payment_refund' ELSE 'payment_received' END AS category,
      CASE WHEN p.payment_status = 'refunded' THEN 'debit' ELSE 'credit' END AS direction,
      p.amount_paise,
      COALESCE(p.gateway_payment_id, p.upi_utr, p.payment_reference, p.receipt_number) AS reference_number,
      p.payment_status AS status,
      'payments'::TEXT AS source_table
    FROM public.payments p
    JOIN public.monthly_accounts ma ON ma.id = p.monthly_account_id
    WHERE p.student_id = v_uid
  )
  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.transaction_date DESC), '[]'::jsonb)
  INTO v_tx_json
  FROM combined_tx t;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'monthly_account_id', p.monthly_account_id,
        'billing_month', ma.billing_month,
        'payment_date', COALESCE(p.paid_at, p.verified_at, p.created_at),
        'amount_paise', p.amount_paise,
        'payment_component', p.payment_component,
        'payment_method', p.payment_method,
        'transaction_reference', COALESCE(p.gateway_payment_id, p.upi_utr, p.payment_reference),
        'payment_status', p.payment_status,
        'receipt_number', CASE WHEN p.payment_status = 'verified' THEN pr.receipt_number ELSE NULL END,
        'receipt_id', CASE WHEN p.payment_status = 'verified' THEN pr.id ELSE NULL END
      )
      ORDER BY p.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_payments_json
  FROM public.payments p
  JOIN public.monthly_accounts ma ON ma.id = p.monthly_account_id
  LEFT JOIN public.payment_receipts pr ON pr.payment_id = p.id
  WHERE p.student_id = v_uid;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'reduction_month', sched.reduction_month,
        'approved_days', sched.approved_days,
        'credit_earned_paise', sched.credit_earned_paise,
        'applied_month', sched.applied_month,
        'applied_in_wallet_paise', sched.applied_in_wallet_paise
      )
      ORDER BY sched.reduction_month DESC
    ),
    '[]'::jsonb
  )
  INTO v_credit_schedule_json
  FROM (
    SELECT
      date_trunc('month', rr.requested_date)::date AS reduction_month,
      COALESCE(rr.applied_to_fixed_charge_month, public.resolve_credit_billing_month(rr.requested_date, rr.reviewed_at)) AS applied_month,
      COUNT(*) FILTER (WHERE NOT COALESCE(rr.meal_consumed_disqualified, FALSE))::INTEGER AS approved_days,
      (COUNT(*) FILTER (WHERE NOT COALESCE(rr.meal_consumed_disqualified, FALSE)) * COALESCE(v_settings.reduction_credit_per_day_paise, 10000))::INTEGER AS credit_earned_paise,
      COALESCE(MAX(GREATEST(ma.reduction_credit_paise, ma.reduction_credit_adjusted_paise)), 0)::INTEGER AS applied_in_wallet_paise
    FROM public.reduction_requests rr
    LEFT JOIN public.monthly_accounts ma
      ON ma.student_id = rr.student_id
     AND ma.billing_month = COALESCE(rr.applied_to_fixed_charge_month, public.resolve_credit_billing_month(rr.requested_date, rr.reviewed_at))
    WHERE rr.student_id = v_uid
      AND rr.status = 'approved'
    GROUP BY 1, 2
  ) sched;

  SELECT COALESCE(jsonb_agg(row_to_json(u) ORDER BY u.effective_from ASC), '[]'::jsonb)
  INTO v_upcoming_fee_json
  FROM public.mess_fee_configurations u
  WHERE u.effective_from > v_current_ist_month;

  SELECT COALESCE(jsonb_agg(row_to_json(rbt) ORDER BY rbt.created_at DESC), '[]'::jsonb)
  INTO v_rep_json
  FROM public.representative_benefit_transactions rbt
  WHERE rbt.student_id = v_uid;

  SELECT COALESCE(jsonb_agg(row_to_json(adj) ORDER BY adj.created_at DESC), '[]'::jsonb)
  INTO v_adj_json
  FROM public.reduction_attendance_adjustments adj
  WHERE adj.student_id = v_uid;

  RETURN jsonb_build_object(
    'selected_month', v_selected_month,
    'fee_structure', jsonb_build_object(
      'fixed_charge_paise', COALESCE(v_curr_cfg.fixed_charge_paise, 170000),
      'base_food_wallet_paise', COALESCE(v_curr_cfg.monthly_meal_allocation_paise, 300000),
      'daily_meal_price_paise', COALESCE(v_curr_cfg.daily_meal_price_paise, 10000),
      'reduction_credit_per_day_paise', COALESCE(v_settings.reduction_credit_per_day_paise, 10000),
      'total_monthly_fee_paise', COALESCE(v_curr_cfg.total_monthly_fee_paise, 470000)
    ),
    'upcoming_fee_changes', v_upcoming_fee_json,
    'representative_benefits', v_rep_json,
    'attendance_adjustments', v_adj_json,
    'months', v_months_json,
    'transactions', v_tx_json,
    'payments', v_payments_json,
    'reduction_credits', v_credit_schedule_json
  );
END;
$$;

NOTIFY pgrst, 'reload schema';
