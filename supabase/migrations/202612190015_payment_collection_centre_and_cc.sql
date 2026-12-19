-- ============================================================================
-- BASE University Mess Portal — Migration 0015
-- Complete Payment Management & Collection Centre + CC (Central Collection)
-- Preserves 100% of existing student records, historical payments, receipts,
-- monthly_accounts, wallet_transactions, and mess_representatives.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Batches & Non-Destructive Student Batch Mapping
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE CHECK (char_length(trim(code)) >= 2),
  name TEXT NOT NULL CHECK (char_length(trim(name)) >= 2),
  roll_prefix TEXT,
  academic_year TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_batches_updated_at ON public.batches;
CREATE TRIGGER trg_batches_updated_at
  BEFORE UPDATE ON public.batches
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS batch_id UUID REFERENCES public.batches(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_batch_id
  ON public.profiles (batch_id);

-- Safely discover and seed initial batches from existing roll-number prefixes
INSERT INTO public.batches (code, name, roll_prefix, academic_year, is_active)
SELECT DISTINCT
  upper(substring(p.student_roll_no FROM '^[0-9]{2,3}[A-Za-z]+')),
  'Batch ' || upper(substring(p.student_roll_no FROM '^[0-9]{2,3}[A-Za-z]+')),
  upper(substring(p.student_roll_no FROM '^[0-9]{2,3}[A-Za-z]+')),
  p.academic_year,
  TRUE
FROM public.profiles p
WHERE p.role = 'student'
  AND p.student_roll_no IS NOT NULL
  AND substring(p.student_roll_no FROM '^[0-9]{2,3}[A-Za-z]+') IS NOT NULL
ON CONFLICT (code) DO NOTHING;

-- Backfill profiles.batch_id ONLY where NULL (never overwrites manual mappings)
UPDATE public.profiles p
SET batch_id = b.id
FROM public.batches b
WHERE p.batch_id IS NULL
  AND p.role = 'student'
  AND p.student_roll_no IS NOT NULL
  AND b.roll_prefix IS NOT NULL
  AND upper(p.student_roll_no) LIKE upper(b.roll_prefix) || '%';

-- ----------------------------------------------------------------------------
-- 2. Batch Payment Representatives (Strictly 2 Slots per Batch: A & B)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_representatives (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES public.batches(id) ON DELETE RESTRICT,
  slot_number INTEGER NOT NULL CHECK (slot_number IN (1, 2)),
  full_name TEXT NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  reg_no TEXT NOT NULL CHECK (char_length(trim(reg_no)) >= 2),
  upi_id TEXT NOT NULL CHECK (char_length(trim(upi_id)) >= 3),
  qr_storage_path TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_payment_rep_batch_slot UNIQUE (batch_id, slot_number)
);

CREATE INDEX IF NOT EXISTS idx_payment_reps_batch_active
  ON public.payment_representatives (batch_id, is_active, slot_number);

DROP TRIGGER IF EXISTS trg_payment_representatives_updated_at ON public.payment_representatives;
CREATE TRIGGER trg_payment_representatives_updated_at
  BEFORE UPDATE ON public.payment_representatives
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. CC — Central Collection Accounts (Strictly 2 Global Slots: 1 & 2)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.central_collection_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_number INTEGER NOT NULL UNIQUE CHECK (slot_number IN (1, 2)),
  display_name TEXT NOT NULL CHECK (char_length(trim(display_name)) >= 2),
  upi_id TEXT,
  qr_storage_path TEXT,
  description TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  display_order INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_cc_accounts_updated_at ON public.central_collection_accounts;
CREATE TRIGGER trg_cc_accounts_updated_at
  BEFORE UPDATE ON public.central_collection_accounts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

INSERT INTO public.central_collection_accounts (
  slot_number, display_name, description, is_active, display_order
)
VALUES
  (1, 'CC Central Account 1', 'Primary committee central collection UPI account (available across all batches).', FALSE, 1),
  (2, 'CC Central Account 2', 'Secondary committee central collection UPI account (available across all batches).', FALSE, 2)
ON CONFLICT (slot_number) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 4. Super Admin Payment Method Switches & Bank QR Config on portal_settings
-- ----------------------------------------------------------------------------
ALTER TABLE public.portal_settings
  ADD COLUMN IF NOT EXISTS gateway_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS bank_qr_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS rep_qr_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS gateway_supported_methods TEXT[] NOT NULL DEFAULT ARRAY['upi', 'card', 'netbanking']::TEXT[],
  ADD COLUMN IF NOT EXISTS bank_account_name TEXT,
  ADD COLUMN IF NOT EXISTS bank_account_number_masked TEXT,
  ADD COLUMN IF NOT EXISTS bank_ifsc_code TEXT,
  ADD COLUMN IF NOT EXISTS bank_name_branch TEXT,
  ADD COLUMN IF NOT EXISTS bank_qr_storage_path TEXT,
  ADD COLUMN IF NOT EXISTS bank_reconciliation_provider TEXT NOT NULL DEFAULT 'manual_only',
  ADD COLUMN IF NOT EXISTS component_method_rules JSONB NOT NULL DEFAULT '{
    "fixed_only": {"gateway": true, "bank_qr": true, "rep_qr": true},
    "wallet_only": {"gateway": true, "bank_qr": true, "rep_qr": true},
    "both": {"gateway": true, "bank_qr": true, "rep_qr": true}
  }'::jsonb;

ALTER TABLE public.portal_settings
  DROP CONSTRAINT IF EXISTS chk_portal_settings_bank_reconciliation_provider;

ALTER TABLE public.portal_settings
  ADD CONSTRAINT chk_portal_settings_bank_reconciliation_provider
    CHECK (bank_reconciliation_provider IN ('manual_only'));

UPDATE public.portal_settings
SET gateway_enabled = (payment_gateway_mode <> 'unconfigured'),
    bank_qr_enabled = (official_upi_id IS NOT NULL OR official_upi_qr_url IS NOT NULL OR bank_qr_storage_path IS NOT NULL)
