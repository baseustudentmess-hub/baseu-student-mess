-- ============================================================================
-- BASE University Student Mess Portal
-- Migration 0008: Mess Representative Benefits & Dynamic Fee Management
-- ============================================================================
-- Non-destructive extension preserving all existing invoices, verified
-- payments, wallet transactions, reduction credits, and audit history.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Mess Fee Configurations (Effective-Dated, Immutable History)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mess_fee_configurations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fixed_charge_paise INTEGER NOT NULL CHECK (fixed_charge_paise >= 0),
  monthly_meal_allocation_paise INTEGER NOT NULL CHECK (monthly_meal_allocation_paise >= 0),
  daily_meal_price_paise INTEGER NOT NULL CHECK (daily_meal_price_paise > 0),
  total_monthly_fee_paise INTEGER GENERATED ALWAYS AS (fixed_charge_paise + monthly_meal_allocation_paise) STORED,
  effective_from DATE NOT NULL CHECK (effective_from = date_trunc('month', effective_from)::date),
  effective_to DATE CHECK (effective_to IS NULL OR effective_to = date_trunc('month', effective_to)::date),
  previous_fixed_charge_paise INTEGER,
  previous_monthly_meal_allocation_paise INTEGER,
  previous_daily_meal_price_paise INTEGER,
  previous_total_monthly_fee_paise INTEGER,
  change_reason TEXT CHECK (change_reason IS NULL OR char_length(change_reason) <= 400),
  created_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_fee_cfg_window CHECK (effective_to IS NULL OR effective_to >= effective_from)
);

CREATE INDEX IF NOT EXISTS idx_fee_configs_effective
  ON public.mess_fee_configurations (effective_from DESC, created_at DESC);

-- Prevent any mutation of historical fee configuration snapshots once created
-- (except closing effective_to when scheduling a newer future configuration)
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

DROP TRIGGER IF EXISTS trg_guard_fee_config_history ON public.mess_fee_configurations;
CREATE TRIGGER trg_guard_fee_config_history
  BEFORE UPDATE OR DELETE ON public.mess_fee_configurations
  FOR EACH ROW EXECUTE FUNCTION public.guard_fee_config_history();

-- Seed baseline ₹1,700 fixed + ₹3,000 meal allocation + ₹100 daily rate = ₹4,700
INSERT INTO public.mess_fee_configurations (
  fixed_charge_paise,
  monthly_meal_allocation_paise,
  daily_meal_price_paise,
  effective_from,
  change_reason
)
SELECT 170000, 300000, 10000, DATE '2026-01-01', 'Initial BASE University Mess Fee Configuration'
WHERE NOT EXISTS (SELECT 1 FROM public.mess_fee_configurations);

-- Helper function: resolve applicable fee configuration for any billing month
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
  WHERE effective_from <= v_month
    AND (effective_to IS NULL OR effective_to >= v_month)
  ORDER BY effective_from DESC, created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    -- Fallback to earliest seeded configuration if querying a month earlier than 2026-01-01
    SELECT * INTO v_cfg
    FROM public.mess_fee_configurations
    ORDER BY effective_from ASC, created_at ASC
    LIMIT 1;
  END IF;

  RETURN v_cfg;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Extend monthly_accounts & wallet_transactions Non-Destructively
-- ----------------------------------------------------------------------------
-- Allow monthly_accounts to hold dynamic future fee figures & Rep benefits
ALTER TABLE public.monthly_accounts
  DROP CONSTRAINT IF EXISTS monthly_accounts_fixed_charge_paise_check,
  DROP CONSTRAINT IF EXISTS monthly_accounts_base_food_wallet_paise_check,
  DROP CONSTRAINT IF EXISTS chk_monthly_accounts_fixed_nonneg,
  DROP CONSTRAINT IF EXISTS chk_monthly_accounts_base_nonneg;

ALTER TABLE public.monthly_accounts
  ADD CONSTRAINT chk_monthly_accounts_fixed_nonneg CHECK (fixed_charge_paise >= 0),
  ADD CONSTRAINT chk_monthly_accounts_base_nonneg CHECK (base_food_wallet_paise >= 0);

