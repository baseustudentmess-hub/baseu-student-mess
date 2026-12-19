-- ============================================================================
-- BASE University Student Mess Portal — Migration 0010
-- Centralized Mess Fee Management & Portal-Wide Dynamic Synchronization
-- ============================================================================
-- Preserves all historical verified payments, receipts, wallet transactions,
-- reduction snapshots, and representative benefit snapshots.
-- Adds:
--   1. Scope/delta tracking & active version flag on mess_fee_configurations
--   2. Public read-only active tariff summary RPC (for pre-login display)
--   3. Current-Month vs Future-Month fee application RPC with separate delta
--      adjustments for unpaid vs paid vs pending-verification students
--   4. Dynamic daily_meal_price_paise snapshots on reduction requests/batches
--      (preserving historical ₹100 transactions while applying new rates forward)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Extend mess_fee_configurations for Current/Future Scope & Diff History
-- ----------------------------------------------------------------------------
ALTER TABLE public.mess_fee_configurations
  ADD COLUMN IF NOT EXISTS application_scope TEXT NOT NULL DEFAULT 'future_month',
  ADD COLUMN IF NOT EXISTS is_active_version BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS fixed_diff_paise INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS meal_diff_paise INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS daily_diff_paise INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_diff_paise INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.mess_fee_configurations
  DROP CONSTRAINT IF EXISTS chk_fee_cfg_application_scope;

ALTER TABLE public.mess_fee_configurations
  ADD CONSTRAINT chk_fee_cfg_application_scope
    CHECK (application_scope IN ('current_month', 'future_month'));

-- Update guard trigger so metadata updates to is_active_version/effective_to are
-- permitted when scheduling superseding configs, while amounts stay immutable.
CREATE OR REPLACE FUNCTION public.guard_fee_config_history()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'mess_fee_configurations is an immutable audit ledger; deletion is prohibited.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.fixed_charge_paise IS DISTINCT FROM OLD.fixed_charge_paise
     OR NEW.monthly_meal_allocation_paise IS DISTINCT FROM OLD.monthly_meal_allocation_paise
     OR NEW.daily_meal_price_paise IS DISTINCT FROM OLD.daily_meal_price_paise
     OR NEW.effective_from IS DISTINCT FROM OLD.effective_from THEN
    RAISE EXCEPTION 'Existing fee configuration amounts and effective_from cannot be modified retroactively.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_fee_configuration_for_month(
  p_billing_month DATE
)
RETURNS public.mess_fee_configurations
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_month DATE := date_trunc('month', p_billing_month)::date;
  v_cfg public.mess_fee_configurations;
BEGIN
  SELECT * INTO v_cfg
  FROM public.mess_fee_configurations
  WHERE is_active_version = TRUE
    AND effective_from <= v_month
    AND (effective_to IS NULL OR effective_to >= v_month)
  ORDER BY effective_from DESC, created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    SELECT * INTO v_cfg
    FROM public.mess_fee_configurations
    WHERE is_active_version = TRUE
      AND effective_from <= v_month
    ORDER BY effective_from DESC, created_at DESC
    LIMIT 1;
  END IF;

  IF NOT FOUND THEN
    SELECT * INTO v_cfg
    FROM public.mess_fee_configurations
    ORDER BY effective_from ASC, created_at ASC
    LIMIT 1;
  END IF;

  RETURN v_cfg;
END;
$$;