WHERE id = 1;

-- ----------------------------------------------------------------------------
-- 5. Extend payments & wallet_transactions (Preserve Existing Columns & Rows)
-- ----------------------------------------------------------------------------
ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_payment_method_check;

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS payment_channel_method TEXT,
  ADD COLUMN IF NOT EXISTS payment_source_label TEXT,
  ADD COLUMN IF NOT EXISTS representative_id UUID REFERENCES public.payment_representatives(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS central_account_id UUID REFERENCES public.central_collection_accounts(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS recipient_label_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS recipient_upi_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS batch_id_snapshot UUID REFERENCES public.batches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS batch_name_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS submitted_amount_paise INTEGER,
  ADD COLUMN IF NOT EXISTS user_submitted_paid_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS admin_remarks TEXT,
  ADD COLUMN IF NOT EXISTS duplicate_utr_flag BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.payments
  ADD CONSTRAINT payments_payment_method_check
    CHECK (payment_method IN (
      'razorpay_online',
      'cashfree_online',
      'payu_online',
      'dynamic_upi_qr',
      'upi_qr',
      'bank_qr',
      'rep_qr',
      'cc_qr',
      'upi',
      'bank_transfer',
      'cash',
      'campus_desk',
      'other',
      'pending_setup'
    )),
  DROP CONSTRAINT IF EXISTS chk_payments_channel_method,
  ADD CONSTRAINT chk_payments_channel_method
    CHECK (
      payment_channel_method IS NULL OR
      payment_channel_method IN ('gateway', 'bank_qr', 'rep_qr', 'cc_qr', 'manual')
    );

CREATE INDEX IF NOT EXISTS idx_payments_channel_status
  ON public.payments (payment_channel_method, payment_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_representative
  ON public.payments (representative_id, payment_status)
  WHERE representative_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_central_account
  ON public.payments (central_account_id, payment_status)
  WHERE central_account_id IS NOT NULL;

UPDATE public.payments
SET
  payment_channel_method = CASE
    WHEN payment_method IN ('razorpay_online', 'cashfree_online', 'payu_online', 'dynamic_upi_qr') THEN 'gateway'
    WHEN payment_method IN ('upi_qr', 'bank_qr', 'upi') THEN 'bank_qr'
    WHEN payment_method = 'rep_qr' THEN 'rep_qr'
    WHEN payment_method = 'cc_qr' THEN 'cc_qr'
    ELSE 'manual'
  END,
  payment_source_label = CASE
    WHEN payment_method IN ('razorpay_online', 'cashfree_online', 'payu_online', 'dynamic_upi_qr') THEN 'Payment Gateway'
    WHEN payment_method IN ('upi_qr', 'bank_qr', 'upi') THEN 'Direct Bank QR'
    WHEN payment_method = 'rep_qr' THEN 'Batch Representative QR'
    WHEN payment_method = 'cc_qr' THEN 'CC — Central Collection'
    ELSE 'Admin Manual Entry'
  END
WHERE payment_channel_method IS NULL;

-- Add separate fee_payment_fixed and fee_payment_wallet ledger types to wallet_transactions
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
      'fee_payment_fixed',
      'fee_payment_wallet',
      'payment_refund',
      'adjustment'
    ));

CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_tx_fee_payment_component
  ON public.wallet_transactions (transaction_type, reference_id)
  WHERE transaction_type IN ('fee_payment_fixed', 'fee_payment_wallet') AND reference_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 6. Storage Security: 2 MB JPEG/PNG/WebP Payment Proofs + Authenticated QR Bucket
-- ----------------------------------------------------------------------------
UPDATE storage.buckets
SET public = FALSE,
    file_size_limit = 2097152,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
WHERE id = 'payment-proofs';

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'payment-qr-assets',
  'payment-qr-assets',
  FALSE,
  2097152,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = FALSE,
  file_size_limit = 2097152,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'storage' AND table_name = 'objects') THEN
    -- Prevent students from updating/replacing or deleting submitted payment proofs
    DROP POLICY IF EXISTS payment_proofs_student_upload ON storage.objects;
    CREATE POLICY payment_proofs_student_upload
      ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id = 'payment-proofs'
        AND (storage.foldername(name))[1] = auth.uid()::text
        AND public.is_active_student()
      );

    DROP POLICY IF EXISTS payment_proofs_read_own_or_admin ON storage.objects;
    CREATE POLICY payment_proofs_read_own_or_admin
      ON storage.objects FOR SELECT TO authenticated
      USING (
        bucket_id = 'payment-proofs'
        AND ((storage.foldername(name))[1] = auth.uid()::text OR public.is_active_admin())
      );

    DROP POLICY IF EXISTS payment_qr_assets_admin_insert ON storage.objects;
    CREATE POLICY payment_qr_assets_admin_insert
      ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (bucket_id = 'payment-qr-assets' AND public.is_active_admin());

    DROP POLICY IF EXISTS payment_qr_assets_admin_update ON storage.objects;
    CREATE POLICY payment_qr_assets_admin_update
      ON storage.objects FOR UPDATE TO authenticated
      USING (bucket_id = 'payment-qr-assets' AND public.is_active_admin());

    DROP POLICY IF EXISTS payment_qr_assets_admin_delete ON storage.objects;
    CREATE POLICY payment_qr_assets_admin_delete
      ON storage.objects FOR DELETE TO authenticated
      USING (bucket_id = 'payment-qr-assets' AND public.is_active_admin());

    DROP POLICY IF EXISTS payment_qr_assets_authenticated_read ON storage.objects;
    CREATE POLICY payment_qr_assets_authenticated_read
      ON storage.objects FOR SELECT TO authenticated
      USING (
        bucket_id = 'payment-qr-assets'
        AND (public.is_active_admin() OR public.is_active_student())
      );
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 7. Strict RLS on Batches, Payment Representatives & Central Collection
-- ----------------------------------------------------------------------------
ALTER TABLE public.batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_representatives ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.central_collection_accounts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.batches, public.payment_representatives, public.central_collection_accounts FROM anon, authenticated;
GRANT SELECT ON public.batches, public.payment_representatives, public.central_collection_accounts TO authenticated;

