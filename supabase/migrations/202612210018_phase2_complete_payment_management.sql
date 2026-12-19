-- ============================================================================
-- Student-Run Mess Committee, BASEU — Migration 0018 (Phase 2 Local Staging)
-- Complete Payment Management, Reconciliation, Correction Workflow & Receipt QR
-- ============================================================================
-- Non-destructive migration (preserves all existing records & rules):
--   1. Payment 'correction_required' status + admin_request_payment_correction
--      + student_resubmit_corrected_payment + idempotency_key + rate limiting.
--   2. Representative assignment dates, student_profile_id, UPI/QR validation
--      flags, immutable payment_representative_history, and destination
--      verification gate before activation.
--   3. Representative Collection Reconciliation (representative_settlements +
--      admin_record_representative_settlement + admin_verify_representative_settlement)
--      preventing duplicate student payment revenue or over-settlement.
--   4. Digital Receipt verification_token + snapshots + anonymized rate-limited
--      public_verify_mess_receipt() RPC.
--   5. Scoped read-only get_my_representative_collections() for assigned reps.
-- ============================================================================

-- Ensure notification & notification_log check constraints support Phase 2 statuses
ALTER TABLE public.student_notifications
  DROP CONSTRAINT IF EXISTS student_notifications_notification_type_check;

ALTER TABLE public.student_notifications
  ADD CONSTRAINT student_notifications_notification_type_check
    CHECK (notification_type IN (
      'reduction_submitted', 'reduction_approved', 'reduction_rejected',
      'cancellation_requested', 'cancellation_approved', 'cancellation_denied',
      'attendance_adjustment', 'payment_verified', 'payment_pending_verification',
      'payment_correction_required', 'payment_rejected', 'payment_corrected',
      'refund_initiated', 'refund_completed', 'fee_configuration_changed',
      'addon_booking_confirmed', 'addon_payment_verified', 'addon_booking_deadline',
      'addon_collection_approaching', 'addon_collected', 'addon_transfer_requested',
      'addon_transfer_accepted', 'addon_transfer_rejected', 'addon_transfer_withdrawn',
      'addon_transfer_expired', 'addon_date_change_proposed', 'addon_cancelled',
      'addon_refund_updated'
    ));

ALTER TABLE public.notification_logs
  DROP CONSTRAINT IF EXISTS notification_logs_event_type_check;

ALTER TABLE public.notification_logs
  ADD CONSTRAINT notification_logs_event_type_check
    CHECK (event_type IN (
      'payment_successful', 'payment_pending_verification',
      'payment_correction_required', 'payment_rejected', 'payment_corrected',
      'refund_initiated', 'refund_completed', 'fee_configuration_changed',
      'outstanding_reminder'
    ));

-- ----------------------------------------------------------------------------
-- 1. Payment Status ('correction_required'), Idempotency & Correction Workflow
-- ----------------------------------------------------------------------------
ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_payment_status_check;

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS correction_request_note TEXT,
  ADD COLUMN IF NOT EXISTS correction_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS correction_requested_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS student_remarks TEXT,
  ADD COLUMN IF NOT EXISTS superseded_by_correction BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.payments
  ADD CONSTRAINT payments_payment_status_check
    CHECK (payment_status IN (
      'initiated',
      'pending',
      'pending_verification',
      'correction_required',
      'verified',
      'failed',
      'rejected',
      'refunded',
      'partially_refunded',
      'cancelled'
    ));

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS chk_payments_correction_requires_note;
ALTER TABLE public.payments
  ADD CONSTRAINT chk_payments_correction_requires_note
    CHECK (
      payment_status <> 'correction_required'
      OR (correction_request_note IS NOT NULL AND char_length(trim(correction_request_note)) >= 5)
    );

CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_student_idempotency
  ON public.payments (student_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DROP FUNCTION IF EXISTS public.submit_upi_qr_payment(
  UUID, TEXT, TEXT, TEXT, UUID, TEXT, INTEGER, TIMESTAMPTZ, UUID, UUID
);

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
  p_central_account_id UUID DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL,
  p_student_remarks TEXT DEFAULT NULL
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
  v_clean_idem TEXT := NULLIF(left(trim(COALESCE(p_idempotency_key, '')), 100), '');
  v_clean_remarks TEXT := NULLIF(left(trim(COALESCE(p_student_remarks, '')), 300), '');
  v_clean_proof TEXT := NULLIF(trim(COALESCE(p_proof_storage_path, '')), '');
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
  v_rate_ok BOOLEAN := TRUE;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Only active student accounts may submit fee payments.' USING ERRCODE = '42501';
  END IF;

  -- Idempotent retry replay protection
  IF v_clean_idem IS NOT NULL THEN
    SELECT * INTO v_created
    FROM public.payments
    WHERE student_id = v_uid AND idempotency_key = v_clean_idem
    LIMIT 1;
    IF FOUND THEN
      RETURN v_created;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'consume_onboarding_rate_limit'
  ) THEN
    v_rate_ok := public.consume_onboarding_rate_limit('student_payment_submit', v_uid::text, 20, 15);
    IF NOT COALESCE(v_rate_ok, TRUE) THEN
      RAISE EXCEPTION 'Too many payment submission attempts. Please wait a few minutes before retrying.' USING ERRCODE = '42901';
    END IF;
  END IF;

  IF v_chan NOT IN ('bank_qr', 'rep_qr', 'cc_qr') THEN
    RAISE EXCEPTION 'Invalid payment channel (%).', v_chan USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = v_uid;
  SELECT * INTO v_settings FROM public.portal_settings WHERE id = 1;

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
      IF v_rep.effective_to IS NOT NULL AND v_rep.effective_to < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
        RAISE EXCEPTION 'Selected batch representative assignment period has ended.' USING ERRCODE = '22023';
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
      AND (p_payment_id IS NULL OR id <> p_payment_id)
  ) THEN
    RAISE EXCEPTION 'Duplicate UTR detected: transaction reference (%) has already been submitted.', v_clean_utr USING ERRCODE = '23505';
  END IF;

  IF v_clean_proof IS NOT NULL THEN
    IF v_clean_proof LIKE '%..%' OR split_part(v_clean_proof, '/', 1) <> v_uid::text THEN
      RAISE EXCEPTION 'Security violation: proof screenshot path must belong to your account.' USING ERRCODE = '42501';
    END IF;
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
      proof_storage_path = COALESCE(v_clean_proof, proof_storage_path),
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
      user_submitted_paid_at = COALESCE(p_paid_at, now()),
      idempotency_key = COALESCE(v_clean_idem, idempotency_key),
      student_remarks = COALESCE(v_clean_remarks, student_remarks)
    WHERE id = v_created.id
    RETURNING * INTO v_created;

    UPDATE public.payment_attempts
    SET status = 'pending_verification'
    WHERE payment_id = v_created.id;
  ELSE
    SELECT * INTO v_parts FROM public.compute_component_payable(v_account, v_comp);

    IF v_parts.total_part_paise <= 0 THEN
      RAISE EXCEPTION 'Selected fee component is already settled or has zero outstanding balance.' USING ERRCODE = '23505';
    END IF;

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
      payment_status,
      idempotency_key,
      student_remarks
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
      v_clean_proof,
      'pending_verification',
      v_clean_idem,
      v_clean_remarks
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

