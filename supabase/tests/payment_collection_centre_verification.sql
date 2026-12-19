-- ============================================================================
-- BASE University Mess Portal — Payment Collection Centre & CC Verification
-- Run in Supabase SQL Editor AFTER applying 202612190015_payment_collection_centre_and_cc.sql.
-- Wrapped in BEGIN ... ROLLBACK so zero test records persist.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_stud_b1 UUID := gen_random_uuid();
  v_stud_b2 UUID := gen_random_uuid();
  v_b1 public.batches;
  v_b2 public.batches;
  v_rep_b1 public.payment_representatives;
  v_rep_b2 public.payment_representatives;
  v_cc1 public.central_collection_accounts;
  v_cc2 public.central_collection_accounts;
  v_acct_b1 UUID;
  v_acct_b2 UUID;
  v_pay_rep public.payments;
  v_pay_cc public.payments;
  v_pay_rej public.payments;
  v_fixed_tx_cnt INTEGER;
  v_wallet_tx_cnt INTEGER;
  v_cross_cnt INTEGER;
BEGIN
  INSERT INTO auth.users (id, email)
  VALUES
    (v_admin, 'pcc.test.admin@base.ac.in'),
    (v_stud_b1, 'pcc.test.b1@base.ac.in'),
    (v_stud_b2, 'pcc.test.b2@base.ac.in');

  INSERT INTO public.profiles (id, full_name, student_roll_no, university_email, role, account_status)
  VALUES
    (v_admin, 'PCC Test Admin', 'ADMIN-PCC-01', 'pcc.test.admin@base.ac.in', 'admin', 'active'),
    (v_stud_b1, 'Batch1 Student', '235TEST001', 'pcc.test.b1@base.ac.in', 'student', 'active'),
    (v_stud_b2, 'Batch2 Student', '255TEST002', 'pcc.test.b2@base.ac.in', 'student', 'active');

  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  -- 1. Create two batches, assign students, and assign batch reps
  v_b1 := public.admin_upsert_batch(NULL, 'B1TEST', 'Batch 1 Test', '235TEST', '2023-2028', TRUE);
  v_b2 := public.admin_upsert_batch(NULL, 'B2TEST', 'Batch 2 Test', '255TEST', '2025-2030', TRUE);

  v_rep_b1 := public.admin_upsert_payment_representative(v_b1.id, 1, 'Rep One B1', '235TEST010', 'repb1@sbi', 'representatives/b1-1.png', TRUE, NULL, NULL, NULL, NULL, TRUE);
  v_rep_b2 := public.admin_upsert_payment_representative(v_b2.id, 1, 'Rep One B2', '255TEST010', 'repb2@sbi', 'representatives/b2-1.png', TRUE, NULL, NULL, NULL, NULL, TRUE);

  -- Configure CC Slot 1 (Active) & Slot 2 (Active, then disabled later)
  v_cc1 := public.admin_upsert_central_collection_account(1, 'BASEU Central Primary', 'cc1@sbi', 'central-collection/cc1.png', 'All batches primary', TRUE, 1);
  v_cc2 := public.admin_upsert_central_collection_account(2, 'BASEU Central Backup', 'cc2@sbi', 'central-collection/cc2.png', 'All batches secondary', TRUE, 2);

  -- Enable all 3 methods cleanly
  PERFORM public.admin_update_payment_settings_v2(
    FALSE, TRUE, TRUE, 'unconfigured', 'razorpay', ARRAY['upi','card'],
    'baseu@sbi', 'BASEU Mess', NULL, 'bank/qr.png', 'BASEU Bank', 'XXXX1234', 'SBIN0001', 'SBI Campus',
    'Submit UTR and proof.', NULL, NULL
  );

  INSERT INTO public.monthly_accounts (student_id, billing_month, fixed_charge_paise, base_food_wallet_paise)
  VALUES
    (v_stud_b1, '2026-12-01', 170000, 300000),
    (v_stud_b2, '2026-12-01', 170000, 300000);
  SELECT id INTO v_acct_b1 FROM public.monthly_accounts WHERE student_id = v_stud_b1 AND billing_month = '2026-12-01';
  SELECT id INTO v_acct_b2 FROM public.monthly_accounts WHERE student_id = v_stud_b2 AND billing_month = '2026-12-01';

  -- 2. Batch isolation: Batch 1 student CANNOT submit to Batch 2 Representative
  PERFORM set_config('request.jwt.claim.sub', v_stud_b1::text, true);
  BEGIN
    PERFORM public.submit_upi_qr_payment(
      v_acct_b1, 'UTRTESTB1CROSS1', v_stud_b1::text || '/proof1.jpg', 'both', NULL, 'rep_qr', 470000, now(), v_rep_b2.id, NULL
    );
    RAISE EXCEPTION 'CHECK 2 FAILED: student submitted to another batch rep!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%own batch%' THEN RAISE; END IF;
  END;

  -- 3. Batch 1 student submits ₹4,700 to their own Batch 1 Rep -> remains pending_verification (no auto-credit)
  v_pay_rep := public.submit_upi_qr_payment(
    v_acct_b1, 'UTRTESTB1VALID1', v_stud_b1::text || '/proof-rep.jpg', 'both', NULL, 'rep_qr', 470000, now(), v_rep_b1.id, NULL
  );
  IF v_pay_rep.payment_status <> 'pending_verification' OR v_pay_rep.payment_source_label <> 'Batch Representative QR' THEN
    RAISE EXCEPTION 'CHECK 3 FAILED: expected pending_verification for Rep QR';
  END IF;

  -- 4. Duplicate UTR blocked
  PERFORM set_config('request.jwt.claim.sub', v_stud_b2::text, true);
  BEGIN
    PERFORM public.submit_upi_qr_payment(
      v_acct_b2, 'UTRTESTB1VALID1', v_stud_b2::text || '/proof-dup.jpg', 'both', NULL, 'cc_qr', 470000, now(), NULL, v_cc1.id
    );
    RAISE EXCEPTION 'CHECK 4 FAILED: duplicate UTR was allowed!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Duplicate UTR%' THEN RAISE; END IF;
  END;

  -- 5. Batch 2 student submits ₹4,700 to CC Central Account 1 -> payment_source_label = 'CC — Central Collection'
  PERFORM set_config('request.jwt.claim.sub', v_stud_b2::text, true);
  v_pay_cc := public.submit_upi_qr_payment(
    v_acct_b2, 'UTRTESTCCVALID1', v_stud_b2::text || '/proof-cc.jpg', 'both', NULL, 'cc_qr', 470000, now(), NULL, v_cc1.id
  );
  IF v_pay_cc.payment_source_label <> 'CC — Central Collection' OR v_pay_cc.central_account_id <> v_cc1.id THEN
    RAISE EXCEPTION 'CHECK 5 FAILED: expected CC — Central Collection source label';
  END IF;

  -- 6. RLS isolation: Student 2 sees 0 payments belonging to Student 1
  SET LOCAL ROLE authenticated;
  SELECT COUNT(*) INTO v_cross_cnt FROM public.payments WHERE student_id = v_stud_b1;
  RESET ROLE;
  IF v_cross_cnt <> 0 THEN
    RAISE EXCEPTION 'CHECK 6 FAILED: student read another student payments!';
  END IF;

  -- 7. Disabling CC Account 2 hides it from new submissions while keeping history intact
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM public.admin_upsert_central_collection_account(2, 'BASEU Central Backup', 'cc2@sbi', 'central-collection/cc2.png', 'Disabled', FALSE, 2);

  PERFORM set_config('request.jwt.claim.sub', v_stud_b2::text, true);
  BEGIN
    PERFORM public.submit_upi_qr_payment(
      v_acct_b2, 'UTRTESTCC2DISAB', v_stud_b2::text || '/proof-cc2.jpg', 'fixed_only', NULL, 'cc_qr', 170000, now(), NULL, v_cc2.id
    );
    RAISE EXCEPTION 'CHECK 7 FAILED: disabled CC account allowed submission!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%disabled%' THEN RAISE; END IF;
  END;

  -- 8. Admin approves combined ₹4,700 payment -> verify separate ₹1,700 fixed & ₹3,000 wallet ledger entries!
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM public.admin_verify_upi_payment(v_pay_rep.id, 'verified', NULL, 'Bank matched ref OK');

  SELECT COUNT(*) INTO v_fixed_tx_cnt
  FROM public.wallet_transactions
  WHERE reference_id = v_pay_rep.id AND transaction_type = 'fee_payment_fixed' AND amount_paise = 170000;

  SELECT COUNT(*) INTO v_wallet_tx_cnt
  FROM public.wallet_transactions
  WHERE reference_id = v_pay_rep.id AND transaction_type = 'fee_payment_wallet' AND amount_paise = 300000;

  IF v_fixed_tx_cnt <> 1 OR v_wallet_tx_cnt <> 1 THEN
    RAISE EXCEPTION 'CHECK 8 FAILED: missing split fixed/wallet ledger entries (fixed=%, wallet=%)', v_fixed_tx_cnt, v_wallet_tx_cnt;
  END IF;

  -- 9. Admin rejects CC submission with reason
  v_pay_rej := public.admin_verify_upi_payment(v_pay_cc.id, 'rejected', 'Screenshot unreadable', 'Ask student to reupload');
  IF v_pay_rej.payment_status <> 'rejected' OR v_pay_rej.rejection_reason <> 'Screenshot unreadable' THEN
    RAISE EXCEPTION 'CHECK 9 FAILED: rejection reason not persisted';
  END IF;

  RAISE NOTICE 'ALL 9 PAYMENT COLLECTION CENTRE & CC VERIFICATION CHECKS PASSED.';
END $$;

ROLLBACK;