-- Safe public RPC returning ONLY current-month active tariff summary (no PII)
CREATE OR REPLACE FUNCTION public.get_public_active_fee_configuration()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_cfg public.mess_fee_configurations;
BEGIN
  v_cfg := public.resolve_fee_configuration_for_month(v_current_ist_month);
  RETURN jsonb_build_object(
    'fixed_charge_paise', COALESCE(v_cfg.fixed_charge_paise, 170000),
    'monthly_meal_allocation_paise', COALESCE(v_cfg.monthly_meal_allocation_paise, 300000),
    'daily_meal_price_paise', COALESCE(v_cfg.daily_meal_price_paise, 10000),
    'total_monthly_fee_paise', COALESCE(v_cfg.total_monthly_fee_paise, 470000),
    'effective_from', COALESCE(v_cfg.effective_from, DATE '2026-01-01')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_active_fee_configuration() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_active_fee_configuration() TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. Extend monthly_accounts to Link Fee Versions & Preserve Verified Payments
-- ----------------------------------------------------------------------------
ALTER TABLE public.monthly_accounts
  ADD COLUMN IF NOT EXISTS fee_configuration_id UUID REFERENCES public.mess_fee_configurations(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS fixed_paid_paise INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wallet_paid_paise INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.monthly_accounts
  DROP CONSTRAINT IF EXISTS chk_monthly_accounts_fixed_paid_nonneg,
  DROP CONSTRAINT IF EXISTS chk_monthly_accounts_wallet_paid_nonneg;

ALTER TABLE public.monthly_accounts
  ADD CONSTRAINT chk_monthly_accounts_fixed_paid_nonneg CHECK (fixed_paid_paise >= 0),
  ADD CONSTRAINT chk_monthly_accounts_wallet_paid_nonneg CHECK (wallet_paid_paise >= 0);

-- Backfill fee_configuration_id & verified component paid amounts cleanly
UPDATE public.monthly_accounts ma
SET fee_configuration_id = COALESCE(
  ma.fee_configuration_id,
  (SELECT (public.resolve_fee_configuration_for_month(ma.billing_month)).id)
);

WITH verified_paid_by_acct AS (
  SELECT
    p.monthly_account_id,
    COALESCE(SUM(
      CASE
        WHEN p.payment_component = 'fixed_only' THEN COALESCE(NULLIF(p.fixed_component_paise, 0), p.amount_paise)
        WHEN p.payment_component = 'both' THEN COALESCE(NULLIF(p.fixed_component_paise, 0), ma.fixed_charge_paise)
        ELSE 0
      END
    ), 0)::INTEGER AS fp,
    COALESCE(SUM(
      CASE
        WHEN p.payment_component = 'wallet_only' THEN COALESCE(NULLIF(p.wallet_component_paise, 0), p.amount_paise)
        WHEN p.payment_component = 'both' THEN COALESCE(NULLIF(p.wallet_component_paise, 0), GREATEST(0, p.amount_paise - ma.fixed_charge_paise))
        ELSE 0
      END
    ), 0)::INTEGER AS wp
  FROM public.payments p
  JOIN public.monthly_accounts ma ON ma.id = p.monthly_account_id
  WHERE p.payment_status = 'verified'
  GROUP BY p.monthly_account_id
)
UPDATE public.monthly_accounts ma
SET
  fixed_paid_paise = GREATEST(ma.fixed_paid_paise, vpa.fp),
  wallet_paid_paise = GREATEST(ma.wallet_paid_paise, vpa.wp)
FROM verified_paid_by_acct vpa
WHERE ma.id = vpa.monthly_account_id;

-- Backfill legacy accounts marked paid without a payment row (if any)
UPDATE public.monthly_accounts
SET
  fixed_paid_paise = GREATEST(fixed_paid_paise, fixed_charge_paise),
  wallet_paid_paise = GREATEST(wallet_paid_paise, CASE WHEN is_full_month_opt_out THEN 0 ELSE base_food_wallet_paise END)
WHERE payment_status = 'paid'
  AND fixed_paid_paise = 0
  AND wallet_paid_paise = 0;

-- Rebuild generated payable columns to compute remaining balance net of paid amounts & credits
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
    WHERE table_schema = 'public' AND table_name = 'monthly_accounts' AND column_name = 'wallet_payable_paise'
  ) THEN
    ALTER TABLE public.monthly_accounts DROP COLUMN wallet_payable_paise;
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
    GREATEST(0, fixed_charge_paise - carried_in_excess_credit_paise - reduction_credit_adjusted_paise - fixed_paid_paise)
  ) STORED,
  ADD COLUMN wallet_payable_paise INTEGER
  GENERATED ALWAYS AS (
    CASE WHEN is_full_month_opt_out THEN 0 ELSE GREATEST(0, base_food_wallet_paise - wallet_paid_paise) END
  ) STORED,
  ADD COLUMN signed_fixed_balance_paise INTEGER
  GENERATED ALWAYS AS (
    fixed_charge_paise - carried_in_excess_credit_paise - reduction_credit_adjusted_paise - fixed_paid_paise
  ) STORED,
  ADD COLUMN amount_payable_paise INTEGER
  GENERATED ALWAYS AS (
    GREATEST(0, fixed_charge_paise - carried_in_excess_credit_paise - reduction_credit_adjusted_paise - fixed_paid_paise)
    + CASE WHEN is_full_month_opt_out THEN 0 ELSE GREATEST(0, base_food_wallet_paise - wallet_paid_paise) END
  ) STORED;

-- Extend wallet_transactions for auditable fee revision adjustments (idempotent)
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
      'fee_revision_fixed',
      'fee_revision_wallet',
      'adjustment'
    ));

CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_tx_fee_rev_fixed
  ON public.wallet_transactions (monthly_account_id, reference_id)
  WHERE transaction_type = 'fee_revision_fixed' AND reference_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_tx_fee_rev_wallet
  ON public.wallet_transactions (monthly_account_id, reference_id)
  WHERE transaction_type = 'fee_revision_wallet' AND reference_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 3. Snapshot Daily Meal Price on Reduction Batches & Individual Dates
-- ----------------------------------------------------------------------------
ALTER TABLE public.reduction_request_batches
  ADD COLUMN IF NOT EXISTS daily_rate_snapshot_paise INTEGER NOT NULL DEFAULT 10000;

ALTER TABLE public.reduction_request_batches
  DROP CONSTRAINT IF EXISTS reduction_request_batches_potential_credit_paise_check,
  DROP CONSTRAINT IF EXISTS chk_batch_potential_credit_nonneg;

ALTER TABLE public.reduction_request_batches
  ADD CONSTRAINT chk_batch_potential_credit_nonneg CHECK (potential_credit_paise >= 0);

ALTER TABLE public.reduction_requests
  ADD COLUMN IF NOT EXISTS daily_rate_snapshot_paise INTEGER NOT NULL DEFAULT 10000;

-- ----------------------------------------------------------------------------
-- 4. Update Sync Status, Component Payable, Receipt Issuance & Monthly Account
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
  v_has_pending_fixed BOOLEAN;
  v_has_pending_wallet BOOLEAN;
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
        AND payment_component IN ('fixed_only', 'both')
    ),
    EXISTS (
      SELECT 1 FROM public.payments
      WHERE monthly_account_id = p_account_id
        AND payment_status = 'pending_verification'
        AND payment_component IN ('wallet_only', 'both')
    )
  INTO v_has_pending_fixed, v_has_pending_wallet;

  v_fixed_done := (v_acct.fixed_payable_paise = 0);
  v_wallet_done := (v_acct.is_full_month_opt_out OR v_acct.wallet_payable_paise = 0);

  v_next_fixed_status := CASE
    WHEN v_has_pending_fixed THEN 'pending_verification'
    WHEN v_fixed_done THEN 'paid'
    WHEN v_acct.fixed_payment_status = 'failed' THEN 'failed'
    ELSE 'unpaid'
  END;

  v_next_wallet_status := CASE
    WHEN v_acct.is_full_month_opt_out THEN 'unpaid'
    WHEN v_has_pending_wallet THEN 'pending_verification'
    WHEN v_wallet_done THEN 'paid'
    WHEN v_acct.wallet_payment_status = 'failed' THEN 'failed'
    ELSE 'unpaid'
  END;

  IF v_next_fixed_status = 'pending_verification'
     OR v_next_wallet_status = 'pending_verification' THEN
    v_next_status := 'pending_verification';
  ELSIF v_fixed_done AND v_wallet_done THEN
    v_next_status := 'paid';
  ELSIF v_acct.fixed_paid_paise > 0 OR v_acct.wallet_paid_paise > 0 THEN
    v_next_status := 'partially_paid';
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
    wallet_paid_at = CASE WHEN v_wallet_done AND NOT v_acct.is_full_month_opt_out THEN COALESCE(wallet_paid_at, now()) ELSE NULL END,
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
  v_fixed INTEGER := GREATEST(0, COALESCE(p_account.fixed_payable_paise, p_account.fixed_charge_paise - COALESCE(p_account.fixed_paid_paise, 0)));
  v_wallet INTEGER := CASE
    WHEN p_account.is_full_month_opt_out THEN 0
    ELSE GREATEST(0, COALESCE(p_account.wallet_payable_paise, p_account.base_food_wallet_paise - COALESCE(p_account.wallet_paid_paise, 0)))
  END;
