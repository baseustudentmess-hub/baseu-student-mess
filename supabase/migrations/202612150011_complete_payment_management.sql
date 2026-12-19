-- ============================================================================
-- BASE University Student Mess Portal — Migration 0011
-- Complete Payment Management System:
--   Student-Run Mess Committee, BASEU
-- ============================================================================
-- Preserves all Phase 1–3, Onboarding, Menu, Mess Rep, Dynamic Fee, eSSL,
-- and Migration 0010 centralized fee structures.
-- Extends with:
--   1. Canonical payment statuses (initiated, pending_verification, verified,
--      failed, rejected, refunded, partially_refunded, cancelled) + attempts
--   2. Dynamic UPI QR attempt tracking & multi-provider gateway readiness
--      (Razorpay / Cashfree / PayU) + webhook deduplication log
--   3. Admin manual payment recording (Cash / Bank Transfer / Other)
--   4. Immutable payment corrections history (preserving original values)
--   5. Admin-controlled full & partial refunds + refund receipts
--   6. Monthly statement generator RPC (complete financial breakdown)
--   7. WhatsApp notification simulation + reminder scheduler + Email logs
--   8. Fee change student notifications & strict RLS isolation
-- ============================================================================

CREATE SEQUENCE IF NOT EXISTS public.payment_attempt_seq START 1001;
CREATE SEQUENCE IF NOT EXISTS public.refund_serial_seq START 1001;

-- ----------------------------------------------------------------------------
-- 1. Extend portal_settings with Committee Name, Provider & Notification Config
-- ----------------------------------------------------------------------------
ALTER TABLE public.portal_settings
  ADD COLUMN IF NOT EXISTS committee_name TEXT NOT NULL DEFAULT 'Student-Run Mess Committee, BASEU',
  ADD COLUMN IF NOT EXISTS upi_qr_mode TEXT NOT NULL DEFAULT 'provider_dynamic',
  ADD COLUMN IF NOT EXISTS email_notifications_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS whatsapp_mode TEXT NOT NULL DEFAULT 'simulation',
  ADD COLUMN IF NOT EXISTS whatsapp_reminder_schedule TEXT NOT NULL DEFAULT 'monthly_10th',
  ADD COLUMN IF NOT EXISTS whatsapp_reminder_frequency TEXT NOT NULL DEFAULT 'every_3_days',
  ADD COLUMN IF NOT EXISTS whatsapp_reminder_time TEXT NOT NULL DEFAULT '10:00',
  ADD COLUMN IF NOT EXISTS whatsapp_excluded_student_ids UUID[] NOT NULL DEFAULT '{}'::uuid[];

UPDATE public.portal_settings
SET committee_name = 'Student-Run Mess Committee, BASEU'
WHERE id = 1;

ALTER TABLE public.portal_settings
  DROP CONSTRAINT IF EXISTS chk_portal_settings_provider,
  DROP CONSTRAINT IF EXISTS chk_portal_settings_upi_qr_mode,
  DROP CONSTRAINT IF EXISTS chk_portal_settings_whatsapp_mode,
  DROP CONSTRAINT IF EXISTS chk_portal_settings_whatsapp_freq;

ALTER TABLE public.portal_settings
  ADD CONSTRAINT chk_portal_settings_provider
    CHECK (payment_gateway_provider IN ('razorpay', 'cashfree', 'payu')),
  ADD CONSTRAINT chk_portal_settings_upi_qr_mode
    CHECK (upi_qr_mode IN ('provider_dynamic', 'unconfigured')),
  ADD CONSTRAINT chk_portal_settings_whatsapp_mode
    CHECK (whatsapp_mode IN ('disabled', 'simulation', 'cloud_api')),
  ADD CONSTRAINT chk_portal_settings_whatsapp_freq
    CHECK (whatsapp_reminder_frequency IN ('once', 'every_3_days', 'weekly'));

-- ----------------------------------------------------------------------------
-- 2. Extend payments & payment_receipts for Full Payment Lifecycle
-- ----------------------------------------------------------------------------
ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_payment_method_check,
  DROP CONSTRAINT IF EXISTS payments_payment_status_check,
  DROP CONSTRAINT IF EXISTS chk_payments_refunded_nonneg;

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS attempt_reference TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS dynamic_qr_id TEXT,
  ADD COLUMN IF NOT EXISTS dynamic_qr_payload TEXT,
  ADD COLUMN IF NOT EXISTS dynamic_qr_url TEXT,
  ADD COLUMN IF NOT EXISTS dynamic_qr_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_manual_entry BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS manual_remarks TEXT,
  ADD COLUMN IF NOT EXISTS entered_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS refunded_paise INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_corrected BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS effective_amount_paise INTEGER,
  ADD COLUMN IF NOT EXISTS effective_component TEXT,
  ADD COLUMN IF NOT EXISTS effective_fixed_component_paise INTEGER,
  ADD COLUMN IF NOT EXISTS effective_wallet_component_paise INTEGER,
  ADD COLUMN IF NOT EXISTS effective_method TEXT,
  ADD COLUMN IF NOT EXISTS effective_reference TEXT,
  ADD COLUMN IF NOT EXISTS effective_paid_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_corrected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_corrected_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT;

ALTER TABLE public.payments
  ADD CONSTRAINT payments_payment_method_check
    CHECK (payment_method IN (
      'razorpay_online',
      'cashfree_online',
      'payu_online',
      'dynamic_upi_qr',
      'upi_qr',
      'upi',
      'bank_transfer',
      'cash',
      'campus_desk',
      'other',
      'pending_setup'
    )),
  ADD CONSTRAINT payments_payment_status_check
    CHECK (payment_status IN (
      'initiated',
      'pending',
      'pending_verification',
      'verified',
      'failed',
      'rejected',
      'refunded',
      'partially_refunded',
      'cancelled'
    )),
  ADD CONSTRAINT chk_payments_refunded_nonneg CHECK (refunded_paise >= 0);

CREATE INDEX IF NOT EXISTS idx_payments_student_created
  ON public.payments (student_id, created_at DESC);

ALTER TABLE public.payment_receipts
  ALTER COLUMN university_name SET DEFAULT 'Student-Run Mess Committee, BASEU';

ALTER TABLE public.payment_receipts
  ADD COLUMN IF NOT EXISTS committee_name TEXT NOT NULL DEFAULT 'Student-Run Mess Committee, BASEU',
  ADD COLUMN IF NOT EXISTS verification_status TEXT NOT NULL DEFAULT 'Verified';

-- ----------------------------------------------------------------------------
-- 3. Extend wallet_transactions & student_notifications Constraints
-- ----------------------------------------------------------------------------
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
      'payment_refund',
      'adjustment'
    ));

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
      'attendance_adjustment',
      'payment_verified',
      'payment_rejected',
      'payment_corrected',
      'refund_initiated',
      'refund_completed',
      'fee_configuration_changed'
    ));

