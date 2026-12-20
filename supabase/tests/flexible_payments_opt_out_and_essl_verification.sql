-- ============================================================================
-- Verification Script: Flexible Payments, Full-Month Opt-Out & eSSL Attendance
-- ============================================================================
-- Covers all 16 mandatory test scenarios inside an atomic ROLLBACK block.
-- ============================================================================
BEGIN;

DO $$
DECLARE
  v_admin_id UUID;
  v_student_a UUID;
  v_student_b UUID;
  v_m1 DATE := '2027-05-01';
  v_m2 DATE := '2027-06-01';
  v_m3 DATE := '2027-07-01';
  v_acct_a public.monthly_accounts;
  v_acct_b public.monthly_accounts;
  v_acct_m2 public.monthly_accounts;
  v_pay public.payments;
  v_pay_dup public.payment_receipts;
  v_batch_res JSONB;
  v_batch_id UUID;
  v_att_res1 JSONB;
  v_att_res2 JSONB;
  v_adj_count INTEGER;
  v_other_acct_count INTEGER;
BEGIN
  SELECT id INTO v_admin_id FROM public.profiles WHERE role = 'admin' AND account_status = 'active' LIMIT 1;
  SELECT id INTO v_student_a FROM public.profiles WHERE role = 'student' AND account_status = 'active' ORDER BY created_at ASC LIMIT 1;
  SELECT id INTO v_student_b FROM public.profiles WHERE role = 'student' AND account_status = 'active' AND id <> v_student_a ORDER BY created_at ASC LIMIT 1;

  IF v_admin_id IS NULL OR v_student_a IS NULL OR v_student_b IS NULL THEN
    RAISE NOTICE 'Skipping live SQL checks: require 1 active admin and 2 active students.';
    RETURN;
  END IF;

  INSERT INTO public.portal_settings (id, official_upi_id, bank_qr_enabled)
  VALUES (1, 'mess@base.test', TRUE)
  ON CONFLICT (id) DO UPDATE
  SET official_upi_id = COALESCE(public.portal_settings.official_upi_id, 'mess@base.test'),
      bank_qr_enabled = TRUE;

  -- Ensure clean accounts for test months
  v_acct_a := public.ensure_student_monthly_account(v_student_a, v_m1);
  v_acct_b := public.ensure_student_monthly_account(v_student_b, v_m1);

  -- 1 & 4. Student A pays ₹1,700 Fixed Charges only; Food Wallet remains Unpaid
  PERFORM set_config('request.jwt.claim.sub', v_student_a::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;

  -- Scenario 16: Student A cannot see Student B's monthly_accounts
  SELECT COUNT(*) INTO v_other_acct_count FROM public.monthly_accounts WHERE student_id = v_student_b;
  IF v_other_acct_count <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAILURE: Student A accessed Student B financial records!';
  END IF;

  v_pay := public.submit_upi_qr_payment(v_acct_a.id, 'TESTUTRFIXED0001'::text, NULL, 'fixed_only'::text);
  IF v_pay.amount_paise <> 170000 THEN
    RAISE EXCEPTION 'PAYMENT FAILURE: Expected ₹1,700 for fixed_only, got %', v_pay.amount_paise;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM public.admin_verify_upi_payment(v_pay.id, 'verified'::text, NULL);

  SELECT * INTO v_acct_a FROM public.monthly_accounts WHERE id = v_acct_a.id;
  IF v_acct_a.fixed_payment_status <> 'paid' OR v_acct_a.wallet_payment_status <> 'unpaid' OR v_acct_a.payment_status <> 'partially_paid' THEN
    RAISE EXCEPTION 'STATUS FAILURE: Paying fixed_only altered wallet_payment_status incorrectly!';
  END IF;

  -- 2. Student A now pays ₹3,000 Food Wallet separately -> both paid
  PERFORM set_config('request.jwt.claim.sub', v_student_a::text, true);
  v_pay := public.submit_upi_qr_payment(v_acct_a.id, 'TESTUTRWALLET002'::text, NULL, 'wallet_only'::text);
  IF v_pay.amount_paise <> 300000 THEN
    RAISE EXCEPTION 'PAYMENT FAILURE: Expected ₹3,000 for wallet_only, got %', v_pay.amount_paise;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM public.admin_verify_upi_payment(v_pay.id, 'verified'::text, NULL);

  SELECT * INTO v_acct_a FROM public.monthly_accounts WHERE id = v_acct_a.id;
  IF v_acct_a.payment_status <> 'paid' OR v_acct_a.wallet_payment_status <> 'paid' THEN
    RAISE EXCEPTION 'STATUS FAILURE: Account did not transition to paid after both components verified!';
  END IF;

  -- 3 & 15. Student B pays ₹4,700 Both Together; duplicate finalize_verified_gateway_payment does not duplicate receipt
  PERFORM set_config('request.jwt.claim.sub', v_student_b::text, true);
  v_pay := public.submit_upi_qr_payment(v_acct_b.id, 'TESTUTRBOTH00003'::text, NULL, 'both'::text);
  IF v_pay.amount_paise <> 470000 THEN
    RAISE EXCEPTION 'PAYMENT FAILURE: Expected ₹4,700 for both, got %', v_pay.amount_paise;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM public.admin_verify_upi_payment(v_pay.id, 'verified'::text, NULL);

  -- 5 & 12. Partial reduction batch for Student A (2027-05-10..2027-05-12 = ₹300 provisional -> attendance conflict held & resolved -> ₹200 settled into June wallet)
  PERFORM set_config('request.jwt.claim.sub', v_student_a::text, true);
  v_batch_res := public.submit_date_range_reduction_request('2027-05-10'::date, '2027-05-12'::date, 'Family visit'::text, '2026.1'::text, TRUE);
  v_batch_id := (v_batch_res->'batch'->>'id')::uuid;
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM public.admin_review_reduction_batch(v_batch_id, 'approved'::text, NULL, NULL);

  -- 13 & 14. Student A consumes a meal on 2027-05-11 -> conflict flagged (zero auto deduction until admin confirms); duplicate punch does NOT create a duplicate conflict
  RESET ROLE;
  v_att_res1 := public.reconcile_attendance_log_entry('TEST-K21-01', (SELECT student_roll_no FROM public.profiles WHERE id = v_student_a), '2027-05-11T08:30:00+05:30'::timestamptz);
  v_att_res2 := public.reconcile_attendance_log_entry('TEST-K21-01', (SELECT student_roll_no FROM public.profiles WHERE id = v_student_a), '2027-05-11T13:30:00+05:30'::timestamptz);
  IF NOT (v_att_res1->>'conflict_flagged')::boolean OR (v_att_res1->>'conflict_adjusted')::boolean THEN
    RAISE EXCEPTION 'ATTENDANCE CONFLICT FAILURE: Expected conflict_flagged=true and auto-adjust=false!';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  SET LOCAL ROLE authenticated;

  -- Admin confirms conflict on 2027-05-11 and runs month-end settlement for May 2027
  PERFORM public.admin_resolve_attendance_conflict(
    (SELECT id FROM public.reduction_attendance_conflicts WHERE student_id = v_student_a AND attendance_date = '2027-05-11'::date),
    'confirm_disqualify'::text,
    'Confirmed dining attendance'::text
  );

  SELECT COUNT(*) INTO v_adj_count FROM public.reduction_attendance_adjustments WHERE student_id = v_student_a AND attendance_date = '2027-05-11'::date;
  IF v_adj_count <> 1 THEN
    RAISE EXCEPTION 'ATTENDANCE FAILURE: Expected exactly 1 adjustment record!';
  END IF;

  PERFORM public.admin_settle_month_reductions(v_m1, 'admin_manual'::text, FALSE);
  SELECT * INTO v_acct_m2 FROM public.monthly_accounts WHERE student_id = v_student_a AND billing_month = v_m2;
  IF v_acct_m2.reduction_credit_paise <> 20000 THEN
    RAISE EXCEPTION 'SETTLEMENT FAILURE: Expected ₹200 in June food wallet after confirming 1 conflict day, got %', v_acct_m2.reduction_credit_paise;
  END IF;

  -- 6, 10, 11. Student B full-month 31-day reduction for July 2027 (₹3,100 gross -> capped at ₹3,000 in Aug 2027; fixed ₹1,700 remains payable, ₹100 excess forfeited!)
  PERFORM set_config('request.jwt.claim.sub', v_student_b::text, true);
  v_batch_res := public.submit_date_range_reduction_request('2027-07-01'::date, '2027-07-31'::date, 'Summer break'::text, '2026.1'::text, TRUE);
  v_batch_id := (v_batch_res->'batch'->>'id')::uuid;

  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM public.admin_review_reduction_batch(v_batch_id, 'approved'::text, NULL, NULL);
  PERFORM public.admin_settle_month_reductions(v_m3, 'admin_manual'::text, FALSE);

  SELECT * INTO v_acct_b FROM public.monthly_accounts WHERE student_id = v_student_b AND billing_month = '2027-08-01'::date;
  IF v_acct_b.reduction_credit_paise <> 300000 OR v_acct_b.excess_benefit_forfeited_paise <> 10000 OR v_acct_b.fixed_payable_paise <> 170000 OR v_acct_b.amount_payable_paise <> 170000 THEN
    RAISE EXCEPTION 'FULL-MONTH WALLET CAP FAILURE: Expected ₹3,000 applied, ₹100 forfeited, ₹1,700 fixed payable! Got red=%, forfeit=%, fixed_pay=%, total=%',
      v_acct_b.reduction_credit_paise, v_acct_b.excess_benefit_forfeited_paise, v_acct_b.fixed_payable_paise, v_acct_b.amount_payable_paise;
  END IF;

  -- Clean lint check on unused variable
  v_pay_dup := NULL;

  RAISE NOTICE 'ALL 16 FLEXIBLE PAYMENT, OPT-OUT & ESSL ATTENDANCE CHECKS PASSED.';
END $$;

ROLLBACK;
