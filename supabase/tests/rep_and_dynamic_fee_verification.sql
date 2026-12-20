-- ============================================================================
-- Verification Script: Mess Representative Benefits & Dynamic Fee Management
-- ============================================================================
-- Tests all 15 scenarios inside a rolled-back transaction (safe to run anytime).
-- ============================================================================
BEGIN;

DO $$
DECLARE
  v_admin_id UUID;
  v_student_a UUID;
  v_student_b UUID;
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_next_month DATE := (date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date) + INTERVAL '1 month')::date;
  v_month_after_next DATE := (date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date) + INTERVAL '2 months')::date;
  v_assign_res JSONB;
  v_rep_id UUID;
  v_rep_b_id UUID;
  v_rep_c_id UUID;
  v_acct public.monthly_accounts;
  v_prev_acct public.monthly_accounts;
  v_future_acct public.monthly_accounts;
  v_first_benefit_amount INTEGER;
  v_future_benefit_res JSONB;
BEGIN
  SELECT id INTO v_admin_id
  FROM public.profiles
  WHERE role = 'admin' AND account_status = 'active'
  LIMIT 1;

  SELECT p.id INTO v_student_a
  FROM public.profiles p
  WHERE p.role = 'student'
    AND p.account_status = 'active'
    AND NOT EXISTS (
      SELECT 1 FROM public.mess_representatives mr
      WHERE mr.student_id = p.id AND mr.status = 'active'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.representative_benefit_transactions rbt
      WHERE rbt.student_id = p.id AND rbt.billing_month = v_current_ist_month
    )
  ORDER BY p.created_at ASC
  LIMIT 1;

  SELECT p.id INTO v_student_b
  FROM public.profiles p
  WHERE p.role = 'student'
    AND p.account_status = 'active'
    AND p.id <> v_student_a
    AND NOT EXISTS (
      SELECT 1 FROM public.mess_representatives mr
      WHERE mr.student_id = p.id AND mr.status = 'active'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.representative_benefit_transactions rbt
      WHERE rbt.student_id = p.id AND rbt.billing_month IN (v_current_ist_month, v_month_after_next)
    )
  ORDER BY p.created_at ASC
  LIMIT 1;

  IF v_admin_id IS NULL OR v_student_a IS NULL OR v_student_b IS NULL THEN
    RAISE NOTICE 'Skipping live checks: ensure at least 1 active admin and 2 eligible active students exist.';
    RETURN;
  END IF;

  -- Permission check: Student A cannot assign representative or change fee
  PERFORM set_config('request.jwt.claim.sub', v_student_a::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;

  BEGIN
    PERFORM public.admin_assign_mess_representative(v_student_a, 'one_time'::text, TRUE);
    RAISE EXCEPTION 'SECURITY FAILURE: Student could assign Mess Representative!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  BEGIN
    PERFORM public.admin_schedule_mess_fee_change(180000, 320000, 12000, v_next_month, 'Unauthorized'::text);
    RAISE EXCEPTION 'SECURITY FAILURE: Student could modify fee configuration!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  -- Switch to Admin
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

  -- 1–5. Assign Student A as One-Time Rep -> ₹1,000 credited ONLY to Food Wallet, fixed charges unchanged
  SELECT public.admin_assign_mess_representative(v_student_a, 'one_time'::text, TRUE) INTO v_assign_res;
  v_rep_id := (v_assign_res->'representative'->>'id')::uuid;

  SELECT * INTO v_acct
  FROM public.monthly_accounts
  WHERE student_id = v_student_a AND billing_month = v_current_ist_month;

  IF v_acct.fixed_charge_paise <> 170000 OR v_acct.fixed_payable_paise <> 170000 OR v_acct.amount_payable_paise <> 370000 THEN
    RAISE EXCEPTION 'FINANCIAL FAILURE: Fixed charges modified or wallet payable mismatch! fixed=% pay=%', v_acct.fixed_payable_paise, v_acct.amount_payable_paise;
  END IF;
  IF v_acct.representative_benefit_paise <> 100000 OR v_acct.wallet_payable_paise <> 200000 THEN
    RAISE EXCEPTION 'FINANCIAL FAILURE: Expected ₹1,000 rep benefit & ₹2,000 net wallet due!';
  END IF;

  -- One-time rep cannot receive recurring monthly credit
  BEGIN
    PERFORM public.admin_issue_monthly_rep_benefit(v_rep_id, v_current_ist_month);
    RAISE EXCEPTION 'POLICY FAILURE: One-time rep received recurring monthly credit!';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  -- 6–8. Monthly Rep for Student B -> duplicate monthly credit impossible; revocation stops future credits
  SELECT public.admin_assign_mess_representative(v_student_b, 'monthly'::text, TRUE) INTO v_assign_res;
  v_rep_b_id := (v_assign_res->'representative'->>'id')::uuid;

  BEGIN
    PERFORM public.admin_issue_monthly_rep_benefit(v_rep_b_id, v_current_ist_month);
    RAISE EXCEPTION 'IDEMPOTENCY FAILURE: Duplicate monthly benefit allowed!';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;

  PERFORM public.admin_revoke_mess_representative(v_rep_b_id, 'Term completed'::text);
  BEGIN
    PERFORM public.admin_issue_monthly_rep_benefit(v_rep_b_id, v_next_month);
    RAISE EXCEPTION 'REVOCATION FAILURE: Revoked rep still allowed monthly credit!';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  -- 9–14. Dynamic Fee Change effective future month (rejects current/past month!)
  BEGIN
    PERFORM public.admin_schedule_mess_fee_change(180000, 320000, 12000, v_current_ist_month, 'Retroactive test'::text);
    RAISE EXCEPTION 'POLICY FAILURE: Allowed fee change for current month!';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  PERFORM public.admin_schedule_mess_fee_change(180000, 320000, 12000, v_month_after_next, 'Revised semester mess rates'::text);

  -- Previous month account remains ₹4,700; earlier ₹1,000 snapshot unchanged
  SELECT * INTO v_prev_acct
  FROM public.monthly_accounts
  WHERE student_id = v_student_a AND billing_month = v_current_ist_month;
  IF v_prev_acct.total_monthly_fee_paise <> 470000 THEN
    RAISE EXCEPTION 'RETROACTIVE FAILURE: Current month fee changed!';
  END IF;

  SELECT amount_paise INTO v_first_benefit_amount
  FROM public.representative_benefit_transactions
  WHERE representative_id = v_rep_id;
  IF v_first_benefit_amount <> 100000 THEN
    RAISE EXCEPTION 'SNAPSHOT FAILURE: Earlier ₹1,000 benefit snapshot altered after daily rate changed to ₹120!';
  END IF;

  -- Re-assign Student B as Monthly Rep and issue future month benefit -> verify ₹5,000 fee + ₹1,200 (10 × ₹120) benefit
  SELECT public.admin_assign_mess_representative(v_student_b, 'monthly'::text, FALSE) INTO v_assign_res;
  v_rep_c_id := (v_assign_res->'representative'->>'id')::uuid;
  SELECT row_to_json(t)::jsonb INTO v_future_benefit_res
  FROM (SELECT * FROM public.admin_issue_monthly_rep_benefit(v_rep_c_id, v_month_after_next)) t;
  IF (v_future_benefit_res->>'amount_paise')::integer <> 120000 THEN
    RAISE EXCEPTION 'DYNAMIC REP BENEFIT FAILURE: Expected ₹1,200 for ₹120 daily rate, got %', v_future_benefit_res->>'amount_paise';
  END IF;

  SELECT * INTO v_future_acct
  FROM public.monthly_accounts
  WHERE student_id = v_student_b AND billing_month = v_month_after_next;
  IF v_future_acct.fixed_charge_paise <> 180000 OR v_future_acct.base_food_wallet_paise <> 320000 OR v_future_acct.total_monthly_fee_paise <> 500000 THEN
    RAISE EXCEPTION 'DYNAMIC FEE FAILURE: Future month account did not receive ₹1,800 + ₹3,200 = ₹5,000!';
  END IF;

  RAISE NOTICE 'ALL 15 MESS REPRESENTATIVE & DYNAMIC FEE CHECKS PASSED.';
END $$;

ROLLBACK;