-- Admin: Request Corrected Payment Information (moves pending_verification -> correction_required)
CREATE OR REPLACE FUNCTION public.admin_request_payment_correction(
  p_payment_id UUID,
  p_note TEXT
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
  v_clean_note TEXT := trim(COALESCE(p_note, ''));
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may request payment corrections.' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_note) < 5 OR char_length(v_clean_note) > 400 THEN
    RAISE EXCEPTION 'A clear correction note (5–400 characters) is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment submission not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_pay.student_id = v_admin_id THEN
    RAISE EXCEPTION 'Security violation: self-review is forbidden.' USING ERRCODE = '42501';
  END IF;

  IF v_pay.payment_status <> 'pending_verification' THEN
    RAISE EXCEPTION 'Only pending verification submissions can request correction (current status: %).',
      v_pay.payment_status USING ERRCODE = '23505';
  END IF;

  UPDATE public.payments
  SET payment_status = 'correction_required',
      correction_request_note = v_clean_note,
      correction_requested_at = now(),
      correction_requested_by = v_admin_id,
      admin_remarks = v_clean_note
  WHERE id = p_payment_id
  RETURNING * INTO v_updated;

  PERFORM public.sync_monthly_account_overall_status(v_pay.monthly_account_id);

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
  VALUES (
    v_admin_id,
    'request_payment_correction',
    'payments',
    v_updated.id,
    jsonb_build_object(
      'student_id', v_updated.student_id,
      'upi_utr', v_updated.upi_utr,
      'note', v_clean_note
    )
  );

  PERFORM public._log_payment_notification(
    v_updated.student_id,
    'payment_correction_required',
    'Payment Correction Requested',
    'Mess Committee requested updated proof/UTR for your payment (' || COALESCE(v_updated.upi_utr, v_updated.payment_reference)
      || '): ' || v_clean_note,
    v_updated.id::text,
    'correq_' || v_updated.id::text || '_' || extract(epoch FROM now())::bigint::text,
    v_admin_id,
    'payment_correction_required'
  );

  RETURN v_updated;
END;
$$;

-- Student: Resubmit Corrected Information for a correction_required Payment
CREATE OR REPLACE FUNCTION public.student_resubmit_corrected_payment(
  p_payment_id UUID,
  p_upi_utr TEXT,
  p_proof_storage_path TEXT DEFAULT NULL,
  p_paid_at TIMESTAMPTZ DEFAULT NULL,
  p_student_remarks TEXT DEFAULT NULL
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
  v_clean_utr TEXT := upper(regexp_replace(trim(COALESCE(p_upi_utr, '')), '\s+', '', 'g'));
  v_clean_proof TEXT := NULLIF(trim(COALESCE(p_proof_storage_path, '')), '');
  v_clean_remarks TEXT := NULLIF(left(trim(COALESCE(p_student_remarks, '')), 300), '');
  v_prev_snapshot TEXT;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Only active student accounts may resubmit payment proofs.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_pay
  FROM public.payments
  WHERE id = p_payment_id AND student_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment submission not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_pay.payment_status <> 'correction_required' THEN
    RAISE EXCEPTION 'Only submissions marked Correction Required can be resubmitted (current status: %).',
      v_pay.payment_status USING ERRCODE = '22023';
  END IF;

  IF char_length(v_clean_utr) < 8 OR char_length(v_clean_utr) > 40 OR v_clean_utr !~ '^[A-Z0-9_-]+$' THEN
    RAISE EXCEPTION 'Enter a valid alphanumeric UPI UTR / transaction reference (8–40 characters).' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.payments
    WHERE id <> v_pay.id
      AND lower(upi_utr) = lower(v_clean_utr)
      AND payment_status NOT IN ('failed', 'cancelled', 'rejected')
  ) THEN
    RAISE EXCEPTION 'Duplicate UTR detected: transaction reference (%) is already used on another active submission.',
      v_clean_utr USING ERRCODE = '23505';
  END IF;

  IF v_clean_proof IS NOT NULL AND (v_clean_proof LIKE '%..%' OR split_part(v_clean_proof, '/', 1) <> v_uid::text) THEN
    RAISE EXCEPTION 'Security violation: proof screenshot path must belong to your account.' USING ERRCODE = '42501';
  END IF;

  v_prev_snapshot := 'Prev UTR=' || COALESCE(v_pay.upi_utr, 'none')
    || ', AdminNote=' || COALESCE(v_pay.correction_request_note, 'none')
    || ', ResubmittedAt=' || to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI');

  UPDATE public.payments
  SET
    upi_utr = v_clean_utr,
    payment_reference = 'UTR-' || v_clean_utr,
    proof_storage_path = COALESCE(v_clean_proof, proof_storage_path),
    user_submitted_paid_at = COALESCE(p_paid_at, user_submitted_paid_at, now()),
    student_remarks = COALESCE(v_clean_remarks, student_remarks),
    payment_status = 'pending_verification',
    manual_remarks = CASE
      WHEN COALESCE(manual_remarks, '') = '' THEN v_prev_snapshot
      ELSE left(manual_remarks || ' | ' || v_prev_snapshot, 1000)
    END
  WHERE id = v_pay.id
  RETURNING * INTO v_updated;

  PERFORM public.sync_monthly_account_overall_status(v_pay.monthly_account_id);

  PERFORM public._log_payment_notification(
    v_uid,
    'payment_pending_verification',
    'Corrected Payment Proof Resubmitted',
    'Updated reference (UTR ' || v_clean_utr || ') submitted for admin re-verification.',
    v_updated.id::text,
    'resub_' || v_updated.id::text || '_' || extract(epoch FROM now())::bigint::text,
    NULL,
    NULL
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Representative Effective Dates, Profile Link, QR Metadata & Audit History
-- ----------------------------------------------------------------------------
ALTER TABLE public.payment_representatives
  ADD COLUMN IF NOT EXISTS student_profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS effective_from DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Kolkata')::date,
  ADD COLUMN IF NOT EXISTS effective_to DATE,
  ADD COLUMN IF NOT EXISTS qr_decoded_upi TEXT,
  ADD COLUMN IF NOT EXISTS destination_verified_by_admin BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.payment_representatives
  DROP CONSTRAINT IF EXISTS chk_payment_rep_dates;
ALTER TABLE public.payment_representatives
  ADD CONSTRAINT chk_payment_rep_dates
    CHECK (effective_to IS NULL OR effective_to >= effective_from);

ALTER TABLE public.central_collection_accounts
  ADD COLUMN IF NOT EXISTS destination_verified_by_admin BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.portal_settings
  ADD COLUMN IF NOT EXISTS destination_verified_by_admin BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS public.payment_representative_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  representative_id UUID REFERENCES public.payment_representatives(id) ON DELETE SET NULL,
  batch_id UUID NOT NULL REFERENCES public.batches(id) ON DELETE RESTRICT,
  slot_number INTEGER NOT NULL CHECK (slot_number IN (1, 2)),
  student_profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  full_name TEXT NOT NULL,
  reg_no TEXT NOT NULL,
  upi_id TEXT NOT NULL,
  qr_storage_path TEXT,
  qr_decoded_upi TEXT,
  destination_verified_by_admin BOOLEAN NOT NULL DEFAULT FALSE,
  effective_from DATE,
  effective_to DATE,
  is_active BOOLEAN NOT NULL,
  change_action TEXT NOT NULL CHECK (change_action IN ('assigned', 'updated', 'deactivated', 'replaced')),
  change_reason TEXT,
  changed_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_rep_history_batch
  ON public.payment_representative_history (batch_id, changed_at DESC);

ALTER TABLE public.payment_representative_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS payment_rep_history_admin_select ON public.payment_representative_history;
CREATE POLICY payment_rep_history_admin_select
  ON public.payment_representative_history
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

DROP TRIGGER IF EXISTS trg_rep_history_append_only ON public.payment_representative_history;
CREATE TRIGGER trg_rep_history_append_only
  BEFORE UPDATE OR DELETE ON public.payment_representative_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

DROP FUNCTION IF EXISTS public.admin_upsert_payment_representative(
  UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, BOOLEAN
);

CREATE OR REPLACE FUNCTION public.admin_upsert_payment_representative(
  p_batch_id UUID,
  p_slot_number INTEGER,
  p_full_name TEXT,
  p_reg_no TEXT,
  p_upi_id TEXT,
  p_qr_storage_path TEXT DEFAULT NULL,
  p_is_active BOOLEAN DEFAULT TRUE,
  p_student_profile_id UUID DEFAULT NULL,
  p_effective_from DATE DEFAULT NULL,
  p_effective_to DATE DEFAULT NULL,
  p_qr_decoded_upi TEXT DEFAULT NULL,
  p_destination_verified_by_admin BOOLEAN DEFAULT FALSE,
  p_change_reason TEXT DEFAULT NULL
)
RETURNS public.payment_representatives
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_prev public.payment_representatives;
  v_row public.payment_representatives;
  v_clean_name TEXT := trim(COALESCE(p_full_name, ''));
  v_clean_reg TEXT := upper(trim(COALESCE(p_reg_no, '')));
  v_clean_upi TEXT := trim(COALESCE(p_upi_id, ''));
  v_clean_decoded TEXT := NULLIF(trim(COALESCE(p_qr_decoded_upi, '')), '');
  v_eff_from DATE := COALESCE(p_effective_from, (now() AT TIME ZONE 'Asia/Kolkata')::date);
  v_action TEXT := 'assigned';
  v_dest_verified BOOLEAN;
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
  IF char_length(v_clean_name) < 2 OR char_length(v_clean_reg) < 2 THEN
    RAISE EXCEPTION 'Representative display name and registration number are required.' USING ERRCODE = '22023';
  END IF;
  IF v_clean_upi !~ '^[a-zA-Z0-9._-]{2,128}@[a-zA-Z0-9.-]{2,64}$' THEN
    RAISE EXCEPTION 'Invalid UPI ID format (%). Expected format like name@bank.', v_clean_upi USING ERRCODE = '22023';
  END IF;
  IF v_clean_decoded IS NOT NULL AND lower(v_clean_decoded) <> lower(v_clean_upi) THEN
    RAISE EXCEPTION 'Decoded QR UPI destination (%) does not match configured UPI ID (%).', v_clean_decoded, v_clean_upi USING ERRCODE = '22023';
  END IF;
  IF p_effective_to IS NOT NULL AND p_effective_to < v_eff_from THEN
    RAISE EXCEPTION 'Effective end date cannot be earlier than effective start date.' USING ERRCODE = '22023';
  END IF;
  IF p_student_profile_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_student_profile_id AND role = 'student') THEN
    RAISE EXCEPTION 'Selected student profile does not exist.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_prev
  FROM public.payment_representatives
  WHERE batch_id = p_batch_id AND slot_number = p_slot_number
  FOR UPDATE;

  v_dest_verified := COALESCE(p_destination_verified_by_admin, FALSE)
    OR (v_prev.id IS NOT NULL AND v_prev.destination_verified_by_admin AND lower(v_prev.upi_id) = lower(v_clean_upi));

  IF COALESCE(p_is_active, TRUE) IS TRUE AND NOT v_dest_verified THEN
    RAISE EXCEPTION 'Explicit admin confirmation is required before activating a real representative payment destination.' USING ERRCODE = '22023';
  END IF;

  IF v_prev.id IS NOT NULL THEN
    IF upper(v_prev.reg_no) <> v_clean_reg OR lower(v_prev.upi_id) <> lower(v_clean_upi) THEN
      v_action := 'replaced';
      INSERT INTO public.payment_representative_history (
        representative_id, batch_id, slot_number, student_profile_id, full_name, reg_no,
        upi_id, qr_storage_path, qr_decoded_upi, destination_verified_by_admin,
        effective_from, effective_to, is_active, change_action, changed_by
      )
      VALUES (
        v_prev.id, v_prev.batch_id, v_prev.slot_number, v_prev.student_profile_id,
        v_prev.full_name, v_prev.reg_no, v_prev.upi_id, v_prev.qr_storage_path,
        v_prev.qr_decoded_upi, v_prev.destination_verified_by_admin,
        v_prev.effective_from, COALESCE(v_prev.effective_to, GREATEST(v_prev.effective_from, (now() AT TIME ZONE 'Asia/Kolkata')::date)),
        FALSE, 'replaced', v_admin_id
      );
    ELSIF COALESCE(p_is_active, TRUE) IS FALSE AND v_prev.is_active IS TRUE THEN
      v_action := 'deactivated';
    ELSE
      v_action := 'updated';
    END IF;
  END IF;

  INSERT INTO public.payment_representatives (
    batch_id, slot_number, student_profile_id, full_name, reg_no, upi_id,
    qr_storage_path, qr_decoded_upi, destination_verified_by_admin,
    effective_from, effective_to, is_active
  )
  VALUES (
    p_batch_id,
    p_slot_number,
    p_student_profile_id,
    v_clean_name,
    v_clean_reg,
    v_clean_upi,
    NULLIF(trim(COALESCE(p_qr_storage_path, '')), ''),
    v_clean_decoded,
    v_dest_verified,
    v_eff_from,
    p_effective_to,
    COALESCE(p_is_active, TRUE)
  )
  ON CONFLICT (batch_id, slot_number) DO UPDATE SET
    student_profile_id = COALESCE(EXCLUDED.student_profile_id, public.payment_representatives.student_profile_id),
    full_name = EXCLUDED.full_name,
    reg_no = EXCLUDED.reg_no,
    upi_id = EXCLUDED.upi_id,
    qr_storage_path = COALESCE(EXCLUDED.qr_storage_path, public.payment_representatives.qr_storage_path),
    qr_decoded_upi = COALESCE(EXCLUDED.qr_decoded_upi, public.payment_representatives.qr_decoded_upi),
    destination_verified_by_admin = EXCLUDED.destination_verified_by_admin,
    effective_from = EXCLUDED.effective_from,
    effective_to = EXCLUDED.effective_to,
    is_active = EXCLUDED.is_active,
    updated_at = now()
  RETURNING * INTO v_row;

  INSERT INTO public.payment_representative_history (
    representative_id, batch_id, slot_number, student_profile_id, full_name, reg_no,
    upi_id, qr_storage_path, qr_decoded_upi, destination_verified_by_admin,
    effective_from, effective_to, is_active, change_action, change_reason, changed_by
  )
  VALUES (
    v_row.id, v_row.batch_id, v_row.slot_number, v_row.student_profile_id,
    v_row.full_name, v_row.reg_no, v_row.upi_id, v_row.qr_storage_path,
    v_row.qr_decoded_upi, v_row.destination_verified_by_admin,
    v_row.effective_from, v_row.effective_to, v_row.is_active, v_action,
    NULLIF(trim(COALESCE(p_change_reason, '')), ''), v_admin_id
  );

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
      'is_active', v_row.is_active,
      'change_action', v_action
    )
  );

  RETURN v_row;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Representative Collection Settlements & Reconciliation
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.representative_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  representative_id UUID NOT NULL REFERENCES public.payment_representatives(id) ON DELETE RESTRICT,
  batch_id UUID NOT NULL REFERENCES public.batches(id) ON DELETE RESTRICT,
  rep_name_snapshot TEXT NOT NULL,
  rep_reg_no_snapshot TEXT NOT NULL,
  rep_upi_snapshot TEXT NOT NULL,
  collection_period_start DATE NOT NULL,
  collection_period_end DATE NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  transfer_date DATE NOT NULL,
  transfer_method TEXT NOT NULL DEFAULT 'bank_transfer'
    CHECK (transfer_method IN ('upi_transfer', 'bank_transfer', 'cash', 'other')),
  transfer_reference TEXT NOT NULL UNIQUE CHECK (char_length(trim(transfer_reference)) >= 4),
  destination_account TEXT NOT NULL CHECK (char_length(trim(destination_account)) >= 3),
  proof_storage_path TEXT,
  reconciliation_status TEXT NOT NULL DEFAULT 'recorded'
    CHECK (reconciliation_status IN ('recorded', 'verified', 'disputed')),
  remarks TEXT,
  verification_note TEXT,
  recorded_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  verified_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_rep_settlement_period CHECK (collection_period_end >= collection_period_start)
);

