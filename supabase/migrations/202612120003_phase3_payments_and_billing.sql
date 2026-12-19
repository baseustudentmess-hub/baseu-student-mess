-- ============================================================================
-- BASE University Student Mess Portal — Phase 3 Billing, Payments & Receipts
-- ============================================================================
-- Preserves all Phase 2 tables, constraints, triggers, and RLS policies.
-- Adds:
--   1. Configurable UPI QR & Payment Gateway settings on portal_settings
--   2. billing_cycles table with configurable (never invented) due_date
--   3. monthly_accounts payment tracking & immutable ₹4,700 amount_payable_paise
--   4. Extended payments table (gateway orders, UPI UTR, proof path, verification)
--   5. Immutable payment_receipts table issued strictly after verification
--   6. Private storage bucket `payment-proofs` with strict user/admin RLS
--   7. Atomic server-side RPCs for billing, UPI submission, UPI verification,
--      and gateway payment finalization
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Extend portal_settings with Admin-Configurable Payment & UPI Options
-- ----------------------------------------------------------------------------
ALTER TABLE public.portal_settings
  ADD COLUMN IF NOT EXISTS payment_gateway_mode TEXT NOT NULL DEFAULT 'unconfigured',
  ADD COLUMN IF NOT EXISTS payment_gateway_provider TEXT NOT NULL DEFAULT 'razorpay',
  ADD COLUMN IF NOT EXISTS official_upi_id TEXT,
  ADD COLUMN IF NOT EXISTS official_upi_payee_name TEXT NOT NULL DEFAULT 'BASE University Mess Account',
  ADD COLUMN IF NOT EXISTS official_upi_qr_url TEXT,
  ADD COLUMN IF NOT EXISTS payment_instructions TEXT NOT NULL DEFAULT
    'Transfer the exact ₹4,700 monthly mess fee via any UPI app using the official QR code or UPI ID above, then enter the 12-digit UTR / transaction reference below for Mess Office verification.',
  ADD COLUMN IF NOT EXISTS default_due_day_of_month INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_portal_settings_gateway_mode'
  ) THEN
    ALTER TABLE public.portal_settings
      ADD CONSTRAINT chk_portal_settings_gateway_mode
      CHECK (payment_gateway_mode IN ('unconfigured', 'sandbox', 'live'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_portal_settings_due_day'
  ) THEN
    ALTER TABLE public.portal_settings
      ADD CONSTRAINT chk_portal_settings_due_day
      CHECK (default_due_day_of_month IS NULL OR (default_due_day_of_month >= 1 AND default_due_day_of_month <= 28));
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Monthly Billing Cycles Table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.billing_cycles (
  billing_month DATE PRIMARY KEY CHECK (billing_month = date_trunc('month', billing_month)::date),
  due_date DATE,
  generated_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_billing_cycles_updated_at ON public.billing_cycles;
CREATE TRIGGER trg_billing_cycles_updated_at
  BEFORE UPDATE ON public.billing_cycles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. Extend monthly_accounts with Payment Status, Configurable Due Date & Payable
-- ----------------------------------------------------------------------------
ALTER TABLE public.monthly_accounts
  ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS due_date DATE,
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_monthly_accounts_payment_status'
  ) THEN
    ALTER TABLE public.monthly_accounts
      ADD CONSTRAINT chk_monthly_accounts_payment_status
      CHECK (payment_status IN ('pending', 'pending_verification', 'paid', 'failed'));
  END IF;
END $$;

-- Amount payable is strictly ₹4,700 (fixed + base wallet). Reduction credits top up
-- the food wallet and never reduce amount payable without an explicit future rule.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'monthly_accounts'
      AND column_name = 'amount_payable_paise'
  ) THEN
    ALTER TABLE public.monthly_accounts
      ADD COLUMN amount_payable_paise INTEGER
      GENERATED ALWAYS AS (fixed_charge_paise + base_food_wallet_paise) STORED;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 4. Extend payments Table for Gateway & UPI QR Verification Workflows