-- ----------------------------------------------------------------------------
-- 4. Payment Attempts, Webhook Deduplication, Corrections, Refunds & Logs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID REFERENCES public.payments(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  monthly_account_id UUID NOT NULL REFERENCES public.monthly_accounts(id) ON DELETE RESTRICT,
  payment_component TEXT NOT NULL CHECK (payment_component IN ('fixed_only', 'wallet_only', 'both')),
  attempt_reference TEXT NOT NULL UNIQUE,
  method TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'razorpay',
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  provider_attempt_id TEXT,
  qr_payload TEXT,
  qr_image_url TEXT,
  status TEXT NOT NULL DEFAULT 'initiated' CHECK (status IN (
    'initiated',
    'pending_verification',
    'verified',
    'failed',
    'rejected',
    'expired',
    'cancelled'
  )),
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_payment_attempts_student
  ON public.payment_attempts (student_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.payment_webhook_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  order_id TEXT,
  payment_id TEXT,
  signature_verified BOOLEAN NOT NULL DEFAULT FALSE,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);

-- Immutable append-only payment correction audit log
CREATE TABLE IF NOT EXISTS public.payment_corrections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  monthly_account_id UUID NOT NULL REFERENCES public.monthly_accounts(id) ON DELETE RESTRICT,
  original_amount_paise INTEGER NOT NULL,
  corrected_amount_paise INTEGER NOT NULL CHECK (corrected_amount_paise > 0),
  original_component TEXT NOT NULL,
  corrected_component TEXT NOT NULL CHECK (corrected_component IN ('fixed_only', 'wallet_only', 'both')),
  original_fixed_component_paise INTEGER NOT NULL DEFAULT 0,
  corrected_fixed_component_paise INTEGER NOT NULL DEFAULT 0,
  original_wallet_component_paise INTEGER NOT NULL DEFAULT 0,
  corrected_wallet_component_paise INTEGER NOT NULL DEFAULT 0,
  original_method TEXT NOT NULL,
  corrected_method TEXT NOT NULL,
  original_reference TEXT,
  corrected_reference TEXT,
  original_paid_at TIMESTAMPTZ,
  corrected_paid_at TIMESTAMPTZ,
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) >= 5),
  corrected_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_corrections_payment
  ON public.payment_corrections (payment_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_payment_corrections_append_only ON public.payment_corrections;
CREATE TRIGGER trg_payment_corrections_append_only
  BEFORE UPDATE OR DELETE ON public.payment_corrections
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- Admin-controlled refunds table
CREATE TABLE IF NOT EXISTS public.payment_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_number TEXT NOT NULL UNIQUE,
  payment_id UUID NOT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  monthly_account_id UUID NOT NULL REFERENCES public.monthly_accounts(id) ON DELETE RESTRICT,
  refund_amount_paise INTEGER NOT NULL CHECK (refund_amount_paise > 0),
  fixed_refund_paise INTEGER NOT NULL DEFAULT 0 CHECK (fixed_refund_paise >= 0),
  wallet_refund_paise INTEGER NOT NULL DEFAULT 0 CHECK (wallet_refund_paise >= 0),
  refund_reason TEXT NOT NULL CHECK (char_length(trim(refund_reason)) >= 5),
  refund_date DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Kolkata')::date,
  refund_method TEXT NOT NULL DEFAULT 'bank_transfer' CHECK (refund_method IN ('gateway_refund', 'upi_transfer', 'bank_transfer', 'cash', 'other')),
  refund_reference TEXT,
  provider_refund_id TEXT,
  refund_status TEXT NOT NULL DEFAULT 'requested_by_admin' CHECK (refund_status IN (
    'requested_by_admin',
    'processing',
    'successful',
    'failed',
    'cancelled'
  )),
  initiated_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_refunds_payment
  ON public.payment_refunds (payment_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_refunds_student
  ON public.payment_refunds (student_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_payment_refunds_updated_at ON public.payment_refunds;
CREATE TRIGGER trg_payment_refunds_updated_at
  BEFORE UPDATE ON public.payment_refunds
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Unified Notification Dispatch Logs (WhatsApp Simulation & Email Delivery)
CREATE TABLE IF NOT EXISTS public.notification_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email')),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'payment_successful',
    'payment_pending_verification',
    'payment_rejected',
    'payment_corrected',
    'refund_initiated',
    'refund_completed',
    'fee_configuration_changed',
    'outstanding_reminder'
  )),
  delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('simulation', 'resend', 'cloud_api', 'unconfigured')),
  delivery_status TEXT NOT NULL CHECK (delivery_status IN ('simulated', 'sent', 'skipped_unconfigured', 'failed')),
  recipient TEXT,
  subject TEXT,
  message_body TEXT NOT NULL,
  reference_id TEXT,
  dedup_key TEXT UNIQUE,
  triggered_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notification_logs_student_created
  ON public.notification_logs (student_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 5. Internal Helper: Emit Notification & WhatsApp Simulation Log
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._log_payment_notification(
  p_student_id UUID,
  p_event_type TEXT,
  p_title TEXT,
  p_message TEXT,
  p_reference_id TEXT DEFAULT NULL,
  p_dedup_key TEXT DEFAULT NULL,
  p_triggered_by UUID DEFAULT NULL,
  p_in_app_type TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student public.profiles;
  v_settings public.portal_settings;
  v_wa_mode TEXT;
BEGIN
  SELECT * INTO v_student FROM public.profiles WHERE id = p_student_id;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT * INTO v_settings FROM public.portal_settings WHERE id = 1;
  v_wa_mode := COALESCE(v_settings.whatsapp_mode, 'simulation');

  IF p_in_app_type IS NOT NULL THEN
    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (p_student_id, p_in_app_type, p_title, p_message);
  END IF;

  IF v_wa_mode <> 'disabled' THEN
    INSERT INTO public.notification_logs (
      student_id,
      channel,
      event_type,
      delivery_mode,
      delivery_status,
      recipient,
      subject,
      message_body,
      reference_id,
      dedup_key,
      triggered_by
    )
    VALUES (
      p_student_id,
      'whatsapp',
      p_event_type,
      CASE WHEN v_wa_mode = 'cloud_api' THEN 'cloud_api' ELSE 'simulation' END,
      CASE WHEN v_wa_mode = 'cloud_api' THEN 'skipped_unconfigured' ELSE 'simulated' END,
      COALESCE(NULLIF(trim(COALESCE(v_student.mobile_number, '')), ''), v_student.university_email),
      p_title,
      '[Student-Run Mess Committee, BASEU] ' || p_message,
      p_reference_id,
      CASE WHEN p_dedup_key IS NOT NULL THEN 'wa_' || p_dedup_key ELSE NULL END,
      p_triggered_by
    )
    ON CONFLICT (dedup_key) DO NOTHING;
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Server-Authoritative Paid-Balance Synchronization from Payments & Refunds
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._sync_account_paid_totals(
  p_account_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fixed_verified INTEGER := 0;
  v_wallet_verified INTEGER := 0;
  v_fixed_refunded INTEGER := 0;
  v_wallet_refunded INTEGER := 0;
  v_acct public.monthly_accounts;
BEGIN
  SELECT * INTO v_acct FROM public.monthly_accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT
    COALESCE(SUM(COALESCE(p.effective_fixed_component_paise, p.fixed_component_paise, 0)), 0),
    COALESCE(SUM(COALESCE(p.effective_wallet_component_paise, p.wallet_component_paise, 0)), 0)
  INTO v_fixed_verified, v_wallet_verified
  FROM public.payments p
  WHERE p.monthly_account_id = p_account_id
    AND p.payment_status IN ('verified', 'partially_refunded', 'refunded');

  SELECT
    COALESCE(SUM(r.fixed_refund_paise), 0),
    COALESCE(SUM(r.wallet_refund_paise), 0)
  INTO v_fixed_refunded, v_wallet_refunded
  FROM public.payment_refunds r
  WHERE r.monthly_account_id = p_account_id
    AND r.refund_status = 'successful';

  UPDATE public.monthly_accounts
  SET
    fixed_paid_paise = GREATEST(0, v_fixed_verified - v_fixed_refunded),
    wallet_paid_paise = GREATEST(0, v_wallet_verified - v_wallet_refunded)
  WHERE id = p_account_id;

  PERFORM public.recompute_student_monthly_financials(v_acct.student_id, v_acct.billing_month);
END;
$$;

-- Extend sync_monthly_account_overall_status to also detect unresolved 'initiated'/'pending' gateway/QR attempts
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
  v_wallet_done := (v_acct.is_full_month_opt_out OR v_acct.wallet_payable_paise = 0);

  v_next_fixed_status := CASE
    WHEN v_has_pending_fixed THEN 'pending_verification'
    WHEN v_fixed_done THEN 'paid'
    WHEN v_has_failed_fixed AND v_acct.fixed_paid_paise = 0 THEN 'failed'
    ELSE 'unpaid'
  END;

  v_next_wallet_status := CASE
    WHEN v_acct.is_full_month_opt_out THEN 'unpaid'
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

-- Upgrade _issue_receipt_and_mark_paid to set Student-Run Mess Committee, BASEU & call _sync_account_paid_totals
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
-- 7. Dynamic UPI QR Attempt Initiation & Unresolved Submission Protection
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_initiate_upi_qr_attempt(
  p_monthly_account_id UUID,
  p_payment_component TEXT DEFAULT 'both'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_account public.monthly_accounts;
  v_settings public.portal_settings;
  v_comp TEXT := COALESCE(p_payment_component, 'both');
  v_parts RECORD;
  v_existing public.payments;
  v_attempt_ref TEXT;
  v_seq BIGINT;
  v_upi_uri TEXT;
  v_created_pay public.payments;
  v_created_attempt public.payment_attempts;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Only active student accounts may initiate mess fee payments.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_settings FROM public.portal_settings WHERE id = 1;
  IF v_settings.official_upi_id IS NULL AND v_settings.official_upi_qr_url IS NULL THEN
    RAISE EXCEPTION 'Official UPI payment details have not been configured by the Mess Office yet.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_account
  FROM public.monthly_accounts
  WHERE id = p_monthly_account_id AND student_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Monthly billing account not found for your profile.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Check unresolved active payment for an overlapping component
  SELECT * INTO v_existing
  FROM public.payments
  WHERE student_id = v_uid
    AND monthly_account_id = v_account.id
    AND payment_status IN ('initiated', 'pending', 'pending_verification')
    AND (
      v_comp = 'both'
      OR payment_component = 'both'
      OR payment_component = v_comp
    )
  ORDER BY created_at DESC
  LIMIT 1;

  IF FOUND THEN
    IF v_existing.payment_status = 'pending_verification' THEN
      RAISE EXCEPTION 'An earlier payment submission (%) is already awaiting Mess Office verification for this component.', v_existing.payment_reference
        USING ERRCODE = '23505';
    END IF;
    -- Safe resume/reuse of existing initiated UPI attempt without creating duplicates
    IF v_existing.payment_method IN ('dynamic_upi_qr', 'upi_qr') AND v_existing.dynamic_qr_payload IS NOT NULL THEN
      RETURN jsonb_build_object(
        'payment', row_to_json(v_existing),
        'attempt_reference', COALESCE(v_existing.attempt_reference, v_existing.payment_reference),
        'qr_payload', v_existing.dynamic_qr_payload,
        'qr_image_url', v_existing.dynamic_qr_url,
        'reused', TRUE
      );
    END IF;
    RAISE EXCEPTION 'An earlier payment attempt (%) is still unresolved. Complete or cancel it before starting a new attempt.',
      COALESCE(v_existing.attempt_reference, v_existing.gateway_order_id, v_existing.id::text)
      USING ERRCODE = '23505';
  END IF;

  SELECT * INTO v_parts FROM public.compute_component_payable(v_account, v_comp);

  v_seq := nextval('public.payment_attempt_seq');
  v_attempt_ref := 'BASEU-QR-' || to_char(v_account.billing_month, 'YYYYMM') || '-' || lpad(v_seq::text, 5, '0');

  -- Construct standard NPCI dynamic UPI URI if official_upi_id is set (for display/QR scan only; NEVER auto-verifies)
  IF v_settings.official_upi_id IS NOT NULL THEN
    v_upi_uri := 'upi://pay?pa=' || v_settings.official_upi_id
      || '&pn=' || replace(COALESCE(v_settings.official_upi_payee_name, 'Student-Run Mess Committee, BASEU'), ' ', '%20')
      || '&tr=' || v_attempt_ref
      || '&tn=' || replace('Mess Fee ' || to_char(v_account.billing_month, 'Mon YYYY') || ' ' || v_attempt_ref, ' ', '%20')
      || '&am=' || trim(to_char((v_parts.total_part_paise / 100.0), '9999990.00'))
      || '&cu=INR';
  ELSE
    v_upi_uri := NULL;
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
    attempt_reference,
    dynamic_qr_id,
    dynamic_qr_payload,
    dynamic_qr_url,
    dynamic_qr_expires_at,
    payment_status
  )
  VALUES (
    v_uid,
    v_account.id,
    v_parts.total_part_paise,
    v_comp,
    v_parts.fixed_part_paise,
    v_parts.wallet_part_paise,
    'dynamic_upi_qr',
    v_attempt_ref,
    v_attempt_ref,
    v_attempt_ref,
    v_upi_uri,
    v_settings.official_upi_qr_url,
    now() + INTERVAL '30 minutes',
    'initiated'
  )
  RETURNING * INTO v_created_pay;

  INSERT INTO public.payment_attempts (
    payment_id,
    student_id,
    monthly_account_id,
    payment_component,
    attempt_reference,
    method,
    provider,
    amount_paise,
    qr_payload,
    qr_image_url,
    status,
    expires_at
  )
  VALUES (
    v_created_pay.id,
    v_uid,
    v_account.id,
    v_comp,
    v_attempt_ref,
    'dynamic_upi_qr',
    COALESCE(v_settings.payment_gateway_provider, 'razorpay'),
    v_parts.total_part_paise,
    v_upi_uri,
    v_settings.official_upi_qr_url,
    'initiated',
    v_created_pay.dynamic_qr_expires_at
  )
  RETURNING * INTO v_created_attempt;

  RETURN jsonb_build_object(
    'payment', row_to_json(v_created_pay),
    'attempt', row_to_json(v_created_attempt),
    'attempt_reference', v_attempt_ref,
    'qr_payload', v_upi_uri,
    'qr_image_url', v_settings.official_upi_qr_url,
    'reused', FALSE
  );
END;
$$;

-- Cancel an unresolved initiated/pending attempt safely so student can switch components/methods
CREATE OR REPLACE FUNCTION public.student_cancel_initiated_payment(
  p_payment_id UUID
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_pay public.payments;
  v_updated public.payments;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id AND student_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment attempt not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_pay.payment_status NOT IN ('initiated', 'pending') THEN
    RAISE EXCEPTION 'Only unresolved initiated/pending attempts can be cancelled (current status: %).', v_pay.payment_status
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.payments
  SET payment_status = 'cancelled',
      rejection_reason = 'Cancelled by student before verification'
  WHERE id = v_pay.id
  RETURNING * INTO v_updated;

  UPDATE public.payment_attempts
  SET status = 'cancelled',
      resolved_at = now()
  WHERE payment_id = v_pay.id AND status = 'initiated';

  PERFORM public.sync_monthly_account_overall_status(v_pay.monthly_account_id);
  RETURN v_updated;
END;
$$;

-- Update submit_upi_qr_payment to accept optional p_payment_id (linking to an initiated dynamic QR attempt)
DROP FUNCTION IF EXISTS public.submit_upi_qr_payment(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.submit_upi_qr_payment(UUID, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.submit_upi_qr_payment(
  p_monthly_account_id UUID,
  p_upi_utr TEXT,
  p_proof_storage_path TEXT DEFAULT NULL,
  p_payment_component TEXT DEFAULT 'both',
  p_payment_id UUID DEFAULT NULL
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

  IF p_payment_id IS NOT NULL THEN
    SELECT * INTO v_created
    FROM public.payments
    WHERE id = p_payment_id AND student_id = v_uid AND monthly_account_id = v_account.id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected QR attempt not found.' USING ERRCODE = 'P0002';
    END IF;
    IF v_created.payment_status NOT IN ('initiated', 'pending') THEN
      RAISE EXCEPTION 'This payment attempt has already been submitted (%).', v_created.payment_status
        USING ERRCODE = '23505';
    END IF;

    UPDATE public.payments
    SET
      upi_utr = v_clean_utr,
      payment_reference = 'UTR-' || v_clean_utr,
      proof_storage_path = COALESCE(NULLIF(trim(COALESCE(p_proof_storage_path, '')), ''), proof_storage_path),
      payment_status = 'pending_verification'
    WHERE id = v_created.id
    RETURNING * INTO v_created;

    UPDATE public.payment_attempts
    SET status = 'pending_verification'
    WHERE payment_id = v_created.id;
  ELSE
    SELECT * INTO v_parts FROM public.compute_component_payable(v_account, v_comp);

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
  END IF;

  PERFORM public.sync_monthly_account_overall_status(v_account.id);

  PERFORM public._log_payment_notification(
    v_uid,
    'payment_pending_verification',
    'UPI Submission Pending Verification',
    'Your UPI payment reference (' || v_clean_utr || ') for ' || to_char(v_account.billing_month, 'Mon YYYY')
      || ' (₹' || (v_created.amount_paise / 100) || ') is queued for verification.',
    v_created.id::text,
    'pend_' || v_created.id::text,
    NULL,
    NULL
  );

  RETURN v_created;
END;
$$;

-- Upgrade admin_verify_upi_payment to emit notification logs on verified/rejected decisions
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
  v_receipt public.payment_receipts;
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

    UPDATE public.payment_attempts
    SET status = 'rejected', resolved_at = now()
    WHERE payment_id = p_payment_id;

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
        'payment_component', v_updated.payment_component,
        'amount_paise', v_updated.amount_paise,
        'rejection_reason', v_clean_reason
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

  UPDATE public.payments
  SET payment_status = 'verified',
      verified_by = v_admin_id,
      verified_at = now(),
      paid_at = COALESCE(paid_at, now()),
      rejection_reason = NULL
  WHERE id = p_payment_id
  RETURNING * INTO v_updated;

  UPDATE public.payment_attempts
  SET status = 'verified', resolved_at = now()
  WHERE payment_id = p_payment_id;

  v_receipt := public._issue_receipt_and_mark_paid(v_updated);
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
      'payment_component', v_updated.payment_component,
      'amount_paise', v_updated.amount_paise,
      'receipt_number', v_updated.receipt_number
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

-- ----------------------------------------------------------------------------
-- 8. Admin RPC: Record Manual Payment (Cash / Bank Transfer / Other)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_record_manual_payment(
  p_student_id UUID,
  p_billing_month DATE,
  p_payment_component TEXT, -- 'fixed_only' | 'wallet_only' | 'both'
  p_payment_method TEXT,    -- 'cash' | 'bank_transfer' | 'other'
  p_reference_number TEXT DEFAULT NULL,
  p_paid_at TIMESTAMPTZ DEFAULT now(),
  p_remarks TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_month DATE := date_trunc('month', p_billing_month)::date;
  v_student public.profiles;
  v_account public.monthly_accounts;
  v_parts RECORD;
  v_clean_ref TEXT := NULLIF(upper(regexp_replace(trim(COALESCE(p_reference_number, '')), '\s+', '', 'g')), '');
  v_clean_remarks TEXT := NULLIF(trim(COALESCE(p_remarks, '')), '');
  v_created public.payments;
  v_receipt public.payment_receipts;
  v_seq BIGINT;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may record manual payments.'
      USING ERRCODE = '42501';
  END IF;

  IF p_payment_method NOT IN ('cash', 'bank_transfer', 'other') THEN
    RAISE EXCEPTION 'Manual payment method must be cash, bank_transfer, or other.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = p_student_id;
  IF NOT FOUND OR v_student.role <> 'student' THEN
    RAISE EXCEPTION 'Student profile not found.' USING ERRCODE = 'P0002';
  END IF;

  v_account := public.ensure_student_monthly_account(p_student_id, v_month);
  SELECT * INTO v_account FROM public.monthly_accounts WHERE id = v_account.id FOR UPDATE;

  -- Strictly validate remaining payable component amount from Mess Fee config
  SELECT * INTO v_parts FROM public.compute_component_payable(v_account, p_payment_component);

  IF v_clean_ref IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.payments
    WHERE (lower(COALESCE(payment_reference, '')) = lower(v_clean_ref) OR lower(COALESCE(upi_utr, '')) = lower(v_clean_ref))
      AND payment_status NOT IN ('failed', 'cancelled', 'rejected')
  ) THEN
    RAISE EXCEPTION 'Duplicate reference: % is already linked to an active payment.', v_clean_ref
      USING ERRCODE = '23505';
  END IF;

  v_seq := nextval('public.payment_attempt_seq');
  IF v_clean_ref IS NULL THEN
    v_clean_ref := 'MAN-' || to_char(v_month, 'YYYYMM') || '-' || lpad(v_seq::text, 5, '0');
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
    payment_status,
    is_manual_entry,
    manual_remarks,
    entered_by,
    verified_by,
    verified_at,
    paid_at
  )
  VALUES (
    p_student_id,
    v_account.id,
    v_parts.total_part_paise,
    p_payment_component,
    v_parts.fixed_part_paise,
    v_parts.wallet_part_paise,
    p_payment_method,
    v_clean_ref,
    'verified',
    TRUE,
    v_clean_remarks,
    v_admin_id,
    v_admin_id,
    now(),
    COALESCE(p_paid_at, now())
  )
  RETURNING * INTO v_created;

  v_receipt := public._issue_receipt_and_mark_paid(v_created);
  SELECT * INTO v_created FROM public.payments WHERE id = v_created.id;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    'record_manual_payment',
    'payments',
    v_created.id,
    jsonb_build_object(
      'student_id', p_student_id,
      'billing_month', v_month,
      'payment_component', p_payment_component,
      'payment_method', p_payment_method,
      'amount_paise', v_created.amount_paise,
      'reference', v_clean_ref,
      'receipt_number', v_receipt.receipt_number,
      'remarks', v_clean_remarks
    )
  );

  PERFORM public._log_payment_notification(
    p_student_id,
    'payment_successful',
    'Manual Payment Recorded — Receipt ' || v_receipt.receipt_number,
    'Payment of ₹' || (v_created.amount_paise / 100) || ' (' || p_payment_method || ') for '
      || to_char(v_month, 'Mon YYYY') || ' was recorded by Student-Run Mess Committee, BASEU.',
    v_created.id::text,
    'man_' || v_created.id::text,
    v_admin_id,
    'payment_verified'
  );

  RETURN jsonb_build_object(
    'payment', row_to_json(v_created),
    'receipt', row_to_json(v_receipt)
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Admin RPC: Immutable Payment Correction (Preserves Original Record)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_correct_payment(
  p_payment_id UUID,
  p_corrected_component TEXT,
  p_corrected_amount_paise INTEGER,
  p_corrected_fixed_paise INTEGER,
  p_corrected_wallet_paise INTEGER,
  p_corrected_method TEXT,
  p_corrected_reference TEXT,
  p_corrected_paid_at TIMESTAMPTZ,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_pay public.payments;
  v_clean_reason TEXT := trim(COALESCE(p_reason, ''));
  v_corr public.payment_corrections;
  v_updated public.payments;
  v_cur_amount INTEGER;
  v_cur_comp TEXT;
  v_cur_fixed INTEGER;
  v_cur_wallet INTEGER;
  v_cur_method TEXT;
  v_cur_ref TEXT;
  v_cur_paid_at TIMESTAMPTZ;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may issue payment corrections.'
      USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_reason) < 5 THEN
    RAISE EXCEPTION 'A detailed correction reason (minimum 5 characters) is required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_corrected_component NOT IN ('fixed_only', 'wallet_only', 'both') THEN
    RAISE EXCEPTION 'Invalid payment component: %', p_corrected_component USING ERRCODE = '22023';
  END IF;

  IF p_corrected_amount_paise <= 0 OR p_corrected_fixed_paise < 0 OR p_corrected_wallet_paise < 0
     OR (p_corrected_fixed_paise + p_corrected_wallet_paise) <> p_corrected_amount_paise THEN
    RAISE EXCEPTION 'Corrected fixed + wallet components must sum exactly to corrected amount.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment record not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_pay.payment_status NOT IN ('verified', 'partially_refunded', 'refunded') THEN
    RAISE EXCEPTION 'Only confirmed/verified payments require correction entries (status: %).', v_pay.payment_status
      USING ERRCODE = '22023';
  END IF;

  IF p_corrected_amount_paise < v_pay.refunded_paise THEN
    RAISE EXCEPTION 'Corrected amount (₹%) cannot be lower than already refunded amount (₹%).',
      (p_corrected_amount_paise / 100), (v_pay.refunded_paise / 100)
      USING ERRCODE = '22023';
  END IF;

  v_cur_amount := COALESCE(v_pay.effective_amount_paise, v_pay.amount_paise);
  v_cur_comp := COALESCE(v_pay.effective_component, v_pay.payment_component);
  v_cur_fixed := COALESCE(v_pay.effective_fixed_component_paise, v_pay.fixed_component_paise);
  v_cur_wallet := COALESCE(v_pay.effective_wallet_component_paise, v_pay.wallet_component_paise);
  v_cur_method := COALESCE(v_pay.effective_method, v_pay.payment_method);
  v_cur_ref := COALESCE(v_pay.effective_reference, v_pay.gateway_payment_id, v_pay.upi_utr, v_pay.payment_reference);
  v_cur_paid_at := COALESCE(v_pay.effective_paid_at, v_pay.paid_at);

  -- Append immutable audit record (original payments row columns remain untouched!)
  INSERT INTO public.payment_corrections (
    payment_id,
    student_id,
    monthly_account_id,
    original_amount_paise,
    corrected_amount_paise,
    original_component,
    corrected_component,
    original_fixed_component_paise,
    corrected_fixed_component_paise,
    original_wallet_component_paise,
    corrected_wallet_component_paise,
    original_method,
    corrected_method,
    original_reference,
    corrected_reference,
    original_paid_at,
    corrected_paid_at,
    reason,
    corrected_by
  )
  VALUES (
    v_pay.id,
    v_pay.student_id,
    v_pay.monthly_account_id,
    v_cur_amount,
    p_corrected_amount_paise,
    v_cur_comp,
    p_corrected_component,
    v_cur_fixed,
    p_corrected_fixed_paise,
    v_cur_wallet,
    p_corrected_wallet_paise,
    v_cur_method,
    p_corrected_method,
    v_cur_ref,
    NULLIF(trim(COALESCE(p_corrected_reference, '')), ''),
    v_cur_paid_at,
    COALESCE(p_corrected_paid_at, v_cur_paid_at),
    v_clean_reason,
    v_admin_id
  )
  RETURNING * INTO v_corr;

  -- Update effective projection fields without modifying original columns
  UPDATE public.payments
  SET
    is_corrected = TRUE,
    effective_amount_paise = p_corrected_amount_paise,
    effective_component = p_corrected_component,
    effective_fixed_component_paise = p_corrected_fixed_paise,
    effective_wallet_component_paise = p_corrected_wallet_paise,
    effective_method = p_corrected_method,
    effective_reference = NULLIF(trim(COALESCE(p_corrected_reference, '')), ''),
    effective_paid_at = COALESCE(p_corrected_paid_at, v_cur_paid_at),
    last_corrected_at = now(),
    last_corrected_by = v_admin_id
  WHERE id = v_pay.id
  RETURNING * INTO v_updated;

  PERFORM public._sync_account_paid_totals(v_pay.monthly_account_id);

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    'correct_payment',
    'payment_corrections',
    v_corr.id,
    jsonb_build_object(
      'payment_id', v_pay.id,
      'student_id', v_pay.student_id,
      'original_amount_paise', v_cur_amount,
      'corrected_amount_paise', p_corrected_amount_paise,
      'original_component', v_cur_comp,
      'corrected_component', p_corrected_component,
      'reason', v_clean_reason
    )
  );

  PERFORM public._log_payment_notification(
    v_pay.student_id,
    'payment_corrected',
    'Payment Record Corrected (' || COALESCE(v_pay.receipt_number, 'Mess Payment') || ')',
    'A payment record affecting your account was updated by Student-Run Mess Committee, BASEU to ₹'
      || (p_corrected_amount_paise / 100) || '. Check your updated statement or receipt.',
    v_corr.id::text,
    'corr_' || v_corr.id::text,
    v_admin_id,
    'payment_corrected'
  );

  RETURN jsonb_build_object(
    'payment', row_to_json(v_updated),
    'correction', row_to_json(v_corr)
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Admin RPC: Initiate & Progress Payment Refunds (Full & Partial)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_manage_refund(
  p_action TEXT, -- 'initiate' | 'update_status'
  p_payment_id UUID DEFAULT NULL,
  p_refund_id UUID DEFAULT NULL,
  p_refund_amount_paise INTEGER DEFAULT NULL,
  p_refund_reason TEXT DEFAULT NULL,
  p_refund_date DATE DEFAULT NULL,
  p_refund_method TEXT DEFAULT 'bank_transfer',
  p_refund_reference TEXT DEFAULT NULL,
  p_next_status TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_pay public.payments;
  v_refund public.payment_refunds;
  v_eff_amount INTEGER;
  v_eff_fixed INTEGER;
  v_eff_wallet INTEGER;
  v_in_flight INTEGER := 0;
  v_remaining INTEGER;
  v_fixed_ref INTEGER := 0;
  v_wallet_ref INTEGER := 0;
  v_already_ref_fixed INTEGER := 0;
  v_already_ref_wallet INTEGER := 0;
  v_seq BIGINT;
  v_ref_no TEXT;
  v_clean_reason TEXT := trim(COALESCE(p_refund_reason, ''));
  v_clean_ref TEXT := NULLIF(trim(COALESCE(p_refund_reference, '')), '');
  v_total_success_ref INTEGER := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may process refunds.'
      USING ERRCODE = '42501';
  END IF;

  IF p_action = 'initiate' THEN
    IF p_payment_id IS NULL OR p_refund_amount_paise IS NULL OR p_refund_amount_paise <= 0 THEN
      RAISE EXCEPTION 'Payment ID and positive refund amount are required.' USING ERRCODE = '22023';
    END IF;
    IF char_length(v_clean_reason) < 5 THEN
      RAISE EXCEPTION 'A refund reason (minimum 5 characters) is required.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Original payment record not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_pay.payment_status NOT IN ('verified', 'partially_refunded') THEN
      RAISE EXCEPTION 'Refunds can only be initiated for verified or partially refunded payments.'
        USING ERRCODE = '22023';
    END IF;

    v_eff_amount := COALESCE(v_pay.effective_amount_paise, v_pay.amount_paise);
    v_eff_fixed := COALESCE(v_pay.effective_fixed_component_paise, v_pay.fixed_component_paise);
    v_eff_wallet := COALESCE(v_pay.effective_wallet_component_paise, v_pay.wallet_component_paise);

    SELECT COALESCE(SUM(refund_amount_paise), 0),
           COALESCE(SUM(fixed_refund_paise), 0),
           COALESCE(SUM(wallet_refund_paise), 0)
    INTO v_in_flight, v_already_ref_fixed, v_already_ref_wallet
    FROM public.payment_refunds
    WHERE payment_id = v_pay.id
      AND refund_status IN ('requested_by_admin', 'processing', 'successful');

    v_remaining := v_eff_amount - COALESCE(v_in_flight, 0);
    IF p_refund_amount_paise > v_remaining THEN
      RAISE EXCEPTION 'Refund amount (₹%) exceeds remaining refundable balance (₹%).',
        (p_refund_amount_paise / 100), (v_remaining / 100)
        USING ERRCODE = '22023';
    END IF;

    -- Allocate refund proportion: Food Wallet refundable headroom first, then Fixed headroom
    v_wallet_ref := LEAST(p_refund_amount_paise, GREATEST(0, v_eff_wallet - v_already_ref_wallet));
    v_fixed_ref := p_refund_amount_paise - v_wallet_ref;

    v_seq := nextval('public.refund_serial_seq');
    v_ref_no := 'RFND-' || to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYYMM') || '-' || lpad(v_seq::text, 5, '0');

    INSERT INTO public.payment_refunds (
      refund_number,
      payment_id,
      student_id,
      monthly_account_id,
      refund_amount_paise,
      fixed_refund_paise,
      wallet_refund_paise,
      refund_reason,
      refund_date,
      refund_method,
      refund_reference,
      refund_status,
      initiated_by
    )
    VALUES (
      v_ref_no,
      v_pay.id,
      v_pay.student_id,
      v_pay.monthly_account_id,
      p_refund_amount_paise,
      v_fixed_ref,
      v_wallet_ref,
      v_clean_reason,
      COALESCE(p_refund_date, (now() AT TIME ZONE 'Asia/Kolkata')::date),
      COALESCE(p_refund_method, 'bank_transfer'),
      v_clean_ref,
      'requested_by_admin',
      v_admin_id
    )
    RETURNING * INTO v_refund;

    INSERT INTO public.admin_audit_logs (
      acting_admin_id, action, target_table, target_id, metadata
    )
    VALUES (
      v_admin_id,
      'initiate_payment_refund',
      'payment_refunds',
      v_refund.id,
      jsonb_build_object(
        'refund_number', v_refund.refund_number,
        'payment_id', v_pay.id,
        'student_id', v_pay.student_id,
        'refund_amount_paise', p_refund_amount_paise,
        'refund_reason', v_clean_reason
      )
    );

    PERFORM public._log_payment_notification(
      v_pay.student_id,
      'refund_initiated',
      'Refund Initiated (' || v_refund.refund_number || ')',
      'A refund of ₹' || (v_refund.refund_amount_paise / 100) || ' (' || v_refund.refund_number || ') was initiated by Student-Run Mess Committee, BASEU. Reason: ' || v_clean_reason,
      v_refund.id::text,
      'ref_init_' || v_refund.id::text,
      v_admin_id,
      'refund_initiated'
    );

    RETURN jsonb_build_object('refund', row_to_json(v_refund));
  ELSIF p_action = 'update_status' THEN
    IF p_refund_id IS NULL OR p_next_status NOT IN ('processing', 'successful', 'failed', 'cancelled') THEN
      RAISE EXCEPTION 'Valid refund ID and status transition required.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_refund FROM public.payment_refunds WHERE id = p_refund_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Refund record not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_refund.refund_status IN ('successful', 'failed', 'cancelled') THEN
      RAISE EXCEPTION 'Refund % is already finalized (%).', v_refund.refund_number, v_refund.refund_status
        USING ERRCODE = '23505';
    END IF;

    SELECT * INTO v_pay FROM public.payments WHERE id = v_refund.payment_id FOR UPDATE;

    UPDATE public.payment_refunds
    SET
      refund_status = p_next_status,
      refund_reference = COALESCE(v_clean_ref, refund_reference),
      updated_by = v_admin_id,
      processed_at = CASE WHEN p_next_status = 'successful' THEN COALESCE(processed_at, now()) ELSE processed_at END
    WHERE id = v_refund.id
    RETURNING * INTO v_refund;

    IF p_next_status = 'successful' THEN
      v_eff_amount := COALESCE(v_pay.effective_amount_paise, v_pay.amount_paise);

      SELECT COALESCE(SUM(refund_amount_paise), 0)
      INTO v_total_success_ref
      FROM public.payment_refunds
      WHERE payment_id = v_pay.id AND refund_status = 'successful';

      UPDATE public.payments
      SET
        refunded_paise = v_total_success_ref,
        payment_status = CASE
          WHEN v_total_success_ref >= v_eff_amount THEN 'refunded'
          ELSE 'partially_refunded'
        END
      WHERE id = v_pay.id;

      IF v_refund.wallet_refund_paise > 0 THEN
        INSERT INTO public.wallet_transactions (
          student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
        )
        VALUES (
          v_pay.student_id,
          v_pay.monthly_account_id,
          'payment_refund',
          -v_refund.wallet_refund_paise,
          'Wallet payment refund completed (' || v_refund.refund_number || ': ' || v_refund.refund_reason || ')',
          v_refund.id
        )
        ON CONFLICT DO NOTHING;
      END IF;

      PERFORM public._sync_account_paid_totals(v_pay.monthly_account_id);

      PERFORM public._log_payment_notification(
        v_pay.student_id,
        'refund_completed',
        'Refund Completed (' || v_refund.refund_number || ')',
        'Your refund of ₹' || (v_refund.refund_amount_paise / 100) || ' (' || v_refund.refund_number || ') is marked Successful.',
        v_refund.id::text,
        'ref_done_' || v_refund.id::text,
        v_admin_id,
        'refund_completed'
      );
    END IF;

    INSERT INTO public.admin_audit_logs (
      acting_admin_id, action, target_table, target_id, metadata
    )
    VALUES (
      v_admin_id,
      'update_refund_status',
      'payment_refunds',
      v_refund.id,
      jsonb_build_object(
        'refund_number', v_refund.refund_number,
        'next_status', p_next_status,
        'refund_reference', v_refund.refund_reference
      )
    );

    RETURN jsonb_build_object('refund', row_to_json(v_refund));
  ELSE
    RAISE EXCEPTION 'Invalid refund action: %', p_action USING ERRCODE = '22023';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 11. Admin RPC: WhatsApp Simulation Reminders & Settings
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.admin_update_payment_settings(TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT);

CREATE OR REPLACE FUNCTION public.admin_update_payment_settings(
  p_official_upi_id TEXT DEFAULT NULL,
  p_official_upi_payee_name TEXT DEFAULT NULL,
  p_official_upi_qr_url TEXT DEFAULT NULL,
  p_payment_instructions TEXT DEFAULT NULL,
  p_default_due_day INTEGER DEFAULT NULL,
  p_payment_gateway_mode TEXT DEFAULT NULL,
  p_payment_gateway_provider TEXT DEFAULT NULL,
  p_upi_qr_mode TEXT DEFAULT NULL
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

  IF p_payment_gateway_mode IS NOT NULL AND p_payment_gateway_mode NOT IN ('unconfigured', 'sandbox') THEN
    RAISE EXCEPTION 'Live payment activation requires explicit server authorization.'
      USING ERRCODE = '42501';
  END IF;

  IF p_payment_gateway_provider IS NOT NULL AND p_payment_gateway_provider NOT IN ('razorpay', 'cashfree', 'payu') THEN
    RAISE EXCEPTION 'Unsupported gateway provider: %', p_payment_gateway_provider USING ERRCODE = '22023';
  END IF;

  IF p_upi_qr_mode IS NOT NULL AND p_upi_qr_mode NOT IN ('provider_dynamic', 'unconfigured') THEN
    RAISE EXCEPTION 'Unsupported UPI QR mode: %', p_upi_qr_mode USING ERRCODE = '22023';
  END IF;

  UPDATE public.portal_settings
  SET official_upi_id = NULLIF(trim(COALESCE(p_official_upi_id, '')), ''),
      official_upi_payee_name = COALESCE(NULLIF(trim(p_official_upi_payee_name), ''), official_upi_payee_name),
      official_upi_qr_url = NULLIF(trim(COALESCE(p_official_upi_qr_url, '')), ''),
      payment_instructions = COALESCE(NULLIF(trim(p_payment_instructions), ''), payment_instructions),
      default_due_day_of_month = p_default_due_day,
      payment_gateway_mode = COALESCE(p_payment_gateway_mode, payment_gateway_mode),
      payment_gateway_provider = COALESCE(p_payment_gateway_provider, payment_gateway_provider),
      upi_qr_mode = COALESCE(p_upi_qr_mode, upi_qr_mode),
      updated_at = now()
  WHERE id = 1
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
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
      'gateway_mode', v_updated.payment_gateway_mode,
      'gateway_provider', v_updated.payment_gateway_provider,
      'upi_qr_mode', v_updated.upi_qr_mode
    )
  );

  RETURN v_updated;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_update_payment_settings(TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_update_notification_settings(
  p_whatsapp_mode TEXT,
  p_reminder_schedule TEXT,
  p_reminder_frequency TEXT,
  p_reminder_time TEXT,
  p_excluded_student_ids UUID[],
  p_email_enabled BOOLEAN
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
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  IF p_whatsapp_mode NOT IN ('disabled', 'simulation', 'cloud_api') THEN
    RAISE EXCEPTION 'Invalid WhatsApp mode.' USING ERRCODE = '22023';
  END IF;

  -- Cloud API mode cannot be activated until official WABA secrets exist on server; UI configures safely
  UPDATE public.portal_settings
  SET
    whatsapp_mode = p_whatsapp_mode,
    whatsapp_reminder_schedule = COALESCE(NULLIF(trim(p_reminder_schedule), ''), whatsapp_reminder_schedule),
    whatsapp_reminder_frequency = COALESCE(NULLIF(trim(p_reminder_frequency), ''), whatsapp_reminder_frequency),
    whatsapp_reminder_time = COALESCE(NULLIF(trim(p_reminder_time), ''), whatsapp_reminder_time),
    whatsapp_excluded_student_ids = COALESCE(p_excluded_student_ids, '{}'::uuid[]),
    email_notifications_enabled = COALESCE(p_email_enabled, FALSE)
  WHERE id = 1
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    'update_notification_settings',
    'portal_settings',
    NULL,
    jsonb_build_object(
      'whatsapp_mode', v_updated.whatsapp_mode,
      'reminder_schedule', v_updated.whatsapp_reminder_schedule,
      'reminder_frequency', v_updated.whatsapp_reminder_frequency,
      'excluded_count', COALESCE(array_length(v_updated.whatsapp_excluded_student_ids, 1), 0),
      'email_notifications_enabled', v_updated.email_notifications_enabled
    )
  );

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_send_whatsapp_reminders(
  p_billing_month DATE,
  p_target_student_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_month DATE := date_trunc('month', p_billing_month)::date;
  v_today_str TEXT := to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYYMMDD');
  v_settings public.portal_settings;
  v_row RECORD;
  v_sent_count INTEGER := 0;
  v_skipped_pending INTEGER := 0;
  v_outstanding INTEGER := 0;
  v_dedup TEXT;
  v_inserted INTEGER := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: admin access required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_settings FROM public.portal_settings WHERE id = 1;
  IF v_settings.whatsapp_mode = 'disabled' THEN
    RAISE EXCEPTION 'WhatsApp notification module is currently disabled.' USING ERRCODE = '22023';
  END IF;

  FOR v_row IN
    SELECT
      ma.*,
      p.full_name,
      p.mobile_number,
      p.university_email
    FROM public.monthly_accounts ma
    JOIN public.profiles p ON p.id = ma.student_id
    WHERE ma.billing_month = v_month
      AND p.role = 'student'
      AND p.account_status = 'active'
      AND (p_target_student_id IS NULL OR p.id = p_target_student_id)
      AND NOT (p.id = ANY(COALESCE(v_settings.whatsapp_excluded_student_ids, '{}'::uuid[])))
  LOOP
    IF v_row.payment_status = 'pending_verification' THEN
      v_skipped_pending := v_skipped_pending + 1;
      CONTINUE;
    END IF;

    v_outstanding := COALESCE(v_row.fixed_payable_paise, 0) +
      CASE WHEN v_row.is_full_month_opt_out THEN 0 ELSE COALESCE(v_row.wallet_payable_paise, 0) END;

    IF v_outstanding <= 0 OR v_row.payment_status = 'paid' THEN
      CONTINUE;
    END IF;

    v_dedup := 'rem_' || v_row.student_id::text || '_' || to_char(v_month, 'YYYYMM') || '_' || v_today_str;

    INSERT INTO public.notification_logs (
      student_id,
      channel,
      event_type,
      delivery_mode,
      delivery_status,
      recipient,
      subject,
      message_body,
      reference_id,
      dedup_key,
      triggered_by
    )
    VALUES (
      v_row.student_id,
      'whatsapp',
      'outstanding_reminder',
      CASE WHEN v_settings.whatsapp_mode = 'cloud_api' THEN 'cloud_api' ELSE 'simulation' END,
      CASE WHEN v_settings.whatsapp_mode = 'cloud_api' THEN 'skipped_unconfigured' ELSE 'simulated' END,
      COALESCE(NULLIF(trim(COALESCE(v_row.mobile_number, '')), ''), v_row.university_email),
      'Outstanding Mess Fee Reminder (' || to_char(v_month, 'Mon YYYY') || ')',
      '[Student-Run Mess Committee, BASEU] Dear ' || v_row.full_name || ', your outstanding mess fee for '
        || to_char(v_month, 'Mon YYYY') || ' is ₹' || (v_outstanding / 100) || '. Fixed due: ₹'
        || (COALESCE(v_row.fixed_payable_paise, 0) / 100) || ', Wallet due: ₹'
        || (CASE WHEN v_row.is_full_month_opt_out THEN 0 ELSE COALESCE(v_row.wallet_payable_paise, 0) END / 100) || '.',
      v_row.id::text,
      v_dedup,
      v_admin_id
    )
    ON CONFLICT (dedup_key) DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    v_sent_count := v_sent_count + v_inserted;
  END LOOP;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    'send_whatsapp_reminders',
    'notification_logs',
    NULL,
    jsonb_build_object(
      'billing_month', v_month,
      'target_student_id', p_target_student_id,
      'simulated_count', v_sent_count,
      'skipped_pending_verification', v_skipped_pending,
      'mode', v_settings.whatsapp_mode
    )
  );

  RETURN jsonb_build_object(
    'billing_month', v_month,
    'sent_count', v_sent_count,
    'skipped_pending_verification', v_skipped_pending,
    'mode', v_settings.whatsapp_mode
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 12. Student/Admin Monthly Statement RPC (Official Breakdown & Closing Bal)
-- ----------------------------------------------------------------------------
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
  v_acct public.monthly_accounts;
  v_payments JSONB;
  v_refunds JSONB;
  v_corrections JSONB;
  v_ledger JSONB;
  v_rep_benefits JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_student_id <> v_uid AND NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Access denied: cannot inspect another student''s financial statement.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = p_student_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_acct
  FROM public.monthly_accounts
  WHERE student_id = p_student_id AND billing_month = v_month;

  SELECT COALESCE(jsonb_agg(row_to_json(p) ORDER BY p.created_at ASC), '[]'::jsonb)
  INTO v_payments
  FROM public.payments p
  WHERE p.student_id = p_student_id
    AND p.monthly_account_id = v_acct.id;

  SELECT COALESCE(jsonb_agg(row_to_json(r) ORDER BY r.created_at ASC), '[]'::jsonb)
  INTO v_refunds
  FROM public.payment_refunds r
  WHERE r.student_id = p_student_id
    AND r.monthly_account_id = v_acct.id;

  -- Only surface high-level finalized correction summary on statement unless admin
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
  WHERE c.student_id = p_student_id
    AND c.monthly_account_id = v_acct.id;

  SELECT COALESCE(jsonb_agg(row_to_json(w) ORDER BY w.created_at ASC), '[]'::jsonb)
  INTO v_ledger
  FROM public.wallet_transactions w
  WHERE w.student_id = p_student_id
    AND w.monthly_account_id = v_acct.id;

  SELECT COALESCE(jsonb_agg(row_to_json(rb) ORDER BY rb.created_at ASC), '[]'::jsonb)
  INTO v_rep_benefits
  FROM public.representative_benefit_transactions rb
  WHERE rb.student_id = p_student_id
    AND rb.billing_month = v_month;

  RETURN jsonb_build_object(
    'committee_name', 'Student-Run Mess Committee, BASEU',
    'billing_month', v_month,
    'student', jsonb_build_object(
      'id', v_student.id,
      'full_name', v_student.full_name,
      'student_roll_no', COALESCE(v_student.student_roll_no, 'RESIDENT'),
      'university_email', v_student.university_email,
      'program', v_student.program,
      'academic_year', v_student.academic_year
    ),
    'account', row_to_json(v_acct),
    'payments', v_payments,
    'refunds', v_refunds,
    'corrections', v_corrections,
    'wallet_transactions', v_ledger,
    'representative_benefits', v_rep_benefits
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 13. Connect Fee Configuration Changes to Student Notification Logs
-- ----------------------------------------------------------------------------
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
  v_new_wallet INTEGER;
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
    RAISE EXCEPTION 'Invalid fee amounts: fixed/meal allocations must be >= 0 and daily meal price > 0.'
      USING ERRCODE = '22023';
  END IF;

  IF v_mode NOT IN ('current_month', 'future_month') THEN
    RAISE EXCEPTION 'Invalid application mode: %.', v_mode USING ERRCODE = '22023';
  END IF;

  IF v_mode = 'current_month' THEN
    v_eff_month := v_current_ist_month;
  ELSE
    IF p_effective_from_month IS NULL THEN
      RAISE EXCEPTION 'Effective month is required for future-month fee changes.' USING ERRCODE = '22023';
    END IF;
    v_eff_month := date_trunc('month', p_effective_from_month)::date;
    IF v_eff_month <= v_current_ist_month THEN
      RAISE EXCEPTION 'Future-month fee change must target a calendar month strictly after %.',
        to_char(v_current_ist_month, 'Mon YYYY') USING ERRCODE = '22023';
    END IF;
  END IF;

  v_prev := public.resolve_fee_configuration_for_month(v_eff_month);

  IF v_prev.id IS NOT NULL THEN
    v_fixed_diff := p_fixed_charge_paise - v_prev.fixed_charge_paise;
    v_meal_diff := p_monthly_meal_allocation_paise - v_prev.monthly_meal_allocation_paise;
    v_daily_diff := p_daily_meal_price_paise - v_prev.daily_meal_price_paise;
    v_total_diff := (p_fixed_charge_paise + p_monthly_meal_allocation_paise) - v_prev.total_monthly_fee_paise;
  END IF;

  UPDATE public.mess_fee_configurations
  SET is_active_version = FALSE,
      effective_to = CASE
        WHEN effective_from < v_eff_month AND (effective_to IS NULL OR effective_to >= v_eff_month)
          THEN (v_eff_month - INTERVAL '1 day')::date
        ELSE effective_to
      END
  WHERE is_active_version = TRUE AND effective_from >= v_eff_month;

  UPDATE public.mess_fee_configurations
  SET effective_to = (v_eff_month - INTERVAL '1 day')::date
  WHERE is_active_version = TRUE
    AND effective_from < v_eff_month
    AND (effective_to IS NULL OR effective_to >= v_eff_month);

  INSERT INTO public.mess_fee_configurations (
    fixed_charge_paise,
    monthly_meal_allocation_paise,
    daily_meal_price_paise,
    previous_fixed_charge_paise,
    previous_monthly_meal_allocation_paise,
    previous_daily_meal_price_paise,
    previous_total_monthly_fee_paise,
    fixed_diff_paise,
    meal_diff_paise,
    daily_diff_paise,
    total_diff_paise,
    application_scope,
    is_active_version,
    effective_from,
    effective_to,
    created_by,
    change_reason
  )
  VALUES (
    p_fixed_charge_paise,
    p_monthly_meal_allocation_paise,
    p_daily_meal_price_paise,
    v_prev.fixed_charge_paise,
    v_prev.monthly_meal_allocation_paise,
    v_prev.daily_meal_price_paise,
    v_prev.total_monthly_fee_paise,
    v_fixed_diff,
    v_meal_diff,
    v_daily_diff,
    v_total_diff,
    v_mode,
    TRUE,
    v_eff_month,
    NULL,
    v_admin_id,
    v_clean_reason
  )
  RETURNING * INTO v_created;

  IF v_mode = 'current_month' THEN
    UPDATE public.portal_settings
    SET monthly_fixed_charge_paise = p_fixed_charge_paise,
        monthly_food_wallet_paise = p_monthly_meal_allocation_paise,
        reduction_credit_per_day_paise = p_daily_meal_price_paise
    WHERE id = 1;

    FOR v_acct IN
      SELECT ma.*
      FROM public.monthly_accounts ma
      JOIN public.profiles p ON p.id = ma.student_id
      WHERE ma.billing_month = v_current_ist_month
        AND p.role = 'student'
        AND p.account_status = 'active'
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
      SET fee_configuration_id = v_created.id,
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

  -- Notify active students about fee configuration change (WhatsApp simulation + In-App)
  v_msg := 'Tariff effective ' || to_char(v_eff_month, 'Mon YYYY') || ': ₹'
    || (COALESCE(v_prev.total_monthly_fee_paise, 470000) / 100) || ' → ₹'
    || (v_created.total_monthly_fee_paise / 100)
    || ' (Fixed: ₹' || (p_fixed_charge_paise / 100)
    || ', Wallet: ₹' || (p_monthly_meal_allocation_paise / 100)
    || ', Daily Meal: ₹' || (p_daily_meal_price_paise / 100) || ')'
    || CASE WHEN v_clean_reason IS NOT NULL THEN '. Reason: ' || v_clean_reason ELSE '.' END;

  FOR v_stu IN
    SELECT id FROM public.profiles WHERE role = 'student' AND account_status = 'active'
  LOOP
    PERFORM public._log_payment_notification(
      v_stu.id,
      'fee_configuration_changed',
      'Mess Fee Updated (' || to_char(v_eff_month, 'Mon YYYY') || ')',
      v_msg,
      v_created.id::text,
      'fee_cfg_' || v_created.id::text || '_' || v_stu.id::text,
      v_admin_id,
      'fee_configuration_changed'
    );
  END LOOP;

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

-- ----------------------------------------------------------------------------
-- 14. Strict Row Level Security & Permissions
-- ----------------------------------------------------------------------------
ALTER TABLE public.payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.payment_attempts FROM anon, authenticated;
REVOKE ALL ON public.payment_webhook_logs FROM anon, authenticated;
REVOKE ALL ON public.payment_corrections FROM anon, authenticated;
REVOKE ALL ON public.payment_refunds FROM anon, authenticated;
REVOKE ALL ON public.notification_logs FROM anon, authenticated;

GRANT SELECT ON public.payment_attempts TO authenticated;
GRANT SELECT ON public.payment_webhook_logs TO authenticated;
GRANT SELECT ON public.payment_corrections TO authenticated;
GRANT SELECT ON public.payment_refunds TO authenticated;
GRANT SELECT ON public.notification_logs TO authenticated;

GRANT EXECUTE ON FUNCTION public.student_initiate_upi_qr_attempt(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_cancel_initiated_payment(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_upi_qr_payment(UUID, TEXT, TEXT, TEXT, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_record_manual_payment(UUID, DATE, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_correct_payment(UUID, TEXT, INTEGER, INTEGER, INTEGER, TEXT, TEXT, TIMESTAMPTZ, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_manage_refund(TEXT, UUID, UUID, INTEGER, TEXT, DATE, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_notification_settings(TEXT, TEXT, TEXT, TEXT, UUID[], BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_send_whatsapp_reminders(DATE, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_monthly_statement_data(UUID, DATE) TO authenticated;

DROP POLICY IF EXISTS payment_attempts_select_own_or_admin ON public.payment_attempts;
CREATE POLICY payment_attempts_select_own_or_admin
  ON public.payment_attempts
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() OR public.is_active_admin());

DROP POLICY IF EXISTS payment_webhook_logs_admin_only ON public.payment_webhook_logs;
CREATE POLICY payment_webhook_logs_admin_only
  ON public.payment_webhook_logs
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

-- Detailed correction audit history is admin-only
DROP POLICY IF EXISTS payment_corrections_admin_only ON public.payment_corrections;
CREATE POLICY payment_corrections_admin_only
  ON public.payment_corrections
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

DROP POLICY IF EXISTS payment_refunds_select_own_or_admin ON public.payment_refunds;
CREATE POLICY payment_refunds_select_own_or_admin
  ON public.payment_refunds
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() OR public.is_active_admin());

DROP POLICY IF EXISTS notification_logs_select_own_or_admin ON public.notification_logs;
CREATE POLICY notification_logs_select_own_or_admin
  ON public.notification_logs
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() OR public.is_active_admin());
