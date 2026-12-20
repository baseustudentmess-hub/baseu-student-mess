-- ============================================================================
-- BASE University Mess Portal — Phase 3: Complete Mess Fee, Reduction & Wallet
-- ============================================================================
-- IMPORTANT: Preserves all Phase 1B & Phase 2/2E security fixes, payment
-- collection centre, receipts, and existing historical financial records.
-- Implements Owner Confirmed Decisions 1–7:
--   1. Mandatory manual admin approval (individual & bulk with per-row check).
--   2. Cap reduction + rep credits strictly at monthly base_food_wallet_paise
--      (fixed_charge_paise never reduced by reductions; zero excess carry-forward).
--   3. Attendance conflicts flagged for manual admin review (no auto financial penalty).
--   4. Flexible future-date cancellation by student (past dates admin-only; history saved).
--   5. 11:59 PM IST preceding-day server-enforced deadline.
--   6. Combined Mess Rep (10x daily rate) + reduction credits capped at food wallet.
--   7. Provisional approval credits settled at month-end into next month's wallet,
--      holding unresolved attendance conflicts, plus automated 1st-of-month cron.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Notification & Ledger Enum Extensions
-- ----------------------------------------------------------------------------
ALTER TABLE public.student_notifications
  DROP CONSTRAINT IF EXISTS student_notifications_notification_type_check;

ALTER TABLE public.student_notifications
  ADD CONSTRAINT student_notifications_notification_type_check
  CHECK (notification_type IN (
    'reduction_submitted',
    'reduction_approved',
    'reduction_rejected',
    'reduction_cancelled',
    'reduction_conflict_detected',
    'reduction_conflict_resolved',
    'reduction_credit_finalized',
    'reduction_credit_applied',
    'cancellation_requested',
    'cancellation_approved',
    'cancellation_denied',
    'cancellation_rejected',
    'attendance_adjustment',
    'monthly_bill_generated',
    'monthly_statement_ready',
    'representative_benefit_applied',
    'settlement_failed',
    'payment_submitted',
    'payment_verified',
    'payment_pending_verification',
    'payment_correction_required',
    'payment_rejected',
    'payment_corrected',
    'refund_initiated',
    'refund_completed',
    'fee_configuration_changed',
    'addon_booking_confirmed',
    'addon_payment_verified',
    'addon_booking_deadline',
    'addon_collection_approaching',
    'addon_collected',
    'addon_transfer_requested',
    'addon_transfer_accepted',
    'addon_transfer_rejected',
    'addon_transfer_withdrawn',
    'addon_transfer_expired',
    'addon_date_change_proposed',
    'addon_cancelled',
    'addon_refund_updated',
    'addon_listing_cancelled',
    'addon_refund_processed'
  ));

ALTER TABLE public.wallet_transactions
  DROP CONSTRAINT IF EXISTS wallet_transactions_transaction_type_check;

ALTER TABLE public.wallet_transactions
  ADD CONSTRAINT wallet_transactions_transaction_type_check
  CHECK (transaction_type IN (
    'fixed_charge',
    'base_wallet',
    'reduction_credit',
    'representative_benefit',
    'benefit_cap_forfeiture',
    'opt_out_wallet_reversal',
    'fixed_charge_credit_adjustment',
    'excess_credit_carry_forward',
    'attendance_reversal',
    'account_adjustment_fixed',
    'account_adjustment_wallet',
    'account_reversal',
    'fee_revision_fixed',
    'fee_revision_wallet',
    'fee_payment_fixed',
    'fee_payment_wallet',
    'payment_refund',
    'adjustment'
  ));

-- ----------------------------------------------------------------------------
-- 2. Reduction Lifecycle Extensions, History & Attendance Conflict Queue
-- ----------------------------------------------------------------------------
ALTER TABLE public.reduction_request_batches
  DROP CONSTRAINT IF EXISTS reduction_request_batches_total_days_check,
  DROP CONSTRAINT IF EXISTS reduction_request_batches_status_check;

ALTER TABLE public.reduction_request_batches
  ADD COLUMN IF NOT EXISTS cancelled_days_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_modified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS credit_breakdown JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.reduction_request_batches
  ADD CONSTRAINT reduction_request_batches_total_days_check
    CHECK (total_days >= 1 AND total_days <= 62),
  ADD CONSTRAINT reduction_request_batches_status_check
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancellation_requested', 'cancelled', 'partially_cancelled'));

ALTER TABLE public.reduction_requests
  ADD COLUMN IF NOT EXISTS settlement_status TEXT NOT NULL DEFAULT 'pending_approval',
  ADD COLUMN IF NOT EXISTS settlement_run_id UUID,
  ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;

-- Backfill any pre-existing approved rows safely (production currently has 0 rows)
UPDATE public.reduction_requests
SET settlement_status = CASE
  WHEN status = 'approved' AND COALESCE(meal_consumed_disqualified, FALSE) THEN 'disqualified'
  WHEN status = 'approved' THEN 'provisional'
  WHEN status = 'rejected' THEN 'rejected'
  WHEN status = 'cancelled' THEN 'cancelled'
  ELSE 'pending_approval'
END
WHERE settlement_status = 'pending_approval' AND status <> 'pending';

ALTER TABLE public.reduction_requests
  DROP CONSTRAINT IF EXISTS chk_reduction_settlement_status,
  DROP CONSTRAINT IF EXISTS chk_reviewed_fields_consistency;

ALTER TABLE public.reduction_requests
  ADD CONSTRAINT chk_reduction_settlement_status
    CHECK (settlement_status IN (
      'pending_approval',
      'provisional',
      'under_attendance_review',
      'held_conflict',
      'applied',
      'disqualified',
      'cancelled',
      'rejected'
    )),
  ADD CONSTRAINT chk_reviewed_fields_consistency
    CHECK (
      (status = 'pending' AND reviewed_by IS NULL AND reviewed_at IS NULL)
      OR (status IN ('approved', 'rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
      OR (status = 'cancelled')
    );

CREATE INDEX IF NOT EXISTS idx_reduction_requests_settlement
  ON public.reduction_requests (settlement_status, requested_date, student_id);

CREATE TABLE IF NOT EXISTS public.reduction_modification_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID REFERENCES public.reduction_request_batches(id) ON DELETE CASCADE,
  reduction_request_id UUID REFERENCES public.reduction_requests(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL
    CHECK (action_type IN (
      'submitted',
      'approved',
      'rejected',
      'student_cancelled_date',
      'admin_cancelled_date',
      'conflict_flagged',
      'conflict_confirmed',
      'conflict_dismissed',
      'conflict_verification_requested',
      'settled_finalized',
      'credit_forfeited_cap',
      'admin_adjusted'
    )),
  affected_dates DATE[] NOT NULL DEFAULT '{}'::date[],
  previous_credit_paise INTEGER NOT NULL DEFAULT 0,
  new_credit_paise INTEGER NOT NULL DEFAULT 0,
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role TEXT NOT NULL DEFAULT 'system',
  reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reduction_mod_hist_student
  ON public.reduction_modification_history (student_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reduction_mod_hist_batch
  ON public.reduction_modification_history (batch_id, created_at DESC);

ALTER TABLE public.reduction_modification_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS reduction_mod_hist_select ON public.reduction_modification_history;
CREATE POLICY reduction_mod_hist_select
  ON public.reduction_modification_history
  FOR SELECT
  TO authenticated
  USING (
    public.is_active_admin()
    OR (student_id = auth.uid() AND public.is_active_student())
  );

DROP TRIGGER IF EXISTS trg_reduction_mod_hist_append_only ON public.reduction_modification_history;
CREATE TRIGGER trg_reduction_mod_hist_append_only
  BEFORE UPDATE OR DELETE ON public.reduction_modification_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

CREATE TABLE IF NOT EXISTS public.reduction_attendance_conflicts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reduction_request_id UUID NOT NULL REFERENCES public.reduction_requests(id) ON DELETE CASCADE,
  attendance_log_id UUID NOT NULL REFERENCES public.mess_attendance_logs(id) ON DELETE CASCADE,
  attendance_date DATE NOT NULL,
  affected_billing_month DATE NOT NULL,
  credit_destination_month DATE NOT NULL,
  provisional_credit_paise INTEGER NOT NULL CHECK (provisional_credit_paise >= 0),
  meal_punch_count INTEGER NOT NULL DEFAULT 1 CHECK (meal_punch_count >= 1),
  latest_punch_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review', 'needs_verification', 'confirmed_disqualified', 'dismissed')),
  reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  resolution_adjustment_id UUID REFERENCES public.reduction_attendance_adjustments(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_reduction_att_conflict_req UNIQUE (reduction_request_id)
);

CREATE INDEX IF NOT EXISTS idx_reduction_att_conflicts_status
  ON public.reduction_attendance_conflicts (status, attendance_date DESC);

CREATE INDEX IF NOT EXISTS idx_reduction_att_conflicts_student
  ON public.reduction_attendance_conflicts (student_id, attendance_date DESC);

ALTER TABLE public.reduction_attendance_conflicts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS reduction_att_conflicts_select ON public.reduction_attendance_conflicts;
CREATE POLICY reduction_att_conflicts_select
  ON public.reduction_attendance_conflicts
  FOR SELECT
  TO authenticated
  USING (
    public.is_active_admin()
    OR (student_id = auth.uid() AND public.is_active_student())
  );

DROP TRIGGER IF EXISTS trg_reduction_att_conflicts_updated_at ON public.reduction_attendance_conflicts;
CREATE TRIGGER trg_reduction_att_conflicts_updated_at
  BEFORE UPDATE ON public.reduction_attendance_conflicts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. Settlement Runs, Billing Cycle Closing, Scheduled Job Logs & Adjustments
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.reduction_settlement_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_month DATE NOT NULL CHECK (settlement_month = date_trunc('month', settlement_month)::date),
  credit_destination_month DATE NOT NULL CHECK (credit_destination_month = date_trunc('month', credit_destination_month)::date),
  trigger_source TEXT NOT NULL DEFAULT 'admin_manual'
    CHECK (trigger_source IN ('pg_cron', 'admin_manual', 'recovery_retry')),
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'completed', 'completed_with_holds', 'failed')),
  eligible_students_count INTEGER NOT NULL DEFAULT 0,
  finalized_dates_count INTEGER NOT NULL DEFAULT 0,
  held_conflict_dates_count INTEGER NOT NULL DEFAULT 0,
  gross_credits_paise BIGINT NOT NULL DEFAULT 0,
  capped_applied_credits_paise BIGINT NOT NULL DEFAULT 0,
  forfeited_excess_paise BIGINT NOT NULL DEFAULT 0,
  error_message TEXT,
  triggered_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_settlement_run_month_active
  ON public.reduction_settlement_runs (settlement_month)
  WHERE status IN ('running', 'completed', 'completed_with_holds');

ALTER TABLE public.reduction_settlement_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS reduction_settlement_runs_admin_select ON public.reduction_settlement_runs;
CREATE POLICY reduction_settlement_runs_admin_select
  ON public.reduction_settlement_runs
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

ALTER TABLE public.reduction_requests
  DROP CONSTRAINT IF EXISTS fk_reduction_requests_settlement_run;
ALTER TABLE public.reduction_requests
  ADD CONSTRAINT fk_reduction_requests_settlement_run
  FOREIGN KEY (settlement_run_id) REFERENCES public.reduction_settlement_runs(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.scheduled_job_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_name TEXT NOT NULL CHECK (job_name IN ('month_end_settlement', 'monthly_billing_generation', 'monthly_pipeline')),
  target_month DATE NOT NULL,
  trigger_source TEXT NOT NULL DEFAULT 'pg_cron' CHECK (trigger_source IN ('pg_cron', 'admin_manual', 'recovery_retry')),
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'succeeded_with_warnings', 'failed')),
  attempt_number INTEGER NOT NULL DEFAULT 1,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  triggered_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_scheduled_job_runs_job
  ON public.scheduled_job_runs (job_name, target_month DESC, started_at DESC);

ALTER TABLE public.scheduled_job_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS scheduled_job_runs_admin_select ON public.scheduled_job_runs;
CREATE POLICY scheduled_job_runs_admin_select
  ON public.scheduled_job_runs
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

ALTER TABLE public.billing_cycles
  ADD COLUMN IF NOT EXISTS is_closed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS closed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS closing_note TEXT,
  ADD COLUMN IF NOT EXISTS closing_snapshot JSONB,
  ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reopened_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.monthly_account_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  monthly_account_id UUID NOT NULL REFERENCES public.monthly_accounts(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  billing_month DATE NOT NULL,
  component TEXT NOT NULL CHECK (component IN ('fixed_charge', 'food_wallet')),
  adjustment_type TEXT NOT NULL CHECK (adjustment_type IN ('credit', 'debit', 'reversal', 'post_close_correction', 'conflict_resolution')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise <> 0),
  original_component_charge_paise INTEGER NOT NULL,
  new_component_charge_paise INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) >= 5),
  evidence_note TEXT,
  wallet_transaction_id UUID REFERENCES public.wallet_transactions(id) ON DELETE SET NULL,
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_monthly_acct_adj_student_month
  ON public.monthly_account_adjustments (student_id, billing_month DESC);

ALTER TABLE public.monthly_account_adjustments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS monthly_acct_adj_select ON public.monthly_account_adjustments;
CREATE POLICY monthly_acct_adj_select
  ON public.monthly_account_adjustments
  FOR SELECT
  TO authenticated
  USING (
    public.is_active_admin()
    OR (student_id = auth.uid() AND public.is_active_student())
  );

DROP TRIGGER IF EXISTS trg_monthly_acct_adj_append_only ON public.monthly_account_adjustments;
CREATE TRIGGER trg_monthly_acct_adj_append_only
  BEFORE UPDATE OR DELETE ON public.monthly_account_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- ----------------------------------------------------------------------------
-- 4. Monthly Accounts Cap & Payable Formula Upgrade (Phase 3 Policy 2, 6, 15)
-- ----------------------------------------------------------------------------
-- IMPORTANT: Zero change to existing 289 production accounts (all have 0 credits/adjustments/payments).
-- Fixed charges stay strictly unreduced by reduction/rep credits.
-- Combined rep + reduction credit is capped at base_food_wallet_paise and reduces net wallet payable.
-- ----------------------------------------------------------------------------
ALTER TABLE public.monthly_accounts
  ADD COLUMN IF NOT EXISTS gross_reduction_credit_paise INTEGER NOT NULL DEFAULT 0 CHECK (gross_reduction_credit_paise >= 0),
  ADD COLUMN IF NOT EXISTS gross_representative_benefit_paise INTEGER NOT NULL DEFAULT 0 CHECK (gross_representative_benefit_paise >= 0),
  ADD COLUMN IF NOT EXISTS excess_benefit_forfeited_paise INTEGER NOT NULL DEFAULT 0 CHECK (excess_benefit_forfeited_paise >= 0),
  ADD COLUMN IF NOT EXISTS admin_fixed_adjustment_paise INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS admin_wallet_adjustment_paise INTEGER NOT NULL DEFAULT 0;

UPDATE public.monthly_accounts
SET
  gross_reduction_credit_paise = COALESCE(NULLIF(gross_reduction_credit_paise, 0), reduction_credit_paise),
  gross_representative_benefit_paise = COALESCE(NULLIF(gross_representative_benefit_paise, 0), representative_benefit_paise)
WHERE reduction_credit_paise > 0 OR representative_benefit_paise > 0;

ALTER TABLE public.monthly_accounts
  DROP COLUMN IF EXISTS amount_payable_paise,
  DROP COLUMN IF EXISTS fixed_payable_paise,
  DROP COLUMN IF EXISTS wallet_payable_paise,
  DROP COLUMN IF EXISTS signed_fixed_balance_paise,
  DROP COLUMN IF EXISTS total_food_wallet_paise,
  DROP COLUMN IF EXISTS applied_combined_benefit_paise,
  DROP COLUMN IF EXISTS net_food_wallet_charge_paise;

ALTER TABLE public.monthly_accounts
  ADD COLUMN total_food_wallet_paise INTEGER GENERATED ALWAYS AS (base_food_wallet_paise) STORED,
  ADD COLUMN applied_combined_benefit_paise INTEGER GENERATED ALWAYS AS (
    LEAST(base_food_wallet_paise, reduction_credit_paise + representative_benefit_paise)
  ) STORED,
  ADD COLUMN net_food_wallet_charge_paise INTEGER GENERATED ALWAYS AS (
    GREATEST(
      0,
      base_food_wallet_paise
      - LEAST(base_food_wallet_paise, reduction_credit_paise + representative_benefit_paise)
      + admin_wallet_adjustment_paise
    )
  ) STORED,
  ADD COLUMN fixed_payable_paise INTEGER GENERATED ALWAYS AS (
    GREATEST(0, fixed_charge_paise + admin_fixed_adjustment_paise - fixed_paid_paise)
  ) STORED,
  ADD COLUMN wallet_payable_paise INTEGER GENERATED ALWAYS AS (
    GREATEST(
      0,
      GREATEST(
        0,
        base_food_wallet_paise
        - LEAST(base_food_wallet_paise, reduction_credit_paise + representative_benefit_paise)
        + admin_wallet_adjustment_paise
      ) - wallet_paid_paise
    )
  ) STORED,
  ADD COLUMN signed_fixed_balance_paise INTEGER GENERATED ALWAYS AS (
    fixed_charge_paise + admin_fixed_adjustment_paise - fixed_paid_paise
  ) STORED,
  ADD COLUMN amount_payable_paise INTEGER GENERATED ALWAYS AS (
    GREATEST(0, fixed_charge_paise + admin_fixed_adjustment_paise - fixed_paid_paise)
    + GREATEST(
      0,
      GREATEST(
        0,
        base_food_wallet_paise
        - LEAST(base_food_wallet_paise, reduction_credit_paise + representative_benefit_paise)
        + admin_wallet_adjustment_paise
      ) - wallet_paid_paise
    )
  ) STORED;

-- ----------------------------------------------------------------------------
-- 5. Deterministic Combined Benefit Cap & Account Reconciliation Helpers
-- ----------------------------------------------------------------------------
-- Deterministic order:
--   1. Active Mess Representative benefit applies first up to base_food_wallet_paise.
--   2. Finalized Mess Reduction credit fills remaining room up to base_food_wallet_paise.
--   3. Excess beyond base_food_wallet_paise is forfeited (zero carry-forward).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_reapply_monthly_benefit_caps(
  p_account_id UUID
)
RETURNS public.monthly_accounts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_acct public.monthly_accounts;
  v_cap INTEGER;
  v_capped_rep INTEGER;
  v_remaining_room INTEGER;
  v_capped_red INTEGER;
  v_forfeited INTEGER;
  v_signed_fixed INTEGER;