-- ----------------------------------------------------------------------------
ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_payment_method_check,
  DROP CONSTRAINT IF EXISTS payments_payment_status_check;

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS gateway_provider TEXT,
  ADD COLUMN IF NOT EXISTS gateway_order_id TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS gateway_payment_id TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS gateway_signature TEXT,
  ADD COLUMN IF NOT EXISTS gateway_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS upi_utr TEXT,
  ADD COLUMN IF NOT EXISTS proof_storage_path TEXT,
  ADD COLUMN IF NOT EXISTS verified_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT,
  ADD COLUMN IF NOT EXISTS receipt_number TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.payments
  ADD CONSTRAINT payments_payment_method_check
    CHECK (payment_method IN ('razorpay_online', 'upi_qr', 'upi', 'bank_transfer', 'campus_desk', 'pending_setup')),
  ADD CONSTRAINT payments_payment_status_check
    CHECK (payment_status IN ('pending', 'pending_verification', 'verified', 'failed', 'cancelled', 'rejected', 'refunded')),
  ADD CONSTRAINT chk_payments_rejection_requires_reason
    CHECK (payment_status <> 'rejected' OR (rejection_reason IS NOT NULL AND char_length(trim(rejection_reason)) >= 3));

-- Prevent duplicate active/verified UPI UTR submissions across students
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_active_upi_utr
  ON public.payments (lower(upi_utr))
  WHERE upi_utr IS NOT NULL AND payment_status NOT IN ('failed', 'cancelled', 'rejected');

