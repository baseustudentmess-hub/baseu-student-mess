-- ============================================================================
-- BASE University Mess Portal — Phase 2 Complete Payment Management Verification
-- Safe transactional test suite wrapped in BEGIN ... ROLLBACK.
-- Tests all Phase 2E financial, concurrency, receipt, rep, and security rules.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_student1 UUID := gen_random_uuid();
  v_student2 UUID := gen_random_uuid();
  v_rep_student UUID := gen_random_uuid();
  v_batch_id UUID;
  v_acct1 public.monthly_accounts;
  v_acct2 public.monthly_accounts;
  v_rep public.payment_representatives;
  v_rep_new public.payment_representatives;
  v_pay_fixed public.payments;
  v_pay_wallet public.payments;
  v_pay_both public.payments;
  v_pay_idem1 public.payments;
  v_pay_idem2 public.payments;
  v_settle public.representative_settlements;
  v_receipt public.payment_receipts;
  v_pub_verify JSONB;
  v_my_rep JSONB;
  v_refund_res JSONB;
  v_refund_id UUID;
  v_hist_count INT;
  v_orig_snapshot TEXT;
  v_over_blocked BOOLEAN := FALSE;
  v_non_admin_blocked BOOLEAN := FALSE;
  v_dup_utr_blocked BOOLEAN := FALSE;
  v_path_traversal_blocked BOOLEAN := FALSE;
  v_double_verify_blocked BOOLEAN := FALSE;