BEGIN
  SELECT * INTO v_acct
  FROM public.monthly_accounts
  WHERE id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Monthly account not found.' USING ERRCODE = 'P0002';
  END IF;

  v_cap := GREATEST(0, v_acct.base_food_wallet_paise);
  v_capped_rep := LEAST(v_cap, GREATEST(0, v_acct.gross_representative_benefit_paise));
  v_remaining_room := GREATEST(0, v_cap - v_capped_rep);
  v_capped_red := LEAST(v_remaining_room, GREATEST(0, v_acct.gross_reduction_credit_paise));
  v_forfeited := GREATEST(
    0,
    (GREATEST(0, v_acct.gross_representative_benefit_paise) + GREATEST(0, v_acct.gross_reduction_credit_paise))
    - (v_capped_rep + v_capped_red)
  );

  -- Only cash/UPI overpayment resulting from downward mid-month fixed fee revision creates overpayment carry-out
  v_signed_fixed := v_acct.fixed_charge_paise + v_acct.admin_fixed_adjustment_paise - v_acct.fixed_paid_paise;

  UPDATE public.monthly_accounts
  SET
    representative_benefit_paise = v_capped_rep,
    reduction_credit_paise = v_capped_red,
    excess_benefit_forfeited_paise = v_forfeited,
    carried_out_excess_credit_paise = CASE WHEN v_signed_fixed < 0 THEN -v_signed_fixed ELSE 0 END,
    is_full_month_opt_out = FALSE,
    reduction_credit_adjusted_paise = 0,
    carried_in_excess_credit_paise = 0
  WHERE id = p_account_id
  RETURNING * INTO v_acct;

  PERFORM public.sync_monthly_account_overall_status(p_account_id);

  SELECT * INTO v_acct FROM public.monthly_accounts WHERE id = p_account_id;
  RETURN v_acct;
END;
$$;

REVOKE ALL ON FUNCTION public.internal_reapply_monthly_benefit_caps(UUID) FROM PUBLIC, anon, authenticated;

-- Sync status cleanly: when net wallet charge = 0 due to capped benefits, wallet is settled ('paid')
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
  v_has_pending_fixed BOOLEAN := FALSE;
  v_has_pending_wallet BOOLEAN := FALSE;
  v_has_failed_fixed BOOLEAN := FALSE;
  v_has_failed_wallet BOOLEAN := FALSE;
  v_fixed_done BOOLEAN;
  v_wallet_done BOOLEAN;
  v_next_fixed_status TEXT;
  v_next_wallet_status TEXT;
  v_next_status TEXT;
BEGIN
  SELECT * INTO v_acct FROM public.monthly_accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT
    EXISTS (
      SELECT 1 FROM public.payments
      WHERE monthly_account_id = p_account_id
        AND payment_status = 'pending_verification'
        AND COALESCE(effective_component, payment_component) IN ('fixed_only', 'both')
    ),
    EXISTS (
      SELECT 1 FROM public.payments
      WHERE monthly_account_id = p_account_id
        AND payment_status = 'pending_verification'
        AND COALESCE(effective_component, payment_component) IN ('wallet_only', 'both')
    ),
    EXISTS (
      SELECT 1 FROM public.payments
      WHERE monthly_account_id = p_account_id
        AND payment_status IN ('failed', 'rejected')
        AND COALESCE(effective_component, payment_component) IN ('fixed_only', 'both')
    ),
    EXISTS (
      SELECT 1 FROM public.payments
      WHERE monthly_account_id = p_account_id
        AND payment_status IN ('failed', 'rejected')
        AND COALESCE(effective_component, payment_component) IN ('wallet_only', 'both')
    )
  INTO v_has_pending_fixed, v_has_pending_wallet, v_has_failed_fixed, v_has_failed_wallet;

  v_fixed_done := (v_acct.fixed_payable_paise = 0);
  v_wallet_done := (v_acct.wallet_payable_paise = 0);

  v_next_fixed_status := CASE
    WHEN v_has_pending_fixed THEN 'pending_verification'
    WHEN v_fixed_done THEN 'paid'
    WHEN v_has_failed_fixed AND v_acct.fixed_paid_paise = 0 THEN 'failed'
    ELSE 'unpaid'
  END;

  v_next_wallet_status := CASE
    WHEN v_has_pending_wallet THEN 'pending_verification'
    WHEN v_wallet_done THEN 'paid'
    WHEN v_has_failed_wallet AND v_acct.wallet_paid_paise = 0 THEN 'failed'
    ELSE 'unpaid'
  END;

  IF v_next_fixed_status = 'pending_verification'
     OR v_next_wallet_status = 'pending_verification' THEN
    v_next_status := 'pending_verification';
  ELSIF v_fixed_done AND v_wallet_done THEN
    v_next_status := 'paid';
  ELSIF v_acct.fixed_paid_paise > 0 OR v_acct.wallet_paid_paise > 0 OR v_acct.applied_combined_benefit_paise > 0 THEN
    IF v_fixed_done OR v_wallet_done OR v_acct.fixed_paid_paise > 0 OR v_acct.wallet_paid_paise > 0 THEN
      v_next_status := 'partially_paid';
    ELSE
      v_next_status := 'pending';
    END IF;
  ELSIF v_next_fixed_status = 'failed' OR v_next_wallet_status = 'failed' THEN
    v_next_status := 'failed';
  ELSE
    v_next_status := 'pending';
  END IF;

  UPDATE public.monthly_accounts
  SET
    fixed_payment_status = v_next_fixed_status,
    wallet_payment_status = v_next_wallet_status,
    fixed_paid_at = CASE WHEN v_fixed_done THEN COALESCE(fixed_paid_at, now()) ELSE NULL END,
    wallet_paid_at = CASE WHEN v_wallet_done THEN COALESCE(wallet_paid_at, now()) ELSE NULL END,
    payment_status = v_next_status,
    paid_at = CASE WHEN v_next_status = 'paid' THEN COALESCE(paid_at, now()) ELSE NULL END
  WHERE id = p_account_id;
END;
$$;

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
  v_fixed INTEGER := GREATEST(0, p_account.fixed_payable_paise);
  v_wallet INTEGER := GREATEST(0, p_account.wallet_payable_paise);
BEGIN
  IF p_component NOT IN ('fixed_only', 'wallet_only', 'both') THEN
    RAISE EXCEPTION 'Invalid payment component: %', p_component USING ERRCODE = '22023';
  END IF;

  IF p_component = 'fixed_only' THEN
    IF v_fixed <= 0 THEN
      RAISE EXCEPTION 'Fixed charges for this billing month are already settled.' USING ERRCODE = '23505';
    END IF;
    IF p_account.fixed_payment_status = 'pending_verification' THEN
      RAISE EXCEPTION 'A Fixed Charges submission is already awaiting Mess Office verification.' USING ERRCODE = '23505';
    END IF;
    fixed_part_paise := v_fixed;
    wallet_part_paise := 0;
    total_part_paise := v_fixed;
    RETURN NEXT;
    RETURN;
  END IF;

  IF p_component = 'wallet_only' THEN
    IF v_wallet <= 0 THEN
      RAISE EXCEPTION 'Food wallet charges for this billing month are already settled or covered by benefits.' USING ERRCODE = '23505';
    END IF;
    IF p_account.wallet_payment_status = 'pending_verification' THEN
      RAISE EXCEPTION 'A Food Wallet submission is already awaiting Mess Office verification.' USING ERRCODE = '23505';
    END IF;
    fixed_part_paise := 0;
    wallet_part_paise := v_wallet;
    total_part_paise := v_wallet;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_fixed <= 0 OR v_wallet <= 0 THEN
    RAISE EXCEPTION 'One or both components have zero balance due. Select the remaining unpaid component separately.' USING ERRCODE = '23505';
  END IF;
  IF p_account.fixed_payment_status = 'pending_verification' OR p_account.wallet_payment_status = 'pending_verification' THEN
    RAISE EXCEPTION 'A payment submission for this billing month is already awaiting verification.' USING ERRCODE = '23505';
  END IF;

  fixed_part_paise := v_fixed;
  wallet_part_paise := v_wallet;
  total_part_paise := v_fixed + v_wallet;
  RETURN NEXT;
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
BEGIN
  FOR v_acct IN
    SELECT id
    FROM public.monthly_accounts
    WHERE student_id = p_student_id
      AND billing_month >= v_start_month
    ORDER BY billing_month ASC
  LOOP
    PERFORM public.internal_reapply_monthly_benefit_caps(v_acct.id);
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.recompute_student_monthly_financials(UUID, DATE) FROM PUBLIC, anon, authenticated;

-- Re-align ensure_student_monthly_account (zero carry-forward from reductions; inherits dynamic fee config cleanly)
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
  v_acct public.monthly_accounts;
  v_cfg public.mess_fee_configurations;
  v_due DATE;
BEGIN
  SELECT * INTO v_acct
  FROM public.monthly_accounts
  WHERE student_id = p_student_id
    AND billing_month = v_month
  FOR UPDATE;

  IF FOUND THEN
    RETURN v_acct;
  END IF;

  SELECT * INTO v_cfg FROM public.resolve_fee_configuration_for_month(v_month);
  SELECT due_date INTO v_due FROM public.billing_cycles WHERE billing_month = v_month;

  INSERT INTO public.monthly_accounts (
    student_id,
    billing_month,
    fee_configuration_id,
    fixed_charge_paise,
    base_food_wallet_paise,
    reduction_credit_paise,
    gross_reduction_credit_paise,
    representative_benefit_paise,
    gross_representative_benefit_paise,
    excess_benefit_forfeited_paise,
    due_date
  )
  VALUES (
    p_student_id,
    v_month,
    v_cfg.id,
    COALESCE(v_cfg.fixed_charge_paise, 170000),
    COALESCE(v_cfg.monthly_meal_allocation_paise, 300000),
    0,
    0,
    0,
    0,
    0,
    v_due
  )
  ON CONFLICT (student_id, billing_month) DO NOTHING;

  SELECT * INTO v_acct
  FROM public.monthly_accounts
  WHERE student_id = p_student_id AND billing_month = v_month
  FOR UPDATE;

  INSERT INTO public.wallet_transactions (
    student_id, monthly_account_id, transaction_type, amount_paise, description
  )
  SELECT
    p_student_id,
    v_acct.id,
    'fixed_charge',
    v_acct.fixed_charge_paise,
    'Compulsory monthly fixed establishment charges for ' || to_char(v_month, 'Mon YYYY')
  WHERE NOT EXISTS (
    SELECT 1 FROM public.wallet_transactions
    WHERE monthly_account_id = v_acct.id AND transaction_type = 'fixed_charge'
  );

  INSERT INTO public.wallet_transactions (
    student_id, monthly_account_id, transaction_type, amount_paise, description
  )
  SELECT
    p_student_id,
    v_acct.id,
    'base_wallet',
    v_acct.base_food_wallet_paise,
    'Base monthly food wallet allocation for ' || to_char(v_month, 'Mon YYYY')
  WHERE NOT EXISTS (
    SELECT 1 FROM public.wallet_transactions
    WHERE monthly_account_id = v_acct.id AND transaction_type = 'base_wallet'
  );

  RETURN public.internal_reapply_monthly_benefit_caps(v_acct.id);
END;
$$;

-- Re-align Mess Rep benefit issuance with Combined Wallet Cap
CREATE OR REPLACE FUNCTION public.internal_issue_rep_benefit(
  p_rep_id UUID,
  p_billing_month DATE,
  p_benefit_period TEXT,
  p_actor_id UUID DEFAULT NULL
)
RETURNS public.representative_benefit_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rep public.mess_representatives;
  v_month DATE := date_trunc('month', p_billing_month)::date;
  v_cfg public.mess_fee_configurations;
  v_daily_rate INTEGER;
  v_gross_benefit INTEGER;
  v_acct public.monthly_accounts;
  v_prev_rep INTEGER;
  v_applied_delta INTEGER;
  v_tx public.wallet_transactions;
  v_rec public.representative_benefit_transactions;
  v_forfeited_delta INTEGER;
BEGIN
  SELECT * INTO v_rep
  FROM public.mess_representatives
  WHERE id = p_rep_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mess Representative record not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_rep.status <> 'active' THEN
    RAISE EXCEPTION 'Cannot credit benefits for a revoked Mess Representative.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_cfg FROM public.resolve_fee_configuration_for_month(v_month);
  v_daily_rate := COALESCE(v_cfg.daily_meal_price_paise, 10000);
  v_gross_benefit := 10 * v_daily_rate;

  IF EXISTS (
    SELECT 1 FROM public.representative_benefit_transactions
    WHERE student_id = v_rep.student_id AND billing_month = v_month
  ) THEN
    RAISE EXCEPTION 'Representative benefit already credited for % (%). Duplicate prevented.',
      to_char(v_month, 'Mon YYYY'), p_benefit_period USING ERRCODE = '23505';
  END IF;

  v_acct := public.ensure_student_monthly_account(v_rep.student_id, v_month);
  v_prev_rep := v_acct.representative_benefit_paise;

  UPDATE public.monthly_accounts
  SET gross_representative_benefit_paise = gross_representative_benefit_paise + v_gross_benefit
  WHERE id = v_acct.id;

  v_acct := public.internal_reapply_monthly_benefit_caps(v_acct.id);
  v_applied_delta := GREATEST(0, v_acct.representative_benefit_paise - v_prev_rep);
  v_forfeited_delta := GREATEST(0, v_gross_benefit - v_applied_delta);

  IF v_applied_delta > 0 THEN
    INSERT INTO public.wallet_transactions (
      student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
    )
    VALUES (
      v_rep.student_id,
      v_acct.id,
      'representative_benefit',
      v_applied_delta,
      '10-day Mess Representative benefit (Period ' || p_benefit_period || ' at ₹' ||
        round(v_daily_rate / 100.0, 2)::text || '/day)' ||
        CASE WHEN v_forfeited_delta > 0 THEN ' [Capped by food wallet limit; ₹' || round(v_forfeited_delta / 100.0, 2)::text || ' excess not carried]' ELSE '' END,
      v_rep.id
    )
    RETURNING * INTO v_tx;
  END IF;

  INSERT INTO public.representative_benefit_transactions (
    representative_id, student_id, monthly_account_id, billing_month, benefit_period,
    benefit_days, daily_meal_price_snapshot_paise, amount_paise, description, created_by
  )
  VALUES (
    v_rep.id,
    v_rep.student_id,
    v_acct.id,
    v_month,
    p_benefit_period,
    10,
    v_daily_rate,
    v_gross_benefit,
    '10-day Mess Representative benefit (' || to_char(v_month, 'Mon YYYY') || ') — applied ₹' ||
      round(v_applied_delta / 100.0, 2)::text ||
      CASE WHEN v_forfeited_delta > 0 THEN ' (₹' || round(v_forfeited_delta / 100.0, 2)::text || ' capped)' ELSE '' END,
    COALESCE(p_actor_id, v_rep.assigned_by, v_rep.student_id)
  )
  RETURNING * INTO v_rec;

  INSERT INTO public.student_notifications (student_id, notification_type, title, message)
  VALUES (
    v_rep.student_id,
    'representative_benefit_applied',
    'Mess Representative Benefit Applied',
    'Your 10-day Mess Representative benefit (₹' || round(v_applied_delta / 100.0, 2)::text ||
      ') has been applied to ' || to_char(v_month, 'Mon YYYY') || ' food wallet.'
  );

  RETURN v_rec;
END;
$$;

REVOKE ALL ON FUNCTION public.internal_issue_rep_benefit(UUID, DATE, TEXT, UUID) FROM PUBLIC, anon, authenticated;

-- Upgrade representative_benefit uniqueness from per-designation to per-student-month
-- so recurring monthly reps receive one benefit per monthly_account while preventing
-- duplicates even across multiple representative positions in the same month.
DROP INDEX IF EXISTS public.uq_wallet_tx_rep_benefit;
CREATE UNIQUE INDEX uq_wallet_tx_rep_benefit
  ON public.wallet_transactions (monthly_account_id)
  WHERE transaction_type = 'representative_benefit';

-- ----------------------------------------------------------------------------
-- 6. Mess Reduction Application (Cross-Month, Full-Month Capped, IST Deadline)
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
  v_student_id UUID := auth.uid();
  v_now TIMESTAMPTZ := now();
  v_today_ist DATE := (v_now AT TIME ZONE 'Asia/Kolkata')::date;
  v_total_days INTEGER;
  v_clean_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_batch_id UUID;
  v_request_code TEXT;
  v_batch public.reduction_request_batches;
  v_conflict_dates DATE[];
  v_blocked_dates DATE[];
  v_cur_date DATE;
  v_created_ids UUID[] := ARRAY[]::UUID[];
  v_new_id UUID;
  v_cfg public.mess_fee_configurations;
  v_first_cfg public.mess_fee_configurations;
  v_total_potential_paise INTEGER := 0;
  v_day_rate INTEGER := 10000;
  v_breakdown JSONB := '{}'::jsonb;
  v_dest_month_txt TEXT;
  v_cur_month_entry JSONB;