DROP POLICY IF EXISTS batches_select_authenticated ON public.batches;
CREATE POLICY batches_select_authenticated
  ON public.batches FOR SELECT TO authenticated
  USING (public.is_active_admin() OR public.is_active_student());

DROP POLICY IF EXISTS payment_reps_select_own_batch_or_admin ON public.payment_representatives;
CREATE POLICY payment_reps_select_own_batch_or_admin
  ON public.payment_representatives FOR SELECT TO authenticated
  USING (
    public.is_active_admin()
    OR (
      is_active = TRUE
      AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.account_status = 'active'
          AND p.batch_id = payment_representatives.batch_id
      )
    )
  );

DROP POLICY IF EXISTS cc_accounts_select_active_or_admin ON public.central_collection_accounts;
CREATE POLICY cc_accounts_select_active_or_admin
  ON public.central_collection_accounts FOR SELECT TO authenticated
  USING (
    public.is_active_admin()
    OR (is_active = TRUE AND public.is_active_student())
  );

-- ----------------------------------------------------------------------------
-- 8. Ledger Allocation Enhancement: Separate Fixed Fee & Meal Wallet Records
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
  v_paid_at TIMESTAMPTZ := COALESCE(p_payment.effective_paid_at, p_payment.paid_at, now());
  v_created public.payment_receipts;
  v_comp TEXT := COALESCE(p_payment.effective_component, p_payment.payment_component, 'both');
  v_fixed_part INTEGER := COALESCE(p_payment.effective_fixed_component_paise, p_payment.fixed_component_paise, 0);
  v_wallet_part INTEGER := COALESCE(p_payment.effective_wallet_component_paise, p_payment.wallet_component_paise, 0);
  v_amount INTEGER := COALESCE(p_payment.effective_amount_paise, p_payment.amount_paise);
  v_method TEXT := COALESCE(p_payment.effective_method, p_payment.payment_method);
  v_source_desc TEXT := COALESCE(p_payment.payment_source_label, v_method);