BEGIN
  IF p_component NOT IN ('fixed_only', 'wallet_only', 'both') THEN
    RAISE EXCEPTION 'Invalid payment component: %', p_component USING ERRCODE = '22023';
  END IF;

  IF p_component = 'fixed_only' THEN
    IF v_fixed <= 0 THEN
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
    IF p_account.is_full_month_opt_out OR p_account.base_food_wallet_paise <= 0 THEN
      RAISE EXCEPTION 'Food wallet component is opted out for this billing month.'
        USING ERRCODE = '22023';
    END IF;
    IF v_wallet <= 0 THEN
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

  IF p_account.is_full_month_opt_out OR p_account.base_food_wallet_paise <= 0 THEN
    RAISE EXCEPTION 'Food wallet component is opted out for this month; select Fixed Charges option instead.'
      USING ERRCODE = '22023';
  END IF;
  IF v_fixed <= 0 OR v_wallet <= 0 THEN
    RAISE EXCEPTION 'One or both components are already paid or have zero balance due. Select the unpaid component separately.'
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
  SELECT * INTO v_existing FROM public.payment_receipts WHERE payment_id = p_payment.id;
  IF FOUND THEN RETURN v_existing; END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = p_payment.student_id;
  SELECT * INTO v_account FROM public.monthly_accounts WHERE id = p_payment.monthly_account_id FOR UPDATE;

  IF v_fixed_part = 0 AND v_wallet_part = 0 THEN
    IF v_comp = 'fixed_only' THEN
      v_fixed_part := p_payment.amount_paise;
    ELSIF v_comp = 'wallet_only' THEN
      v_wallet_part := p_payment.amount_paise;
    ELSE
      v_fixed_part := LEAST(p_payment.amount_paise, v_account.fixed_charge_paise);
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
    fixed_paid_paise = fixed_paid_paise + v_fixed_part,
    wallet_paid_paise = wallet_paid_paise + v_wallet_part
  WHERE id = v_account.id;

  PERFORM public.recompute_student_monthly_financials(p_payment.student_id, v_account.billing_month);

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

-- Update ensure_student_monthly_account to link fee_configuration_id + inherit excess carry-forward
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
    fee_configuration_id,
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
    v_fee.id,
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
-- 5. Recompute Financial Balances Using Dynamic Daily Snapshots + Paid Offsets
-- ----------------------------------------------------------------------------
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
  v_month_end DATE;
  v_expected_days INTEGER;
  v_approved_opt_days INTEGER;
  v_eligible_opt_credit INTEGER;
  v_disq_days INTEGER;
  v_is_opt_out BOOLEAN;
  v_opt_out_credit INTEGER;
  v_signed_fixed INTEGER;
  v_next_carried_out INTEGER;
  v_fee public.mess_fee_configurations;