BEGIN
  IF v_student_id IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Only active student accounts may submit mess reduction requests.' USING ERRCODE = '42501';
  END IF;

  IF NOT COALESCE(p_rules_accepted, FALSE) THEN
    RAISE EXCEPTION 'You must confirm and accept the mess reduction rules before submitting.' USING ERRCODE = '22023';
  END IF;

  IF p_from_date IS NULL OR p_to_date IS NULL THEN
    RAISE EXCEPTION 'Both From Date and To Date are required.' USING ERRCODE = '22023';
  END IF;

  IF p_to_date < p_from_date THEN
    RAISE EXCEPTION 'To Date (%) cannot be earlier than From Date (%).', p_to_date, p_from_date USING ERRCODE = '22023';
  END IF;

  IF p_from_date <= v_today_ist THEN
    RAISE EXCEPTION 'Applications close at 11:59 PM IST on the preceding day. Selected From Date (%) is no longer eligible (today IST: %).',
      p_from_date, v_today_ist USING ERRCODE = '22023';
  END IF;

  v_total_days := (p_to_date - p_from_date + 1);
  IF v_total_days < 1 OR v_total_days > 62 THEN
    RAISE EXCEPTION 'A single date-range application must span between 1 and 62 days (selected: % days).', v_total_days USING ERRCODE = '22023';
  END IF;

  IF v_clean_reason IS NOT NULL AND char_length(v_clean_reason) > 400 THEN
    RAISE EXCEPTION 'Reason cannot exceed 400 characters.' USING ERRCODE = '22023';
  END IF;

  -- Block applications spanning into already-closed billing cycles
  IF EXISTS (
    SELECT 1 FROM public.billing_cycles bc
    WHERE bc.is_closed = TRUE
      AND bc.billing_month >= date_trunc('month', p_from_date)::date
      AND bc.billing_month <= date_trunc('month', p_to_date)::date
  ) THEN
    RAISE EXCEPTION 'One or more selected dates belong to a closed billing month.' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(b.blocked_date ORDER BY b.blocked_date)
  INTO v_blocked_dates
  FROM public.reduction_blocked_dates b
  WHERE b.blocked_date BETWEEN p_from_date AND p_to_date;

  IF v_blocked_dates IS NOT NULL AND array_length(v_blocked_dates, 1) > 0 THEN
    RAISE EXCEPTION 'Committee blackout dates exist inside your selected range: %',
      array_to_string(v_blocked_dates, ', ') USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(r.requested_date ORDER BY r.requested_date)
  INTO v_conflict_dates
  FROM public.reduction_requests r
  WHERE r.student_id = v_student_id
    AND r.requested_date BETWEEN p_from_date AND p_to_date
    AND r.status <> 'cancelled';

  IF v_conflict_dates IS NOT NULL AND array_length(v_conflict_dates, 1) > 0 THEN
    RAISE EXCEPTION 'Duplicate / overlapping request exists for: %',
      array_to_string(v_conflict_dates, ', ') USING ERRCODE = '23505';
  END IF;

  v_request_code := 'RED-' || to_char(v_now AT TIME ZONE 'Asia/Kolkata', 'YYYY') || '-' ||
    lpad(nextval('public.reduction_batch_seq')::text, 4, '0');

  SELECT * INTO v_first_cfg
  FROM public.resolve_fee_configuration_for_month(date_trunc('month', p_from_date)::date);

  INSERT INTO public.reduction_request_batches (
    student_id, request_code, from_date, to_date, total_days,
    potential_credit_paise, daily_rate_snapshot_paise, reason,
    rules_version, rules_accepted_at, status,
    is_full_month_opt_out, target_opt_out_month
  )
  VALUES (
    v_student_id, v_request_code, p_from_date, p_to_date, v_total_days,
    0, COALESCE(v_first_cfg.daily_meal_price_paise, 10000), v_clean_reason,
    COALESCE(NULLIF(trim(p_rules_version), ''), '2026.1'), v_now, 'pending',
    FALSE, NULL
  )
  RETURNING id INTO v_batch_id;

  v_cur_date := p_from_date;
  WHILE v_cur_date <= p_to_date LOOP
    SELECT * INTO v_cfg
    FROM public.resolve_fee_configuration_for_month(date_trunc('month', v_cur_date)::date);

    v_day_rate := COALESCE(v_cfg.daily_meal_price_paise, 10000);
    v_total_potential_paise := v_total_potential_paise + v_day_rate;
    v_dest_month_txt := to_char(public.resolve_credit_billing_month(v_cur_date, v_now), 'YYYY-MM-DD');

    v_cur_month_entry := COALESCE(v_breakdown->v_dest_month_txt, jsonb_build_object('days', 0, 'gross_paise', 0));
    v_breakdown := jsonb_set(
      v_breakdown,
      ARRAY[v_dest_month_txt],
      jsonb_build_object(
        'days', COALESCE((v_cur_month_entry->>'days')::int, 0) + 1,
        'gross_paise', COALESCE((v_cur_month_entry->>'gross_paise')::int, 0) + v_day_rate,
        'wallet_cap_paise', COALESCE(
          (SELECT monthly_meal_allocation_paise FROM public.resolve_fee_configuration_for_month(v_dest_month_txt::date) LIMIT 1),
          300000
        )
      ),
      true
    );

    INSERT INTO public.reduction_requests (
      student_id, batch_id, requested_date, reason, rules_version,
      rules_accepted_at, daily_rate_snapshot_paise,
      status, settlement_status
    )
    VALUES (
      v_student_id, v_batch_id, v_cur_date, COALESCE(v_clean_reason, 'Mess reduction application'),
      COALESCE(NULLIF(trim(p_rules_version), ''), '2026.1'),
      v_now, v_day_rate, 'pending', 'pending_approval'
    )
    RETURNING id INTO v_new_id;

    v_created_ids := array_append(v_created_ids, v_new_id);
    v_cur_date := v_cur_date + 1;
  END LOOP;

  UPDATE public.reduction_request_batches
  SET
    potential_credit_paise = v_total_potential_paise,
    credit_breakdown = v_breakdown,
    last_modified_at = v_now
  WHERE id = v_batch_id
  RETURNING * INTO v_batch;

  INSERT INTO public.reduction_modification_history (
    batch_id, student_id, action_type, affected_dates,
    previous_credit_paise, new_credit_paise, actor_id, actor_role, reason, metadata
  )
  VALUES (
    v_batch_id, v_student_id, 'submitted',
    (SELECT array_agg(requested_date ORDER BY requested_date) FROM public.reduction_requests WHERE batch_id = v_batch_id),
    0, v_total_potential_paise, v_student_id, 'student', v_clean_reason,
    jsonb_build_object('request_code', v_request_code, 'credit_breakdown', v_breakdown)
  );

  INSERT INTO public.student_notifications (student_id, notification_type, title, message)
  VALUES (
    v_student_id,
    'reduction_submitted',
    'Mess Reduction Application Submitted (' || v_request_code || ')',
    v_total_days || ' day(s) (' || to_char(p_from_date, 'DD Mon') || ' – ' || to_char(p_to_date, 'DD Mon YYYY') ||
      ') submitted for Mess Office approval. Approved credits remain provisional until month-end settlement.'
  );

  RETURN jsonb_build_object(
    'batch', row_to_json(v_batch),
    'dates', (
      SELECT COALESCE(jsonb_agg(row_to_json(rr) ORDER BY rr.requested_date), '[]'::jsonb)
      FROM public.reduction_requests rr
      WHERE rr.batch_id = v_batch_id
    ),
    'requested_dates_count', array_length(v_created_ids, 1),
    'credit_breakdown', v_breakdown
  );
END;
$$;

-- Align legacy single-date submit_reduction_request with blocked dates, dynamic rate, & batch tracking
CREATE OR REPLACE FUNCTION public.submit_reduction_request(
  p_requested_date DATE,
  p_reason TEXT,
  p_rules_version TEXT,
  p_rules_accepted BOOLEAN
)
RETURNS public.reduction_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_res JSONB;
  v_batch_id UUID;
  v_row public.reduction_requests;
BEGIN
  v_res := public.submit_date_range_reduction_request(
    p_requested_date,
    p_requested_date,
    p_reason,
    p_rules_version,
    p_rules_accepted
  );
  v_batch_id := (v_res->'batch'->>'id')::uuid;
  SELECT * INTO v_row FROM public.reduction_requests WHERE batch_id = v_batch_id LIMIT 1;
  RETURN v_row;
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Manual Approval (Individual Date, Single Batch, & Bulk Validation)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.review_reduction_request(
  p_request_id UUID,
  p_decision TEXT,
  p_rejection_reason TEXT DEFAULT NULL,
  p_admin_note TEXT DEFAULT NULL
)
RETURNS public.reduction_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_req public.reduction_requests;
  v_batch public.reduction_request_batches;
  v_now TIMESTAMPTZ := now();
  v_clean_rej TEXT := NULLIF(trim(COALESCE(p_rejection_reason, '')), '');
  v_clean_note TEXT := NULLIF(trim(COALESCE(p_admin_note, '')), '');
  v_rate_paise INTEGER;
  v_dest_month DATE;
  v_has_punch BOOLEAN := FALSE;
  v_punch_row public.mess_attendance_logs;
  v_pending_cnt INTEGER;
  v_approved_cnt INTEGER;
  v_rejected_cnt INTEGER;
  v_cancelled_cnt INTEGER;
  v_updated_pot INTEGER;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may review reduction requests.' USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Decision must be approved or rejected.' USING ERRCODE = '22023';
  END IF;

  IF p_decision = 'rejected' AND (v_clean_rej IS NULL OR char_length(v_clean_rej) < 3) THEN
    RAISE EXCEPTION 'Rejection reason is mandatory (minimum 3 characters).' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_req
  FROM public.reduction_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reduction request not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Reduction date % has already been processed (%).', v_req.requested_date, v_req.status USING ERRCODE = '23505';
  END IF;

  v_rate_paise := COALESCE(v_req.daily_rate_snapshot_paise, 10000);
  v_dest_month := public.resolve_credit_billing_month(v_req.requested_date, v_now);

  -- Check closed cycle for the destination billing month
  IF p_decision = 'approved' AND EXISTS (
    SELECT 1 FROM public.billing_cycles WHERE billing_month = v_dest_month AND is_closed = TRUE
  ) THEN
    RAISE EXCEPTION 'Destination billing month % is closed; use authorized adjustments.', to_char(v_dest_month, 'Mon YYYY') USING ERRCODE = '22023';
  END IF;

  -- Check if attendance log already exists on requested_date
  IF p_decision = 'approved' THEN
    SELECT * INTO v_punch_row
    FROM public.mess_attendance_logs l
    WHERE l.student_id = v_req.student_id
      AND l.attendance_date = v_req.requested_date
    ORDER BY l.punch_timestamp DESC
    LIMIT 1;
    v_has_punch := FOUND;
  END IF;

  UPDATE public.reduction_requests
  SET
    status = p_decision,
    settlement_status = CASE
      WHEN p_decision = 'rejected' THEN 'rejected'
      WHEN v_has_punch THEN 'under_attendance_review'
      ELSE 'provisional'
    END,
    reviewed_by = v_admin_id,
    reviewed_at = v_now,
    rejection_reason = CASE WHEN p_decision = 'rejected' THEN v_clean_rej ELSE NULL END,
    admin_note = COALESCE(v_clean_note, admin_note)
  WHERE id = p_request_id
  RETURNING * INTO v_req;

  IF p_decision = 'approved' AND v_has_punch THEN
    INSERT INTO public.reduction_attendance_conflicts (
      student_id, reduction_request_id, attendance_log_id,
      attendance_date, affected_billing_month, credit_destination_month,
      provisional_credit_paise, meal_punch_count, latest_punch_at, status
    )
    VALUES (
      v_req.student_id, v_req.id, v_punch_row.id,
      v_req.requested_date, date_trunc('month', v_req.requested_date)::date,
      v_dest_month, v_rate_paise,
      (SELECT count(*) FROM public.mess_attendance_logs WHERE student_id = v_req.student_id AND attendance_date = v_req.requested_date),
      v_punch_row.punch_timestamp,
      'pending_review'
    )
    ON CONFLICT (reduction_request_id) DO NOTHING;
  END IF;

  INSERT INTO public.reduction_modification_history (
    batch_id, reduction_request_id, student_id, action_type, affected_dates,
    previous_credit_paise, new_credit_paise, actor_id, actor_role, reason, metadata
  )
  VALUES (
    v_req.batch_id,
    v_req.id,
    v_req.student_id,
    CASE WHEN p_decision = 'approved' THEN 'approved' ELSE 'rejected' END,
    ARRAY[v_req.requested_date],
    CASE WHEN p_decision = 'approved' THEN 0 ELSE v_rate_paise END,
    CASE WHEN p_decision = 'approved' THEN v_rate_paise ELSE 0 END,
    v_admin_id,
    'admin',
    COALESCE(v_clean_rej, v_clean_note),
    jsonb_build_object('settlement_status', v_req.settlement_status, 'destination_month', v_dest_month)
  );

  -- Re-sync parent batch status & potential credit if part of a batch
  IF v_req.batch_id IS NOT NULL THEN
    SELECT
      count(*) FILTER (WHERE status = 'pending'),
      count(*) FILTER (WHERE status = 'approved'),
      count(*) FILTER (WHERE status = 'rejected'),
      count(*) FILTER (WHERE status = 'cancelled'),
      COALESCE(SUM(daily_rate_snapshot_paise) FILTER (WHERE status IN ('pending', 'approved')), 0)
    INTO v_pending_cnt, v_approved_cnt, v_rejected_cnt, v_cancelled_cnt, v_updated_pot
    FROM public.reduction_requests
    WHERE batch_id = v_req.batch_id;

    UPDATE public.reduction_request_batches
    SET
      potential_credit_paise = v_updated_pot,
      cancelled_days_count = v_cancelled_cnt,
      reviewed_by = CASE WHEN v_pending_cnt = 0 THEN v_admin_id ELSE reviewed_by END,
      reviewed_at = CASE WHEN v_pending_cnt = 0 THEN v_now ELSE reviewed_at END,
      rejection_reason = CASE WHEN v_pending_cnt = 0 AND v_approved_cnt = 0 AND v_rejected_cnt > 0 THEN v_clean_rej ELSE rejection_reason END,
      last_modified_at = v_now,
      status = CASE
        WHEN v_pending_cnt > 0 THEN 'pending'
        WHEN v_approved_cnt > 0 AND v_cancelled_cnt > 0 THEN 'partially_cancelled'
        WHEN v_approved_cnt > 0 THEN 'approved'
        WHEN v_rejected_cnt > 0 THEN 'rejected'
        ELSE 'cancelled'
      END
    WHERE id = v_req.batch_id
    RETURNING * INTO v_batch;
  END IF;

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
  VALUES (
    v_admin_id,
    'review_reduction_request',
    'reduction_requests',
    v_req.id,
    jsonb_build_object(
      'decision', p_decision,
      'requested_date', v_req.requested_date,
      'settlement_status', v_req.settlement_status,
      'conflict_detected', v_has_punch
    )
  );

  RETURN v_req;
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
  v_now TIMESTAMPTZ := now();
  v_clean_rej TEXT := NULLIF(trim(COALESCE(p_rejection_reason, '')), '');
  v_clean_note TEXT := NULLIF(trim(COALESCE(p_admin_note, '')), '');
  v_child RECORD;
  v_approved_count INTEGER := 0;
  v_provisional_paise INTEGER := 0;
  v_conflicts_found INTEGER := 0;
  v_has_punch BOOLEAN;
  v_punch_row public.mess_attendance_logs;
  v_dest_month DATE;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may review reduction batches.' USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Decision must be approved or rejected.' USING ERRCODE = '22023';
  END IF;

  IF p_decision = 'rejected' AND (v_clean_rej IS NULL OR char_length(v_clean_rej) < 3) THEN
    RAISE EXCEPTION 'Rejection reason is required (minimum 3 characters).' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_batch
  FROM public.reduction_request_batches
  WHERE id = p_batch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reduction request batch not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_batch.status NOT IN ('pending', 'cancellation_requested') THEN
    RAISE EXCEPTION 'Application % has already been processed (status: %).',
      v_batch.request_code, v_batch.status USING ERRCODE = '23505';
  END IF;

  FOR v_child IN
    SELECT * FROM public.reduction_requests
    WHERE batch_id = p_batch_id AND status = 'pending'
    ORDER BY requested_date ASC
    FOR UPDATE
  LOOP
    v_dest_month := public.resolve_credit_billing_month(v_child.requested_date, v_now);

    IF p_decision = 'approved' THEN
      IF EXISTS (
        SELECT 1 FROM public.billing_cycles WHERE billing_month = v_dest_month AND is_closed = TRUE
      ) THEN
        RAISE EXCEPTION 'Destination billing month % is closed; cannot approve batch %.',
          to_char(v_dest_month, 'Mon YYYY'), v_batch.request_code USING ERRCODE = '22023';
      END IF;

      SELECT * INTO v_punch_row
      FROM public.mess_attendance_logs l
      WHERE l.student_id = v_child.student_id AND l.attendance_date = v_child.requested_date
      ORDER BY l.punch_timestamp DESC
      LIMIT 1;
      v_has_punch := FOUND;

      UPDATE public.reduction_requests
      SET
        status = 'approved',
        settlement_status = CASE WHEN v_has_punch THEN 'under_attendance_review' ELSE 'provisional' END,
        reviewed_by = v_admin_id,
        reviewed_at = v_now,
        admin_note = COALESCE(v_clean_note, admin_note)
      WHERE id = v_child.id;

      IF v_has_punch THEN
        v_conflicts_found := v_conflicts_found + 1;
        INSERT INTO public.reduction_attendance_conflicts (
          student_id, reduction_request_id, attendance_log_id,
          attendance_date, affected_billing_month, credit_destination_month,
          provisional_credit_paise, meal_punch_count, latest_punch_at, status
        )
        VALUES (
          v_child.student_id, v_child.id, v_punch_row.id,
          v_child.requested_date, date_trunc('month', v_child.requested_date)::date,
          v_dest_month, COALESCE(v_child.daily_rate_snapshot_paise, 10000),
          (SELECT count(*) FROM public.mess_attendance_logs WHERE student_id = v_child.student_id AND attendance_date = v_child.requested_date),
          v_punch_row.punch_timestamp,
          'pending_review'
        )
        ON CONFLICT (reduction_request_id) DO NOTHING;
      END IF;

      v_approved_count := v_approved_count + 1;
      v_provisional_paise := v_provisional_paise + COALESCE(v_child.daily_rate_snapshot_paise, 10000);
    ELSE
      UPDATE public.reduction_requests
      SET
        status = 'rejected',
        settlement_status = 'rejected',
        reviewed_by = v_admin_id,
        reviewed_at = v_now,
        rejection_reason = v_clean_rej,
        admin_note = COALESCE(v_clean_note, admin_note)
      WHERE id = v_child.id;
    END IF;
  END LOOP;

  UPDATE public.reduction_request_batches
  SET
    status = p_decision,
    reviewed_by = v_admin_id,
    reviewed_at = v_now,
    rejection_reason = CASE WHEN p_decision = 'rejected' THEN v_clean_rej ELSE NULL END,
    admin_note = COALESCE(v_clean_note, admin_note),
    last_modified_at = v_now
  WHERE id = p_batch_id
  RETURNING * INTO v_batch;

  INSERT INTO public.reduction_modification_history (
    batch_id, student_id, action_type, affected_dates,
    previous_credit_paise, new_credit_paise, actor_id, actor_role, reason, metadata
  )
  VALUES (
    p_batch_id,
    v_batch.student_id,
    CASE WHEN p_decision = 'approved' THEN 'approved' ELSE 'rejected' END,
    (SELECT COALESCE(array_agg(requested_date ORDER BY requested_date), '{}'::date[]) FROM public.reduction_requests WHERE batch_id = p_batch_id AND status = p_decision),
    0,
    CASE WHEN p_decision = 'approved' THEN v_provisional_paise ELSE 0 END,
    v_admin_id,
    'admin',
    COALESCE(v_clean_rej, v_clean_note),
    jsonb_build_object('conflicts_found', v_conflicts_found, 'provisional', TRUE)
  );

  INSERT INTO public.student_notifications (student_id, notification_type, title, message)
  VALUES (
    v_batch.student_id,
    CASE WHEN p_decision = 'approved' THEN 'reduction_approved' ELSE 'reduction_rejected' END,
    CASE WHEN p_decision = 'approved'
      THEN 'Reduction Approved — Provisional (' || v_batch.request_code || ')'
      ELSE 'Reduction Application Rejected (' || v_batch.request_code || ')'
    END,
    CASE WHEN p_decision = 'approved'
      THEN v_approved_count || ' absence date(s) approved with ₹' || round(v_provisional_paise / 100.0, 2)::text ||
        ' provisional credit. Final credit applies after month-end settlement & attendance check.' ||
        CASE WHEN v_conflicts_found > 0 THEN ' Note: ' || v_conflicts_found || ' date(s) flagged for attendance review.' ELSE '' END
      ELSE 'Application ' || v_batch.request_code || ' was rejected: ' || v_clean_rej
    END
  );

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
  VALUES (
    v_admin_id,
    'admin_review_reduction_batch',
    'reduction_request_batches',
    p_batch_id,
    jsonb_build_object(
      'decision', p_decision,
      'request_code', v_batch.request_code,
      'provisional_credit_paise', v_provisional_paise,
      'conflicts_found', v_conflicts_found
    )
  );

  RETURN v_batch;