ALTER TABLE public.monthly_accounts
  ADD COLUMN IF NOT EXISTS representative_benefit_paise INTEGER NOT NULL DEFAULT 0
    CHECK (representative_benefit_paise >= 0);

-- Safely rebuild total_food_wallet_paise generated column to include representative_benefit_paise
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'monthly_accounts'
      AND column_name = 'total_food_wallet_paise'
  ) THEN
    ALTER TABLE public.monthly_accounts DROP COLUMN total_food_wallet_paise;
  END IF;
END $$;

ALTER TABLE public.monthly_accounts
  ADD COLUMN total_food_wallet_paise INTEGER
  GENERATED ALWAYS AS (base_food_wallet_paise + reduction_credit_paise + representative_benefit_paise) STORED;

-- Allow 'representative_benefit' in wallet_transactions + unique credit reference guard
ALTER TABLE public.wallet_transactions
  DROP CONSTRAINT IF EXISTS wallet_transactions_transaction_type_check;

ALTER TABLE public.wallet_transactions
  ADD CONSTRAINT wallet_transactions_transaction_type_check
    CHECK (transaction_type IN ('fixed_charge', 'base_wallet', 'reduction_credit', 'representative_benefit', 'adjustment'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_tx_rep_benefit
  ON public.wallet_transactions (reference_id)
  WHERE transaction_type = 'representative_benefit' AND reference_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 3. Mess Representatives & Representative Benefit Transactions
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mess_representatives (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  benefit_frequency TEXT NOT NULL CHECK (benefit_frequency IN ('one_time', 'monthly')),
  assigned_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  revoked_at TIMESTAMPTZ,
  revocation_reason TEXT CHECK (revocation_reason IS NULL OR char_length(revocation_reason) <= 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_rep_revoked_consistency CHECK (
    (status = 'active' AND revoked_at IS NULL AND revoked_by IS NULL)
    OR (status = 'revoked' AND revoked_at IS NOT NULL AND revoked_by IS NOT NULL)
  )
);

-- A student may have at most ONE active representative designation at a time
CREATE UNIQUE INDEX IF NOT EXISTS uq_mess_rep_active_student
  ON public.mess_representatives (student_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_mess_rep_student_assigned
  ON public.mess_representatives (student_id, assigned_at DESC);

DROP TRIGGER IF EXISTS trg_mess_representatives_updated_at ON public.mess_representatives;
CREATE TRIGGER trg_mess_representatives_updated_at
  BEFORE UPDATE ON public.mess_representatives
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.representative_benefit_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  representative_id UUID NOT NULL REFERENCES public.mess_representatives(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  monthly_account_id UUID NOT NULL REFERENCES public.monthly_accounts(id) ON DELETE RESTRICT,
  billing_month DATE NOT NULL CHECK (billing_month = date_trunc('month', billing_month)::date),
  benefit_period TEXT NOT NULL, -- 'YYYY-MM-01' for monthly, 'one_time:<rep_id>' for one_time
  benefit_days INTEGER NOT NULL DEFAULT 10 CHECK (benefit_days = 10),
  daily_meal_price_snapshot_paise INTEGER NOT NULL CHECK (daily_meal_price_snapshot_paise > 0),
  amount_paise INTEGER NOT NULL CHECK (amount_paise = benefit_days * daily_meal_price_snapshot_paise),
  description TEXT NOT NULL,
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_rep_benefit_period UNIQUE (representative_id, benefit_period),
  CONSTRAINT uq_rep_student_month_benefit UNIQUE (student_id, billing_month)
);

CREATE INDEX IF NOT EXISTS idx_rep_benefits_student_created
  ON public.representative_benefit_transactions (student_id, created_at DESC);

-- Prevent overwriting or deleting historical benefit snapshot records
DROP TRIGGER IF EXISTS trg_rep_benefits_append_only ON public.representative_benefit_transactions;
CREATE TRIGGER trg_rep_benefits_append_only
  BEFORE UPDATE OR DELETE ON public.representative_benefit_transactions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- ----------------------------------------------------------------------------
-- 4. RLS Policies for Mess Rep & Fee Management Tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.mess_fee_configurations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mess_representatives ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.representative_benefit_transactions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.mess_fee_configurations FROM anon, authenticated;
REVOKE ALL ON public.mess_representatives FROM anon, authenticated;
REVOKE ALL ON public.representative_benefit_transactions FROM anon, authenticated;

GRANT SELECT ON public.mess_fee_configurations TO authenticated;
GRANT SELECT ON public.mess_representatives TO authenticated;
GRANT SELECT ON public.representative_benefit_transactions TO authenticated;

DROP POLICY IF EXISTS fee_configs_read_authenticated ON public.mess_fee_configurations;
CREATE POLICY fee_configs_read_authenticated
  ON public.mess_fee_configurations
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin() OR public.is_active_student());

DROP POLICY IF EXISTS mess_rep_student_select_own ON public.mess_representatives;
CREATE POLICY mess_rep_student_select_own
  ON public.mess_representatives
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() AND public.is_active_student());

DROP POLICY IF EXISTS mess_rep_admin_select_all ON public.mess_representatives;
CREATE POLICY mess_rep_admin_select_all
  ON public.mess_representatives
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

DROP POLICY IF EXISTS rep_benefits_student_select_own ON public.representative_benefit_transactions;
CREATE POLICY rep_benefits_student_select_own
  ON public.representative_benefit_transactions
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() AND public.is_active_student());

DROP POLICY IF EXISTS rep_benefits_admin_select_all ON public.representative_benefit_transactions;
CREATE POLICY rep_benefits_admin_select_all
  ON public.representative_benefit_transactions
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

-- ----------------------------------------------------------------------------
-- 5. Internal Atomic Helper: Issue Single Representative Benefit Credit
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_issue_rep_benefit(
  p_rep_id UUID,
  p_billing_month DATE,
  p_benefit_period TEXT,
  p_actor_id UUID
)
RETURNS public.representative_benefit_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rep public.mess_representatives;
  v_month DATE := date_trunc('month', p_billing_month)::date;
  v_fee public.mess_fee_configurations;
  v_account public.monthly_accounts;
  v_benefit_paise INTEGER;
  v_benefit_row public.representative_benefit_transactions;
  v_desc TEXT;
BEGIN
  SELECT * INTO v_rep
  FROM public.mess_representatives
  WHERE id = p_rep_id
  FOR UPDATE;

  IF NOT FOUND OR v_rep.status <> 'active' THEN
    RAISE EXCEPTION 'Representative designation is not active.' USING ERRCODE = '22023';
  END IF;

  v_fee := public.resolve_fee_configuration_for_month(v_month);
  v_benefit_paise := 10 * COALESCE(v_fee.daily_meal_price_paise, 10000);
  v_account := public.ensure_student_monthly_account(v_rep.student_id, v_month);

  v_desc := '10-day Mess Representative benefit (' || to_char(v_month, 'Mon YYYY')
    || ' @ ₹' || ((COALESCE(v_fee.daily_meal_price_paise, 10000)) / 100)::text || '/day)';

  INSERT INTO public.representative_benefit_transactions (
    representative_id,
    student_id,
    monthly_account_id,
    billing_month,
    benefit_period,
    benefit_days,
    daily_meal_price_snapshot_paise,
    amount_paise,
    description,
    created_by
  )
  VALUES (
    v_rep.id,
    v_rep.student_id,
    v_account.id,
    v_month,
    p_benefit_period,
    10,
    COALESCE(v_fee.daily_meal_price_paise, 10000),
    v_benefit_paise,
    v_desc,
    p_actor_id
  )
  RETURNING * INTO v_benefit_row;

  -- Food Wallet ONLY — never modifies fixed_charge_paise or amount_payable_paise
  INSERT INTO public.wallet_transactions (
    student_id,
    monthly_account_id,
    transaction_type,
    amount_paise,
    description,
    reference_id
  )
  VALUES (
    v_rep.student_id,
    v_account.id,
    'representative_benefit',
    v_benefit_paise,
    v_desc || ' [' || v_rep.benefit_frequency || ']',
    v_benefit_row.id
  );

  UPDATE public.monthly_accounts
  SET representative_benefit_paise = representative_benefit_paise + v_benefit_paise
  WHERE id = v_account.id;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    p_actor_id,
    'credit_representative_benefit',
    'representative_benefit_transactions',
    v_benefit_row.id,
    jsonb_build_object(
      'student_id', v_rep.student_id,
      'representative_id', v_rep.id,
      'billing_month', v_month,
      'benefit_period', p_benefit_period,
      'daily_meal_price_snapshot_paise', v_benefit_row.daily_meal_price_snapshot_paise,
      'amount_paise', v_benefit_paise
    )
  );

  RETURN v_benefit_row;