BEGIN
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
    v_fee := public.resolve_fee_configuration_for_month(v_acct.billing_month);

    SELECT
      COUNT(*) FILTER (WHERE rr.status = 'approved'),
      COALESCE(SUM(COALESCE(rr.daily_rate_snapshot_paise, COALESCE(v_fee.daily_meal_price_paise, 10000)))
        FILTER (WHERE rr.status = 'approved' AND NOT COALESCE(rr.meal_consumed_disqualified, FALSE)), 0)::INTEGER,
      COUNT(*) FILTER (WHERE rr.status = 'approved' AND COALESCE(rr.meal_consumed_disqualified, FALSE))
    INTO v_approved_opt_days, v_eligible_opt_credit, v_disq_days
    FROM public.reduction_requests rr
    LEFT JOIN public.reduction_request_batches rrb ON rrb.id = rr.batch_id
    WHERE rr.student_id = p_student_id
      AND rr.requested_date >= v_acct.billing_month
      AND rr.requested_date <= v_month_end
      AND (
        rrb.is_full_month_opt_out = TRUE
        OR rr.applied_to_fixed_charge_month = v_acct.billing_month
      );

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
          COALESCE(SUM(COALESCE(daily_rate_snapshot_paise, COALESCE(v_fee.daily_meal_price_paise, 10000)))
            FILTER (WHERE status = 'approved' AND NOT COALESCE(meal_consumed_disqualified, FALSE)), 0)::INTEGER,
          COUNT(*) FILTER (WHERE status = 'approved' AND COALESCE(meal_consumed_disqualified, FALSE))
        INTO v_approved_opt_days, v_eligible_opt_credit, v_disq_days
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

    IF v_acct.is_full_month_opt_out THEN
      v_is_opt_out := TRUE;
    END IF;

    IF v_is_opt_out THEN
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

      v_opt_out_credit := COALESCE(v_eligible_opt_credit, 0);
    ELSE
      v_opt_out_credit := 0;
    END IF;

    -- Signed remaining fixed balance accounts for prior excess, opt-out offset, AND already verified fixed payments!
    v_signed_fixed := v_acct.fixed_charge_paise - v_prev_excess - v_opt_out_credit - COALESCE(v_acct.fixed_paid_paise, 0);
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

    v_prev_excess := v_next_carried_out;
  END LOOP;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Centralized Admin Fee Application RPC: Current Month OR Future Month
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_apply_mess_fee_configuration(
  p_fixed_charge_paise INTEGER,
  p_monthly_meal_allocation_paise INTEGER,
  p_daily_meal_price_paise INTEGER,
  p_apply_mode TEXT, -- 'current_month' | 'future_month'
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
  v_old_fixed INTEGER;
  v_old_wallet INTEGER;
  v_new_wallet INTEGER;
  v_fixed_delta INTEGER;
  v_wallet_delta INTEGER;
  v_accounts_updated INTEGER := 0;
  v_already_paid_count INTEGER := 0;
  v_pending_verif_count INTEGER := 0;
  v_unpaid_count INTEGER := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.' USING ERRCODE = '42501';
  END IF;

  IF p_fixed_charge_paise < 0 OR p_monthly_meal_allocation_paise < 0 OR p_daily_meal_price_paise <= 0 THEN
    RAISE EXCEPTION 'Invalid fee amounts: fixed/meal allocations must be >= 0 and daily meal price > 0.'
      USING ERRCODE = '22023';
  END IF;

  IF v_mode NOT IN ('current_month', 'future_month') THEN
    RAISE EXCEPTION 'Invalid application mode: %. Must be current_month or future_month.', v_mode
      USING ERRCODE = '22023';
  END IF;

  IF v_mode = 'current_month' THEN
    v_eff_month := v_current_ist_month;
  ELSE
    IF p_effective_from_month IS NULL THEN
      RAISE EXCEPTION 'An effective future month is required.' USING ERRCODE = '22023';
    END IF;
    v_eff_month := date_trunc('month', p_effective_from_month)::date;
    IF v_eff_month <= v_current_ist_month THEN
      RAISE EXCEPTION 'Future fee changes must start strictly after % (choose Current Month option to revise the active cycle).',
        to_char(v_current_ist_month, 'Mon YYYY')
        USING ERRCODE = '22023';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.monthly_accounts WHERE billing_month >= v_eff_month
    ) OR EXISTS (
      SELECT 1 FROM public.billing_cycles WHERE billing_month >= v_eff_month
    ) THEN
      RAISE EXCEPTION 'Cannot schedule effective date %: billing accounts already exist for or beyond this period.',
        to_char(v_eff_month, 'Mon YYYY')
        USING ERRCODE = '23505';
    END IF;
  END IF;

  -- Lock & resolve prior active configuration for delta history
  SELECT * INTO v_prev
  FROM public.mess_fee_configurations
  WHERE is_active_version = TRUE
    AND effective_from <= v_eff_month
    AND (effective_to IS NULL OR effective_to >= v_eff_month)
  ORDER BY effective_from DESC, created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF v_prev.effective_from = v_eff_month THEN
      UPDATE public.mess_fee_configurations
      SET is_active_version = FALSE,
          effective_to = v_prev.effective_from
      WHERE id = v_prev.id;
    ELSE
      UPDATE public.mess_fee_configurations
      SET effective_to = (v_eff_month - INTERVAL '1 month')::date
      WHERE id = v_prev.id;
    END IF;

    v_fixed_diff := p_fixed_charge_paise - v_prev.fixed_charge_paise;
    v_meal_diff := p_monthly_meal_allocation_paise - v_prev.monthly_meal_allocation_paise;
    v_daily_diff := p_daily_meal_price_paise - v_prev.daily_meal_price_paise;
    v_total_diff := (p_fixed_charge_paise + p_monthly_meal_allocation_paise) - v_prev.total_monthly_fee_paise;
  END IF;

  -- Deactivate any other overlapping active versions for >= v_eff_month
  UPDATE public.mess_fee_configurations
  SET is_active_version = FALSE
  WHERE effective_from >= v_eff_month
    AND is_active_version = TRUE;

  INSERT INTO public.mess_fee_configurations (
    fixed_charge_paise,
    monthly_meal_allocation_paise,
    daily_meal_price_paise,
    effective_from,
    effective_to,
    application_scope,
    is_active_version,
    previous_fixed_charge_paise,
    previous_monthly_meal_allocation_paise,
    previous_daily_meal_price_paise,
    previous_total_monthly_fee_paise,
    fixed_diff_paise,
    meal_diff_paise,
    daily_diff_paise,
    total_diff_paise,
    change_reason,
    created_by
  )
  VALUES (
    p_fixed_charge_paise,
    p_monthly_meal_allocation_paise,
    p_daily_meal_price_paise,
    v_eff_month,
    NULL,
    v_mode,
    TRUE,
    v_prev.fixed_charge_paise,
    v_prev.monthly_meal_allocation_paise,
    v_prev.daily_meal_price_paise,
    v_prev.total_monthly_fee_paise,
    v_fixed_diff,
    v_meal_diff,
    v_daily_diff,
    v_total_diff,
    v_clean_reason,
    v_admin_id
  )
  RETURNING * INTO v_created;

  -- If applied to Current Month: synchronize current month's student accounts
  -- while strictly preserving verified payments & previously issued receipts.
  IF v_mode = 'current_month' THEN
    FOR v_acct IN
      SELECT *
      FROM public.monthly_accounts
      WHERE billing_month = v_current_ist_month
      ORDER BY student_id ASC
      FOR UPDATE
    LOOP
      v_old_fixed := v_acct.fixed_charge_paise;
      v_old_wallet := v_acct.base_food_wallet_paise;
      v_new_wallet := CASE WHEN v_acct.is_full_month_opt_out THEN 0 ELSE p_monthly_meal_allocation_paise END;

      v_fixed_delta := p_fixed_charge_paise - v_old_fixed;
      v_wallet_delta := v_new_wallet - v_old_wallet;

      IF v_acct.payment_status = 'paid' THEN
        v_already_paid_count := v_already_paid_count + 1;
      ELSIF v_acct.payment_status = 'pending_verification' THEN
        v_pending_verif_count := v_pending_verif_count + 1;
      ELSE
        v_unpaid_count := v_unpaid_count + 1;
      END IF;

      UPDATE public.monthly_accounts
      SET
        fee_configuration_id = v_created.id,
        fixed_charge_paise = p_fixed_charge_paise,
        base_food_wallet_paise = v_new_wallet
      WHERE id = v_acct.id;

      IF v_fixed_delta <> 0 THEN
        INSERT INTO public.wallet_transactions (
          student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
        )
        VALUES (
          v_acct.student_id,
          v_acct.id,
          'fee_revision_fixed',
          -v_fixed_delta,
          'Current-month fixed fee revision (' || to_char(v_current_ist_month, 'Mon YYYY') || ': ₹'
            || (v_old_fixed / 100)::text || ' → ₹' || (p_fixed_charge_paise / 100)::text || ')',
          v_created.id
        )
        ON CONFLICT (monthly_account_id, reference_id)
          WHERE transaction_type = 'fee_revision_fixed' AND reference_id IS NOT NULL
        DO NOTHING;
      END IF;

      IF v_wallet_delta <> 0 THEN
        INSERT INTO public.wallet_transactions (
          student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
        )
        VALUES (
          v_acct.student_id,
          v_acct.id,
          'fee_revision_wallet',
          v_wallet_delta,
          'Current-month food wallet revision (' || to_char(v_current_ist_month, 'Mon YYYY') || ': ₹'
            || (v_old_wallet / 100)::text || ' → ₹' || (v_new_wallet / 100)::text || ')',
          v_created.id
        )
        ON CONFLICT (monthly_account_id, reference_id)
          WHERE transaction_type = 'fee_revision_wallet' AND reference_id IS NOT NULL
        DO NOTHING;
      END IF;

      PERFORM public.recompute_student_monthly_financials(v_acct.student_id, v_current_ist_month);
      v_accounts_updated := v_accounts_updated + 1;
    END LOOP;
  END IF;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    CASE WHEN v_mode = 'current_month' THEN 'apply_current_month_fee_change' ELSE 'schedule_mess_fee_change' END,
    'mess_fee_configurations',
    v_created.id,
    jsonb_build_object(
      'application_scope', v_mode,
      'effective_from', v_eff_month,
      'fixed_charge_paise', p_fixed_charge_paise,
      'monthly_meal_allocation_paise', p_monthly_meal_allocation_paise,
      'daily_meal_price_paise', p_daily_meal_price_paise,
      'total_monthly_fee_paise', v_created.total_monthly_fee_paise,
      'accounts_synchronized', v_accounts_updated,
      'already_paid_accounts', v_already_paid_count,
      'pending_verification_accounts', v_pending_verif_count,
      'unpaid_accounts', v_unpaid_count,
      'change_reason', v_clean_reason
    )
  );

  RETURN jsonb_build_object(
    'configuration', row_to_json(v_created),
    'accounts_synchronized', v_accounts_updated,
    'already_paid_accounts', v_already_paid_count,
    'pending_verification_accounts', v_pending_verif_count,
    'unpaid_accounts', v_unpaid_count
  );