BEGIN
  -- 1. Provision isolated test actors inside rolled-back transaction
  INSERT INTO auth.users (id, email)
  VALUES
    (v_admin, 'phase2.admin@base.ac.in'),
    (v_student1, 'phase2.stud1@base.ac.in'),
    (v_student2, 'phase2.stud2@base.ac.in'),
    (v_rep_student, 'phase2.rep1@base.ac.in');

  SELECT id INTO v_batch_id FROM public.batches ORDER BY created_at LIMIT 1;
  IF v_batch_id IS NULL THEN
    INSERT INTO public.batches (code, name, roll_prefix, is_active)
    VALUES ('24TEST', 'Test Batch 2024', '24TEST', TRUE)
    RETURNING id INTO v_batch_id;
  END IF;

  INSERT INTO public.profiles (id, full_name, student_roll_no, university_email, role, account_status, batch_id)
  VALUES
    (v_admin, 'Phase2 Admin', 'ADM-PH2', 'phase2.admin@base.ac.in', 'admin', 'active', NULL),
    (v_student1, 'Phase2 Student One', '24TEST901', 'phase2.stud1@base.ac.in', 'student', 'active', v_batch_id),
    (v_student2, 'Phase2 Student Two', '24TEST902', 'phase2.stud2@base.ac.in', 'student', 'active', v_batch_id),
    (v_rep_student, 'Phase2 Rep Student', '24TEST903', 'phase2.rep1@base.ac.in', 'student', 'active', v_batch_id);

  -- Ensure rep_qr channel is enabled inside isolated transaction only
  UPDATE public.portal_settings SET rep_qr_enabled = TRUE WHERE id = 1;

  -- 2. Admin configures batch rep with effective dates, verified destination & history audit
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  v_rep := public.admin_upsert_payment_representative(
    v_batch_id,
    1,
    'Phase2 Rep Student',
    '24TEST903',
    'phase2.rep@okicici',
    NULL,
    TRUE,
    v_rep_student,
    '2026-12-01'::date,
    NULL,
    'phase2.rep@okicici',
    TRUE,
    'Phase 2 verification assignment'
  );

  SELECT count(*) INTO v_hist_count
  FROM public.payment_representative_history
  WHERE representative_id = v_rep.id;
  IF v_hist_count < 1 THEN
    RAISE EXCEPTION 'Expected payment_representative_history audit entry';
  END IF;

  -- Generate monthly billing for current IST month
  PERFORM public.admin_generate_monthly_billing(date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata')::date, NULL);

  SELECT * INTO v_acct1
  FROM public.monthly_accounts
  WHERE student_id = v_student1
  ORDER BY billing_month DESC
  LIMIT 1;

  SELECT * INTO v_acct2
  FROM public.monthly_accounts
  WHERE student_id = v_student2
  ORDER BY billing_month DESC
  LIMIT 1;

  -- 3. Path traversal & foreign folder proof upload block
  PERFORM set_config('request.jwt.claim.sub', v_student1::text, true);
  BEGIN
    PERFORM public.submit_upi_qr_payment(
      v_acct1.id, 'PH2UTRPTH0001', v_student2::text || '/stolen.jpg', 'fixed_only', NULL, 'rep_qr',
      v_acct1.fixed_payable_paise, now(), v_rep.id, NULL, 'idem-path-001', NULL
    );
  EXCEPTION WHEN OTHERS THEN
    v_path_traversal_blocked := TRUE;
  END;
  IF NOT v_path_traversal_blocked THEN
    RAISE EXCEPTION 'Foreign proof storage path was not blocked!';
  END IF;

  -- 4. Student submits Fixed Charges Only with idempotency key (repeat returns same row)
  v_pay_idem1 := public.submit_upi_qr_payment(
    v_acct1.id, 'PH2UTRIDEM001', v_student1::text || '/proof1.jpg', 'fixed_only', NULL, 'rep_qr',
    v_acct1.fixed_payable_paise, now(), v_rep.id, NULL, 'idem-key-ph2-001', 'Fixed fees Q4'
  );
  v_pay_idem2 := public.submit_upi_qr_payment(
    v_acct1.id, 'PH2UTRIDEM001', v_student1::text || '/proof1.jpg', 'fixed_only', NULL, 'rep_qr',
    v_acct1.fixed_payable_paise, now(), v_rep.id, NULL, 'idem-key-ph2-001', 'Fixed fees Q4'
  );
  IF v_pay_idem1.id <> v_pay_idem2.id THEN
    RAISE EXCEPTION 'Idempotency key failed to deduplicate submission';
  END IF;

  -- Duplicate UTR block for a second student
  PERFORM set_config('request.jwt.claim.sub', v_student2::text, true);
  BEGIN
    PERFORM public.submit_upi_qr_payment(
      v_acct2.id, 'PH2UTRIDEM001', NULL, 'both', NULL, 'rep_qr',
      v_acct2.amount_payable_paise, now(), v_rep.id, NULL, 'idem-dup-utr-001', NULL
    );
  EXCEPTION WHEN OTHERS THEN
    v_dup_utr_blocked := TRUE;
  END;
  IF NOT v_dup_utr_blocked THEN
    RAISE EXCEPTION 'Duplicate UTR across students was not blocked!';
  END IF;

  -- Student 2 pays Both Together legitimately
  v_pay_both := public.submit_upi_qr_payment(
    v_acct2.id, 'PH2UTRBOTH002', NULL, 'both', NULL, 'rep_qr',
    v_acct2.amount_payable_paise, now(), v_rep.id, NULL, 'idem-both-002', 'Both combined'
  );

  -- 5. Admin requests correction -> Student resubmits corrected UTR -> Admin approves
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_pay_fixed := public.admin_request_payment_correction(v_pay_idem1.id, 'Screenshot blurry; re-verify last 4 digits of UTR.');
  IF v_pay_fixed.payment_status <> 'correction_required' THEN
    RAISE EXCEPTION 'Expected payment status correction_required';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_student1::text, true);
  v_pay_fixed := public.student_resubmit_corrected_payment(
    v_pay_fixed.id, 'PH2UTRCORR002', v_student1::text || '/proof_clear.jpg', now(), 'Uploaded clearer bank reference'
  );
  IF v_pay_fixed.payment_status <> 'pending_verification' THEN
    RAISE EXCEPTION 'Expected resubmission to reset payment_status to pending_verification';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_pay_fixed := public.admin_verify_upi_payment(v_pay_fixed.id, 'verified', NULL, 'Confirmed with rep statement');
  v_pay_both := public.admin_verify_upi_payment(v_pay_both.id, 'verified', NULL, 'Both settled');
  IF v_pay_fixed.payment_status <> 'verified' OR v_pay_both.payment_status <> 'verified' THEN
    RAISE EXCEPTION 'Expected verified payment status';
  END IF;

  -- Concurrent / double verification block
  BEGIN
    PERFORM public.admin_verify_upi_payment(v_pay_fixed.id, 'verified', NULL, 'Double approval attempt');
  EXCEPTION WHEN OTHERS THEN
    v_double_verify_blocked := TRUE;
  END;
  IF NOT v_double_verify_blocked THEN
    RAISE EXCEPTION 'Duplicate verification on already-verified payment was not blocked!';
  END IF;

  -- 6. Confirm partial payment on Student 1: fixed paid, wallet unpaid -> Student 1 pays Wallet separately
  SELECT * INTO v_acct1 FROM public.monthly_accounts WHERE id = v_acct1.id;
  IF v_acct1.fixed_payment_status <> 'paid' OR v_acct1.wallet_payment_status <> 'unpaid' OR v_acct1.payment_status <> 'partially_paid' THEN
    RAISE EXCEPTION 'Partial payment component status invariant violated';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_student1::text, true);
  v_pay_wallet := public.submit_upi_qr_payment(
    v_acct1.id, 'PH2UTRWALLET03', NULL, 'wallet_only', NULL, 'rep_qr',
    v_acct1.wallet_payable_paise, now(), v_rep.id, NULL, 'idem-wallet-003', 'Food wallet top-up'
  );
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_pay_wallet := public.admin_verify_upi_payment(v_pay_wallet.id, 'verified', NULL, 'Wallet verified');

  SELECT * INTO v_acct1 FROM public.monthly_accounts WHERE id = v_acct1.id;
  IF v_acct1.payment_status <> 'paid' THEN
    RAISE EXCEPTION 'Expected Student 1 monthly account to reach paid after wallet settlement';
  END IF;

  -- 7. Representative replacement preserves historical payment destination snapshot & logs history
  v_orig_snapshot := v_pay_fixed.recipient_label_snapshot || '|' || COALESCE(v_pay_fixed.recipient_upi_snapshot, '');
  v_rep_new := public.admin_upsert_payment_representative(
    v_batch_id,
    1,
    'Replacement Rep',
    '24TEST999',
    'replacement.rep@okicici',
    NULL,
    TRUE,
    NULL,
    '2026-12-19'::date,
    NULL,
    'replacement.rep@okicici',
    TRUE,
    'End-of-term replacement'
  );
  SELECT * INTO v_pay_fixed FROM public.payments WHERE id = v_pay_fixed.id;
  IF (v_pay_fixed.recipient_label_snapshot || '|' || COALESCE(v_pay_fixed.recipient_upi_snapshot, '')) <> v_orig_snapshot THEN
    RAISE EXCEPTION 'Representative replacement altered historical payment destination snapshot!';
  END IF;

  -- 8. Receipt verification token works publicly with strictly masked PII
  SELECT * INTO v_receipt FROM public.payment_receipts WHERE payment_id = v_pay_fixed.id;
  IF v_receipt.verification_token IS NULL THEN
    RAISE EXCEPTION 'Receipt verification_token was not generated';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', NULL, true);
  PERFORM set_config('request.jwt.claim.role', 'anon', true);
  v_pub_verify := public.public_verify_mess_receipt(v_receipt.verification_token);
  IF COALESCE((v_pub_verify->>'found')::boolean, FALSE) IS NOT TRUE
     OR v_pub_verify ? 'upi_utr'
     OR (v_pub_verify->>'masked_student_name') NOT LIKE '%***%' THEN
    RAISE EXCEPTION 'public_verify_mess_receipt failed privacy masking or lookup check';
  END IF;

  -- 9. Representative settlement reconciliation & over-settlement prevention
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  v_settle := public.admin_record_representative_settlement(
    v_rep.id, '2026-12-01'::date, '2026-12-31'::date,
    v_pay_fixed.amount_paise + v_pay_wallet.amount_paise + v_pay_both.amount_paise,
    '2026-12-19'::date, 'NEFT-PH2-001', 'BASEU Committee Bank Account',
    'bank_transfer', NULL, 'Full verified rep custody settlement'
  );
  v_settle := public.admin_verify_representative_settlement(v_settle.id, 'verified', 'Bank credit verified');

  BEGIN
    PERFORM public.admin_record_representative_settlement(
      v_rep.id, '2026-12-01'::date, '2026-12-31'::date, 10000,
      '2026-12-19'::date, 'CASH-OVER-001', 'BASEU Bank Account',
      'cash', NULL, 'Should fail over-settlement cap'
    );
  EXCEPTION WHEN OTHERS THEN
    v_over_blocked := TRUE;
  END;
  IF NOT v_over_blocked THEN
    RAISE EXCEPTION 'Over-settlement above verified collections was not blocked!';
  END IF;

  -- 10. Scoped Rep collections read-only RPC works for assigned rep (matching reg_no) and hides from ordinary student
  UPDATE public.payment_representatives
  SET student_profile_id = v_rep_student
  WHERE id = v_rep.id;

  PERFORM set_config('request.jwt.claim.sub', v_rep_student::text, true);
  v_my_rep := public.get_my_representative_collections();
  IF COALESCE((v_my_rep->>'is_representative')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Active assigned rep did not receive scoped collections view';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_student2::text, true);
  v_my_rep := public.get_my_representative_collections();
  IF COALESCE((v_my_rep->>'is_representative')::boolean, TRUE) IS NOT FALSE THEN
    RAISE EXCEPTION 'Ordinary non-rep student improperly received representative collections';
  END IF;

  -- 11. Admin payment correction & refund/reversal keep original receipt immutable while flagging verification status
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM public.admin_correct_payment(
    v_pay_both.id, 'both', v_pay_both.amount_paise,
    v_pay_both.fixed_component_paise, v_pay_both.wallet_component_paise,
    'rep_qr', 'CORR-REF-2026', now(), 'Reference updated during bank audit'
  );
  v_refund_res := public.admin_manage_refund(
    'initiate', v_pay_both.id, NULL, 50000, 'Overpayment partial refund test',
    '2026-12-19'::date, 'bank_transfer', 'REF-TEST-001', NULL
  );
  v_refund_id := (v_refund_res->'refund'->>'id')::uuid;
  PERFORM public.admin_manage_refund(
    'update_status', NULL, v_refund_id, NULL, NULL, NULL, 'bank_transfer', 'REF-BANK-001', 'successful'
  );

  SELECT * INTO v_receipt FROM public.payment_receipts WHERE payment_id = v_pay_both.id;
  PERFORM set_config('request.jwt.claim.sub', NULL, true);
  PERFORM set_config('request.jwt.claim.role', 'anon', true);
  v_pub_verify := public.public_verify_mess_receipt(v_receipt.verification_token);
  IF v_pub_verify->>'verification_status' <> 'Partially Refunded' OR COALESCE((v_pub_verify->>'is_corrected')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Receipt verification did not reflect linked correction & partial refund cleanly (%)', v_pub_verify;
  END IF;

  -- 12. Student cannot call admin settlement or correction RPCs
  PERFORM set_config('request.jwt.claim.sub', v_student2::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    PERFORM public.admin_request_payment_correction(v_pay_fixed.id, 'Unauthorized call');
  EXCEPTION WHEN OTHERS THEN
    v_non_admin_blocked := TRUE;
  END;
  IF NOT v_non_admin_blocked THEN
    RAISE EXCEPTION 'Student was allowed to call admin_request_payment_correction!';
  END IF;

  RAISE NOTICE 'ALL PHASE 2 COMPLETE PAYMENT SYSTEM VERIFICATION CHECKS PASSED.';
END $$;

ROLLBACK;