BEGIN
  SELECT * INTO v_existing FROM public.payment_receipts WHERE payment_id = p_payment.id;
  IF FOUND THEN RETURN v_existing; END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = p_payment.student_id;
  SELECT * INTO v_account FROM public.monthly_accounts WHERE id = p_payment.monthly_account_id FOR UPDATE;

  IF v_fixed_part = 0 AND v_wallet_part = 0 THEN
    IF v_comp = 'fixed_only' THEN
      v_fixed_part := v_amount;
    ELSIF v_comp = 'wallet_only' THEN
      v_wallet_part := v_amount;
    ELSE
      v_fixed_part := LEAST(v_amount, v_account.fixed_charge_paise);
      v_wallet_part := GREATEST(0, v_amount - v_fixed_part);
    END IF;
  END IF;

  v_seq := nextval('public.receipt_serial_seq');
  v_receipt_no := COALESCE(
    p_payment.receipt_number,
    'BASEU-' || to_char(v_account.billing_month, 'YYYYMM') || '-' || lpad(v_seq::text, 5, '0')
  );
  v_tx_ref := COALESCE(
    p_payment.effective_reference,
    p_payment.gateway_payment_id,
    p_payment.upi_utr,
    p_payment.payment_reference,
    p_payment.attempt_reference,
    p_payment.id::text
  );

  UPDATE public.payments
  SET receipt_number = v_receipt_no,
      paid_at = COALESCE(paid_at, v_paid_at)
  WHERE id = p_payment.id;

  -- Separate immutable ledger allocations for Fixed Fee and Meal Wallet (idempotent)
  IF v_fixed_part > 0 THEN
    INSERT INTO public.wallet_transactions (
      student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
    )
    VALUES (
      p_payment.student_id,
      v_account.id,
      'fee_payment_fixed',
      v_fixed_part,
      'Fixed Charges settled via ' || v_source_desc || ' (Ref: ' || v_tx_ref || ')',
      p_payment.id
    )
    ON CONFLICT (transaction_type, reference_id)
    WHERE transaction_type IN ('fee_payment_fixed', 'fee_payment_wallet') AND reference_id IS NOT NULL
    DO NOTHING;
  END IF;

  IF v_wallet_part > 0 THEN
    INSERT INTO public.wallet_transactions (
      student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
    )
    VALUES (
      p_payment.student_id,
      v_account.id,
      'fee_payment_wallet',
      v_wallet_part,
      'Meal Wallet settled via ' || v_source_desc || ' (Ref: ' || v_tx_ref || ')',
      p_payment.id
    )
    ON CONFLICT (transaction_type, reference_id)
    WHERE transaction_type IN ('fee_payment_fixed', 'fee_payment_wallet') AND reference_id IS NOT NULL
    DO NOTHING;
  END IF;

  PERFORM public._sync_account_paid_totals(v_account.id);

  INSERT INTO public.payment_receipts (
    payment_id,
    student_id,
    monthly_account_id,
    receipt_number,
    university_name,
    committee_name,
    verification_status,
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
    'Student-Run Mess Committee, BASEU',
    'Student-Run Mess Committee, BASEU',
    'Verified',
    v_student.full_name,
    COALESCE(v_student.student_roll_no, 'RESIDENT'),
    v_account.billing_month,
    v_amount,
    v_method,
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

-- ----------------------------------------------------------------------------
-- 9. Super Admin RPCs: Payment Switches, Batches, Batch Reps & CC Accounts
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_update_payment_settings_v2(
  p_gateway_enabled BOOLEAN,
  p_bank_qr_enabled BOOLEAN,
  p_rep_qr_enabled BOOLEAN,
  p_gateway_mode TEXT DEFAULT 'unconfigured',
  p_gateway_provider TEXT DEFAULT 'razorpay',
  p_gateway_supported_methods TEXT[] DEFAULT ARRAY['upi', 'card', 'netbanking']::TEXT[],
  p_official_upi_id TEXT DEFAULT NULL,
  p_official_upi_payee_name TEXT DEFAULT NULL,
  p_official_upi_qr_url TEXT DEFAULT NULL,
  p_bank_qr_storage_path TEXT DEFAULT NULL,
  p_bank_account_name TEXT DEFAULT NULL,
  p_bank_account_number_masked TEXT DEFAULT NULL,
  p_bank_ifsc_code TEXT DEFAULT NULL,
  p_bank_name_branch TEXT DEFAULT NULL,
  p_payment_instructions TEXT DEFAULT NULL,
  p_default_due_day INTEGER DEFAULT NULL,
  p_component_method_rules JSONB DEFAULT NULL
)
RETURNS public.portal_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_prev public.portal_settings;
  v_updated public.portal_settings;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may update payment settings.'
      USING ERRCODE = '42501';
  END IF;

  IF p_gateway_mode NOT IN ('unconfigured', 'sandbox') THEN
    RAISE EXCEPTION 'Live payment gateway activation requires explicit server authorization.'
      USING ERRCODE = '42501';
  END IF;

  IF p_gateway_provider NOT IN ('razorpay', 'cashfree', 'payu') THEN
    RAISE EXCEPTION 'Unsupported gateway provider: %', p_gateway_provider USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_prev FROM public.portal_settings WHERE id = 1 FOR UPDATE;

  UPDATE public.portal_settings
  SET
    gateway_enabled = p_gateway_enabled,
    bank_qr_enabled = p_bank_qr_enabled,
    rep_qr_enabled = p_rep_qr_enabled,
    payment_gateway_mode = CASE WHEN p_gateway_enabled THEN COALESCE(NULLIF(p_gateway_mode, 'unconfigured'), 'sandbox') ELSE 'unconfigured' END,
    payment_gateway_provider = p_gateway_provider,
    gateway_supported_methods = COALESCE(NULLIF(p_gateway_supported_methods, '{}'::TEXT[]), ARRAY['upi', 'card', 'netbanking']::TEXT[]),
    official_upi_id = NULLIF(trim(COALESCE(p_official_upi_id, '')), ''),
    official_upi_payee_name = COALESCE(NULLIF(trim(COALESCE(p_official_upi_payee_name, '')), ''), official_upi_payee_name),
    official_upi_qr_url = NULLIF(trim(COALESCE(p_official_upi_qr_url, '')), ''),
    bank_qr_storage_path = COALESCE(NULLIF(trim(COALESCE(p_bank_qr_storage_path, '')), ''), bank_qr_storage_path),
    bank_account_name = NULLIF(trim(COALESCE(p_bank_account_name, '')), ''),
    bank_account_number_masked = NULLIF(trim(COALESCE(p_bank_account_number_masked, '')), ''),
    bank_ifsc_code = NULLIF(upper(trim(COALESCE(p_bank_ifsc_code, ''))), ''),
    bank_name_branch = NULLIF(trim(COALESCE(p_bank_name_branch, '')), ''),
    payment_instructions = COALESCE(NULLIF(trim(COALESCE(p_payment_instructions, '')), ''), payment_instructions),
    default_due_day_of_month = p_default_due_day,
    component_method_rules = COALESCE(p_component_method_rules, component_method_rules),
    updated_at = now()
  WHERE id = 1
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    'update_payment_collection_settings',
    'portal_settings',
    NULL,
    jsonb_build_object(
      'previous_switches', jsonb_build_object(
        'gateway_enabled', v_prev.gateway_enabled,
        'bank_qr_enabled', v_prev.bank_qr_enabled,
        'rep_qr_enabled', v_prev.rep_qr_enabled
      ),
      'new_switches', jsonb_build_object(
        'gateway_enabled', v_updated.gateway_enabled,
        'bank_qr_enabled', v_updated.bank_qr_enabled,
        'rep_qr_enabled', v_updated.rep_qr_enabled
      ),
      'gateway_provider', v_updated.payment_gateway_provider,
      'gateway_mode', v_updated.payment_gateway_mode,
      'component_method_rules', v_updated.component_method_rules
    )
  );

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_upsert_batch(
  p_batch_id UUID DEFAULT NULL,
  p_code TEXT DEFAULT NULL,
  p_name TEXT DEFAULT NULL,
  p_roll_prefix TEXT DEFAULT NULL,
  p_academic_year TEXT DEFAULT NULL,
  p_is_active BOOLEAN DEFAULT TRUE
)
RETURNS public.batches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_code TEXT := upper(trim(COALESCE(p_code, '')));
  v_name TEXT := trim(COALESCE(p_name, ''));
  v_prefix TEXT := NULLIF(upper(trim(COALESCE(p_roll_prefix, ''))), '');
  v_row public.batches;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_code) < 2 OR char_length(v_name) < 2 THEN
    RAISE EXCEPTION 'Batch code and name (minimum 2 characters) are required.' USING ERRCODE = '22023';
  END IF;

  IF p_batch_id IS NOT NULL THEN
    UPDATE public.batches
    SET code = v_code,
        name = v_name,
        roll_prefix = v_prefix,
        academic_year = NULLIF(trim(COALESCE(p_academic_year, '')), ''),
        is_active = COALESCE(p_is_active, TRUE)
    WHERE id = p_batch_id
    RETURNING * INTO v_row;
    IF NOT FOUND THEN RAISE EXCEPTION 'Batch not found.' USING ERRCODE = 'P0002'; END IF;
  ELSE
    INSERT INTO public.batches (code, name, roll_prefix, academic_year, is_active)
    VALUES (v_code, v_name, v_prefix, NULLIF(trim(COALESCE(p_academic_year, '')), ''), COALESCE(p_is_active, TRUE))
    RETURNING * INTO v_row;
  END IF;

  -- Non-destructively assign unbatched matching students if roll_prefix is configured
  IF v_prefix IS NOT NULL THEN
    UPDATE public.profiles
    SET batch_id = v_row.id
    WHERE role = 'student'
      AND batch_id IS NULL
      AND student_roll_no IS NOT NULL
      AND upper(student_roll_no) LIKE v_prefix || '%';
  END IF;

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
  VALUES (v_admin_id, 'upsert_batch', 'batches', v_row.id, jsonb_build_object('code', v_row.code, 'name', v_row.name, 'is_active', v_row.is_active));

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_assign_student_batch(
  p_student_id UUID,
  p_batch_id UUID
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_updated public.profiles;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  IF p_batch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.batches WHERE id = p_batch_id) THEN
    RAISE EXCEPTION 'Target batch not found.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.profiles
  SET batch_id = p_batch_id
  WHERE id = p_student_id AND role = 'student'
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN RAISE EXCEPTION 'Student profile not found.' USING ERRCODE = 'P0002'; END IF;

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
  VALUES (v_admin_id, 'assign_student_batch', 'profiles', v_updated.id, jsonb_build_object('batch_id', p_batch_id));

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_upsert_payment_representative(
  p_batch_id UUID,
  p_slot_number INTEGER,
  p_full_name TEXT,
  p_reg_no TEXT,
  p_upi_id TEXT,
  p_qr_storage_path TEXT DEFAULT NULL,
  p_is_active BOOLEAN DEFAULT TRUE
)
RETURNS public.payment_representatives
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_row public.payment_representatives;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;
  IF p_slot_number NOT IN (1, 2) THEN
    RAISE EXCEPTION 'Each batch supports strictly Representative A (Slot 1) and Representative B (Slot 2).' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.batches WHERE id = p_batch_id) THEN
    RAISE EXCEPTION 'Selected batch does not exist.' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.payment_representatives (
    batch_id, slot_number, full_name, reg_no, upi_id, qr_storage_path, is_active
  )
  VALUES (
    p_batch_id,
    p_slot_number,
    trim(p_full_name),
    upper(trim(p_reg_no)),
    trim(p_upi_id),
    NULLIF(trim(COALESCE(p_qr_storage_path, '')), ''),
    COALESCE(p_is_active, TRUE)
  )
  ON CONFLICT (batch_id, slot_number) DO UPDATE SET
    full_name = EXCLUDED.full_name,
    reg_no = EXCLUDED.reg_no,
    upi_id = EXCLUDED.upi_id,
    qr_storage_path = COALESCE(EXCLUDED.qr_storage_path, public.payment_representatives.qr_storage_path),
    is_active = EXCLUDED.is_active,
    updated_at = now()
  RETURNING * INTO v_row;

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
  VALUES (
    v_admin_id,
    'upsert_payment_representative',
    'payment_representatives',
    v_row.id,
    jsonb_build_object(
      'batch_id', p_batch_id,
      'slot_number', p_slot_number,
      'full_name', v_row.full_name,
      'reg_no', v_row.reg_no,
      'upi_id', v_row.upi_id,
      'is_active', v_row.is_active
    )
  );

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_upsert_central_collection_account(
  p_slot_number INTEGER,
  p_display_name TEXT,
  p_upi_id TEXT DEFAULT NULL,
  p_qr_storage_path TEXT DEFAULT NULL,
  p_description TEXT DEFAULT '',
  p_is_active BOOLEAN DEFAULT FALSE,
  p_display_order INTEGER DEFAULT 1
)
RETURNS public.central_collection_accounts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_row public.central_collection_accounts;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;
  IF p_slot_number NOT IN (1, 2) THEN
    RAISE EXCEPTION 'Exactly two Central Collection (CC) account slots (1 and 2) are supported.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.central_collection_accounts (
    slot_number, display_name, upi_id, qr_storage_path, description, is_active, display_order
  )
  VALUES (
    p_slot_number,
    trim(p_display_name),
    NULLIF(trim(COALESCE(p_upi_id, '')), ''),
    NULLIF(trim(COALESCE(p_qr_storage_path, '')), ''),
    trim(COALESCE(p_description, '')),
    COALESCE(p_is_active, FALSE),
    COALESCE(p_display_order, p_slot_number)
  )
  ON CONFLICT (slot_number) DO UPDATE SET
    display_name = EXCLUDED.display_name,
    upi_id = EXCLUDED.upi_id,
    qr_storage_path = COALESCE(EXCLUDED.qr_storage_path, public.central_collection_accounts.qr_storage_path),
    description = EXCLUDED.description,
    is_active = EXCLUDED.is_active,
    display_order = EXCLUDED.display_order,
    updated_at = now()
  RETURNING * INTO v_row;

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
  VALUES (
    v_admin_id,
    'upsert_central_collection_account',
    'central_collection_accounts',
    v_row.id,
    jsonb_build_object(
      'slot_number', p_slot_number,
      'display_name', v_row.display_name,
      'is_active', v_row.is_active,
      'display_order', v_row.display_order
    )
  );

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_payment_storage_usage()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_proof_bytes BIGINT := 0;
  v_proof_count INTEGER := 0;
  v_qr_bytes BIGINT := 0;
  v_qr_count INTEGER := 0;
  v_soft_limit_bytes BIGINT := 1073741824; -- 1 GB Supabase Free storage baseline
  v_total_bytes BIGINT;
  v_pct NUMERIC;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  SELECT
    COALESCE(SUM((metadata->>'size')::bigint), 0),
    COUNT(*)
  INTO v_proof_bytes, v_proof_count
  FROM storage.objects
  WHERE bucket_id = 'payment-proofs';

  SELECT
    COALESCE(SUM((metadata->>'size')::bigint), 0),
    COUNT(*)
  INTO v_qr_bytes, v_qr_count
  FROM storage.objects
  WHERE bucket_id = 'payment-qr-assets';

  v_total_bytes := v_proof_bytes + v_qr_bytes;
  v_pct := ROUND((v_total_bytes::numeric / v_soft_limit_bytes::numeric) * 100, 2);

  RETURN jsonb_build_object(
    'proof_bytes', v_proof_bytes,
    'proof_count', v_proof_count,
    'qr_bytes', v_qr_bytes,
    'qr_count', v_qr_count,
    'total_bytes', v_total_bytes,
    'soft_limit_bytes', v_soft_limit_bytes,
    'usage_pct', v_pct,
    'approaching_limit', (v_pct >= 80)
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Upgraded Student QR Proof Submission & Admin Verification RPCs
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.submit_upi_qr_payment(UUID, TEXT, TEXT, TEXT, UUID);

CREATE OR REPLACE FUNCTION public.submit_upi_qr_payment(
  p_monthly_account_id UUID,
  p_upi_utr TEXT,
  p_proof_storage_path TEXT DEFAULT NULL,
  p_payment_component TEXT DEFAULT 'both',
  p_payment_id UUID DEFAULT NULL,
  p_channel_method TEXT DEFAULT 'bank_qr',
  p_submitted_amount_paise INTEGER DEFAULT NULL,
  p_paid_at TIMESTAMPTZ DEFAULT NULL,
  p_representative_id UUID DEFAULT NULL,
  p_central_account_id UUID DEFAULT NULL
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_student public.profiles;
  v_batch public.batches;
  v_account public.monthly_accounts;
  v_settings public.portal_settings;
  v_clean_utr TEXT := upper(regexp_replace(trim(COALESCE(p_upi_utr, '')), '\s+', '', 'g'));
  v_comp TEXT := COALESCE(p_payment_component, 'both');
  v_chan TEXT := COALESCE(NULLIF(trim(p_channel_method), ''), 'bank_qr');
  v_parts RECORD;
  v_rep public.payment_representatives;
  v_cc public.central_collection_accounts;
  v_rule_allowed BOOLEAN := TRUE;
  v_method_col TEXT := 'upi_qr';
  v_source_label TEXT := 'Direct Bank QR';
  v_recipient_name TEXT := NULL;
  v_recipient_upi TEXT := NULL;
  v_batch_name TEXT := NULL;
  v_created public.payments;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Only active student accounts may submit fee payments.' USING ERRCODE = '42501';
  END IF;

  IF v_chan NOT IN ('bank_qr', 'rep_qr', 'cc_qr') THEN
    RAISE EXCEPTION 'Invalid payment channel (%).', v_chan USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = v_uid;
  SELECT * INTO v_settings FROM public.portal_settings WHERE id = 1;

  -- Enforce Super Admin ON/OFF switches + optional per-component availability
  IF v_chan = 'bank_qr' THEN
    IF NOT COALESCE(v_settings.bank_qr_enabled, FALSE) THEN
      RAISE EXCEPTION 'Direct Bank QR payment is currently disabled by the Mess Administration.' USING ERRCODE = '22023';
    END IF;
    v_rule_allowed := COALESCE((v_settings.component_method_rules->v_comp->>'bank_qr')::boolean, TRUE);
    IF NOT v_rule_allowed THEN
      RAISE EXCEPTION 'Direct Bank QR is disabled for this fee category.' USING ERRCODE = '22023';
    END IF;
    v_method_col := 'bank_qr';
    v_source_label := 'Direct Bank QR';
    v_recipient_name := COALESCE(v_settings.bank_account_name, v_settings.official_upi_payee_name, 'BASEU Bank Account');
    v_recipient_upi := v_settings.official_upi_id;
  ELSE
    IF NOT COALESCE(v_settings.rep_qr_enabled, FALSE) THEN
      RAISE EXCEPTION 'Representative & Central Collection QR payment is currently disabled by the Mess Administration.' USING ERRCODE = '22023';
    END IF;
    v_rule_allowed := COALESCE((v_settings.component_method_rules->v_comp->>'rep_qr')::boolean, TRUE);
    IF NOT v_rule_allowed THEN
      RAISE EXCEPTION 'Representative & Central Collection QR is disabled for this fee category.' USING ERRCODE = '22023';
    END IF;

    IF v_chan = 'rep_qr' THEN
      IF p_representative_id IS NULL THEN
        RAISE EXCEPTION 'Select one of your batch representatives.' USING ERRCODE = '22023';
      END IF;
      SELECT * INTO v_rep FROM public.payment_representatives WHERE id = p_representative_id;
      IF NOT FOUND OR v_rep.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'Selected batch representative is inactive or unavailable.' USING ERRCODE = 'P0002';
      END IF;
      IF v_student.batch_id IS NULL OR v_rep.batch_id <> v_student.batch_id THEN
        RAISE EXCEPTION 'Security violation: students may only submit payments to representatives assigned to their own batch.' USING ERRCODE = '42501';
      END IF;
      v_method_col := 'rep_qr';
      v_source_label := 'Batch Representative QR';
      v_recipient_name := v_rep.full_name || ' (' || v_rep.reg_no || ')';
      v_recipient_upi := v_rep.upi_id;
    ELSE
      IF p_central_account_id IS NULL THEN
        RAISE EXCEPTION 'Select an active Central Collection (CC) account.' USING ERRCODE = '22023';
      END IF;
      SELECT * INTO v_cc FROM public.central_collection_accounts WHERE id = p_central_account_id;
      IF NOT FOUND OR v_cc.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'Selected Central Collection (CC) account is disabled or unavailable.' USING ERRCODE = 'P0002';
      END IF;
      v_method_col := 'cc_qr';
      v_source_label := 'CC — Central Collection';
      v_recipient_name := v_cc.display_name || ' (CC Account ' || v_cc.slot_number || ')';
      v_recipient_upi := v_cc.upi_id;
    END IF;
  END IF;

  IF v_student.batch_id IS NOT NULL THEN
    SELECT * INTO v_batch FROM public.batches WHERE id = v_student.batch_id;
    v_batch_name := v_batch.name;
  ELSE
    v_batch_name := COALESCE(v_student.program || ' · ' || COALESCE(v_student.academic_year, ''), v_student.academic_year, 'Unassigned');
  END IF;

  SELECT * INTO v_account
  FROM public.monthly_accounts
  WHERE id = p_monthly_account_id
    AND student_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Monthly billing account not found for your profile.' USING ERRCODE = 'P0002';
  END IF;

  IF char_length(v_clean_utr) < 8 OR char_length(v_clean_utr) > 40 OR v_clean_utr !~ '^[A-Z0-9_-]+$' THEN
    RAISE EXCEPTION 'Enter a valid alphanumeric UPI UTR / transaction reference (8–40 characters).' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.payments
    WHERE lower(upi_utr) = lower(v_clean_utr)
      AND payment_status NOT IN ('failed', 'cancelled', 'rejected')
  ) THEN
    RAISE EXCEPTION 'Duplicate UTR detected: transaction reference (%) has already been submitted.', v_clean_utr USING ERRCODE = '23505';
  END IF;

  IF NULLIF(trim(COALESCE(p_proof_storage_path, '')), '') IS NOT NULL
     AND split_part(trim(p_proof_storage_path), '/', 1) <> v_uid::text THEN
    RAISE EXCEPTION 'Security violation: proof screenshot path must belong to your account.' USING ERRCODE = '42501';
  END IF;

  IF p_payment_id IS NOT NULL THEN
    SELECT * INTO v_created
    FROM public.payments
    WHERE id = p_payment_id AND student_id = v_uid AND monthly_account_id = v_account.id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected payment attempt not found.' USING ERRCODE = 'P0002';
    END IF;
    IF v_created.payment_status NOT IN ('initiated', 'pending') THEN
      RAISE EXCEPTION 'This payment attempt has already been submitted (%).', v_created.payment_status USING ERRCODE = '23505';
    END IF;

    UPDATE public.payments
    SET
      upi_utr = v_clean_utr,
      payment_reference = 'UTR-' || v_clean_utr,
      proof_storage_path = COALESCE(NULLIF(trim(COALESCE(p_proof_storage_path, '')), ''), proof_storage_path),
      payment_status = 'pending_verification',
      payment_channel_method = v_chan,
      payment_source_label = v_source_label,
      representative_id = CASE WHEN v_chan = 'rep_qr' THEN p_representative_id ELSE NULL END,
      central_account_id = CASE WHEN v_chan = 'cc_qr' THEN p_central_account_id ELSE NULL END,
      recipient_label_snapshot = v_recipient_name,
      recipient_upi_snapshot = v_recipient_upi,
      batch_id_snapshot = v_student.batch_id,
      batch_name_snapshot = v_batch_name,
      submitted_amount_paise = COALESCE(p_submitted_amount_paise, v_created.amount_paise),
      user_submitted_paid_at = COALESCE(p_paid_at, now())
    WHERE id = v_created.id
    RETURNING * INTO v_created;

    UPDATE public.payment_attempts
    SET status = 'pending_verification'
    WHERE payment_id = v_created.id;
  ELSE
    SELECT * INTO v_parts FROM public.compute_component_payable(v_account, v_comp);

    IF p_submitted_amount_paise IS NOT NULL AND p_submitted_amount_paise <> v_parts.total_part_paise THEN
      RAISE EXCEPTION 'Submitted amount (₹%) must match the exact % fee (₹%).',
        (p_submitted_amount_paise / 100), v_comp, (v_parts.total_part_paise / 100)
        USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.payments (
      student_id,
      monthly_account_id,
      amount_paise,
      payment_component,
      fixed_component_paise,
      wallet_component_paise,
      payment_method,
      payment_channel_method,
      payment_source_label,
      representative_id,
      central_account_id,
      recipient_label_snapshot,
      recipient_upi_snapshot,
      batch_id_snapshot,
      batch_name_snapshot,
      submitted_amount_paise,
      user_submitted_paid_at,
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
      v_method_col,
      v_chan,
      v_source_label,
      CASE WHEN v_chan = 'rep_qr' THEN p_representative_id ELSE NULL END,
      CASE WHEN v_chan = 'cc_qr' THEN p_central_account_id ELSE NULL END,
      v_recipient_name,
      v_recipient_upi,
      v_student.batch_id,
      v_batch_name,
      COALESCE(p_submitted_amount_paise, v_parts.total_part_paise),
      COALESCE(p_paid_at, now()),
      'UTR-' || v_clean_utr,
      v_clean_utr,
      NULLIF(trim(COALESCE(p_proof_storage_path, '')), ''),
      'pending_verification'
    )
    RETURNING * INTO v_created;
  END IF;

  PERFORM public.sync_monthly_account_overall_status(v_account.id);

  PERFORM public._log_payment_notification(
    v_uid,
    'payment_pending_verification',
    v_source_label || ' Proof Submitted',
    'Your payment proof (UTR ' || v_clean_utr || ') for ' || to_char(v_account.billing_month, 'Mon YYYY')
      || ' (₹' || (v_created.amount_paise / 100) || ') will be credited after admin verification.',
    v_created.id::text,
    'pend_' || v_created.id::text,
    NULL,
    NULL
  );

  RETURN v_created;
END;
$$;

DROP FUNCTION IF EXISTS public.admin_verify_upi_payment(UUID, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.admin_verify_upi_payment(
  p_payment_id UUID,
  p_decision TEXT,
  p_rejection_reason TEXT DEFAULT NULL,
  p_admin_remarks TEXT DEFAULT NULL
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
  v_receipt public.payment_receipts;
  v_clean_reason TEXT := trim(COALESCE(p_rejection_reason, ''));
  v_clean_remarks TEXT := NULLIF(trim(COALESCE(p_admin_remarks, '')), '');
  v_dup_count INTEGER := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may verify payments.' USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('verified', 'rejected') THEN
    RAISE EXCEPTION 'Invalid decision (%). Must be verified or rejected.', p_decision USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment record not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_pay.student_id = v_admin_id THEN
    RAISE EXCEPTION 'Security violation: self-verification of payment is forbidden.' USING ERRCODE = '42501';
  END IF;

  IF v_pay.payment_status <> 'pending_verification' THEN
    RAISE EXCEPTION 'Payment has already been processed (status: %).', v_pay.payment_status USING ERRCODE = '23505';
  END IF;

  IF p_decision = 'rejected' THEN
    IF char_length(v_clean_reason) < 3 THEN
      RAISE EXCEPTION 'A rejection reason (minimum 3 characters) is required.' USING ERRCODE = '22023';
    END IF;

    UPDATE public.payments
    SET payment_status = 'rejected',
        verified_by = v_admin_id,
        verified_at = now(),
        rejection_reason = v_clean_reason,
        admin_remarks = COALESCE(v_clean_remarks, admin_remarks)
    WHERE id = p_payment_id
    RETURNING * INTO v_updated;

    UPDATE public.payment_attempts
    SET status = 'rejected', resolved_at = now()
    WHERE payment_id = p_payment_id;

    PERFORM public.sync_monthly_account_overall_status(v_pay.monthly_account_id);

    INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
    VALUES (
      v_admin_id,
      'reject_upi_payment',
      'payments',
      v_updated.id,
      jsonb_build_object(
        'student_id', v_updated.student_id,
        'upi_utr', v_updated.upi_utr,
        'payment_channel_method', v_updated.payment_channel_method,
        'recipient_label_snapshot', v_updated.recipient_label_snapshot,
        'payment_component', v_updated.payment_component,
        'amount_paise', v_updated.amount_paise,
        'rejection_reason', v_clean_reason,
        'admin_remarks', v_clean_remarks
      )
    );

    PERFORM public._log_payment_notification(
      v_updated.student_id,
      'payment_rejected',
      'Payment Submission Rejected',
      'Your payment reference (' || COALESCE(v_updated.upi_utr, v_updated.payment_reference) || ') for ₹'
        || (v_updated.amount_paise / 100) || ' was rejected: ' || v_clean_reason,
      v_updated.id::text,
      'rej_' || v_updated.id::text,
      v_admin_id,
      'payment_rejected'
    );

    RETURN v_updated;
  END IF;

  -- Mandatory Duplicate UTR check before approval
  IF v_pay.upi_utr IS NOT NULL THEN
    SELECT COUNT(*) INTO v_dup_count
    FROM public.payments
    WHERE id <> v_pay.id
      AND lower(upi_utr) = lower(v_pay.upi_utr)
      AND payment_status IN ('verified', 'partially_refunded', 'refunded', 'pending_verification');

    IF v_dup_count > 0 THEN
      UPDATE public.payments
      SET duplicate_utr_flag = TRUE,
          admin_remarks = COALESCE(v_clean_remarks, 'Flagged: duplicate UTR detected during verification.')
      WHERE id = p_payment_id;
      RAISE EXCEPTION 'Duplicate UTR alert: another submission or verified payment already uses UTR %. Flagged for investigation.', v_pay.upi_utr
        USING ERRCODE = '23505';
    END IF;
  END IF;

  UPDATE public.payments
  SET payment_status = 'verified',
      verified_by = v_admin_id,
      verified_at = now(),
      paid_at = COALESCE(paid_at, user_submitted_paid_at, now()),
      rejection_reason = NULL,
      admin_remarks = COALESCE(v_clean_remarks, admin_remarks)
  WHERE id = p_payment_id
  RETURNING * INTO v_updated;

  UPDATE public.payment_attempts
  SET status = 'verified', resolved_at = now()
  WHERE payment_id = p_payment_id;

  v_receipt := public._issue_receipt_and_mark_paid(v_updated);
  SELECT * INTO v_updated FROM public.payments WHERE id = p_payment_id;

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
  VALUES (
    v_admin_id,
    'verify_upi_payment',
    'payments',
    v_updated.id,
    jsonb_build_object(
      'student_id', v_updated.student_id,
      'upi_utr', v_updated.upi_utr,
      'payment_channel_method', v_updated.payment_channel_method,
      'recipient_label_snapshot', v_updated.recipient_label_snapshot,
      'payment_component', v_updated.payment_component,
      'amount_paise', v_updated.amount_paise,
      'receipt_number', v_updated.receipt_number,
      'admin_remarks', v_clean_remarks
    )
  );

  PERFORM public._log_payment_notification(
    v_updated.student_id,
    'payment_successful',
    'Payment Verified — Receipt ' || COALESCE(v_receipt.receipt_number, ''),
    'Your payment of ₹' || (v_updated.amount_paise / 100) || ' has been verified by Student-Run Mess Committee, BASEU. Receipt '
      || COALESCE(v_receipt.receipt_number, '') || ' is ready.',
    v_updated.id::text,
    'ver_' || v_updated.id::text,
    v_admin_id,
    'payment_verified'
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_payment_settings_v2(
  BOOLEAN, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT[], TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, JSONB
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_payment_settings_v2(
  BOOLEAN, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT[], TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, JSONB
) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_upsert_batch(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_upsert_batch(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_assign_student_batch(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_assign_student_batch(UUID, UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_upsert_payment_representative(UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_upsert_payment_representative(UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_upsert_central_collection_account(INTEGER, TEXT, TEXT, TEXT, TEXT, BOOLEAN, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_upsert_central_collection_account(INTEGER, TEXT, TEXT, TEXT, TEXT, BOOLEAN, INTEGER) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_get_payment_storage_usage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_payment_storage_usage() TO authenticated;

REVOKE ALL ON FUNCTION public.submit_upi_qr_payment(UUID, TEXT, TEXT, TEXT, UUID, TEXT, INTEGER, TIMESTAMPTZ, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_upi_qr_payment(UUID, TEXT, TEXT, TEXT, UUID, TEXT, INTEGER, TIMESTAMPTZ, UUID, UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_verify_upi_payment(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_verify_upi_payment(UUID, TEXT, TEXT, TEXT) TO authenticated;