END;
$$;

-- Preserve backwards-compatible signature delegating to the centralized handler
CREATE OR REPLACE FUNCTION public.admin_schedule_mess_fee_change(
  p_fixed_charge_paise INTEGER,
  p_monthly_meal_allocation_paise INTEGER,
  p_daily_meal_price_paise INTEGER,
  p_effective_from_month DATE,
  p_change_reason TEXT DEFAULT NULL
)
RETURNS public.mess_fee_configurations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_res JSONB;
  v_cfg public.mess_fee_configurations;
BEGIN
  v_res := public.admin_apply_mess_fee_configuration(
    p_fixed_charge_paise,
    p_monthly_meal_allocation_paise,
    p_daily_meal_price_paise,
    'future_month',
    p_effective_from_month,
    p_change_reason
  );

  SELECT * INTO v_cfg
  FROM public.mess_fee_configurations
  WHERE id = ((v_res->'configuration'->>'id')::uuid);

  RETURN v_cfg;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_apply_mess_fee_configuration(INTEGER, INTEGER, INTEGER, TEXT, DATE, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_apply_mess_fee_configuration(INTEGER, INTEGER, INTEGER, TEXT, DATE, TEXT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Dynamic Daily Meal Price in Mess Reduction & Attendance Reversal RPCs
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
  v_fee_for_date public.mess_fee_configurations;
  v_potential_total_paise INTEGER := 0;
  v_first_daily_rate INTEGER := 10000;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Only active student accounts may submit mess reduction requests.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT COALESCE(p_rules_accepted, FALSE) THEN
    RAISE EXCEPTION 'You must confirm that you will not consume meals and accept the mess reduction rules.'
      USING ERRCODE = '22023';
  END IF;

  SELECT active_rules_version INTO v_active_rules_version FROM public.portal_settings WHERE id = 1;
  IF COALESCE(p_rules_version, '') <> COALESCE(v_active_rules_version, '2026.1') THEN
    RAISE EXCEPTION 'Outdated rules version (%). Please review and accept the current rules (%).',
      p_rules_version, v_active_rules_version
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_reason IS NOT NULL AND char_length(v_clean_reason) > 400 THEN
    RAISE EXCEPTION 'Reason must be 400 characters or fewer.' USING ERRCODE = '22023';
  END IF;

  IF p_from_date IS NULL OR p_to_date IS NULL THEN
    RAISE EXCEPTION 'Both From Date and To Date are required.' USING ERRCODE = '22023';
  END IF;

  IF p_from_date <= v_today_ist THEN
    RAISE EXCEPTION 'Deadline passed: From Date (%) must be tomorrow or later in IST (current IST date: %).',
      to_char(p_from_date, 'DD Mon YYYY'), to_char(v_today_ist, 'YYYY-MM-DD')
      USING ERRCODE = '22023';
  END IF;

  IF p_to_date < p_from_date THEN
    RAISE EXCEPTION 'To Date cannot be earlier than From Date.' USING ERRCODE = '22023';
  END IF;

  v_total_days := (p_to_date - p_from_date + 1);
  IF v_total_days < 1 OR v_total_days > 31 THEN
    RAISE EXCEPTION 'A single reduction range must cover between 1 and 31 days (received % days).',
      v_total_days
      USING ERRCODE = '22023';
  END IF;

  SELECT string_agg(to_char(blocked_date, 'DD Mon YYYY'), ', ' ORDER BY blocked_date)
  INTO v_blocked_dates
  FROM public.reduction_blocked_dates
  WHERE blocked_date BETWEEN p_from_date AND p_to_date;

  IF v_blocked_dates IS NOT NULL THEN
    RAISE EXCEPTION 'Blocked dates in range (%): the Mess Committee has disabled reductions on these dates.',
      v_blocked_dates
      USING ERRCODE = '22023';
  END IF;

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

  v_first_daily_rate := COALESCE((public.resolve_fee_configuration_for_month(date_trunc('month', p_from_date)::date)).daily_meal_price_paise, 10000);

  v_cur_date := p_from_date;
  WHILE v_cur_date <= p_to_date LOOP
    v_fee_for_date := public.resolve_fee_configuration_for_month(date_trunc('month', v_cur_date)::date);
    v_potential_total_paise := v_potential_total_paise + COALESCE(v_fee_for_date.daily_meal_price_paise, 10000);
    v_cur_date := v_cur_date + 1;
  END LOOP;

  v_seq := nextval('public.reduction_batch_seq');
  v_code := 'RED-' || to_char(v_today_ist, 'YYYYMM') || '-' || lpad(v_seq::text, 5, '0');

  INSERT INTO public.reduction_request_batches (
    request_code,
    student_id,
    from_date,
    to_date,
    total_days,
    daily_rate_snapshot_paise,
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
    v_first_daily_rate,
    v_potential_total_paise,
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
    v_fee_for_date := public.resolve_fee_configuration_for_month(date_trunc('month', v_cur_date)::date);

    INSERT INTO public.reduction_requests (
      batch_id,
      student_id,
      requested_date,
      daily_rate_snapshot_paise,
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
      COALESCE(v_fee_for_date.daily_meal_price_paise, 10000),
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
    student_id, batch_id, notification_type, title, message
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
        || ') submitted. Upon approval, your base food wallet allocation for that month is opted out and credits offset your fixed charge.'
      ELSE
        v_total_days || ' day(s) from ' || to_char(p_from_date, 'DD Mon YYYY') || ' to ' || to_char(p_to_date, 'DD Mon YYYY')
        || ' queued for Mess Committee verification (potential ₹' || (v_potential_total_paise / 100) || ').'
    END
  );

  RETURN jsonb_build_object(
    'batch', row_to_json(v_batch),
    'dates', v_created_rows
  );
END;
$$;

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
  v_updated public.reduction_requests;
  v_dest_month DATE;
  v_dest_account public.monthly_accounts;
  v_clean_rejection TEXT := trim(COALESCE(p_rejection_reason, ''));
  v_clean_note TEXT := NULLIF(trim(COALESCE(p_admin_note, '')), '');
  v_rate_paise INTEGER;
  v_fee_for_date public.mess_fee_configurations;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may review reduction requests.'
      USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid decision (%). Must be approved or rejected.', p_decision
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_req FROM public.reduction_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reduction request not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_req.student_id = v_admin_id THEN
    RAISE EXCEPTION 'Security violation: self-approval is forbidden.' USING ERRCODE = '42501';
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'This request has already been % and cannot be processed twice.', v_req.status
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
    WHERE id = p_request_id
    RETURNING * INTO v_updated;

    INSERT INTO public.admin_audit_logs (
      acting_admin_id, action, target_table, target_id, metadata
    )
    VALUES (
      v_admin_id,
      'reject_reduction_request',
      'reduction_requests',
      v_updated.id,
      jsonb_build_object(
        'student_id', v_updated.student_id,
        'requested_date', v_updated.requested_date,
        'rejection_reason', v_clean_rejection
      )
    );

    INSERT INTO public.student_notifications (
      student_id, batch_id, reduction_request_id, notification_type, title, message
    )
    VALUES (
      v_updated.student_id,
      v_updated.batch_id,
      v_updated.id,
      'reduction_rejected',
      'Mess reduction date rejected',
      'Your request for ' || to_char(v_updated.requested_date, 'DD Mon YYYY') || ' was rejected: ' || v_clean_rejection
    );

    RETURN v_updated;
  END IF;

  -- Lock applicable daily meal price snapshot at approval time (never retroactively altered later)
  v_fee_for_date := public.resolve_fee_configuration_for_month(date_trunc('month', v_req.requested_date)::date);
  v_rate_paise := COALESCE(v_fee_for_date.daily_meal_price_paise, v_req.daily_rate_snapshot_paise, 10000);

  v_dest_month := public.resolve_credit_billing_month(v_req.requested_date, now());
  v_dest_account := public.ensure_student_monthly_account(v_req.student_id, v_dest_month);

  INSERT INTO public.wallet_transactions (
    student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
  )
  VALUES (
    v_req.student_id,
    v_dest_account.id,
    'reduction_credit',
    v_rate_paise,
    'Approved 1-day mess reduction credit for ' || to_char(v_req.requested_date, 'DD Mon YYYY')
      || ' (@ ₹' || (v_rate_paise / 100)::text || '/day → ' || to_char(v_dest_month, 'Mon YYYY') || ' food wallet)',
    v_req.id
  );

  UPDATE public.monthly_accounts
  SET reduction_credit_paise = reduction_credit_paise + v_rate_paise
  WHERE id = v_dest_account.id;

  UPDATE public.reduction_requests
  SET status = 'approved',
      daily_rate_snapshot_paise = v_rate_paise,
      reviewed_by = v_admin_id,
      reviewed_at = now(),
      rejection_reason = NULL,
      admin_note = COALESCE(v_clean_note, admin_note)
  WHERE id = p_request_id
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    'approve_reduction_request',
    'reduction_requests',
    v_updated.id,
    jsonb_build_object(
      'student_id', v_updated.student_id,
      'requested_date', v_updated.requested_date,
      'credit_paise', v_rate_paise,
      'daily_rate_snapshot_paise', v_rate_paise,
      'destination_billing_month', v_dest_month,
      'monthly_account_id', v_dest_account.id
    )
  );

  INSERT INTO public.student_notifications (
    student_id, batch_id, reduction_request_id, notification_type, title, message
  )
  VALUES (
    v_updated.student_id,
    v_updated.batch_id,
    v_updated.id,
    'reduction_approved',
    'Mess reduction approved (+₹' || (v_rate_paise / 100)::text || ')',
    'Approved reduction for ' || to_char(v_updated.requested_date, 'DD Mon YYYY')
      || '. ₹' || (v_rate_paise / 100)::text || ' credited to your ' || to_char(v_dest_month, 'Mon YYYY') || ' food wallet.'
  );

  RETURN v_updated;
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
  v_total_credited_paise INTEGER := 0;
  v_rate_paise INTEGER;
  v_fee_for_date public.mess_fee_configurations;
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

  SELECT * INTO v_batch FROM public.reduction_request_batches WHERE id = p_batch_id FOR UPDATE;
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
    WHERE batch_id = p_batch_id AND status = 'pending';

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

  IF v_batch.is_full_month_opt_out OR public.is_full_calendar_month_range(v_batch.from_date, v_batch.to_date) THEN
    v_opt_out_month := COALESCE(v_batch.target_opt_out_month, date_trunc('month', v_batch.from_date)::date);
    v_opt_out_account := public.ensure_student_monthly_account(v_batch.student_id, v_opt_out_month);

    UPDATE public.reduction_request_batches
    SET is_full_month_opt_out = TRUE,
        target_opt_out_month = v_opt_out_month
    WHERE id = p_batch_id;

    FOR v_req IN
      SELECT * FROM public.reduction_requests
      WHERE batch_id = p_batch_id AND status = 'pending'
      ORDER BY requested_date ASC
      FOR UPDATE
    LOOP
      v_fee_for_date := public.resolve_fee_configuration_for_month(date_trunc('month', v_req.requested_date)::date);
      v_rate_paise := COALESCE(v_fee_for_date.daily_meal_price_paise, v_req.daily_rate_snapshot_paise, 10000);

      INSERT INTO public.wallet_transactions (
        student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
      )
      VALUES (
        v_req.student_id,
        v_opt_out_account.id,
        'fixed_charge_credit_adjustment',
        v_rate_paise,
        'Full-month opt-out credit for ' || to_char(v_req.requested_date, 'DD Mon YYYY')
          || ' [@ ₹' || (v_rate_paise / 100)::text || '/day, ' || v_batch.request_code || ']',
        v_req.id
      )
      ON CONFLICT DO NOTHING;

      UPDATE public.reduction_requests
      SET status = 'approved',
          daily_rate_snapshot_paise = v_rate_paise,
          reviewed_by = v_admin_id,
          reviewed_at = now(),
          rejection_reason = NULL,
          admin_note = COALESCE(v_clean_note, admin_note),
          applied_to_fixed_charge_month = v_opt_out_month
      WHERE id = v_req.id;

      v_processed_count := v_processed_count + 1;
      v_total_credited_paise := v_total_credited_paise + v_rate_paise;
    END LOOP;

    IF v_processed_count = 0 THEN
      RAISE EXCEPTION 'No pending dates found to approve inside batch %.', v_batch.request_code
        USING ERRCODE = '22023';
    END IF;

    UPDATE public.reduction_request_batches
    SET status = 'approved',
        potential_credit_paise = v_total_credited_paise,
        reviewed_by = v_admin_id,
        reviewed_at = now(),
        rejection_reason = NULL,
        admin_note = COALESCE(v_clean_note, admin_note)
    WHERE id = p_batch_id
    RETURNING * INTO v_updated;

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

  -- Partial Reduction Batch: snapshots each date's active daily_meal_price_paise -> next month wallet
  FOR v_req IN
    SELECT * FROM public.reduction_requests
    WHERE batch_id = p_batch_id AND status = 'pending'
    ORDER BY requested_date ASC
    FOR UPDATE
  LOOP
    v_fee_for_date := public.resolve_fee_configuration_for_month(date_trunc('month', v_req.requested_date)::date);
    v_rate_paise := COALESCE(v_fee_for_date.daily_meal_price_paise, v_req.daily_rate_snapshot_paise, 10000);
    v_dest_month := public.resolve_credit_billing_month(v_req.requested_date, now());
    v_dest_account := public.ensure_student_monthly_account(v_req.student_id, v_dest_month);

    INSERT INTO public.wallet_transactions (
      student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
    )
    VALUES (
      v_req.student_id,
      v_dest_account.id,
      'reduction_credit',
      v_rate_paise,
      'Approved 1-day mess reduction credit for ' || to_char(v_req.requested_date, 'DD Mon YYYY')
        || ' [@ ₹' || (v_rate_paise / 100)::text || '/day, ' || v_batch.request_code || '] (credited to '
        || to_char(v_dest_month, 'Mon YYYY') || ' food wallet)',
      v_req.id
    );

    UPDATE public.monthly_accounts
    SET reduction_credit_paise = reduction_credit_paise + v_rate_paise
    WHERE id = v_dest_account.id;

    UPDATE public.reduction_requests
    SET status = 'approved',
        daily_rate_snapshot_paise = v_rate_paise,
        reviewed_by = v_admin_id,
        reviewed_at = now(),
        rejection_reason = NULL,
        admin_note = COALESCE(v_clean_note, admin_note)
    WHERE id = v_req.id;

    v_processed_count := v_processed_count + 1;
    v_total_credited_paise := v_total_credited_paise + v_rate_paise;
  END LOOP;

  IF v_processed_count = 0 THEN
    RAISE EXCEPTION 'No pending dates found to approve inside batch %.', v_batch.request_code
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.reduction_request_batches
  SET status = 'approved',
      potential_credit_paise = v_total_credited_paise,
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
      'total_credit_paise', v_total_credited_paise,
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
    'Reduction approved: +₹' || (v_total_credited_paise / 100)::text || ' (' || v_updated.request_code || ')',
    v_processed_count || ' day(s) approved (' || to_char(v_updated.from_date, 'DD Mon') || ' – ' || to_char(v_updated.to_date, 'DD Mon YYYY')
      || '). ₹' || (v_total_credited_paise / 100)::text || ' added to your ' || COALESCE(v_alloc_summary, 'next month') || ' food wallet.'
  );

  RETURN v_updated;
END;
$$;

-- Update attendance conflict reconciler to reverse exact stored daily_rate_snapshot_paise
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
  v_reversal_paise INTEGER := 10000;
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
      v_reversal_paise := COALESCE(
        v_req.daily_rate_snapshot_paise,
        (public.resolve_fee_configuration_for_month(date_trunc('month', v_att_date)::date)).daily_meal_price_paise,
        10000
      );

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
          -v_reversal_paise,
          'Attendance punch on ' || to_char(v_att_date, 'DD Mon YYYY') || ' (disqualifies ₹' || (v_reversal_paise / 100)::text || ' full-month credit)',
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
          -v_reversal_paise,
          'Attendance punch on ' || to_char(v_att_date, 'DD Mon YYYY') || ' — ₹' || (v_reversal_paise / 100)::text || ' reduction credit reversed',
          v_req.id
        )
        RETURNING id INTO v_wt_id;

        UPDATE public.monthly_accounts
        SET reduction_credit_paise = GREATEST(0, reduction_credit_paise - v_reversal_paise),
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
        v_adj_type, v_reversal_paise, v_wt_id,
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
          || '. The ₹' || (v_reversal_paise / 100) || ' reduction credit for that date has been reversed.'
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