CREATE INDEX IF NOT EXISTS idx_payments_status_created
  ON public.payments (payment_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payments_account
  ON public.payments (monthly_account_id);

DROP TRIGGER IF EXISTS trg_payments_updated_at ON public.payments;
CREATE TRIGGER trg_payments_updated_at
  BEFORE UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. Immutable Digital Payment Receipts (Issued Strictly on Verification)
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.receipt_serial_seq START 1001;

CREATE TABLE IF NOT EXISTS public.payment_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL UNIQUE REFERENCES public.payments(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  monthly_account_id UUID NOT NULL REFERENCES public.monthly_accounts(id) ON DELETE RESTRICT,
  receipt_number TEXT NOT NULL UNIQUE,
  university_name TEXT NOT NULL DEFAULT 'Dr. B. R. Ambedkar School of Economics University, Bengaluru',
  student_name TEXT NOT NULL,
  student_roll_no TEXT NOT NULL,
  billing_month DATE NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  payment_method TEXT NOT NULL,
  transaction_reference TEXT NOT NULL,
  paid_at TIMESTAMPTZ NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_receipts_student
  ON public.payment_receipts (student_id, issued_at DESC);

DROP TRIGGER IF EXISTS trg_payment_receipts_append_only ON public.payment_receipts;
CREATE TRIGGER trg_payment_receipts_append_only
  BEFORE UPDATE OR DELETE ON public.payment_receipts
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- ----------------------------------------------------------------------------
-- 6. Private Storage Bucket for UPI Payment Proofs (Best-Effort if Storage Enabled)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'storage' AND table_name = 'buckets') THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'payment-proofs',
      'payment-proofs',
      false,
      5242880,
      ARRAY['image/png', 'image/jpeg', 'image/webp', 'application/pdf']::TEXT[]
    )
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'storage' AND table_name = 'objects') THEN
    DROP POLICY IF EXISTS payment_proofs_student_upload ON storage.objects;
    CREATE POLICY payment_proofs_student_upload
      ON storage.objects
      FOR INSERT
      TO authenticated
      WITH CHECK (
        bucket_id = 'payment-proofs'
        AND (storage.foldername(name))[1] = auth.uid()::text
      );

    DROP POLICY IF EXISTS payment_proofs_read_own_or_admin ON storage.objects;
    CREATE POLICY payment_proofs_read_own_or_admin
      ON storage.objects
      FOR SELECT
      TO authenticated
      USING (
        bucket_id = 'payment-proofs'
        AND (
          (storage.foldername(name))[1] = auth.uid()::text
          OR public.is_active_admin()
        )
      );
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 7. Helper: Issue Receipt & Mark Account Paid (Internal Security Definer)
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
BEGIN
  SELECT * INTO v_existing
  FROM public.payment_receipts
  WHERE payment_id = p_payment.id;

  IF FOUND THEN
    RETURN v_existing;
  END IF;

  SELECT * INTO v_student
  FROM public.profiles
  WHERE id = p_payment.student_id;

  SELECT * INTO v_account
  FROM public.monthly_accounts
  WHERE id = p_payment.monthly_account_id
  FOR UPDATE;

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
  SET payment_status = 'paid',
      paid_at = v_paid_at
  WHERE id = v_account.id;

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
    paid_at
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
    v_paid_at
  )
  RETURNING * INTO v_created;

  RETURN v_created;
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Admin RPC: Idempotent Monthly Billing Generator
-- ----------------------------------------------------------------------------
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
  v_student RECORD;
  v_existed BOOLEAN;
  v_created_count INTEGER := 0;
  v_total_students INTEGER := 0;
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
      'new_accounts_created', v_created_count
    )
  );

  RETURN jsonb_build_object(
    'billing_month', v_month,
    'due_date', p_due_date,
    'active_students', v_total_students,
    'new_accounts_created', v_created_count
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Admin RPC: Update Configurable Payment / UPI Settings
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_update_payment_settings(
  p_official_upi_id TEXT DEFAULT NULL,
  p_official_upi_payee_name TEXT DEFAULT NULL,
  p_official_upi_qr_url TEXT DEFAULT NULL,
  p_payment_instructions TEXT DEFAULT NULL,
  p_default_due_day INTEGER DEFAULT NULL,
  p_payment_gateway_mode TEXT DEFAULT NULL
)
RETURNS public.portal_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_updated public.portal_settings;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may update payment settings.'
      USING ERRCODE = '42501';
  END IF;

  -- Live gateway activation is intentionally blocked from UI RPC without explicit authorization
  IF p_payment_gateway_mode IS NOT NULL AND p_payment_gateway_mode NOT IN ('unconfigured', 'sandbox') THEN
    RAISE EXCEPTION 'Live payment activation requires explicit server authorization.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.portal_settings
  SET official_upi_id = NULLIF(trim(COALESCE(p_official_upi_id, '')), ''),
      official_upi_payee_name = COALESCE(NULLIF(trim(p_official_upi_payee_name), ''), official_upi_payee_name),
      official_upi_qr_url = NULLIF(trim(COALESCE(p_official_upi_qr_url, '')), ''),
      payment_instructions = COALESCE(NULLIF(trim(p_payment_instructions), ''), payment_instructions),
      default_due_day_of_month = p_default_due_day,
      payment_gateway_mode = COALESCE(p_payment_gateway_mode, payment_gateway_mode),
      updated_at = now()
  WHERE id = 1
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id,
    action,
    target_table,
    target_id,
    metadata
  )
  VALUES (
    v_admin_id,
    'update_payment_settings',
    'portal_settings',
    NULL,
    jsonb_build_object(
      'official_upi_id', v_updated.official_upi_id,
      'has_qr_url', v_updated.official_upi_qr_url IS NOT NULL,
      'default_due_day', v_updated.default_due_day_of_month,
      'gateway_mode', v_updated.payment_gateway_mode
    )
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Student RPC: Submit UPI QR Payment for Manual Verification
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_upi_qr_payment(
  p_monthly_account_id UUID,
  p_upi_utr TEXT,
  p_proof_storage_path TEXT DEFAULT NULL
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

  IF v_account.payment_status = 'paid' THEN
    RAISE EXCEPTION 'This billing month has already been paid and verified.'
      USING ERRCODE = '23505';
  END IF;

  IF v_account.payment_status = 'pending_verification' THEN
    RAISE EXCEPTION 'A UPI submission for this billing month is already awaiting admin verification.'
      USING ERRCODE = '23505';
  END IF;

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

  -- Server determines amount strictly from monthly_accounts.amount_payable_paise (₹4,700)
  INSERT INTO public.payments (
    student_id,
    monthly_account_id,
    amount_paise,
    payment_method,
    payment_reference,
    upi_utr,
    proof_storage_path,
    payment_status
  )
  VALUES (
    v_uid,
    v_account.id,
    v_account.amount_payable_paise,
    'upi_qr',
    'UTR-' || v_clean_utr,
    v_clean_utr,
    NULLIF(trim(COALESCE(p_proof_storage_path, '')), ''),
    'pending_verification'
  )
  RETURNING * INTO v_created;

  UPDATE public.monthly_accounts
  SET payment_status = 'pending_verification'
  WHERE id = v_account.id;

  RETURN v_created;
END;
$$;

-- ----------------------------------------------------------------------------
-- 11. Admin RPC: Verify or Reject Submitted UPI QR Payment
-- ----------------------------------------------------------------------------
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
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may verify payments.'
      USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('verified', 'rejected') THEN
    RAISE EXCEPTION 'Invalid decision (%). Must be verified or rejected.', p_decision
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_pay
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;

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
    SET payment_status = 'pending'
    WHERE id = v_pay.monthly_account_id
      AND payment_status = 'pending_verification';

    INSERT INTO public.admin_audit_logs (
      acting_admin_id,
      action,
      target_table,
      target_id,
      metadata
    )
    VALUES (
      v_admin_id,
      'reject_upi_payment',
      'payments',
      v_updated.id,
      jsonb_build_object(
        'student_id', v_updated.student_id,
        'upi_utr', v_updated.upi_utr,
        'amount_paise', v_updated.amount_paise,
        'rejection_reason', v_clean_reason
      )
    );

    RETURN v_updated;
  END IF;

  -- Decision = 'verified': mark verified, update account to paid, issue receipt, log audit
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
    acting_admin_id,
    action,
    target_table,
    target_id,
    metadata
  )
  VALUES (
    v_admin_id,
    'verify_upi_payment',
    'payments',
    v_updated.id,
    jsonb_build_object(
      'student_id', v_updated.student_id,
      'upi_utr', v_updated.upi_utr,
      'amount_paise', v_updated.amount_paise,
      'receipt_number', v_updated.receipt_number
    )
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 12. Service-Role-Only RPC: Idempotent Gateway Payment Finalization
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finalize_verified_gateway_payment(
  p_gateway_order_id TEXT,
  p_gateway_payment_id TEXT,
  p_gateway_signature TEXT DEFAULT NULL,
  p_gateway_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS public.payment_receipts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
  v_pay public.payments;
  v_receipt public.payment_receipts;
BEGIN
  IF v_jwt_role <> 'service_role' AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Unauthorized: gateway payment finalization is restricted to trusted server functions.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_pay
  FROM public.payments
  WHERE gateway_order_id = p_gateway_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gateway order % not found.', p_gateway_order_id
      USING ERRCODE = 'P0002';
  END IF;

  -- Idempotency: duplicate callbacks or webhook retries return existing receipt cleanly
  IF v_pay.payment_status = 'verified' THEN
    SELECT * INTO v_receipt FROM public.payment_receipts WHERE payment_id = v_pay.id;
    RETURN v_receipt;
  END IF;

  UPDATE public.payments
  SET payment_status = 'verified',
      gateway_payment_id = p_gateway_payment_id,
      gateway_signature = COALESCE(p_gateway_signature, gateway_signature),
      gateway_payload = COALESCE(p_gateway_payload, gateway_payload),
      payment_reference = p_gateway_payment_id,
      paid_at = COALESCE(paid_at, now())
  WHERE id = v_pay.id
  RETURNING * INTO v_pay;

  v_receipt := public._issue_receipt_and_mark_paid(v_pay);
  RETURN v_receipt;
END;
$$;

-- ----------------------------------------------------------------------------
-- 13. RLS Policies & Function Permissions for Phase 3 Tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.billing_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_receipts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.billing_cycles FROM anon, authenticated;
REVOKE ALL ON public.payment_receipts FROM anon, authenticated;

GRANT SELECT ON public.billing_cycles TO authenticated;
GRANT SELECT ON public.payment_receipts TO authenticated;

GRANT EXECUTE ON FUNCTION public.admin_generate_monthly_billing(DATE, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_payment_settings(TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_upi_qr_payment(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_verify_upi_payment(UUID, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.finalize_verified_gateway_payment(TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_verified_gateway_payment(TEXT, TEXT, TEXT, JSONB) TO service_role;

DROP POLICY IF EXISTS billing_cycles_select_authenticated ON public.billing_cycles;
CREATE POLICY billing_cycles_select_authenticated
  ON public.billing_cycles
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS payment_receipts_select_own_or_admin ON public.payment_receipts;
CREATE POLICY payment_receipts_select_own_or_admin
  ON public.payment_receipts
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() OR public.is_active_admin());