CREATE INDEX IF NOT EXISTS idx_rep_settlements_rep
  ON public.representative_settlements (representative_id, transfer_date DESC);

ALTER TABLE public.representative_settlements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rep_settlements_admin_all ON public.representative_settlements;
CREATE POLICY rep_settlements_admin_all
  ON public.representative_settlements
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

DROP TRIGGER IF EXISTS trg_rep_settlements_updated_at ON public.representative_settlements;
CREATE TRIGGER trg_rep_settlements_updated_at
  BEFORE UPDATE ON public.representative_settlements
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'storage' AND table_name = 'policies')
     OR EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'objects') THEN
    DROP POLICY IF EXISTS payment_proofs_admin_settlement_upload ON storage.objects;
    CREATE POLICY payment_proofs_admin_settlement_upload
      ON storage.objects
      FOR INSERT
      TO authenticated
      WITH CHECK (
        bucket_id = 'payment-proofs'
        AND (storage.foldername(name))[1] = 'settlements'
        AND public.is_active_admin()
      );
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.admin_record_representative_settlement(
  p_representative_id UUID,
  p_collection_period_start DATE,
  p_collection_period_end DATE,
  p_amount_paise INTEGER,
  p_transfer_date DATE,
  p_transfer_reference TEXT,
  p_destination_account TEXT,
  p_transfer_method TEXT DEFAULT 'bank_transfer',
  p_proof_storage_path TEXT DEFAULT NULL,
  p_remarks TEXT DEFAULT NULL
)
RETURNS public.representative_settlements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_rep public.payment_representatives;
  v_clean_ref TEXT := upper(trim(COALESCE(p_transfer_reference, '')));
  v_clean_dest TEXT := trim(COALESCE(p_destination_account, ''));
  v_clean_method TEXT := COALESCE(NULLIF(trim(p_transfer_method), ''), 'bank_transfer');
  v_clean_proof TEXT := NULLIF(trim(COALESCE(p_proof_storage_path, '')), '');
  v_verified_collected BIGINT := 0;
  v_already_settled BIGINT := 0;
  v_remaining BIGINT := 0;
  v_row public.representative_settlements;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator privileges required.' USING ERRCODE = '42501';
  END IF;
  IF v_clean_method NOT IN ('upi_transfer', 'bank_transfer', 'cash', 'other') THEN
    RAISE EXCEPTION 'Invalid transfer method (%).', v_clean_method USING ERRCODE = '22023';
  END IF;
  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RAISE EXCEPTION 'Settlement amount must exceed ₹0.' USING ERRCODE = '22023';
  END IF;
  IF p_collection_period_start IS NULL OR p_collection_period_end IS NULL OR p_collection_period_end < p_collection_period_start THEN
    RAISE EXCEPTION 'Invalid collection period range.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_clean_ref) < 4 OR char_length(v_clean_dest) < 3 THEN
    RAISE EXCEPTION 'Transfer reference (min 4 chars) and destination account are required.' USING ERRCODE = '22023';
  END IF;
  IF v_clean_proof IS NOT NULL AND v_clean_proof LIKE '%..%' THEN
    RAISE EXCEPTION 'Invalid settlement proof storage path.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_rep
  FROM public.payment_representatives
  WHERE id = p_representative_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected payment representative not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(SUM(GREATEST(0, COALESCE(effective_amount_paise, amount_paise) - COALESCE(refunded_paise, 0))), 0)
  INTO v_verified_collected
  FROM public.payments
  WHERE representative_id = v_rep.id
    AND payment_status IN ('verified', 'partially_refunded');

  SELECT COALESCE(SUM(amount_paise), 0)
  INTO v_already_settled
  FROM public.representative_settlements
  WHERE representative_id = v_rep.id
    AND reconciliation_status IN ('recorded', 'verified');

  v_remaining := v_verified_collected - v_already_settled;
  IF p_amount_paise > v_remaining THEN
    RAISE EXCEPTION 'Settlement amount (₹%) exceeds remaining un-reconciled representative collection (₹%).',
      (p_amount_paise / 100), GREATEST(0, v_remaining) / 100
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.representative_settlements (
    representative_id, batch_id, rep_name_snapshot, rep_reg_no_snapshot, rep_upi_snapshot,
    collection_period_start, collection_period_end, amount_paise, transfer_date,
    transfer_method, transfer_reference, destination_account, proof_storage_path,
    reconciliation_status, remarks, recorded_by
  )
  VALUES (
    v_rep.id, v_rep.batch_id, v_rep.full_name, v_rep.reg_no, v_rep.upi_id,
    p_collection_period_start, p_collection_period_end, p_amount_paise, p_transfer_date,
    v_clean_method, v_clean_ref, v_clean_dest, v_clean_proof,
    'recorded', NULLIF(trim(COALESCE(p_remarks, '')), ''), v_admin_id
  )
  RETURNING * INTO v_row;

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
  VALUES (
    v_admin_id,
    'record_representative_settlement',
    'representative_settlements',
    v_row.id,
    jsonb_build_object(
      'representative_id', v_rep.id,
      'amount_paise', p_amount_paise,
      'transfer_reference', v_clean_ref,
      'destination_account', v_clean_dest
    )
  );

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_verify_representative_settlement(
  p_settlement_id UUID,
  p_status TEXT,
  p_remarks TEXT DEFAULT NULL
)
RETURNS public.representative_settlements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_row public.representative_settlements;
  v_updated public.representative_settlements;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator privileges required.' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('verified', 'disputed') THEN
    RAISE EXCEPTION 'Invalid settlement status (%). Must be verified or disputed.', p_status USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row FROM public.representative_settlements WHERE id = p_settlement_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Settlement record not found.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.representative_settlements
  SET reconciliation_status = p_status,
      verified_by = v_admin_id,
      verified_at = now(),
      verification_note = COALESCE(NULLIF(trim(COALESCE(p_remarks, '')), ''), verification_note),
      remarks = COALESCE(NULLIF(trim(COALESCE(p_remarks, '')), ''), remarks)
  WHERE id = p_settlement_id
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (acting_admin_id, action, target_table, target_id, metadata)
  VALUES (
    v_admin_id,
    'verify_representative_settlement',
    'representative_settlements',
    v_updated.id,
    jsonb_build_object('status', p_status, 'amount_paise', v_updated.amount_paise)
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Digital Receipts: Batch/Destination Snapshots & Public Verification Token
-- ----------------------------------------------------------------------------
ALTER TABLE public.payment_receipts
  ADD COLUMN IF NOT EXISTS verification_token TEXT UNIQUE DEFAULT (replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')),
  ADD COLUMN IF NOT EXISTS batch_name_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS recipient_label_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;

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
  v_batch public.batches;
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
  v_batch_name TEXT;
  v_token TEXT := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
BEGIN
  SELECT * INTO v_existing FROM public.payment_receipts WHERE payment_id = p_payment.id;
  IF FOUND THEN RETURN v_existing; END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = p_payment.student_id;
  IF v_student.batch_id IS NOT NULL THEN
    SELECT * INTO v_batch FROM public.batches WHERE id = v_student.batch_id;
  END IF;
  v_batch_name := COALESCE(
    p_payment.batch_name_snapshot,
    v_batch.name,
    COALESCE(v_student.program || ' · ' || COALESCE(v_student.academic_year, ''), v_student.academic_year)
  );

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
    wallet_component_paise,
    verification_token,
    batch_name_snapshot,
    recipient_label_snapshot,
    verified_at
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
    v_wallet_part,
    v_token,
    v_batch_name,
    COALESCE(p_payment.recipient_label_snapshot, v_source_desc),
    COALESCE(p_payment.verified_at, now())
  )
  RETURNING * INTO v_created;

  RETURN v_created;
END;
$$;

-- Sanitized, rate-limited public receipt verification RPC (zero sensitive PII exposed)
CREATE OR REPLACE FUNCTION public.public_verify_mess_receipt(
  p_verification_token TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tok TEXT := trim(COALESCE(p_verification_token, ''));
  v_rec public.payment_receipts;
  v_pay public.payments;
  v_masked_name TEXT;
  v_masked_reg TEXT;
  v_masked_ref TEXT;
  v_first TEXT;
  v_rate_ok BOOLEAN := TRUE;
BEGIN
  IF char_length(v_tok) < 24 THEN
    RETURN jsonb_build_object(
      'found', FALSE,
      'valid', FALSE,
      'message', 'Invalid or incomplete receipt verification token.'
    );
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'consume_onboarding_rate_limit'
  ) THEN
    v_rate_ok := public.consume_onboarding_rate_limit('public_receipt_verify', left(v_tok, 16), 30, 10);
    IF NOT COALESCE(v_rate_ok, TRUE) THEN
      RAISE EXCEPTION 'Verification rate limit exceeded. Please wait briefly and try again.' USING ERRCODE = '42901';
    END IF;
  END IF;

  SELECT * INTO v_rec
  FROM public.payment_receipts
  WHERE verification_token = v_tok
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'found', FALSE,
      'valid', FALSE,
      'message', 'No verified digital receipt matched this verification token.'
    );
  END IF;

  SELECT * INTO v_pay FROM public.payments WHERE id = v_rec.payment_id;

  v_first := split_part(trim(v_rec.student_name), ' ', 1);
  v_masked_name := CASE
    WHEN char_length(v_first) <= 1 THEN '***'
    ELSE v_first || ' ***'
  END;
  v_masked_reg := CASE
    WHEN char_length(COALESCE(v_rec.student_roll_no, '')) <= 4 THEN '****'
    ELSE left(v_rec.student_roll_no, 2) || '****' || right(v_rec.student_roll_no, 2)
  END;
  v_masked_ref := CASE
    WHEN char_length(COALESCE(v_rec.transaction_reference, '')) <= 4 THEN '****'
    ELSE '****' || right(v_rec.transaction_reference, 4)
  END;

  RETURN jsonb_build_object(
    'found', TRUE,
    'valid', TRUE,
    'receipt_number', v_rec.receipt_number,
    'committee_name', COALESCE(v_rec.committee_name, 'Student-Run Mess Committee, BASEU'),
    'masked_student_name', v_masked_name,
    'masked_reg_no', v_masked_reg,
    'batch_name', v_rec.batch_name_snapshot,
    'billing_month', v_rec.billing_month,
    'amount_paise', COALESCE(v_pay.effective_amount_paise, v_rec.amount_paise),
    'payment_component', COALESCE(v_pay.effective_component, v_rec.payment_component),
    'fixed_component_paise', COALESCE(v_pay.effective_fixed_component_paise, v_rec.fixed_component_paise, 0),
    'wallet_component_paise', COALESCE(v_pay.effective_wallet_component_paise, v_rec.wallet_component_paise, 0),
    'payment_method', COALESCE(v_pay.payment_source_label, v_pay.effective_method, v_rec.payment_method),
    'recipient_label', COALESCE(v_rec.recipient_label_snapshot, v_pay.recipient_label_snapshot),
    'masked_reference', v_masked_ref,
    'verification_status', CASE
      WHEN v_pay.payment_status = 'refunded' THEN 'Reversed / Refunded'
      WHEN v_pay.payment_status = 'partially_refunded' THEN 'Partially Refunded'
      WHEN v_pay.is_corrected THEN 'Verified (Corrected)'
      ELSE COALESCE(v_rec.verification_status, 'Verified')
    END,
    'is_corrected', COALESCE(v_pay.is_corrected, FALSE),
    'paid_at', COALESCE(v_pay.effective_paid_at, v_rec.paid_at),
    'verified_at', COALESCE(v_rec.verified_at, v_pay.verified_at, v_rec.issued_at),
    'issued_at', v_rec.issued_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Representative Scoped Read-Only Collections RPC (Assigned Reps Only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_representative_collections()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_prof public.profiles;
  v_rep_ids UUID[];
  v_assignments JSONB := '[]'::jsonb;
  v_collections JSONB := '[]'::jsonb;
  v_settlements JSONB := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_prof.account_status <> 'active' THEN
    RETURN jsonb_build_object(
      'is_representative', FALSE,
      'representatives', '[]'::jsonb,
      'payments', '[]'::jsonb,
      'settlements', '[]'::jsonb
    );
  END IF;

  SELECT array_agg(r.id) INTO v_rep_ids
  FROM public.payment_representatives r
  WHERE r.student_profile_id = v_uid
     OR (v_prof.student_roll_no IS NOT NULL AND upper(r.reg_no) = upper(v_prof.student_roll_no));

  IF v_rep_ids IS NULL OR COALESCE(array_length(v_rep_ids, 1), 0) = 0 THEN
    RETURN jsonb_build_object(
      'is_representative', FALSE,
      'representatives', '[]'::jsonb,
      'payments', '[]'::jsonb,
      'settlements', '[]'::jsonb
    );
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', r.id,
    'batch_id', r.batch_id,
    'batch_name', b.name,
    'slot_number', r.slot_number,
    'full_name', r.full_name,
    'reg_no', r.reg_no,
    'upi_id', r.upi_id,
    'effective_from', r.effective_from,
    'effective_to', r.effective_to,
    'is_active', r.is_active,
    'verified_collected_paise', COALESCE((
      SELECT SUM(GREATEST(0, COALESCE(p.effective_amount_paise, p.amount_paise) - COALESCE(p.refunded_paise, 0)))
      FROM public.payments p
      WHERE p.representative_id = r.id AND p.payment_status IN ('verified', 'partially_refunded')
    ), 0),
    'pending_paise', COALESCE((
      SELECT SUM(p.amount_paise)
      FROM public.payments p
      WHERE p.representative_id = r.id AND p.payment_status IN ('pending_verification', 'correction_required')
    ), 0),
    'settled_paise', COALESCE((
      SELECT SUM(st.amount_paise)
      FROM public.representative_settlements st
      WHERE st.representative_id = r.id AND st.reconciliation_status = 'verified'
    ), 0),
    'remaining_paise', GREATEST(0,
      COALESCE((
        SELECT SUM(GREATEST(0, COALESCE(p.effective_amount_paise, p.amount_paise) - COALESCE(p.refunded_paise, 0)))
        FROM public.payments p
        WHERE p.representative_id = r.id AND p.payment_status IN ('verified', 'partially_refunded')
      ), 0) - COALESCE((
        SELECT SUM(st.amount_paise)
        FROM public.representative_settlements st
        WHERE st.representative_id = r.id AND st.reconciliation_status = 'verified'
      ), 0)
    )
  ) ORDER BY r.slot_number ASC), '[]'::jsonb)
  INTO v_assignments
  FROM public.payment_representatives r
  JOIN public.batches b ON b.id = r.batch_id
  WHERE r.id = ANY(v_rep_ids);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'payment_reference', p.payment_reference,
    'representative_id', p.representative_id,
    'masked_student_name', CASE WHEN char_length(split_part(trim(s.full_name), ' ', 1)) <= 1 THEN '***' ELSE split_part(trim(s.full_name), ' ', 1) || ' ***' END,
    'masked_reg_no', CASE WHEN char_length(COALESCE(s.student_roll_no, '')) <= 4 THEN '****' ELSE left(s.student_roll_no, 2) || '****' || right(s.student_roll_no, 2) END,
    'batch_name', COALESCE(p.batch_name_snapshot, b.name),
    'payment_component', COALESCE(p.effective_component, p.payment_component),
    'amount_paise', GREATEST(0, COALESCE(p.effective_amount_paise, p.amount_paise) - COALESCE(p.refunded_paise, 0)),
    'masked_utr', CASE WHEN p.upi_utr IS NULL THEN NULL WHEN char_length(p.upi_utr) <= 4 THEN '****' ELSE '****' || right(p.upi_utr, 4) END,
    'payment_status', p.payment_status,
    'paid_at', COALESCE(p.effective_paid_at, p.paid_at, p.user_submitted_paid_at, p.created_at),
    'created_at', p.created_at
  ) ORDER BY p.created_at DESC), '[]'::jsonb)
  INTO v_collections
  FROM public.payments p
  JOIN public.profiles s ON s.id = p.student_id
  LEFT JOIN public.batches b ON b.id = s.batch_id
  WHERE p.representative_id = ANY(v_rep_ids)
    AND p.payment_status NOT IN ('initiated', 'cancelled');

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', st.id,
    'representative_id', st.representative_id,
    'collection_period_start', st.collection_period_start,
    'collection_period_end', st.collection_period_end,
    'amount_paise', st.amount_paise,
    'transfer_method', st.transfer_method,
    'transfer_reference', st.transfer_reference,
    'transfer_date', st.transfer_date,
    'reconciliation_status', st.reconciliation_status,
    'created_at', st.created_at
  ) ORDER BY st.transfer_date DESC), '[]'::jsonb)
  INTO v_settlements
  FROM public.representative_settlements st
  WHERE st.representative_id = ANY(v_rep_ids);

  RETURN jsonb_build_object(
    'is_representative', TRUE,
    'representatives', v_assignments,
    'payments', v_collections,
    'settlements', v_settlements
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Explicit Function Execution Grants
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.submit_upi_qr_payment(
  UUID, TEXT, TEXT, TEXT, UUID, TEXT, INTEGER, TIMESTAMPTZ, UUID, UUID, TEXT, TEXT
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_upi_qr_payment(
  UUID, TEXT, TEXT, TEXT, UUID, TEXT, INTEGER, TIMESTAMPTZ, UUID, UUID, TEXT, TEXT
) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_request_payment_correction(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_request_payment_correction(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.student_resubmit_corrected_payment(
  UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.student_resubmit_corrected_payment(
  UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT
) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_upsert_payment_representative(
  UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, BOOLEAN, UUID, DATE, DATE, TEXT, BOOLEAN, TEXT
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_upsert_payment_representative(
  UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, BOOLEAN, UUID, DATE, DATE, TEXT, BOOLEAN, TEXT
) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_record_representative_settlement(
  UUID, DATE, DATE, INTEGER, DATE, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_record_representative_settlement(
  UUID, DATE, DATE, INTEGER, DATE, TEXT, TEXT, TEXT, TEXT, TEXT
) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_verify_representative_settlement(
  UUID, TEXT, TEXT
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_verify_representative_settlement(
  UUID, TEXT, TEXT
) TO authenticated;

REVOKE ALL ON FUNCTION public.public_verify_mess_receipt(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_verify_mess_receipt(TEXT) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.get_my_representative_collections() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_representative_collections() TO authenticated;

GRANT SELECT ON public.payment_representative_history, public.representative_settlements TO authenticated;
GRANT ALL ON public.payment_representative_history, public.representative_settlements TO service_role;
