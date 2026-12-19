-- ============================================================================
-- Student-Run Mess Committee, BASEU — Verified Pre-0018 Rollback / Forward-Recovery
-- Preserves ALL Phase 1B (0016 + 0017) security fixes intact and restores the
-- exact live pre-0018 production definitions of modified functions & constraints.
-- NEVER drops tables containing financial or audit records.
-- ============================================================================

BEGIN;

-- 1. Drop Phase 2-only RPCs (keep historical data tables untouched if populated)
DROP FUNCTION IF EXISTS public.admin_request_payment_correction(UUID, TEXT);
DROP FUNCTION IF EXISTS public.student_resubmit_corrected_payment(UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT);
DROP FUNCTION IF EXISTS public.admin_record_representative_settlement(UUID, DATE, DATE, INTEGER, DATE, TEXT, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.admin_verify_representative_settlement(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.public_verify_mess_receipt(TEXT);
DROP FUNCTION IF EXISTS public.get_my_representative_collections();

-- 2. Restore exact pre-0018 submit_upi_qr_payment (preserving Phase 1B constraints)
DROP FUNCTION IF EXISTS public.submit_upi_qr_payment(
  UUID, TEXT, TEXT, TEXT, UUID, TEXT, INTEGER, TIMESTAMPTZ, UUID, UUID, TEXT, TEXT
);

CREATE OR REPLACE FUNCTION public.submit_upi_qr_payment(
  p_monthly_account_id uuid,
  p_upi_utr text,
  p_proof_storage_path text DEFAULT NULL::text,
  p_payment_component text DEFAULT 'both'::text,
  p_payment_id uuid DEFAULT NULL::uuid,
  p_channel_method text DEFAULT 'bank_qr'::text,
  p_submitted_amount_paise integer DEFAULT NULL::integer,
  p_paid_at timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_representative_id uuid DEFAULT NULL::uuid,
  p_central_account_id uuid DEFAULT NULL::uuid
) RETURNS public.payments
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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
  WHERE id = p_monthly_account_id AND student_id = v_uid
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

  IF v_comp NOT IN ('fixed_only', 'wallet_only', 'both') THEN
    RAISE EXCEPTION 'Invalid payment component (%).', v_comp USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_parts FROM public.compute_component_payable(v_account, v_comp);
  IF v_parts.total_part_paise <= 0 THEN
    RAISE EXCEPTION 'Selected fee component is already settled or has zero outstanding balance.' USING ERRCODE = '23505';
  END IF;

  IF p_submitted_amount_paise IS NOT NULL AND p_submitted_amount_paise <> v_parts.total_part_paise THEN
    RAISE EXCEPTION 'Submitted amount mismatch.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.payments (
    student_id, monthly_account_id, amount_paise, payment_component,
    fixed_component_paise, wallet_component_paise, payment_method,
    payment_channel_method, payment_source_label, representative_id, central_account_id,
    recipient_label_snapshot, recipient_upi_snapshot, batch_id_snapshot, batch_name_snapshot,
    submitted_amount_paise, user_submitted_paid_at, payment_reference, upi_utr,
    proof_storage_path, payment_status
  )
  VALUES (
    v_uid, v_account.id, v_parts.total_part_paise, v_comp,
    v_parts.fixed_part_paise, v_parts.wallet_part_paise, v_method_col,
    v_chan, v_source_label,
    CASE WHEN v_chan = 'rep_qr' THEN p_representative_id ELSE NULL END,
    CASE WHEN v_chan = 'cc_qr' THEN p_central_account_id ELSE NULL END,
    v_recipient_name, v_recipient_upi, v_student.batch_id, v_batch_name,
    COALESCE(p_submitted_amount_paise, v_parts.total_part_paise), COALESCE(p_paid_at, now()),
    'UTR-' || v_clean_utr, v_clean_utr, NULLIF(trim(COALESCE(p_proof_storage_path, '')), ''), 'pending_verification'
  )
  RETURNING * INTO v_created;

  PERFORM public.sync_monthly_account_overall_status(v_account.id);
  RETURN v_created;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_upi_qr_payment(
  UUID, TEXT, TEXT, TEXT, UUID, TEXT, INTEGER, TIMESTAMPTZ, UUID, UUID
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_upi_qr_payment(
  UUID, TEXT, TEXT, TEXT, UUID, TEXT, INTEGER, TIMESTAMPTZ, UUID, UUID
) TO authenticated;

-- 3. Restore exact pre-0018 admin_upsert_payment_representative
DROP FUNCTION IF EXISTS public.admin_upsert_payment_representative(
  UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, BOOLEAN, UUID, DATE, DATE, TEXT, BOOLEAN, TEXT
);

CREATE OR REPLACE FUNCTION public.admin_upsert_payment_representative(
  p_batch_id uuid,
  p_slot_number integer,
  p_full_name text,
  p_reg_no text,
  p_upi_id text,
  p_qr_storage_path text DEFAULT NULL::text,
  p_is_active boolean DEFAULT true
) RETURNS public.payment_representatives
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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
    p_batch_id, p_slot_number, trim(p_full_name), upper(trim(p_reg_no)), trim(p_upi_id),
    NULLIF(trim(COALESCE(p_qr_storage_path, '')), ''), COALESCE(p_is_active, TRUE)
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
    v_admin_id, 'upsert_payment_representative', 'payment_representatives', v_row.id,
    jsonb_build_object('batch_id', p_batch_id, 'slot_number', p_slot_number, 'full_name', v_row.full_name, 'reg_no', v_row.reg_no, 'upi_id', v_row.upi_id, 'is_active', v_row.is_active)
  );
  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_upsert_payment_representative(
  UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, BOOLEAN
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_upsert_payment_representative(
  UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, BOOLEAN
) TO authenticated;

-- 4. Restore exact pre-0018 _issue_receipt_and_mark_paid (preserves 0016 gateway finalizer compatibility)
CREATE OR REPLACE FUNCTION public._issue_receipt_and_mark_paid(p_payment public.payments) RETURNS public.payment_receipts
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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
    IF v_comp = 'fixed_only' THEN v_fixed_part := v_amount;
    ELSIF v_comp = 'wallet_only' THEN v_wallet_part := v_amount;
    ELSE v_fixed_part := LEAST(v_amount, v_account.fixed_charge_paise); v_wallet_part := GREATEST(0, v_amount - v_fixed_part);
    END IF;
  END IF;

  v_seq := nextval('public.receipt_serial_seq');
  v_receipt_no := COALESCE(p_payment.receipt_number, 'BASEU-' || to_char(v_account.billing_month, 'YYYYMM') || '-' || lpad(v_seq::text, 5, '0'));
  v_tx_ref := COALESCE(p_payment.effective_reference, p_payment.gateway_payment_id, p_payment.upi_utr, p_payment.payment_reference, p_payment.attempt_reference, p_payment.id::text);

  UPDATE public.payments SET receipt_number = v_receipt_no, paid_at = COALESCE(paid_at, v_paid_at) WHERE id = p_payment.id;

  IF v_fixed_part > 0 THEN
    INSERT INTO public.wallet_transactions (student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id)
    VALUES (p_payment.student_id, v_account.id, 'fee_payment_fixed', v_fixed_part, 'Fixed Charges settled via ' || v_source_desc || ' (Ref: ' || v_tx_ref || ')', p_payment.id)
    ON CONFLICT (transaction_type, reference_id) WHERE transaction_type IN ('fee_payment_fixed', 'fee_payment_wallet') AND reference_id IS NOT NULL DO NOTHING;
  END IF;
  IF v_wallet_part > 0 THEN
    INSERT INTO public.wallet_transactions (student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id)
    VALUES (p_payment.student_id, v_account.id, 'fee_payment_wallet', v_wallet_part, 'Meal Wallet settled via ' || v_source_desc || ' (Ref: ' || v_tx_ref || ')', p_payment.id)
    ON CONFLICT (transaction_type, reference_id) WHERE transaction_type IN ('fee_payment_fixed', 'fee_payment_wallet') AND reference_id IS NOT NULL DO NOTHING;
  END IF;

  PERFORM public._sync_account_paid_totals(v_account.id);

  INSERT INTO public.payment_receipts (
    payment_id, student_id, monthly_account_id, receipt_number, university_name, committee_name, verification_status,
    student_name, student_roll_no, billing_month, amount_paise, payment_method, transaction_reference, paid_at,
    payment_component, fixed_component_paise, wallet_component_paise
  )
  VALUES (
    p_payment.id, p_payment.student_id, v_account.id, v_receipt_no,
    'Student-Run Mess Committee, BASEU', 'Student-Run Mess Committee, BASEU', 'Verified',
    v_student.full_name, COALESCE(v_student.student_roll_no, 'RESIDENT'), v_account.billing_month,
    v_amount, v_method, v_tx_ref, v_paid_at, v_comp, v_fixed_part, v_wallet_part
  )
  RETURNING * INTO v_created;

  RETURN v_created;
END;
$$;

COMMIT;