END;
$$;

REVOKE ALL ON FUNCTION public.internal_issue_rep_benefit(UUID, DATE, TEXT, UUID) FROM PUBLIC;

-- ----------------------------------------------------------------------------
-- 6. Upgrade ensure_student_monthly_account & admin_generate_monthly_billing
--    to Read Dynamic Effective Fee Configs
-- ----------------------------------------------------------------------------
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
  v_account public.monthly_accounts;
  v_inserted_rows INTEGER := 0;
BEGIN
  v_fee := public.resolve_fee_configuration_for_month(v_month);
  v_fixed := COALESCE(v_fee.fixed_charge_paise, 170000);
  v_wallet := COALESCE(v_fee.monthly_meal_allocation_paise, 300000);

  INSERT INTO public.monthly_accounts (
    student_id,
    billing_month,
    fixed_charge_paise,
    base_food_wallet_paise,
    reduction_credit_paise,
    representative_benefit_paise
  )
  VALUES (
    p_student_id,
    v_month,
    v_fixed,
    v_wallet,
    0,
    0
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
      student_id,
      monthly_account_id,
      transaction_type,
      amount_paise,
      description,
      reference_id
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
  END IF;

  RETURN v_account;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_generate_monthly_billing(
  p_billing_month DATE,
  p_due_date DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_month DATE := date_trunc('month', p_billing_month)::date;
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_student RECORD;
  v_rep RECORD;
  v_existed BOOLEAN;
  v_created_count INTEGER := 0;
  v_total_students INTEGER := 0;
  v_rep_credits_issued INTEGER := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may generate monthly billing.'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.billing_cycles (billing_month, due_date, generated_by)
  VALUES (v_month, p_due_date, v_admin_id)
  ON CONFLICT (billing_month) DO UPDATE
    SET due_date = COALESCE(EXCLUDED.due_date, public.billing_cycles.due_date),
        generated_by = v_admin_id;

  FOR v_student IN
    SELECT id FROM public.profiles
    WHERE role = 'student' AND account_status = 'active'
  LOOP
    v_total_students := v_total_students + 1;

    SELECT EXISTS (
      SELECT 1 FROM public.monthly_accounts
      WHERE student_id = v_student.id AND billing_month = v_month
    ) INTO v_existed;

    PERFORM public.ensure_student_monthly_account(v_student.id, v_month);

    IF p_due_date IS NOT NULL THEN
      UPDATE public.monthly_accounts
      SET due_date = p_due_date
      WHERE student_id = v_student.id AND billing_month = v_month;
    END IF;

    IF NOT v_existed THEN
      v_created_count := v_created_count + 1;
    END IF;
  END LOOP;

  -- Idempotently credit active 'monthly' Mess Representatives when generating current/future months
  IF v_month >= v_current_ist_month THEN
    FOR v_rep IN
      SELECT mr.*
      FROM public.mess_representatives mr
      JOIN public.profiles p ON p.id = mr.student_id
      WHERE mr.status = 'active'
        AND mr.benefit_frequency = 'monthly'
        AND p.role = 'student'
        AND p.account_status = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM public.representative_benefit_transactions rbt
          WHERE rbt.representative_id = mr.id
            AND rbt.benefit_period = to_char(v_month, 'YYYY-MM-01')
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.representative_benefit_transactions rbt
          WHERE rbt.student_id = mr.student_id
            AND rbt.billing_month = v_month
        )
    LOOP
      PERFORM public.internal_issue_rep_benefit(
        v_rep.id,
        v_month,
        to_char(v_month, 'YYYY-MM-01'),
        v_admin_id
      );
      v_rep_credits_issued := v_rep_credits_issued + 1;
    END LOOP;
  END IF;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id,
    action,
    target_table,
    target_id,
    metadata
  )
  VALUES (
    v_admin_id,
    'generate_monthly_billing',
    'billing_cycles',
    NULL,
    jsonb_build_object(
      'billing_month', v_month,
      'due_date', p_due_date,
      'active_students_scanned', v_total_students,
      'new_accounts_created', v_created_count,
      'rep_benefits_credited', v_rep_credits_issued
    )
  );

  RETURN jsonb_build_object(
    'billing_month', v_month,
    'due_date', p_due_date,
    'active_students', v_total_students,
    'new_accounts_created', v_created_count,
    'rep_benefits_credited', v_rep_credits_issued
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Admin RPCs: Mess Representative Assignment, Monthly Credit & Revocation
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_assign_mess_representative(
  p_student_id UUID,
  p_benefit_frequency TEXT,
  p_issue_initial_benefit BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_student public.profiles;
  v_rep public.mess_representatives;
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_period TEXT;
  v_benefit public.representative_benefit_transactions;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.' USING ERRCODE = '42501';
  END IF;

  IF p_benefit_frequency NOT IN ('one_time', 'monthly') THEN
    RAISE EXCEPTION 'Invalid benefit frequency: %', p_benefit_frequency USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_student
  FROM public.profiles
  WHERE id = p_student_id
    AND role = 'student'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student profile not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_student.account_status <> 'active' THEN
    RAISE EXCEPTION 'Only active student accounts can be designated as Mess Representative.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.mess_representatives
    WHERE student_id = p_student_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'This student already holds an active Mess Representative designation.'
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.mess_representatives (
    student_id,
    status,
    benefit_frequency,
    assigned_by,
    assigned_at
  )
  VALUES (
    p_student_id,
    'active',
    p_benefit_frequency,
    v_admin_id,
    now()
  )
  RETURNING * INTO v_rep;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    'assign_mess_representative',
    'mess_representatives',
    v_rep.id,
    jsonb_build_object(
      'student_id', p_student_id,
      'benefit_frequency', p_benefit_frequency
    )
  );

  IF COALESCE(p_issue_initial_benefit, TRUE) THEN
    v_period := CASE
      WHEN p_benefit_frequency = 'one_time' THEN 'one_time:' || v_rep.id::text
      ELSE to_char(v_current_ist_month, 'YYYY-MM-01')
    END;

    v_benefit := public.internal_issue_rep_benefit(
      v_rep.id,
      v_current_ist_month,
      v_period,
      v_admin_id
    );
  END IF;

  RETURN jsonb_build_object(
    'representative', row_to_json(v_rep),
    'initial_benefit', CASE WHEN v_benefit.id IS NOT NULL THEN row_to_json(v_benefit) ELSE NULL END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_issue_monthly_rep_benefit(
  p_representative_id UUID,
  p_billing_month DATE DEFAULT NULL
)
RETURNS public.representative_benefit_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_target_month DATE := COALESCE(date_trunc('month', p_billing_month)::date, v_current_ist_month);
  v_rep public.mess_representatives;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_rep
  FROM public.mess_representatives
  WHERE id = p_representative_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Representative record not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_rep.status <> 'active' THEN
    RAISE EXCEPTION 'Representative designation is revoked; future benefits are stopped.'
      USING ERRCODE = '22023';
  END IF;

  IF v_rep.benefit_frequency <> 'monthly' THEN
    RAISE EXCEPTION 'One-time representative designation cannot receive recurring monthly credits.'
      USING ERRCODE = '22023';
  END IF;

  IF v_target_month < v_current_ist_month THEN
    RAISE EXCEPTION 'Cannot credit representative benefits into past closed billing months.'
      USING ERRCODE = '22023';
  END IF;

  RETURN public.internal_issue_rep_benefit(
    v_rep.id,
    v_target_month,
    to_char(v_target_month, 'YYYY-MM-01'),
    v_admin_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_revoke_mess_representative(
  p_representative_id UUID,
  p_revocation_reason TEXT DEFAULT NULL
)
RETURNS public.mess_representatives
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_rep public.mess_representatives;
  v_updated public.mess_representatives;
  v_clean_reason TEXT := NULLIF(trim(COALESCE(p_revocation_reason, '')), '');
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_rep
  FROM public.mess_representatives
  WHERE id = p_representative_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Representative record not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_rep.status = 'revoked' THEN
    RAISE EXCEPTION 'Representative designation is already revoked.' USING ERRCODE = '23505';
  END IF;

  UPDATE public.mess_representatives
  SET status = 'revoked',
      revoked_by = v_admin_id,
      revoked_at = now(),
      revocation_reason = v_clean_reason
  WHERE id = p_representative_id
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    'revoke_mess_representative',
    'mess_representatives',
    v_updated.id,
    jsonb_build_object(
      'student_id', v_updated.student_id,
      'revocation_reason', v_clean_reason
    )
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Admin RPC: Future-Only Dynamic Fee Configuration Scheduler
-- ----------------------------------------------------------------------------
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
  v_admin_id UUID := auth.uid();
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_eff_month DATE := date_trunc('month', p_effective_from_month)::date;
  v_prev public.mess_fee_configurations;
  v_created public.mess_fee_configurations;
  v_clean_reason TEXT := NULLIF(trim(COALESCE(p_change_reason, '')), '');
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.' USING ERRCODE = '42501';
  END IF;

  IF p_fixed_charge_paise < 0 OR p_monthly_meal_allocation_paise < 0 OR p_daily_meal_price_paise <= 0 THEN
    RAISE EXCEPTION 'Invalid fee amounts: fixed/meal allocations must be >= 0 and daily meal price > 0.'
      USING ERRCODE = '22023';
  END IF;

  IF v_eff_month IS NULL OR v_eff_month <= v_current_ist_month THEN
    RAISE EXCEPTION 'Fee changes must apply strictly from a future calendar month (after %). Current/past billing cycles cannot be altered retroactively.',
      to_char(v_current_ist_month, 'Mon YYYY')
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.monthly_accounts
    WHERE billing_month >= v_eff_month
  ) OR EXISTS (
    SELECT 1 FROM public.billing_cycles
    WHERE billing_month >= v_eff_month
  ) THEN
    RAISE EXCEPTION 'Cannot schedule effective date %: billing records already exist for or beyond this period.',
      to_char(v_eff_month, 'Mon YYYY')
      USING ERRCODE = '23505';
  END IF;

  SELECT * INTO v_prev
  FROM public.mess_fee_configurations
  WHERE effective_from < v_eff_month
    AND (effective_to IS NULL OR effective_to >= v_eff_month)
  ORDER BY effective_from DESC, created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    UPDATE public.mess_fee_configurations
    SET effective_to = (v_eff_month - INTERVAL '1 month')::date
    WHERE id = v_prev.id;
  END IF;

  INSERT INTO public.mess_fee_configurations (
    fixed_charge_paise,
    monthly_meal_allocation_paise,
    daily_meal_price_paise,
    effective_from,
    effective_to,
    previous_fixed_charge_paise,
    previous_monthly_meal_allocation_paise,
    previous_daily_meal_price_paise,
    previous_total_monthly_fee_paise,
    change_reason,
    created_by
  )
  VALUES (
    p_fixed_charge_paise,
    p_monthly_meal_allocation_paise,
    p_daily_meal_price_paise,
    v_eff_month,
    NULL,
    v_prev.fixed_charge_paise,
    v_prev.monthly_meal_allocation_paise,
    v_prev.daily_meal_price_paise,
    v_prev.total_monthly_fee_paise,
    v_clean_reason,
    v_admin_id
  )
  RETURNING * INTO v_created;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    'schedule_mess_fee_change',
    'mess_fee_configurations',
    v_created.id,
    jsonb_build_object(
      'effective_from', v_eff_month,
      'fixed_charge_paise', p_fixed_charge_paise,
      'monthly_meal_allocation_paise', p_monthly_meal_allocation_paise,
      'daily_meal_price_paise', p_daily_meal_price_paise,
      'total_monthly_fee_paise', v_created.total_monthly_fee_paise,
      'change_reason', v_clean_reason
    )
  );

  RETURN v_created;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_fee_configuration_for_month(DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_assign_mess_representative(UUID, TEXT, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_issue_monthly_rep_benefit(UUID, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_revoke_mess_representative(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_schedule_mess_fee_change(INTEGER, INTEGER, INTEGER, DATE, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.resolve_fee_configuration_for_month(DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_assign_mess_representative(UUID, TEXT, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_issue_monthly_rep_benefit(UUID, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_revoke_mess_representative(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_schedule_mess_fee_change(INTEGER, INTEGER, INTEGER, DATE, TEXT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 9. Refresh get_my_mess_history RPC to Surface Dynamic Monthly Fees,
--    Upcoming Fee Changes & Representative Benefits Explicitly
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
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Unauthorized: active student session required.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public.ensure_student_monthly_account(v_uid, v_current_ist_month);

  v_curr_cfg := public.resolve_fee_configuration_for_month(v_current_ist_month);
  SELECT reduction_credit_per_day_paise INTO v_settings FROM public.portal_settings WHERE id = 1;

  v_selected_month := COALESCE(
    date_trunc('month', p_billing_month)::date,
    v_current_ist_month
  );

  WITH approved_earned AS (
    SELECT
      date_trunc('month', requested_date)::date AS reduction_month,
      public.resolve_credit_billing_month(requested_date, reviewed_at) AS applied_month,
      COUNT(*)::INTEGER AS approved_days,
      (COUNT(*) * COALESCE(v_settings.reduction_credit_per_day_paise, 10000))::INTEGER AS earned_paise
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
        WHEN GREATEST(0, COALESCE(pa.verified_paid_paise, 0) - COALESCE(pa.refunded_paise, 0)) >= ma.amount_payable_paise THEN 'Paid'
        WHEN GREATEST(0, COALESCE(pa.verified_paid_paise, 0) - COALESCE(pa.refunded_paise, 0)) > 0 THEN 'Partially Paid'
        WHEN (ma.payment_status = 'failed' OR COALESCE(pa.has_failed_payment, FALSE)) AND NOT COALESCE(pa.has_pending_verification, FALSE) THEN 'Failed'
        ELSE 'Pending'
      END AS computed_payment_status,
      ma.payment_status AS account_payment_status
    FROM public.monthly_accounts ma
    LEFT JOIN approved_earned ae_curr
      ON ae_curr.reduction_month = ma.billing_month
    LEFT JOIN approved_earned ae_applied
      ON ae_applied.applied_month = ma.billing_month
    LEFT JOIN wallet_adjustments wa
      ON wa.monthly_account_id = ma.id
    LEFT JOIN payment_agg pa
      ON pa.monthly_account_id = ma.id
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
      CASE
        WHEN wt.amount_paise >= 0 THEN 'credit'
        ELSE 'debit'
      END AS direction,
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
        WHEN p.payment_status = 'refunded'
          THEN 'Mess fee refund (' || replace(p.payment_method, '_', ' ') || ')'
        ELSE 'Monthly mess payment (' || replace(p.payment_method, '_', ' ') || ')'
      END AS description,
      CASE
        WHEN p.payment_status = 'refunded' THEN 'payment_refund'
        ELSE 'payment_received'
      END AS category,
      CASE
        WHEN p.payment_status = 'refunded' THEN 'debit'
        ELSE 'credit'
      END AS direction,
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
      public.resolve_credit_billing_month(rr.requested_date, rr.reviewed_at) AS applied_month,
      COUNT(*)::INTEGER AS approved_days,
      (COUNT(*) * COALESCE(v_settings.reduction_credit_per_day_paise, 10000))::INTEGER AS credit_earned_paise,
      COALESCE(MAX(ma.reduction_credit_paise), 0)::INTEGER AS applied_in_wallet_paise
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
  WHERE u.effective_from > v_current_ist_month;

  SELECT COALESCE(
    jsonb_agg(row_to_json(rbt) ORDER BY rbt.created_at DESC),
    '[]'::jsonb
  )
  INTO v_rep_json
  FROM public.representative_benefit_transactions rbt
  WHERE rbt.student_id = v_uid;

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
    'months', v_months_json,
    'transactions', v_tx_json,
    'payments', v_payments_json,
    'reduction_credits', v_credit_schedule_json
  );
END;
$$;