-- Refresh get_my_mess_history to use stored reduction daily_rate_snapshot_paise & paid deltas cleanly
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
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Unauthorized: active student session required.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public.ensure_student_monthly_account(v_uid, v_current_ist_month);
  v_curr_cfg := public.resolve_fee_configuration_for_month(v_current_ist_month);

  v_selected_month := COALESCE(date_trunc('month', p_billing_month)::date, v_current_ist_month);

  WITH approved_earned AS (
    SELECT
      date_trunc('month', requested_date)::date AS reduction_month,
      COALESCE(applied_to_fixed_charge_month, public.resolve_credit_billing_month(requested_date, reviewed_at)) AS applied_month,
      COUNT(*) FILTER (WHERE NOT COALESCE(meal_consumed_disqualified, FALSE))::INTEGER AS approved_days,
      COALESCE(SUM(COALESCE(daily_rate_snapshot_paise, COALESCE(v_curr_cfg.daily_meal_price_paise, 10000)))
        FILTER (WHERE NOT COALESCE(meal_consumed_disqualified, FALSE)), 0)::INTEGER AS earned_paise
    FROM public.reduction_requests
    WHERE student_id = v_uid
      AND status = 'approved'
    GROUP BY 1, 2
  ),
  wallet_adjustments AS (
    SELECT
      monthly_account_id,
      COALESCE(SUM(CASE WHEN transaction_type = 'adjustment' AND amount_paise < 0 THEN ABS(amount_paise) ELSE 0 END), 0)::INTEGER AS spent_paise,
      COALESCE(SUM(CASE WHEN transaction_type IN ('adjustment', 'fee_revision_wallet') THEN amount_paise ELSE 0 END), 0)::INTEGER AS adjustment_net_paise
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
      ae_curr.applied_month AS earned_credits_destination_month,
      COALESCE(ae_applied.approved_days, 0) AS applied_credit_source_days,
      ae_applied.reduction_month AS applied_credit_source_month,
      COALESCE(wa.spent_paise, 0) AS amount_spent_paise,
      GREATEST(0, ma.total_food_wallet_paise)::INTEGER AS remaining_wallet_paise,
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
      COALESCE(SUM(COALESCE(rr.daily_rate_snapshot_paise, COALESCE(v_curr_cfg.daily_meal_price_paise, 10000)))
        FILTER (WHERE NOT COALESCE(rr.meal_consumed_disqualified, FALSE)), 0)::INTEGER AS credit_earned_paise,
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
    'months', v_months_json,
    'transactions', v_tx_json,
    'payments', v_payments_json,
    'reduction_credits', v_credit_schedule_json
  );
END;
$$;

NOTIFY pgrst, 'reload schema';