END;
$$;

-- Server-side Bulk Approval/Rejection with independent per-application validation
CREATE OR REPLACE FUNCTION public.admin_bulk_review_reduction_batches(
  p_batch_ids UUID[],
  p_decision TEXT,
  p_rejection_reason TEXT DEFAULT NULL,
  p_admin_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_batch_id UUID;
  v_reviewed public.reduction_request_batches;
  v_succeeded UUID[] := '{}'::uuid[];
  v_failed JSONB := '[]'::jsonb;
  v_total_days INTEGER := 0;
  v_total_paise INTEGER := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may perform bulk reduction reviews.' USING ERRCODE = '42501';
  END IF;

  IF p_batch_ids IS NULL OR array_length(p_batch_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'Select at least one application.' USING ERRCODE = '22023';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid bulk decision.' USING ERRCODE = '22023';
  END IF;

  IF p_decision = 'rejected' AND (p_rejection_reason IS NULL OR char_length(trim(p_rejection_reason)) < 3) THEN
    RAISE EXCEPTION 'Rejection reason is mandatory for bulk rejection.' USING ERRCODE = '22023';
  END IF;

  FOREACH v_batch_id IN ARRAY p_batch_ids LOOP
    BEGIN
      v_reviewed := public.admin_review_reduction_batch(
        v_batch_id,
        p_decision,
        p_rejection_reason,
        p_admin_note
      );
      v_succeeded := array_append(v_succeeded, v_batch_id);
      v_total_days := v_total_days + GREATEST(0, v_reviewed.total_days - v_reviewed.cancelled_days_count);
      v_total_paise := v_total_paise + COALESCE(v_reviewed.potential_credit_paise, 0);
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed || jsonb_build_array(jsonb_build_object(
        'batch_id', v_batch_id,
        'error', SQLERRM
      ));
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'decision', p_decision,
    'succeeded_count', COALESCE(array_length(v_succeeded, 1), 0),
    'failed_count', jsonb_array_length(v_failed),
    'succeeded_ids', to_jsonb(v_succeeded),
    'failed', v_failed,
    'total_days', v_total_days,
    'estimated_credit_paise', v_total_paise
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Flexible Future-Date Cancellation (Student Self-Service + Admin Override)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_cancel_reduction_dates(
  p_request_ids UUID[],
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_today_ist DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_now TIMESTAMPTZ := now();
  v_clean_reason TEXT := COALESCE(NULLIF(trim(COALESCE(p_reason, '')), ''), 'Cancelled by student before absence date');
  v_req public.reduction_requests;
  v_req_id UUID;
  v_affected_batches UUID[] := '{}'::uuid[];
  v_cancelled_dates DATE[] := '{}'::date[];
  v_prev_credit INTEGER := 0;
  v_new_credit INTEGER := 0;
  v_batch_id UUID;
  v_pending_cnt INTEGER;
  v_approved_cnt INTEGER;
  v_rejected_cnt INTEGER;
  v_cancelled_cnt INTEGER;
  v_rem_paise INTEGER;
  v_rem_breakdown JSONB;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Only active students may cancel future reduction dates.' USING ERRCODE = '42501';
  END IF;

  IF p_request_ids IS NULL OR array_length(p_request_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'Select at least one future reduction date to cancel.' USING ERRCODE = '22023';
  END IF;

  FOREACH v_req_id IN ARRAY p_request_ids LOOP
    SELECT * INTO v_req
    FROM public.reduction_requests
    WHERE id = v_req_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reduction date record not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_req.student_id <> v_uid THEN
      RAISE EXCEPTION 'Access denied: cannot cancel another student''s reduction dates.' USING ERRCODE = '42501';
    END IF;

    IF v_req.requested_date <= v_today_ist THEN
      RAISE EXCEPTION 'Past or same-day reduction date (%) cannot be cancelled by students; contact Mess Office.',
        v_req.requested_date USING ERRCODE = '22023';
    END IF;

    IF v_req.status NOT IN ('pending', 'approved') THEN
      RAISE EXCEPTION 'Reduction date % cannot be cancelled (current status: %).',
        v_req.requested_date, v_req.status USING ERRCODE = '22023';
    END IF;

    IF v_req.settlement_status = 'applied' THEN
      RAISE EXCEPTION 'Date % has already been settled into billing; contact Mess Office for an authorized adjustment.',
        v_req.requested_date USING ERRCODE = '22023';
    END IF;

    v_prev_credit := v_prev_credit + COALESCE(v_req.daily_rate_snapshot_paise, 10000);
    v_cancelled_dates := array_append(v_cancelled_dates, v_req.requested_date);
    IF v_req.batch_id IS NOT NULL AND NOT (v_req.batch_id = ANY(v_affected_batches)) THEN
      v_affected_batches := array_append(v_affected_batches, v_req.batch_id);
    END IF;

    UPDATE public.reduction_requests
    SET
      status = 'cancelled',
      settlement_status = 'cancelled',
      cancelled_at = v_now,
      cancelled_by = v_uid,
      cancellation_reason = v_clean_reason
    WHERE id = v_req.id;

    -- Dismiss any open attendance conflict linked to a now-cancelled date
    UPDATE public.reduction_attendance_conflicts
    SET
      status = 'dismissed',
      review_note = 'Auto-dismissed after student cancelled future reduction date',
      reviewed_at = v_now
    WHERE reduction_request_id = v_req.id AND status IN ('pending_review', 'needs_verification');
  END LOOP;

  -- Recompute affected parent batches while preserving original application record
  FOREACH v_batch_id IN ARRAY v_affected_batches LOOP
    SELECT
      count(*) FILTER (WHERE status = 'pending'),
      count(*) FILTER (WHERE status = 'approved'),
      count(*) FILTER (WHERE status = 'rejected'),
      count(*) FILTER (WHERE status = 'cancelled'),
      COALESCE(SUM(daily_rate_snapshot_paise) FILTER (WHERE status IN ('pending', 'approved')), 0)
    INTO v_pending_cnt, v_approved_cnt, v_rejected_cnt, v_cancelled_cnt, v_rem_paise
    FROM public.reduction_requests
    WHERE batch_id = v_batch_id;

    v_new_credit := v_new_credit + v_rem_paise;

    SELECT COALESCE(jsonb_object_agg(dest_m, jsonb_build_object('days', day_cnt, 'gross_paise', gross_p)), '{}'::jsonb)
    INTO v_rem_breakdown
    FROM (
      SELECT
        to_char(public.resolve_credit_billing_month(requested_date, v_now), 'YYYY-MM-DD') AS dest_m,
        count(*) AS day_cnt,
        COALESCE(SUM(daily_rate_snapshot_paise), 0) AS gross_p
      FROM public.reduction_requests
      WHERE batch_id = v_batch_id AND status IN ('pending', 'approved')
      GROUP BY 1
    ) sub;

    UPDATE public.reduction_request_batches
    SET
      potential_credit_paise = v_rem_paise,
      cancelled_days_count = v_cancelled_cnt,
      credit_breakdown = COALESCE(v_rem_breakdown, '{}'::jsonb),
      last_modified_at = v_now,
      status = CASE
        WHEN (v_pending_cnt + v_approved_cnt) = 0 AND v_cancelled_cnt > 0 THEN 'cancelled'
        WHEN v_cancelled_cnt > 0 AND v_approved_cnt > 0 THEN 'partially_cancelled'
        WHEN v_pending_cnt > 0 THEN 'pending'
        WHEN v_approved_cnt > 0 THEN 'approved'
        WHEN v_rejected_cnt > 0 THEN 'rejected'
        ELSE 'cancelled'
      END
    WHERE id = v_batch_id;

    INSERT INTO public.reduction_modification_history (
      batch_id, student_id, action_type, affected_dates,
      previous_credit_paise, new_credit_paise, actor_id, actor_role, reason
    )
    VALUES (
      v_batch_id, v_uid, 'student_cancelled_date', v_cancelled_dates,
      v_rem_paise + v_prev_credit, v_rem_paise, v_uid, 'student', v_clean_reason
    );
  END LOOP;

  INSERT INTO public.student_notifications (student_id, notification_type, title, message)
  VALUES (
    v_uid,
    'reduction_cancelled',
    'Future Reduction Date(s) Cancelled',
    array_length(v_cancelled_dates, 1) || ' future absence date(s) cancelled (' ||
      array_to_string(v_cancelled_dates, ', ') || '). Remaining approved dates stay active.'
  );

  RETURN jsonb_build_object(
    'cancelled_count', COALESCE(array_length(v_cancelled_dates, 1), 0),
    'cancelled_dates', to_jsonb(v_cancelled_dates),
    'cancelled_credit_paise', v_prev_credit
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_cancel_reduction_dates(
  p_request_ids UUID[],
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_now TIMESTAMPTZ := now();
  v_clean_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_req public.reduction_requests;
  v_req_id UUID;
  v_cancelled_dates DATE[] := '{}'::date[];
  v_affected_batches UUID[] := '{}'::uuid[];
  v_batch_id UUID;
  v_dest_month DATE;
  v_acct public.monthly_accounts;
  v_rate INTEGER;
  v_rev_tx_id UUID;
  v_pending_cnt INTEGER;
  v_approved_cnt INTEGER;
  v_rejected_cnt INTEGER;
  v_cancelled_cnt INTEGER;
  v_rem_paise INTEGER;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may cancel reduction dates.' USING ERRCODE = '42501';
  END IF;

  IF v_clean_reason IS NULL OR char_length(v_clean_reason) < 5 THEN
    RAISE EXCEPTION 'A mandatory reason (at least 5 characters) is required for admin cancellation.' USING ERRCODE = '22023';
  END IF;

  IF p_request_ids IS NULL OR array_length(p_request_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'Select at least one reduction date.' USING ERRCODE = '22023';
  END IF;

  FOREACH v_req_id IN ARRAY p_request_ids LOOP
    SELECT * INTO v_req FROM public.reduction_requests WHERE id = v_req_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reduction record not found.' USING ERRCODE = 'P0002';
    END IF;
    IF v_req.status = 'cancelled' THEN
      CONTINUE;
    END IF;

    v_rate := COALESCE(v_req.daily_rate_snapshot_paise, 10000);
    v_dest_month := public.resolve_credit_billing_month(v_req.requested_date, v_now);

    -- If already applied via settlement, issue an auditable reversal adjustment
    IF v_req.settlement_status = 'applied' THEN
      SELECT * INTO v_acct
      FROM public.monthly_accounts
      WHERE student_id = v_req.student_id AND billing_month = v_dest_month
      FOR UPDATE;

      IF FOUND THEN
        UPDATE public.monthly_accounts
        SET gross_reduction_credit_paise = GREATEST(0, gross_reduction_credit_paise - v_rate)
        WHERE id = v_acct.id;

        PERFORM public.internal_reapply_monthly_benefit_caps(v_acct.id);

        INSERT INTO public.wallet_transactions (
          student_id, monthly_account_id, reference_id, transaction_type, amount_paise, description
        )
        VALUES (
          v_req.student_id, v_acct.id, v_req.id, 'account_reversal', -v_rate,
          'Admin cancellation reversal for ' || to_char(v_req.requested_date, 'DD Mon YYYY') || ': ' || v_clean_reason
        )
        RETURNING id INTO v_rev_tx_id;
      END IF;
    END IF;

    UPDATE public.reduction_requests
    SET
      status = 'cancelled',
      settlement_status = 'cancelled',
      cancelled_at = v_now,
      cancelled_by = v_admin_id,
      cancellation_reason = v_clean_reason
    WHERE id = v_req.id;

    UPDATE public.reduction_attendance_conflicts
    SET status = 'dismissed', reviewed_by = v_admin_id, reviewed_at = v_now, review_note = v_clean_reason
    WHERE reduction_request_id = v_req.id AND status IN ('pending_review', 'needs_verification');

    v_cancelled_dates := array_append(v_cancelled_dates, v_req.requested_date);
    IF v_req.batch_id IS NOT NULL AND NOT (v_req.batch_id = ANY(v_affected_batches)) THEN
      v_affected_batches := array_append(v_affected_batches, v_req.batch_id);
    END IF;

    INSERT INTO public.reduction_modification_history (
      batch_id, reduction_request_id, student_id, action_type, affected_dates,
      previous_credit_paise, new_credit_paise, actor_id, actor_role, reason
    )
    VALUES (
      v_req.batch_id, v_req.id, v_req.student_id, 'admin_cancelled_date', ARRAY[v_req.requested_date],
      v_rate, 0, v_admin_id, 'admin', v_clean_reason
    );
  END LOOP;

  FOREACH v_batch_id IN ARRAY v_affected_batches LOOP
    SELECT
      count(*) FILTER (WHERE status = 'pending'),
      count(*) FILTER (WHERE status = 'approved'),
      count(*) FILTER (WHERE status = 'rejected'),
      count(*) FILTER (WHERE status = 'cancelled'),
      COALESCE(SUM(daily_rate_snapshot_paise) FILTER (WHERE status IN ('pending', 'approved')), 0)
    INTO v_pending_cnt, v_approved_cnt, v_rejected_cnt, v_cancelled_cnt, v_rem_paise
    FROM public.reduction_requests
    WHERE batch_id = v_batch_id;

    UPDATE public.reduction_request_batches
    SET
      potential_credit_paise = v_rem_paise,
      cancelled_days_count = v_cancelled_cnt,
      last_modified_at = v_now,
      status = CASE
        WHEN (v_pending_cnt + v_approved_cnt) = 0 AND v_cancelled_cnt > 0 THEN 'cancelled'
        WHEN v_cancelled_cnt > 0 AND v_approved_cnt > 0 THEN 'partially_cancelled'
        WHEN v_pending_cnt > 0 THEN 'pending'
        WHEN v_approved_cnt > 0 THEN 'approved'
        WHEN v_rejected_cnt > 0 THEN 'rejected'
        ELSE 'cancelled'
      END
    WHERE id = v_batch_id;
  END LOOP;

  RETURN jsonb_build_object(
    'cancelled_count', COALESCE(array_length(v_cancelled_dates, 1), 0),
    'cancelled_dates', to_jsonb(v_cancelled_dates)
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Attendance Conflict Detection (Hold for Admin Review — Zero Auto-Penalty)
-- ----------------------------------------------------------------------------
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
  v_clean_sn TEXT := trim(COALESCE(p_device_sn, ''));
  v_clean_pin TEXT := trim(COALESCE(p_device_user_id, ''));
  v_device_id UUID;
  v_student_id UUID;
  v_att_date DATE := (p_punch_timestamp AT TIME ZONE 'Asia/Kolkata')::date;
  v_log public.mess_attendance_logs;
  v_inserted BOOLEAN := FALSE;
  v_red RECORD;
  v_dest_month DATE;
  v_rate INTEGER;
  v_conflict_id UUID;
  v_conflict_flagged BOOLEAN := FALSE;
BEGIN
  SELECT id INTO v_device_id FROM public.attendance_devices WHERE serial_number = v_clean_sn;

  SELECT m.student_id INTO v_student_id
  FROM public.student_device_mappings m
  WHERE upper(m.device_user_id) = upper(v_clean_pin)
    AND (m.device_sn IS NULL OR m.device_sn = v_clean_sn)
  ORDER BY (m.device_sn IS NOT NULL) DESC
  LIMIT 1;

  IF v_student_id IS NULL THEN
    SELECT p.id INTO v_student_id
    FROM public.profiles p
    WHERE p.role = 'student'
      AND upper(COALESCE(p.student_roll_no, '')) = upper(v_clean_pin)
    LIMIT 1;
  END IF;

  INSERT INTO public.mess_attendance_logs (
    device_id, device_sn, device_user_id, student_id, punch_timestamp,
    attendance_date, verification_mode, punch_state, raw_payload, sync_run_id
  )
  VALUES (
    v_device_id, v_clean_sn, v_clean_pin, v_student_id, p_punch_timestamp,
    v_att_date, p_verification_mode, p_punch_state, COALESCE(p_raw_payload, '{}'::jsonb), p_sync_run_id
  )
  ON CONFLICT (device_sn, device_user_id, punch_timestamp) DO NOTHING
  RETURNING * INTO v_log;

  v_inserted := FOUND;

  IF NOT v_inserted THEN
    SELECT * INTO v_log
    FROM public.mess_attendance_logs
    WHERE device_sn = v_clean_sn
      AND device_user_id = v_clean_pin
      AND punch_timestamp = p_punch_timestamp;
  END IF;

  IF v_student_id IS NOT NULL THEN
    FOR v_red IN
      SELECT r.*
      FROM public.reduction_requests r
      WHERE r.student_id = v_student_id
        AND r.requested_date = v_att_date
        AND r.status IN ('approved', 'pending')
        AND COALESCE(r.meal_consumed_disqualified, FALSE) = FALSE
      FOR UPDATE
    LOOP
      v_rate := COALESCE(v_red.daily_rate_snapshot_paise, 10000);
      v_dest_month := public.resolve_credit_billing_month(v_red.requested_date, now());

      INSERT INTO public.reduction_attendance_conflicts (
        student_id, reduction_request_id, attendance_log_id,
        attendance_date, affected_billing_month, credit_destination_month,
        provisional_credit_paise, meal_punch_count, latest_punch_at, status
      )
      VALUES (
        v_student_id, v_red.id, v_log.id,
        v_att_date, date_trunc('month', v_att_date)::date, v_dest_month,
        v_rate, 1, p_punch_timestamp, 'pending_review'
      )
      ON CONFLICT (reduction_request_id) DO UPDATE SET
        meal_punch_count = CASE
          WHEN v_inserted THEN public.reduction_attendance_conflicts.meal_punch_count + 1
          ELSE public.reduction_attendance_conflicts.meal_punch_count
        END,
        latest_punch_at = GREATEST(public.reduction_attendance_conflicts.latest_punch_at, p_punch_timestamp),
        updated_at = now()
      RETURNING id INTO v_conflict_id;

      IF v_red.status = 'approved' AND v_red.settlement_status = 'provisional' THEN
        UPDATE public.reduction_requests
        SET settlement_status = 'under_attendance_review'
        WHERE id = v_red.id;

        INSERT INTO public.reduction_modification_history (
          batch_id, reduction_request_id, student_id, action_type, affected_dates,
          previous_credit_paise, new_credit_paise, actor_role, reason, metadata
        )
        VALUES (
          v_red.batch_id, v_red.id, v_student_id, 'conflict_flagged', ARRAY[v_att_date],
          v_rate, v_rate, 'system',
          'Biometric/attendance record detected on approved reduction date; held for admin verification.',
          jsonb_build_object('conflict_id', v_conflict_id, 'device_sn', v_clean_sn)
        );

        INSERT INTO public.student_notifications (student_id, notification_type, title, message)
        VALUES (
          v_student_id,
          'reduction_conflict_detected',
          'Attendance Conflict Flagged (' || to_char(v_att_date, 'DD Mon YYYY') || ')',
          'Mess attendance was recorded on ' || to_char(v_att_date, 'DD Mon YYYY') ||
            '. Provisional credit (₹' || round(v_rate / 100.0, 2)::text ||
            ') is held pending administrator review with zero extra penalty.'
        );
      END IF;

      v_conflict_flagged := TRUE;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'inserted', v_inserted,
    'student_id', v_student_id,
    'attendance_date', v_att_date,
    'conflict_flagged', v_conflict_flagged,
    'conflict_adjusted', FALSE
  );
END;
$$;

-- Manual Administrator Conflict Resolution (Confirm Disqualify / Dismiss / Request Verification)
CREATE OR REPLACE FUNCTION public.admin_resolve_attendance_conflict(
  p_conflict_id UUID,
  p_action TEXT,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_now TIMESTAMPTZ := now();
  v_clean_note TEXT := NULLIF(trim(COALESCE(p_note, '')), '');
  v_conf public.reduction_attendance_conflicts;
  v_req public.reduction_requests;
  v_adj public.reduction_attendance_adjustments;
  v_acct public.monthly_accounts;
  v_tx public.wallet_transactions;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may review attendance conflicts.' USING ERRCODE = '42501';
  END IF;

  IF p_action NOT IN ('confirm_disqualify', 'dismiss', 'request_verification') THEN
    RAISE EXCEPTION 'Invalid conflict action: %', p_action USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_conf
  FROM public.reduction_attendance_conflicts
  WHERE id = p_conflict_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attendance conflict record not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_req
  FROM public.reduction_requests
  WHERE id = v_conf.reduction_request_id
  FOR UPDATE;

  IF p_action = 'request_verification' THEN
    UPDATE public.reduction_attendance_conflicts
    SET
      status = 'needs_verification',
      reviewed_by = v_admin_id,
      reviewed_at = v_now,
      review_note = COALESCE(v_clean_note, 'Held for additional verification')
    WHERE id = p_conflict_id
    RETURNING * INTO v_conf;

    UPDATE public.reduction_requests
    SET settlement_status = 'under_attendance_review'
    WHERE id = v_req.id AND settlement_status IN ('provisional', 'held_conflict', 'under_attendance_review');

    INSERT INTO public.reduction_modification_history (
      batch_id, reduction_request_id, student_id, action_type, affected_dates,
      previous_credit_paise, new_credit_paise, actor_id, actor_role, reason
    )
    VALUES (
      v_req.batch_id, v_req.id, v_req.student_id, 'conflict_verification_requested',
      ARRAY[v_req.requested_date], v_conf.provisional_credit_paise, v_conf.provisional_credit_paise,
      v_admin_id, 'admin', v_conf.review_note
    );

    RETURN jsonb_build_object('conflict', row_to_json(v_conf), 'disqualified', FALSE);
  END IF;

  IF p_action = 'dismiss' THEN
    UPDATE public.reduction_attendance_conflicts
    SET
      status = 'dismissed',
      reviewed_by = v_admin_id,
      reviewed_at = v_now,
      review_note = COALESCE(v_clean_note, 'Attendance record dismissed after verification')
    WHERE id = p_conflict_id
    RETURNING * INTO v_conf;

    IF v_req.status = 'approved' AND v_req.settlement_status IN ('under_attendance_review', 'held_conflict') THEN
      UPDATE public.reduction_requests
      SET settlement_status = 'provisional'
      WHERE id = v_req.id;
    END IF;

    INSERT INTO public.reduction_modification_history (
      batch_id, reduction_request_id, student_id, action_type, affected_dates,
      previous_credit_paise, new_credit_paise, actor_id, actor_role, reason
    )
    VALUES (
      v_req.batch_id, v_req.id, v_req.student_id, 'conflict_dismissed',
      ARRAY[v_req.requested_date], v_conf.provisional_credit_paise, v_conf.provisional_credit_paise,
      v_admin_id, 'admin', v_conf.review_note
    );

    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_req.student_id,
      'reduction_conflict_resolved',
      'Attendance Conflict Dismissed (' || to_char(v_req.requested_date, 'DD Mon YYYY') || ')',
      'Attendance conflict on ' || to_char(v_req.requested_date, 'DD Mon YYYY') ||
        ' was dismissed. Reduction eligibility restored.'
    );

    RETURN jsonb_build_object('conflict', row_to_json(v_conf), 'disqualified', FALSE);
  END IF;

  -- p_action = 'confirm_disqualify': cancel reduction for that affected date ONLY (zero penalty)
  IF v_conf.status = 'confirmed_disqualified' THEN
    RETURN jsonb_build_object('conflict', row_to_json(v_conf), 'disqualified', TRUE, 'already_resolved', TRUE);
  END IF;

  -- If credit had already been applied after settlement, post an auditable wallet reversal
  IF v_req.settlement_status = 'applied' THEN
    SELECT * INTO v_acct
    FROM public.monthly_accounts
    WHERE student_id = v_req.student_id AND billing_month = v_conf.credit_destination_month
    FOR UPDATE;

    IF FOUND THEN
      UPDATE public.monthly_accounts
      SET gross_reduction_credit_paise = GREATEST(0, gross_reduction_credit_paise - v_conf.provisional_credit_paise)
      WHERE id = v_acct.id;

      PERFORM public.internal_reapply_monthly_benefit_caps(v_acct.id);

      INSERT INTO public.wallet_transactions (
        student_id, monthly_account_id, reference_id, transaction_type, amount_paise, description
      )
      VALUES (
        v_req.student_id, v_acct.id, v_req.id, 'attendance_reversal', -v_conf.provisional_credit_paise,
        'Confirmed attendance conflict cancellation for ' || to_char(v_req.requested_date, 'DD Mon YYYY')
      )
      ON CONFLICT DO NOTHING
      RETURNING * INTO v_tx;
    END IF;
  END IF;

  INSERT INTO public.reduction_attendance_adjustments (
    reduction_request_id, student_id, attendance_log_id, attendance_date,
    adjustment_type, amount_paise, wallet_transaction_id, note
  )
  VALUES (
    v_req.id, v_req.student_id, v_conf.attendance_log_id, v_req.requested_date,
    'wallet_credit_reversal', GREATEST(1, v_conf.provisional_credit_paise),
    v_tx.id, COALESCE(v_clean_note, 'Confirmed meal consumption during approved reduction date')
  )
  ON CONFLICT (reduction_request_id) DO NOTHING
  RETURNING * INTO v_adj;

  UPDATE public.reduction_requests
  SET
    meal_consumed_disqualified = TRUE,
    disqualified_at = v_now,
    disqualification_note = COALESCE(v_clean_note, 'Confirmed attendance conflict — zero extra penalty'),
    settlement_status = 'disqualified'
  WHERE id = v_req.id;

  UPDATE public.reduction_attendance_conflicts
  SET
    status = 'confirmed_disqualified',
    reviewed_by = v_admin_id,
    reviewed_at = v_now,
    review_note = COALESCE(v_clean_note, 'Confirmed attendance conflict'),
    resolution_adjustment_id = COALESCE(v_adj.id, resolution_adjustment_id)
  WHERE id = p_conflict_id
  RETURNING * INTO v_conf;

  INSERT INTO public.reduction_modification_history (
    batch_id, reduction_request_id, student_id, action_type, affected_dates,
    previous_credit_paise, new_credit_paise, actor_id, actor_role, reason
  )
  VALUES (
    v_req.batch_id, v_req.id, v_req.student_id, 'conflict_confirmed',
    ARRAY[v_req.requested_date], v_conf.provisional_credit_paise, 0,
    v_admin_id, 'admin', v_conf.review_note
  );

  INSERT INTO public.student_notifications (student_id, notification_type, title, message)
  VALUES (
    v_req.student_id,
    'reduction_conflict_resolved',
    'Reduction Cancelled for Attendance Date (' || to_char(v_req.requested_date, 'DD Mon YYYY') || ')',
    'Verified attendance on ' || to_char(v_req.requested_date, 'DD Mon YYYY') ||
      ' cancelled ₹' || round(v_conf.provisional_credit_paise / 100.0, 2)::text ||
      ' provisional credit for that day only (no penalty applied).'
  );

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
  VALUES (
    v_admin_id,
    'admin_resolve_attendance_conflict',
    'reduction_attendance_conflicts',
    p_conflict_id,
    jsonb_build_object('action', p_action, 'date', v_req.requested_date)
  );

  RETURN jsonb_build_object('conflict', row_to_json(v_conf), 'disqualified', TRUE);
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Month-End Settlement & Automated 1st-of-Month Billing Pipeline
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_settle_month_reductions(
  p_settlement_month DATE DEFAULT NULL,
  p_trigger_source TEXT DEFAULT 'admin_manual',
  p_settle_resolved_holds BOOLEAN DEFAULT FALSE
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
  v_target_month DATE := COALESCE(
    date_trunc('month', p_settlement_month)::date,
    (date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date) - INTERVAL '1 month')::date
  );
  v_dest_month DATE := (v_target_month + INTERVAL '1 month')::date;
  v_month_end DATE := (v_target_month + INTERVAL '1 month - 1 day')::date;
  v_run public.reduction_settlement_runs;
  v_held_cnt INTEGER := 0;
  v_student_rec RECORD;
  v_acct public.monthly_accounts;
  v_prev_credit INTEGER;
  v_applied_delta INTEGER;
  v_forfeited_delta INTEGER;
  v_elig_students INTEGER := 0;
  v_fin_dates INTEGER := 0;
  v_gross_sum BIGINT := 0;
  v_capped_sum BIGINT := 0;
  v_forfeited_sum BIGINT := 0;
  v_req_ids UUID[];
  v_tx_id UUID;
BEGIN
  IF NOT v_is_privileged THEN
    IF v_caller_id IS NULL OR NOT public.is_active_admin() THEN
      RAISE EXCEPTION 'Only active admins or scheduled system roles may execute month-end settlement.' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Serialize concurrent settlement calls for the same target month
  PERFORM pg_advisory_xact_lock(hashtext('settle:' || v_target_month::text));

  SELECT * INTO v_run
  FROM public.reduction_settlement_runs
  WHERE settlement_month = v_target_month
    AND status IN ('completed', 'completed_with_holds')
  LIMIT 1;

  IF FOUND AND NOT COALESCE(p_settle_resolved_holds, FALSE) THEN
    RETURN jsonb_build_object(
      'already_settled', TRUE,
      'settlement_month', v_target_month,
      'credit_destination_month', v_dest_month,
      'run', row_to_json(v_run)
    );
  END IF;

  IF v_run.id IS NULL THEN
    INSERT INTO public.reduction_settlement_runs (
      settlement_month, credit_destination_month, trigger_source, status, triggered_by
    )
    VALUES (
      v_target_month, v_dest_month, COALESCE(p_trigger_source, 'admin_manual'), 'running', v_caller_id
    )
    RETURNING * INTO v_run;
  END IF;

  -- 1. Hold unresolved attendance conflicts so they are NOT finalized prematurely
  UPDATE public.reduction_requests r
  SET settlement_status = 'held_conflict'
  FROM public.reduction_attendance_conflicts c
  WHERE c.reduction_request_id = r.id
    AND r.requested_date BETWEEN v_target_month AND v_month_end
    AND r.status = 'approved'
    AND r.settlement_status IN ('provisional', 'under_attendance_review')
    AND c.status IN ('pending_review', 'needs_verification');

  GET DIAGNOSTICS v_held_cnt = ROW_COUNT;

  -- 2. Aggregate eligible approved & conflict-free provisional/held-now-dismissed dates
  FOR v_student_rec IN
    SELECT
      r.student_id,
      array_agg(r.id ORDER BY r.requested_date) AS req_ids,
      array_agg(r.requested_date ORDER BY r.requested_date) AS dates_arr,
      count(*)::integer AS date_cnt,
      COALESCE(SUM(r.daily_rate_snapshot_paise), 0)::integer AS gross_paise
    FROM public.reduction_requests r
    WHERE r.requested_date BETWEEN v_target_month AND v_month_end
      AND r.status = 'approved'
      AND COALESCE(r.meal_consumed_disqualified, FALSE) = FALSE
      AND (
        r.settlement_status = 'provisional'
        OR (COALESCE(p_settle_resolved_holds, FALSE) AND r.settlement_status = 'held_conflict'
            AND NOT EXISTS (
              SELECT 1 FROM public.reduction_attendance_conflicts c
              WHERE c.reduction_request_id = r.id
                AND c.status IN ('pending_review', 'needs_verification', 'confirmed_disqualified')
            ))
      )
    GROUP BY r.student_id
    ORDER BY r.student_id
  LOOP
    v_acct := public.ensure_student_monthly_account(v_student_rec.student_id, v_dest_month);
    v_prev_credit := v_acct.reduction_credit_paise;

    UPDATE public.monthly_accounts
    SET gross_reduction_credit_paise = gross_reduction_credit_paise + v_student_rec.gross_paise
    WHERE id = v_acct.id;

    v_acct := public.internal_reapply_monthly_benefit_caps(v_acct.id);

    v_applied_delta := GREATEST(0, v_acct.reduction_credit_paise - v_prev_credit);
    v_forfeited_delta := GREATEST(0, v_student_rec.gross_paise - v_applied_delta);

    IF v_applied_delta > 0 THEN
      INSERT INTO public.wallet_transactions (
        student_id, monthly_account_id, transaction_type, amount_paise, description
      )
      VALUES (
        v_student_rec.student_id,
        v_acct.id,
        'reduction_credit',
        v_applied_delta,
        'Finalized ' || to_char(v_target_month, 'Mon YYYY') || ' mess reduction credit (' ||
          v_student_rec.date_cnt || ' eligible day(s), applied to ' || to_char(v_dest_month, 'Mon YYYY') || ')'
      )
      RETURNING id INTO v_tx_id;
    END IF;

    IF v_forfeited_delta > 0 THEN
      INSERT INTO public.reduction_modification_history (
        student_id, action_type, affected_dates,
        previous_credit_paise, new_credit_paise, actor_id, actor_role, reason, metadata
      )
      VALUES (
        v_student_rec.student_id,
        'credit_forfeited_cap',
        v_student_rec.dates_arr,
        v_student_rec.gross_paise,
        v_applied_delta,
        v_caller_id,
        CASE WHEN v_is_privileged AND v_caller_id IS NULL THEN 'system_cron' ELSE 'admin' END,
        '₹' || round(v_forfeited_delta / 100.0, 2)::text || ' excess reduction credit exceeded ₹' ||
          round(v_acct.base_food_wallet_paise / 100.0, 2)::text || ' wallet cap and was not carried forward',
        jsonb_build_object('settlement_run_id', v_run.id, 'forfeited_paise', v_forfeited_delta)
      );
    END IF;

    v_req_ids := v_student_rec.req_ids;

    UPDATE public.reduction_requests
    SET
      settlement_status = 'applied',
      settlement_run_id = v_run.id,
      settled_at = now()
    WHERE id = ANY(v_req_ids);

    INSERT INTO public.reduction_modification_history (
      student_id, action_type, affected_dates,
      previous_credit_paise, new_credit_paise, actor_id, actor_role, reason, metadata
    )
    VALUES (
      v_student_rec.student_id,
      'settled_finalized',
      v_student_rec.dates_arr,
      v_student_rec.gross_paise,
      v_applied_delta,
      v_caller_id,
      CASE WHEN v_is_privileged AND v_caller_id IS NULL THEN 'system_cron' ELSE 'admin' END,
      'Month-end settlement finalized into ' || to_char(v_dest_month, 'Mon YYYY'),
      jsonb_build_object(
        'settlement_run_id', v_run.id,
        'gross_paise', v_student_rec.gross_paise,
        'applied_paise', v_applied_delta,
        'forfeited_paise', v_forfeited_delta
      )
    );

    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_student_rec.student_id,
      'reduction_credit_applied',
      'Reduction Credits Finalized for ' || to_char(v_dest_month, 'Mon YYYY'),
      v_student_rec.date_cnt || ' eligible absence day(s) settled: ₹' ||
        round(v_applied_delta / 100.0, 2)::text || ' applied to your ' ||
        to_char(v_dest_month, 'Mon YYYY') || ' food wallet.' ||
        CASE WHEN v_forfeited_delta > 0 THEN ' ₹' || round(v_forfeited_delta / 100.0, 2)::text || ' exceeded the monthly wallet cap and did not carry forward.' ELSE '' END
    );

    v_elig_students := v_elig_students + 1;
    v_fin_dates := v_fin_dates + v_student_rec.date_cnt;
    v_gross_sum := v_gross_sum + v_student_rec.gross_paise;
    v_capped_sum := v_capped_sum + v_applied_delta;
    v_forfeited_sum := v_forfeited_sum + v_forfeited_delta;
  END LOOP;

  -- Check remaining unresolved holds in target month
  SELECT count(*) INTO v_held_cnt
  FROM public.reduction_requests
  WHERE requested_date BETWEEN v_target_month AND v_month_end
    AND status = 'approved'
    AND settlement_status = 'held_conflict';

  UPDATE public.reduction_settlement_runs
  SET
    status = CASE WHEN v_held_cnt > 0 THEN 'completed_with_holds' ELSE 'completed' END,
    eligible_students_count = eligible_students_count + v_elig_students,
    finalized_dates_count = finalized_dates_count + v_fin_dates,
    held_conflict_dates_count = v_held_cnt,
    gross_credits_paise = gross_credits_paise + v_gross_sum,
    capped_applied_credits_paise = capped_applied_credits_paise + v_capped_sum,
    forfeited_excess_paise = forfeited_excess_paise + v_forfeited_sum,
    completed_at = now()
  WHERE id = v_run.id
  RETURNING * INTO v_run;

  RETURN jsonb_build_object(
    'already_settled', FALSE,
    'settlement_month', v_target_month,
    'credit_destination_month', v_dest_month,
    'eligible_students_count', v_elig_students,
    'finalized_dates_count', v_fin_dates,
    'held_conflict_dates_count', v_held_cnt,
    'gross_credits_paise', v_gross_sum,
    'capped_applied_credits_paise', v_capped_sum,
    'forfeited_excess_paise', v_forfeited_sum,
    'run', row_to_json(v_run)
  );
END;
$$;

-- Monthly Billing Generation (with Closed-Month Guard, Rep Benefits, Cap Reconciliation, & Notifications)
DROP FUNCTION IF EXISTS public.admin_generate_monthly_billing(DATE, DATE);

CREATE OR REPLACE FUNCTION public.admin_generate_monthly_billing(
  p_billing_month DATE,
  p_due_date DATE DEFAULT NULL,
  p_trigger_source TEXT DEFAULT 'admin_manual'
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
  v_month DATE := date_trunc('month', p_billing_month)::date;
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_cycle public.billing_cycles;
  v_student RECORD;
  v_rep RECORD;
  v_created_count INTEGER := 0;
  v_reconciled_count INTEGER := 0;
  v_rep_credits_issued INTEGER := 0;
  v_acct public.monthly_accounts;
  v_existed BOOLEAN;
BEGIN
  IF NOT v_is_privileged THEN
    IF v_caller_id IS NULL OR NOT public.is_active_admin() THEN
      RAISE EXCEPTION 'Only active admins or scheduled system roles may generate monthly billing.' USING ERRCODE = '42501';
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('billing:' || v_month::text));

  SELECT * INTO v_cycle FROM public.billing_cycles WHERE billing_month = v_month FOR UPDATE;
  IF FOUND AND COALESCE(v_cycle.is_closed, FALSE) THEN
    RAISE EXCEPTION 'Billing month % is closed and locked. Reopen only via authorized workflow.', to_char(v_month, 'Mon YYYY') USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.billing_cycles (billing_month, due_date, generated_by)
  VALUES (v_month, p_due_date, v_caller_id)
  ON CONFLICT (billing_month) DO UPDATE
  SET due_date = COALESCE(EXCLUDED.due_date, public.billing_cycles.due_date),
      updated_at = now();

  FOR v_student IN
    SELECT id FROM public.profiles
    WHERE role = 'student' AND account_status = 'active'
    ORDER BY created_at ASC
  LOOP
    SELECT EXISTS (
      SELECT 1 FROM public.monthly_accounts WHERE student_id = v_student.id AND billing_month = v_month
    ) INTO v_existed;

    v_acct := public.ensure_student_monthly_account(v_student.id, v_month);
    PERFORM public.internal_reapply_monthly_benefit_caps(v_acct.id);

    IF p_due_date IS NOT NULL THEN
      UPDATE public.monthly_accounts SET due_date = p_due_date WHERE id = v_acct.id;
    END IF;

    IF v_existed THEN
      v_reconciled_count := v_reconciled_count + 1;
    ELSE
      v_created_count := v_created_count + 1;
      INSERT INTO public.student_notifications (student_id, notification_type, title, message)
      SELECT
        v_student.id,
        'monthly_bill_generated',
        'Monthly Mess Statement Available (' || to_char(v_month, 'Mon YYYY') || ')',
        'Your ' || to_char(v_month, 'Mon YYYY') || ' monthly account has been generated. View breakdown in Food Wallet & Payments.'
      WHERE NOT EXISTS (
        SELECT 1 FROM public.student_notifications sn
        WHERE sn.student_id = v_student.id
          AND sn.notification_type = 'monthly_bill_generated'
          AND sn.title = 'Monthly Mess Statement Available (' || to_char(v_month, 'Mon YYYY') || ')'
      );
    END IF;
  END LOOP;

  -- Auto-issue recurring monthly Mess Representative benefit for eligible active reps
  IF v_month >= v_current_ist_month THEN
    FOR v_rep IN
      SELECT r.*
      FROM public.mess_representatives r
      JOIN public.profiles p ON p.id = r.student_id
      WHERE r.status = 'active'
        AND r.benefit_frequency = 'monthly'
        AND p.account_status = 'active'
        AND p.role = 'student'
        AND NOT EXISTS (
          SELECT 1 FROM public.representative_benefit_transactions rbt
          WHERE rbt.student_id = r.student_id AND rbt.billing_month = v_month
        )
    LOOP
      PERFORM public.internal_issue_rep_benefit(v_rep.id, v_month, to_char(v_month, 'YYYY-MM'), v_caller_id);
      v_rep_credits_issued := v_rep_credits_issued + 1;
    END LOOP;
  END IF;

  IF v_caller_id IS NOT NULL THEN
    INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, metadata)
    VALUES (
      v_caller_id,
      'generate_monthly_billing',
      'monthly_accounts',
      jsonb_build_object(
        'billing_month', v_month,
        'accounts_created', v_created_count,
        'accounts_reconciled', v_reconciled_count,
        'rep_benefits_issued', v_rep_credits_issued,
        'trigger_source', p_trigger_source
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'billing_month', v_month,
    'accounts_created', v_created_count,
    'accounts_reconciled', v_reconciled_count,
    'rep_benefits_issued', v_rep_credits_issued,
    'trigger_source', COALESCE(p_trigger_source, 'admin_manual')
  );
END;
$$;

-- Monthly Scheduled Pipeline (1st of Month at 00:05 AM IST via pg_cron or Admin Retry)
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

  SELECT EXISTS (
    SELECT 1
    FROM public.scheduled_job_runs
    WHERE job_name = 'monthly_pipeline'
      AND target_month = v_current_month
      AND status IN ('succeeded', 'succeeded_with_warnings')
  ) INTO v_already_ok;

  IF COALESCE(p_enforce_first_day, TRUE) AND NOT v_is_first_day THEN
    -- Only retry current month if it failed or never finished (never backfill older historical months)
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
        'ist_date', v_ist_date,
        'settlement', v_settle_res,
        'billing', v_bill_res
      ),
      completed_at = now()
    WHERE id = v_job_id;

    RETURN jsonb_build_object(
      'job_id', v_job_id,
      'trigger_source', v_effective_trigger,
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

    -- Deduplicate failure alerts within 12 hours for the same month & error message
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

-- ----------------------------------------------------------------------------
-- 11. Authorized Account Adjustments & Monthly Financial Closing (Sections 18, 22)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_adjust_monthly_account(
  p_monthly_account_id UUID,
  p_component TEXT,
  p_adjustment_type TEXT,
  p_amount_paise INTEGER,
  p_reason TEXT,
  p_evidence_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_acct public.monthly_accounts;
  v_cycle_closed BOOLEAN := FALSE;
  v_clean_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_clean_evidence TEXT := NULLIF(trim(COALESCE(p_evidence_note, '')), '');
  v_orig INTEGER;
  v_new INTEGER;
  v_tx public.wallet_transactions;
  v_adj public.monthly_account_adjustments;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may apply monthly account adjustments.' USING ERRCODE = '42501';
  END IF;

  IF p_component NOT IN ('fixed_charge', 'food_wallet') THEN
    RAISE EXCEPTION 'Component must be fixed_charge or food_wallet.' USING ERRCODE = '22023';
  END IF;

  IF p_adjustment_type NOT IN ('credit', 'debit', 'reversal', 'post_close_correction', 'conflict_resolution') THEN
    RAISE EXCEPTION 'Invalid adjustment type.' USING ERRCODE = '22023';
  END IF;

  IF p_amount_paise IS NULL OR p_amount_paise = 0 THEN
    RAISE EXCEPTION 'Adjustment amount must be non-zero integer paise.' USING ERRCODE = '22023';
  END IF;

  IF v_clean_reason IS NULL OR char_length(v_clean_reason) < 5 THEN
    RAISE EXCEPTION 'Mandatory adjustment reason (minimum 5 characters) is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_acct FROM public.monthly_accounts WHERE id = p_monthly_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Monthly account not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(is_closed, FALSE) INTO v_cycle_closed
  FROM public.billing_cycles WHERE billing_month = v_acct.billing_month;

  IF v_cycle_closed AND p_adjustment_type NOT IN ('post_close_correction', 'reversal', 'conflict_resolution') THEN
    RAISE EXCEPTION 'Billing month % is closed; select Post-Close Correction, Reversal, or Conflict Resolution.',
      to_char(v_acct.billing_month, 'Mon YYYY') USING ERRCODE = '22023';
  END IF;

  IF p_component = 'fixed_charge' THEN
    v_orig := v_acct.fixed_charge_paise + v_acct.admin_fixed_adjustment_paise;
    v_new := v_orig + p_amount_paise;
    IF v_new < 0 THEN
      RAISE EXCEPTION 'Adjustment cannot reduce net fixed charge below ₹0.' USING ERRCODE = '22023';
    END IF;
    UPDATE public.monthly_accounts
    SET admin_fixed_adjustment_paise = admin_fixed_adjustment_paise + p_amount_paise
    WHERE id = v_acct.id;
  ELSE
    v_orig := v_acct.net_food_wallet_charge_paise;
    v_new := v_orig + p_amount_paise;
    IF v_new < 0 THEN
      RAISE EXCEPTION 'Adjustment cannot make net food wallet charge negative.' USING ERRCODE = '22023';
    END IF;
    UPDATE public.monthly_accounts
    SET admin_wallet_adjustment_paise = admin_wallet_adjustment_paise + p_amount_paise
    WHERE id = v_acct.id;
  END IF;

  v_acct := public.internal_reapply_monthly_benefit_caps(v_acct.id);

  INSERT INTO public.wallet_transactions (
    student_id, monthly_account_id, transaction_type, amount_paise, description
  )
  VALUES (
    v_acct.student_id,
    v_acct.id,
    CASE WHEN p_component = 'fixed_charge' THEN 'account_adjustment_fixed' ELSE 'account_adjustment_wallet' END,
    p_amount_paise,
    upper(p_adjustment_type) || ' (' || p_component || '): ' || v_clean_reason
  )
  RETURNING * INTO v_tx;

  INSERT INTO public.monthly_account_adjustments (
    monthly_account_id, student_id, billing_month, component, adjustment_type,
    amount_paise, original_component_charge_paise, new_component_charge_paise,
    reason, evidence_note, wallet_transaction_id, created_by
  )
  VALUES (
    v_acct.id, v_acct.student_id, v_acct.billing_month, p_component, p_adjustment_type,
    p_amount_paise, v_orig, v_new, v_clean_reason, v_clean_evidence, v_tx.id, v_admin_id
  )
  RETURNING * INTO v_adj;

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
  VALUES (
    v_admin_id,
    'admin_adjust_monthly_account',
    'monthly_account_adjustments',
    v_adj.id,
    jsonb_build_object('component', p_component, 'amount_paise', p_amount_paise, 'reason', v_clean_reason)
  );

  RETURN jsonb_build_object('adjustment', row_to_json(v_adj), 'account', row_to_json(v_acct));
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_close_billing_month(
  p_billing_month DATE,
  p_closing_note TEXT DEFAULT NULL
)
RETURNS public.billing_cycles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_month DATE := date_trunc('month', p_billing_month)::date;
  v_snapshot JSONB;
  v_cycle public.billing_cycles;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may close a billing month.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_cycle FROM public.billing_cycles WHERE billing_month = v_month FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.billing_cycles (billing_month, generated_by) VALUES (v_month, v_admin_id)
    RETURNING * INTO v_cycle;
  END IF;

  IF COALESCE(v_cycle.is_closed, FALSE) THEN
    RAISE EXCEPTION 'Billing month % is already closed.', to_char(v_month, 'Mon YYYY') USING ERRCODE = '22023';
  END IF;

  SELECT jsonb_build_object(
    'accounts_count', count(*),
    'fixed_billed_paise', COALESCE(SUM(fixed_charge_paise), 0),
    'wallet_billed_paise', COALESCE(SUM(base_food_wallet_paise), 0),
    'rep_benefits_paise', COALESCE(SUM(representative_benefit_paise), 0),
    'reduction_credits_paise', COALESCE(SUM(reduction_credit_paise), 0),
    'forfeited_excess_paise', COALESCE(SUM(excess_benefit_forfeited_paise), 0),
    'fixed_adjustments_paise', COALESCE(SUM(admin_fixed_adjustment_paise), 0),
    'wallet_adjustments_paise', COALESCE(SUM(admin_wallet_adjustment_paise), 0),
    'verified_paid_paise', COALESCE(SUM(fixed_paid_paise + wallet_paid_paise), 0),
    'outstanding_paise', COALESCE(SUM(amount_payable_paise), 0),
    'pending_verification_payments', (
      SELECT count(*) FROM public.payments p
      JOIN public.monthly_accounts ma ON ma.id = p.monthly_account_id
      WHERE ma.billing_month = v_month AND p.payment_status = 'pending_verification'
    ),
    'unresolved_attendance_conflicts', (
      SELECT count(*) FROM public.reduction_attendance_conflicts c
      WHERE c.affected_billing_month = v_month AND c.status IN ('pending_review', 'needs_verification')
    )
  )
  INTO v_snapshot
  FROM public.monthly_accounts
  WHERE billing_month = v_month;

  UPDATE public.billing_cycles
  SET
    is_closed = TRUE,
    closed_at = now(),
    closed_by = v_admin_id,
    closing_note = NULLIF(trim(COALESCE(p_closing_note, '')), ''),
    closing_snapshot = v_snapshot,
    updated_at = now()
  WHERE billing_month = v_month
  RETURNING * INTO v_cycle;

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, metadata)
  VALUES (
    v_admin_id,
    'admin_close_billing_month',
    'billing_cycles',
    jsonb_build_object('billing_month', v_month, 'snapshot', v_snapshot)
  );

  RETURN v_cycle;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reopen_billing_month(
  p_billing_month DATE,
  p_reason TEXT
)
RETURNS public.billing_cycles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_month DATE := date_trunc('month', p_billing_month)::date;
  v_clean TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_cycle public.billing_cycles;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may reopen a closed billing month.' USING ERRCODE = '42501';
  END IF;

  IF v_clean IS NULL OR char_length(v_clean) < 5 THEN
    RAISE EXCEPTION 'A mandatory reason (min 5 characters) is required to reopen a closed billing month.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.billing_cycles
  SET
    is_closed = FALSE,
    reopened_at = now(),
    reopened_by = v_admin_id,
    closing_note = v_clean,
    updated_at = now()
  WHERE billing_month = v_month AND is_closed = TRUE
  RETURNING * INTO v_cycle;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Billing month % is not closed.', to_char(v_month, 'Mon YYYY') USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, metadata)
  VALUES (v_admin_id, 'admin_reopen_billing_month', 'billing_cycles', jsonb_build_object('billing_month', v_month, 'reason', v_clean));

  RETURN v_cycle;
END;
$$;

-- ----------------------------------------------------------------------------
-- 12. Fee Impact Preview & Synchronized Current/Future Month Fee Changes (Sec 4)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_preview_mess_fee_impact(
  p_fixed_charge_paise INTEGER,
  p_monthly_meal_allocation_paise INTEGER,
  p_daily_meal_price_paise INTEGER,
  p_apply_mode TEXT,
  p_effective_from_month DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_mode TEXT := COALESCE(p_apply_mode, 'future_month');
  v_eff_month DATE := CASE WHEN v_mode = 'current_month' THEN v_current_ist_month ELSE date_trunc('month', COALESCE(p_effective_from_month, v_current_ist_month + INTERVAL '1 month'))::date END;
  v_prev public.mess_fee_configurations;
  v_paid_cnt INTEGER := 0;
  v_partial_cnt INTEGER := 0;
  v_unpaid_cnt INTEGER := 0;
  v_pending_cnt INTEGER := 0;
  v_rep_cnt INTEGER := 0;
  v_red_cnt INTEGER := 0;
  v_overpay_cnt INTEGER := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_prev FROM public.resolve_fee_configuration_for_month(v_eff_month);

  SELECT
    count(*) FILTER (WHERE payment_status = 'paid'),
    count(*) FILTER (WHERE payment_status = 'partially_paid'),
    count(*) FILTER (WHERE payment_status IN ('pending', 'failed')),
    count(*) FILTER (WHERE payment_status = 'pending_verification'),
    count(*) FILTER (WHERE representative_benefit_paise > 0 OR EXISTS (
      SELECT 1 FROM public.mess_representatives mr WHERE mr.student_id = ma.student_id AND mr.status = 'active'
    )),
    count(*) FILTER (WHERE reduction_credit_paise > 0 OR EXISTS (
      SELECT 1 FROM public.reduction_requests rr
      WHERE rr.student_id = ma.student_id AND rr.status IN ('approved', 'pending')
        AND date_trunc('month', rr.requested_date)::date = v_eff_month
    )),
    count(*) FILTER (WHERE fixed_paid_paise > p_fixed_charge_paise OR wallet_paid_paise > p_monthly_meal_allocation_paise)
  INTO v_paid_cnt, v_partial_cnt, v_unpaid_cnt, v_pending_cnt, v_rep_cnt, v_red_cnt, v_overpay_cnt
  FROM public.monthly_accounts ma
  WHERE billing_month = v_eff_month;

  RETURN jsonb_build_object(
    'effective_month', v_eff_month,
    'apply_mode', v_mode,
    'existing', jsonb_build_object(
      'fixed_charge_paise', COALESCE(v_prev.fixed_charge_paise, 170000),
      'monthly_meal_allocation_paise', COALESCE(v_prev.monthly_meal_allocation_paise, 300000),
      'daily_meal_price_paise', COALESCE(v_prev.daily_meal_price_paise, 10000),
      'total_monthly_fee_paise', COALESCE(v_prev.total_monthly_fee_paise, 470000),
      'rep_benefit_paise', 10 * COALESCE(v_prev.daily_meal_price_paise, 10000)
    ),
    'proposed', jsonb_build_object(
      'fixed_charge_paise', p_fixed_charge_paise,
      'monthly_meal_allocation_paise', p_monthly_meal_allocation_paise,
      'daily_meal_price_paise', p_daily_meal_price_paise,
      'total_monthly_fee_paise', p_fixed_charge_paise + p_monthly_meal_allocation_paise,
      'rep_benefit_paise', 10 * p_daily_meal_price_paise
    ),
    'impacted_accounts', jsonb_build_object(
      'fully_paid_students', v_paid_cnt,
      'partially_paid_students', v_partial_cnt,
      'unpaid_students', v_unpaid_cnt,
      'pending_verification_students', v_pending_cnt,
      'active_representatives', v_rep_cnt,
      'students_with_reductions', v_red_cnt,
      'potential_overpayment_cases', v_overpay_cnt
    )
  );
END;
$$;

-- Guard closed billing months inside admin_apply_mess_fee_configuration and keep future pre-created accounts synced
CREATE OR REPLACE FUNCTION public.admin_apply_mess_fee_configuration(
  p_fixed_charge_paise INTEGER,
  p_monthly_meal_allocation_paise INTEGER,
  p_daily_meal_price_paise INTEGER,
  p_apply_mode TEXT,
  p_effective_from_month DATE DEFAULT NULL,
  p_change_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_mode TEXT := COALESCE(p_apply_mode, 'future_month');
  v_eff_month DATE;
  v_prev public.mess_fee_configurations;
  v_created public.mess_fee_configurations;
  v_clean_reason TEXT := NULLIF(trim(COALESCE(p_change_reason, '')), '');
  v_fixed_diff INTEGER := 0;
  v_meal_diff INTEGER := 0;
  v_daily_diff INTEGER := 0;
  v_total_diff INTEGER := 0;
  v_acct RECORD;
  v_stu RECORD;
  v_old_fixed INTEGER;
  v_old_wallet INTEGER;
  v_fixed_delta INTEGER;
  v_wallet_delta INTEGER;
  v_accounts_updated INTEGER := 0;
  v_already_paid_count INTEGER := 0;
  v_pending_verif_count INTEGER := 0;
  v_unpaid_count INTEGER := 0;
  v_msg TEXT;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.' USING ERRCODE = '42501';
  END IF;

  IF p_fixed_charge_paise < 0 OR p_monthly_meal_allocation_paise < 0 OR p_daily_meal_price_paise <= 0 THEN
    RAISE EXCEPTION 'Invalid fee amounts: fixed/meal allocations must be >= 0 and daily meal price > 0.' USING ERRCODE = '22023';
  END IF;

  IF v_mode NOT IN ('current_month', 'future_month') THEN
    RAISE EXCEPTION 'Apply mode must be current_month or future_month.' USING ERRCODE = '22023';
  END IF;

  IF v_mode = 'current_month' THEN
    v_eff_month := v_current_ist_month;
  ELSE
    IF p_effective_from_month IS NULL THEN
      RAISE EXCEPTION 'Select a future effective billing month.' USING ERRCODE = '22023';
    END IF;
    v_eff_month := date_trunc('month', p_effective_from_month)::date;
    IF v_eff_month <= v_current_ist_month THEN
      RAISE EXCEPTION 'Future fee changes must start strictly after the current month (%).', v_current_ist_month USING ERRCODE = '22023';
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM public.billing_cycles WHERE billing_month = v_eff_month AND is_closed = TRUE) THEN
    RAISE EXCEPTION 'Billing month % is closed and locked.', to_char(v_eff_month, 'Mon YYYY') USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_prev FROM public.resolve_fee_configuration_for_month(v_eff_month);

  v_fixed_diff := p_fixed_charge_paise - COALESCE(v_prev.fixed_charge_paise, 170000);
  v_meal_diff := p_monthly_meal_allocation_paise - COALESCE(v_prev.monthly_meal_allocation_paise, 300000);
  v_daily_diff := p_daily_meal_price_paise - COALESCE(v_prev.daily_meal_price_paise, 10000);
  v_total_diff := v_fixed_diff + v_meal_diff;

  IF v_prev.id IS NOT NULL AND v_prev.effective_from = v_eff_month THEN
    UPDATE public.mess_fee_configurations
    SET is_active_version = FALSE
    WHERE effective_from = v_eff_month AND is_active_version = TRUE;
  ELSIF v_prev.id IS NOT NULL THEN
    UPDATE public.mess_fee_configurations
    SET effective_to = (v_eff_month - INTERVAL '1 month')::date
    WHERE id = v_prev.id;
  END IF;

  UPDATE public.mess_fee_configurations
  SET is_active_version = FALSE
  WHERE effective_from > v_eff_month AND is_active_version = TRUE;

  INSERT INTO public.mess_fee_configurations (
    fixed_charge_paise, monthly_meal_allocation_paise, daily_meal_price_paise,
    previous_fixed_charge_paise, previous_monthly_meal_allocation_paise,
    previous_daily_meal_price_paise, previous_total_monthly_fee_paise,
    fixed_diff_paise, meal_diff_paise, daily_diff_paise, total_diff_paise,
    effective_from, effective_to, application_scope, is_active_version,
    created_by, change_reason
  )
  VALUES (
    p_fixed_charge_paise, p_monthly_meal_allocation_paise, p_daily_meal_price_paise,
    v_prev.fixed_charge_paise, v_prev.monthly_meal_allocation_paise,
    v_prev.daily_meal_price_paise, v_prev.total_monthly_fee_paise,
    v_fixed_diff, v_meal_diff, v_daily_diff, v_total_diff,
    v_eff_month, NULL, v_mode, TRUE, v_admin_id,
    COALESCE(v_clean_reason, CASE WHEN v_mode = 'current_month' THEN 'Current-month mess fee update' ELSE 'Future mess fee revision' END)
  )
  RETURNING * INTO v_created;

  IF v_mode = 'current_month' THEN
    UPDATE public.portal_settings
    SET monthly_fixed_charge_paise = p_fixed_charge_paise,
        base_food_wallet_paise = p_monthly_meal_allocation_paise,
        reduction_credit_per_day_paise = p_daily_meal_price_paise
    WHERE id = 1;

    FOR v_acct IN
      SELECT ma.*, p.id AS profile_id
      FROM public.monthly_accounts ma
      JOIN public.profiles p ON p.id = ma.student_id
      WHERE ma.billing_month = v_current_ist_month
        AND p.role = 'student'
        AND p.account_status = 'active'
      FOR UPDATE OF ma
    LOOP
      v_old_fixed := v_acct.fixed_charge_paise;
      v_old_wallet := v_acct.base_food_wallet_paise;

      IF v_acct.payment_status = 'paid' THEN
        v_already_paid_count := v_already_paid_count + 1;
      ELSIF v_acct.payment_status = 'pending_verification' THEN
        v_pending_verif_count := v_pending_verif_count + 1;
      ELSE
        v_unpaid_count := v_unpaid_count + 1;
      END IF;

      IF v_old_fixed <> p_fixed_charge_paise OR v_old_wallet <> p_monthly_meal_allocation_paise THEN
        v_fixed_delta := p_fixed_charge_paise - v_old_fixed;
        v_wallet_delta := p_monthly_meal_allocation_paise - v_old_wallet;

        UPDATE public.monthly_accounts
        SET
          fee_configuration_id = v_created.id,
          fixed_charge_paise = p_fixed_charge_paise,
          base_food_wallet_paise = p_monthly_meal_allocation_paise
        WHERE id = v_acct.id;

        IF v_fixed_delta <> 0 THEN
          INSERT INTO public.wallet_transactions (
            student_id, monthly_account_id, transaction_type, amount_paise, description
          )
          VALUES (
            v_acct.student_id, v_acct.id, 'fee_revision_fixed', v_fixed_delta,
            'Fee revision (Fixed Charges): ₹' || round(v_old_fixed / 100.0, 2)::text || ' → ₹' || round(p_fixed_charge_paise / 100.0, 2)::text
          )
          ON CONFLICT DO NOTHING;
        END IF;

        IF v_wallet_delta <> 0 THEN
          INSERT INTO public.wallet_transactions (
            student_id, monthly_account_id, transaction_type, amount_paise, description
          )
          VALUES (
            v_acct.student_id, v_acct.id, 'fee_revision_wallet', v_wallet_delta,
            'Fee revision (Food Wallet): ₹' || round(v_old_wallet / 100.0, 2)::text || ' → ₹' || round(p_monthly_meal_allocation_paise / 100.0, 2)::text
          )
          ON CONFLICT DO NOTHING;
        END IF;

        PERFORM public.internal_reapply_monthly_benefit_caps(v_acct.id);
        v_accounts_updated := v_accounts_updated + 1;
      ELSE
        UPDATE public.monthly_accounts SET fee_configuration_id = v_created.id WHERE id = v_acct.id;
      END IF;
    END LOOP;
  END IF;

  v_msg := 'Fee tariff updated for ' || to_char(v_eff_month, 'Mon YYYY') ||
    ': Fixed ₹' || round(p_fixed_charge_paise / 100.0, 2)::text ||
    ' + Food Wallet ₹' || round(p_monthly_meal_allocation_paise / 100.0, 2)::text ||
    ' (Total ₹' || round((p_fixed_charge_paise + p_monthly_meal_allocation_paise) / 100.0, 2)::text ||
    ', Daily Meal ₹' || round(p_daily_meal_price_paise / 100.0, 2)::text || ').';

  FOR v_stu IN
    SELECT id FROM public.profiles WHERE role = 'student' AND account_status = 'active'
  LOOP
    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (v_stu.id, 'fee_configuration_changed', 'Mess Fee Configuration Updated', v_msg);
  END LOOP;

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
  VALUES (
    v_admin_id,
    'apply_mess_fee_configuration',
    'mess_fee_configurations',
    v_created.id,
    jsonb_build_object(
      'scope', v_mode,
      'effective_from', v_eff_month,
      'accounts_updated', v_accounts_updated
    )
  );

  RETURN jsonb_build_object(
    'configuration', row_to_json(v_created),
    'accounts_updated', v_accounts_updated,
    'already_paid_count', v_already_paid_count,
    'pending_verification_count', v_pending_verif_count,
    'unpaid_count', v_unpaid_count
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 13. Student Lifecycle Summary, Kitchen Planning, Analytics, & Monthly Statements
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_reduction_credit_summary(
  p_student_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_target UUID := COALESCE(p_student_id, v_uid);
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;
  IF v_target <> v_uid AND NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Access denied.' USING ERRCODE = '42501';
  END IF;

  RETURN (
    SELECT jsonb_build_object(
      'requested_total_paise', COALESCE(SUM(daily_rate_snapshot_paise), 0),
      'pending_approval_paise', COALESCE(SUM(daily_rate_snapshot_paise) FILTER (WHERE status = 'pending'), 0),
      'approved_provisional_paise', COALESCE(SUM(daily_rate_snapshot_paise) FILTER (WHERE status = 'approved' AND settlement_status = 'provisional'), 0),
      'under_attendance_review_paise', COALESCE(SUM(daily_rate_snapshot_paise) FILTER (WHERE settlement_status IN ('under_attendance_review', 'held_conflict')), 0),
      'finalized_applied_paise', COALESCE((SELECT SUM(reduction_credit_paise) FROM public.monthly_accounts WHERE student_id = v_target), 0),
      'forfeited_excess_paise', COALESCE((SELECT SUM(excess_benefit_forfeited_paise) FROM public.monthly_accounts WHERE student_id = v_target), 0),
      'cancelled_or_disqualified_paise', COALESCE(SUM(daily_rate_snapshot_paise) FILTER (WHERE status = 'cancelled' OR settlement_status IN ('disqualified', 'cancelled')), 0),
      'rejected_paise', COALESCE(SUM(daily_rate_snapshot_paise) FILTER (WHERE status = 'rejected'), 0)
    )
    FROM public.reduction_requests
    WHERE student_id = v_target
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_kitchen_planning_summary(
  p_target_date DATE DEFAULT NULL,
  p_days_ahead INTEGER DEFAULT 14
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_target DATE := COALESCE(p_target_date, ((now() AT TIME ZONE 'Asia/Kolkata')::date + 1));
  v_span INTEGER := LEAST(31, GREATEST(1, COALESCE(p_days_ahead, 14)));
  v_total_active INTEGER;
  v_approved_abs INTEGER;
  v_pending_abs INTEGER;
  v_batches JSONB;
  v_trend JSONB;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may inspect kitchen planning data.' USING ERRCODE = '42501';
  END IF;

  SELECT count(*)::int INTO v_total_active
  FROM public.profiles
  WHERE role = 'student' AND account_status = 'active';

  SELECT
    count(DISTINCT student_id) FILTER (WHERE status = 'approved' AND COALESCE(meal_consumed_disqualified, FALSE) = FALSE)::int,
    count(DISTINCT student_id) FILTER (WHERE status = 'pending')::int
  INTO v_approved_abs, v_pending_abs
  FROM public.reduction_requests
  WHERE requested_date = v_target;

  SELECT COALESCE(jsonb_agg(row_to_json(b) ORDER BY b.batch_name), '[]'::jsonb)
  INTO v_batches
  FROM (
    SELECT
      COALESCE(bt.id::text, 'unassigned') AS batch_id,
      COALESCE(bt.name, 'Unassigned Batch') AS batch_name,
      count(DISTINCT p.id)::int AS active_students,
      count(DISTINCT rr.student_id) FILTER (WHERE rr.status = 'approved' AND COALESCE(rr.meal_consumed_disqualified, FALSE) = FALSE)::int AS approved_absences,
      count(DISTINCT rr.student_id) FILTER (WHERE rr.status = 'pending')::int AS pending_absences,
      GREATEST(
        0,
        count(DISTINCT p.id)::int - count(DISTINCT rr.student_id) FILTER (WHERE rr.status = 'approved' AND COALESCE(rr.meal_consumed_disqualified, FALSE) = FALSE)::int
      ) AS expected_attendance
    FROM public.profiles p
    LEFT JOIN public.batches bt ON bt.id = p.batch_id
    LEFT JOIN public.reduction_requests rr
      ON rr.student_id = p.id AND rr.requested_date = v_target AND rr.status IN ('approved', 'pending')
    WHERE p.role = 'student' AND p.account_status = 'active'
    GROUP BY bt.id, bt.name
  ) b;

  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.plan_date), '[]'::jsonb)
  INTO v_trend
  FROM (
    SELECT
      d::date AS plan_date,
      v_total_active AS active_students,
      count(DISTINCT rr.student_id) FILTER (WHERE rr.status = 'approved' AND COALESCE(rr.meal_consumed_disqualified, FALSE) = FALSE)::int AS approved_absences,
      count(DISTINCT rr.student_id) FILTER (WHERE rr.status = 'pending')::int AS pending_absences,
      GREATEST(0, v_total_active - count(DISTINCT rr.student_id) FILTER (WHERE rr.status = 'approved' AND COALESCE(rr.meal_consumed_disqualified, FALSE) = FALSE)::int) AS expected_attendance
    FROM generate_series(v_target, v_target + (v_span - 1), INTERVAL '1 day') AS d
    LEFT JOIN public.reduction_requests rr ON rr.requested_date = d::date AND rr.status IN ('approved', 'pending')
    GROUP BY d::date
  ) t;

  RETURN jsonb_build_object(
    'target_date', v_target,
    'active_eligible_students', v_total_active,
    'approved_absences', COALESCE(v_approved_abs, 0),
    'pending_absences', COALESCE(v_pending_abs, 0),
    'expected_attendance', GREATEST(0, v_total_active - COALESCE(v_approved_abs, 0)),
    'is_estimate', TRUE,
    'batch_breakdown', v_batches,
    'upcoming_trend', v_trend
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_reduction_analytics(
  p_from_date DATE DEFAULT NULL,
  p_to_date DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_from DATE := COALESCE(p_from_date, date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date);
  v_to DATE := COALESCE(p_to_date, (v_from + INTERVAL '1 month - 1 day')::date);
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may inspect reduction analytics.' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'from_date', v_from,
    'to_date', v_to,
    'kpis', (
      SELECT jsonb_build_object(
        'pending_applications', (SELECT count(*)::int FROM public.reduction_request_batches WHERE status = 'pending'),
        'approved_applications', (SELECT count(*)::int FROM public.reduction_request_batches WHERE status IN ('approved', 'partially_cancelled')),
        'approved_absence_days', (SELECT count(*)::int FROM public.reduction_requests WHERE requested_date BETWEEN v_from AND v_to AND status = 'approved' AND COALESCE(meal_consumed_disqualified, FALSE) = FALSE),
        'provisional_credits_paise', COALESCE((SELECT SUM(daily_rate_snapshot_paise) FROM public.reduction_requests WHERE requested_date BETWEEN v_from AND v_to AND status = 'approved' AND settlement_status IN ('provisional', 'under_attendance_review', 'held_conflict')), 0),
        'finalized_credits_paise', COALESCE((SELECT SUM(daily_rate_snapshot_paise) FROM public.reduction_requests WHERE requested_date BETWEEN v_from AND v_to AND settlement_status = 'applied'), 0),
        'cancelled_credits_paise', COALESCE((SELECT SUM(daily_rate_snapshot_paise) FROM public.reduction_requests WHERE requested_date BETWEEN v_from AND v_to AND (status = 'cancelled' OR settlement_status IN ('disqualified', 'cancelled'))), 0),
        'open_attendance_conflicts', (SELECT count(*)::int FROM public.reduction_attendance_conflicts WHERE attendance_date BETWEEN v_from AND v_to AND status IN ('pending_review', 'needs_verification')),
        'total_active_students', (SELECT count(*)::int FROM public.profiles WHERE role = 'student' AND account_status = 'active')
      )
    ),
    'daily_heatmap', (
      SELECT COALESCE(jsonb_agg(row_to_json(d) ORDER BY d.day), '[]'::jsonb)
      FROM (
        SELECT
          gs::date AS day,
          count(rr.id) FILTER (WHERE rr.status = 'approved' AND COALESCE(rr.meal_consumed_disqualified, FALSE) = FALSE)::int AS approved_absences,
          count(rr.id) FILTER (WHERE rr.status = 'pending')::int AS pending_absences,
          count(rr.id) FILTER (WHERE rr.settlement_status IN ('under_attendance_review', 'held_conflict', 'disqualified'))::int AS conflict_count,
          COALESCE(SUM(rr.daily_rate_snapshot_paise) FILTER (WHERE rr.status = 'approved' AND COALESCE(rr.meal_consumed_disqualified, FALSE) = FALSE), 0) AS credit_paise
        FROM generate_series(v_from, v_to, INTERVAL '1 day') gs
        LEFT JOIN public.reduction_requests rr ON rr.requested_date = gs::date
        GROUP BY gs::date
      ) d
    ),
    'batch_stats', (
      SELECT COALESCE(jsonb_agg(row_to_json(bs) ORDER BY bs.batch_name), '[]'::jsonb)
      FROM (
        SELECT
          COALESCE(bt.name, 'Unassigned') AS batch_name,
          count(DISTINCT p.id)::int AS active_students,
          count(rr.id) FILTER (WHERE rr.status = 'approved' AND COALESCE(rr.meal_consumed_disqualified, FALSE) = FALSE)::int AS approved_days,
          count(rr.id) FILTER (WHERE rr.status = 'pending')::int AS pending_days,
          count(rr.id) FILTER (WHERE rr.status = 'cancelled')::int AS cancelled_days,
          COALESCE(SUM(rr.daily_rate_snapshot_paise) FILTER (WHERE rr.status = 'approved' AND COALESCE(rr.meal_consumed_disqualified, FALSE) = FALSE), 0) AS credit_paise
        FROM public.profiles p
        LEFT JOIN public.batches bt ON bt.id = p.batch_id
        LEFT JOIN public.reduction_requests rr ON rr.student_id = p.id AND rr.requested_date BETWEEN v_from AND v_to
        WHERE p.role = 'student' AND p.account_status = 'active'
        GROUP BY bt.name
      ) bs
    ),
    'monthly_trends', (
      SELECT COALESCE(jsonb_agg(row_to_json(mt) ORDER BY mt.absence_month DESC), '[]'::jsonb)
      FROM (
        SELECT
          date_trunc('month', requested_date)::date AS absence_month,
          count(*) FILTER (WHERE status = 'approved' AND COALESCE(meal_consumed_disqualified, FALSE) = FALSE)::int AS approved_days,
          COALESCE(SUM(daily_rate_snapshot_paise) FILTER (WHERE status = 'approved' AND settlement_status = 'applied'), 0) AS finalized_paise,
          COALESCE(SUM(daily_rate_snapshot_paise) FILTER (WHERE status = 'approved' AND settlement_status IN ('provisional', 'under_attendance_review', 'held_conflict')), 0) AS provisional_paise,
          count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_days
        FROM public.reduction_requests
        GROUP BY 1
        ORDER BY 1 DESC
        LIMIT 12
      ) mt
    )
  );
END;
$$;

-- Enrich get_monthly_statement_data with Batch, Billing Cycle Closing Info, Rep Benefits & Account Adjustments
CREATE OR REPLACE FUNCTION public.get_monthly_statement_data(
  p_student_id UUID,
  p_billing_month DATE
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_month DATE := date_trunc('month', p_billing_month)::date;
  v_student public.profiles;
  v_batch public.batches;
  v_acct public.monthly_accounts;
  v_cycle public.billing_cycles;
  v_payments JSONB;
  v_refunds JSONB;
  v_corrections JSONB;
  v_adjustments JSONB;
  v_ledger JSONB;
  v_rep_benefits JSONB;
  v_provisional_src JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_student_id <> v_uid AND NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Access denied: cannot inspect another student''s financial statement.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = p_student_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_student.batch_id IS NOT NULL THEN
    SELECT * INTO v_batch FROM public.batches WHERE id = v_student.batch_id;
  END IF;

  SELECT * INTO v_acct
  FROM public.monthly_accounts
  WHERE student_id = p_student_id AND billing_month = v_month;

  SELECT * INTO v_cycle FROM public.billing_cycles WHERE billing_month = v_month;

  SELECT COALESCE(jsonb_agg(row_to_json(p) ORDER BY p.created_at ASC), '[]'::jsonb)
  INTO v_payments
  FROM public.payments p
  WHERE p.student_id = p_student_id AND p.monthly_account_id = v_acct.id;

  SELECT COALESCE(jsonb_agg(row_to_json(r) ORDER BY r.created_at ASC), '[]'::jsonb)
  INTO v_refunds
  FROM public.payment_refunds r
  WHERE r.student_id = p_student_id AND r.monthly_account_id = v_acct.id;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', c.id,
      'payment_id', c.payment_id,
      'original_amount_paise', c.original_amount_paise,
      'corrected_amount_paise', c.corrected_amount_paise,
      'original_component', c.original_component,
      'corrected_component', c.corrected_component,
      'reason', c.reason,
      'created_at', c.created_at
    ) ORDER BY c.created_at ASC
  ), '[]'::jsonb)
  INTO v_corrections
  FROM public.payment_corrections c
  WHERE c.student_id = p_student_id AND c.monthly_account_id = v_acct.id;

  SELECT COALESCE(jsonb_agg(row_to_json(a) ORDER BY a.created_at ASC), '[]'::jsonb)
  INTO v_adjustments
  FROM public.monthly_account_adjustments a
  WHERE a.student_id = p_student_id AND a.billing_month = v_month;

  SELECT COALESCE(jsonb_agg(row_to_json(w) ORDER BY w.created_at ASC), '[]'::jsonb)
  INTO v_ledger
  FROM public.wallet_transactions w
  WHERE w.student_id = p_student_id AND w.monthly_account_id = v_acct.id;

  SELECT COALESCE(jsonb_agg(row_to_json(rb) ORDER BY rb.created_at ASC), '[]'::jsonb)
  INTO v_rep_benefits
  FROM public.representative_benefit_transactions rb
  WHERE rb.student_id = p_student_id AND rb.billing_month = v_month;

  SELECT COALESCE(jsonb_agg(row_to_json(src) ORDER BY src.requested_date ASC), '[]'::jsonb)
  INTO v_provisional_src
  FROM public.reduction_requests src
  WHERE src.student_id = p_student_id
    AND date_trunc('month', src.requested_date)::date = v_month
    AND src.status = 'approved';

  RETURN jsonb_build_object(
    'committee_name', 'Student-Run Mess Committee, BASEU',
    'billing_month', v_month,
    'is_closed', COALESCE(v_cycle.is_closed, FALSE),
    'closed_at', v_cycle.closed_at,
    'student', jsonb_build_object(
      'id', v_student.id,
      'full_name', v_student.full_name,
      'student_roll_no', COALESCE(v_student.student_roll_no, 'RESIDENT'),
      'university_email', v_student.university_email,
      'program', v_student.program,
      'academic_year', v_student.academic_year,
      'batch_name', v_batch.name
    ),
    'account', row_to_json(v_acct),
    'payments', v_payments,
    'refunds', v_refunds,
    'corrections', v_corrections,
    'adjustments', v_adjustments,
    'wallet_transactions', v_ledger,
    'representative_benefits', v_rep_benefits,
    'month_approved_absences', v_provisional_src
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 14. Scheduled Billing Cron Intentionally NOT Auto-Activated in Migration 0019
-- ----------------------------------------------------------------------------
-- Per Phase 3E safety gate, pg_cron scheduling is intentionally kept INACTIVE
-- during deployment. Activate explicitly only after owner approves the dry-run
-- preview via: supabase/manual/activate_monthly_cron_phase3e.sql
-- ----------------------------------------------------------------------------

-- ----------------------------------------------------------------------------
-- 15. Explicit RPC Execution Permissions & Security Search Paths
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.submit_date_range_reduction_request(DATE, DATE, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.submit_reduction_request(DATE, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reconcile_attendance_log_entry(TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT, UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_apply_mess_fee_configuration(INTEGER, INTEGER, INTEGER, TEXT, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_monthly_statement_data(UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_mess_history(DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_review_reduction_batch(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_bulk_review_reduction_batches(UUID[], TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.review_reduction_request(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.student_cancel_reduction_dates(UUID[], TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_cancel_reduction_dates(UUID[], TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_resolve_attendance_conflict(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_settle_month_reductions(DATE, TEXT, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_generate_monthly_billing(DATE, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.run_monthly_cron_pipeline(TIMESTAMPTZ, TEXT, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_adjust_monthly_account(UUID, TEXT, TEXT, INTEGER, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_close_billing_month(DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_reopen_billing_month(DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_preview_mess_fee_impact(INTEGER, INTEGER, INTEGER, TEXT, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_reduction_credit_summary(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_kitchen_planning_summary(DATE, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_reduction_analytics(DATE, DATE) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.submit_date_range_reduction_request(DATE, DATE, TEXT, TEXT, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_reduction_request(DATE, TEXT, TEXT, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_cancel_reduction_dates(UUID[], TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_review_reduction_batch(UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bulk_review_reduction_batches(UUID[], TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.review_reduction_request(UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_cancel_reduction_dates(UUID[], TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_attendance_conflict(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_settle_month_reductions(DATE, TEXT, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_generate_monthly_billing(DATE, DATE, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.run_monthly_cron_pipeline(TIMESTAMPTZ, TEXT, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_adjust_monthly_account(UUID, TEXT, TEXT, INTEGER, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_close_billing_month(DATE, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reopen_billing_month(DATE, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_preview_mess_fee_impact(INTEGER, INTEGER, INTEGER, TEXT, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_reduction_credit_summary(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_kitchen_planning_summary(DATE, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_reduction_analytics(DATE, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_attendance_log_entry(TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT, UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_apply_mess_fee_configuration(INTEGER, INTEGER, INTEGER, TEXT, DATE, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_monthly_statement_data(UUID, DATE) TO authenticated;

-- Upgrade get_my_mess_history to include provisional vs finalized credits, cap forfeiture, & attendance conflicts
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
  v_months_json JSONB;
  v_tx_json JSONB;
  v_payments_json JSONB;
  v_credit_schedule_json JSONB;
  v_upcoming_fee_json JSONB;
  v_rep_json JSONB;
  v_adj_json JSONB;
  v_conflicts_json JSONB;
  v_lifecycle_json JSONB;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Unauthorized: active student session required.' USING ERRCODE = '42501';
  END IF;

  PERFORM public.ensure_student_monthly_account(v_uid, v_current_ist_month);
  v_curr_cfg := public.resolve_fee_configuration_for_month(v_current_ist_month);
  v_selected_month := COALESCE(date_trunc('month', p_billing_month)::date, v_current_ist_month);

  WITH approved_earned AS (
    SELECT
      date_trunc('month', requested_date)::date AS reduction_month,
      public.resolve_credit_billing_month(requested_date, reviewed_at) AS applied_month,
      COUNT(*) FILTER (WHERE NOT COALESCE(meal_consumed_disqualified, FALSE))::INTEGER AS approved_days,
      COALESCE(SUM(COALESCE(daily_rate_snapshot_paise, COALESCE(v_curr_cfg.daily_meal_price_paise, 10000)))
        FILTER (WHERE NOT COALESCE(meal_consumed_disqualified, FALSE)), 0)::INTEGER AS earned_paise,
      COALESCE(SUM(COALESCE(daily_rate_snapshot_paise, COALESCE(v_curr_cfg.daily_meal_price_paise, 10000)))
        FILTER (WHERE settlement_status = 'provisional'), 0)::INTEGER AS provisional_paise,
      COALESCE(SUM(COALESCE(daily_rate_snapshot_paise, COALESCE(v_curr_cfg.daily_meal_price_paise, 10000)))
        FILTER (WHERE settlement_status IN ('under_attendance_review', 'held_conflict')), 0)::INTEGER AS held_conflict_paise
    FROM public.reduction_requests
    WHERE student_id = v_uid
      AND status = 'approved'
    GROUP BY 1, 2
  ),
  wallet_adjustments AS (
    SELECT
      monthly_account_id,
      COALESCE(SUM(CASE WHEN transaction_type IN ('adjustment', 'account_reversal') AND amount_paise < 0 THEN ABS(amount_paise) ELSE 0 END), 0)::INTEGER AS spent_paise
    FROM public.wallet_transactions
    WHERE student_id = v_uid
    GROUP BY monthly_account_id
  ),
  payment_agg AS (
    SELECT
      monthly_account_id,
      COALESCE(SUM(CASE WHEN payment_status IN ('verified', 'partially_refunded', 'refunded') THEN COALESCE(effective_amount_paise, amount_paise) ELSE 0 END), 0)::INTEGER AS verified_paid_paise,
      COALESCE(SUM(CASE WHEN payment_status = 'refunded' THEN COALESCE(effective_amount_paise, amount_paise) ELSE COALESCE(refunded_paise, 0) END), 0)::INTEGER AS refunded_paise,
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
      ma.gross_reduction_credit_paise,
      ma.representative_benefit_paise,
      ma.gross_representative_benefit_paise,
      ma.applied_combined_benefit_paise,
      ma.excess_benefit_forfeited_paise,
      ma.net_food_wallet_charge_paise,
      ma.admin_fixed_adjustment_paise,
      ma.admin_wallet_adjustment_paise,
      ma.is_full_month_opt_out,
      ma.reduction_credit_adjusted_paise,
      ma.carried_in_excess_credit_paise,
      ma.carried_out_excess_credit_paise,
      ma.fixed_payable_paise,
      ma.wallet_payable_paise,
      ma.fixed_paid_paise,
      ma.wallet_paid_paise,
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
      COALESCE(ae_curr.provisional_paise, 0) AS provisional_reduction_credits_paise,
      COALESCE(ae_curr.held_conflict_paise, 0) AS held_conflict_credits_paise,
      ae_curr.applied_month AS earned_credits_destination_month,
      COALESCE(ae_applied.approved_days, 0) AS applied_credit_source_days,
      ae_applied.reduction_month AS applied_credit_source_month,
      COALESCE(wa.spent_paise, 0) AS amount_spent_paise,
      GREATEST(0, ma.net_food_wallet_charge_paise - ma.wallet_paid_paise)::INTEGER AS remaining_wallet_paise,
      GREATEST(0, COALESCE(pa.verified_paid_paise, 0) - COALESCE(pa.refunded_paise, 0))::INTEGER AS amount_paid_paise,
      ma.amount_payable_paise AS outstanding_paise,
      CASE
        WHEN ma.payment_status = 'paid' THEN 'Paid'
        WHEN ma.payment_status = 'partially_paid' OR GREATEST(0, COALESCE(pa.verified_paid_paise, 0) - COALESCE(pa.refunded_paise, 0)) > 0 THEN 'Partially Paid'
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
      COALESCE(p.effective_amount_paise, p.amount_paise),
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
        'amount_paise', COALESCE(p.effective_amount_paise, p.amount_paise),
        'payment_component', COALESCE(p.effective_component, p.payment_component),
        'payment_method', COALESCE(p.effective_method, p.payment_method),
        'transaction_reference', COALESCE(p.effective_reference, p.gateway_payment_id, p.upi_utr, p.payment_reference),
        'payment_status', p.payment_status,
        'receipt_number', CASE WHEN p.payment_status IN ('verified', 'partially_refunded', 'refunded') THEN pr.receipt_number ELSE NULL END,
        'receipt_id', CASE WHEN p.payment_status IN ('verified', 'partially_refunded', 'refunded') THEN pr.id ELSE NULL END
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
        'provisional_paise', sched.provisional_paise,
        'held_conflict_paise', sched.held_conflict_paise,
        'applied_month', sched.applied_month,
        'applied_in_wallet_paise', sched.applied_in_wallet_paise,
        'forfeited_excess_paise', sched.forfeited_excess_paise
      )
      ORDER BY sched.reduction_month DESC
    ),
    '[]'::jsonb
  )
  INTO v_credit_schedule_json
  FROM (
    SELECT
      date_trunc('month', rr.requested_date)::date AS reduction_month,
      public.resolve_credit_billing_month(rr.requested_date, rr.reviewed_at) AS applied_month,
      COUNT(*) FILTER (WHERE NOT COALESCE(rr.meal_consumed_disqualified, FALSE))::INTEGER AS approved_days,
      COALESCE(SUM(COALESCE(rr.daily_rate_snapshot_paise, COALESCE(v_curr_cfg.daily_meal_price_paise, 10000)))
        FILTER (WHERE NOT COALESCE(rr.meal_consumed_disqualified, FALSE)), 0)::INTEGER AS credit_earned_paise,
      COALESCE(SUM(COALESCE(rr.daily_rate_snapshot_paise, 10000)) FILTER (WHERE rr.settlement_status = 'provisional'), 0)::INTEGER AS provisional_paise,
      COALESCE(SUM(COALESCE(rr.daily_rate_snapshot_paise, 10000)) FILTER (WHERE rr.settlement_status IN ('under_attendance_review', 'held_conflict')), 0)::INTEGER AS held_conflict_paise,
      COALESCE(MAX(ma.reduction_credit_paise), 0)::INTEGER AS applied_in_wallet_paise,
      COALESCE(MAX(ma.excess_benefit_forfeited_paise), 0)::INTEGER AS forfeited_excess_paise
    FROM public.reduction_requests rr
    LEFT JOIN public.monthly_accounts ma
      ON ma.student_id = rr.student_id
     AND ma.billing_month = public.resolve_credit_billing_month(rr.requested_date, rr.reviewed_at)
    WHERE rr.student_id = v_uid
      AND rr.status = 'approved'
    GROUP BY 1, 2
  ) sched;

  SELECT COALESCE(jsonb_agg(row_to_json(u) ORDER BY u.effective_from ASC), '[]'::jsonb)
  INTO v_upcoming_fee_json
  FROM public.mess_fee_configurations u
  WHERE u.is_active_version = TRUE
    AND u.effective_from > v_current_ist_month;

  SELECT COALESCE(jsonb_agg(row_to_json(rbt) ORDER BY rbt.created_at DESC), '[]'::jsonb)
  INTO v_rep_json
  FROM public.representative_benefit_transactions rbt
  WHERE rbt.student_id = v_uid;

  SELECT COALESCE(jsonb_agg(row_to_json(adj) ORDER BY adj.created_at DESC), '[]'::jsonb)
  INTO v_adj_json
  FROM public.reduction_attendance_adjustments adj
  WHERE adj.student_id = v_uid;

  SELECT COALESCE(jsonb_agg(row_to_json(c) ORDER BY c.attendance_date DESC), '[]'::jsonb)
  INTO v_conflicts_json
  FROM public.reduction_attendance_conflicts c
  WHERE c.student_id = v_uid;

  v_lifecycle_json := public.get_my_reduction_credit_summary(v_uid);

  RETURN jsonb_build_object(
    'selected_month', v_selected_month,
    'fee_structure', jsonb_build_object(
      'fixed_charge_paise', COALESCE(v_curr_cfg.fixed_charge_paise, 170000),
      'base_food_wallet_paise', COALESCE(v_curr_cfg.monthly_meal_allocation_paise, 300000),
      'daily_meal_price_paise', COALESCE(v_curr_cfg.daily_meal_price_paise, 10000),
      'reduction_credit_per_day_paise', COALESCE(v_curr_cfg.daily_meal_price_paise, 10000),
      'total_monthly_fee_paise', COALESCE(v_curr_cfg.total_monthly_fee_paise, 470000)
    ),
    'upcoming_fee_changes', v_upcoming_fee_json,
    'representative_benefits', v_rep_json,
    'attendance_adjustments', v_adj_json,
    'attendance_conflicts', v_conflicts_json,
    'credit_lifecycle', v_lifecycle_json,
    'months', v_months_json,
    'transactions', v_tx_json,
    'payments', v_payments_json,
    'reduction_credits', v_credit_schedule_json
  );
END;
$$;

GRANT SELECT ON
  public.reduction_modification_history,
  public.reduction_attendance_conflicts,
  public.reduction_settlement_runs,
  public.scheduled_job_runs,
  public.monthly_account_adjustments
TO authenticated;

GRANT EXECUTE ON FUNCTION public.get_my_mess_history(DATE) TO authenticated;

NOTIFY pgrst, 'reload schema';
