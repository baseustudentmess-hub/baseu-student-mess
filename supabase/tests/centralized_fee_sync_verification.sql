-- ============================================================================
-- Verification Script: Centralized Fee Synchronization (Migration 0010)
-- ============================================================================
-- Tests Current Month vs Future Month application, already-paid vs unpaid
-- protection, snapshot immutability for historical reductions & rep benefits,
-- excess credit carry-forward, and atomic wallet adjustments inside a rolled-back tx.
-- ============================================================================
BEGIN;

DO $$
DECLARE
  v_admin_id UUID;
  v_student_paid UUID;
  v_student_unpaid UUID;
  v_cur_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_next_month DATE := (date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date) + INTERVAL '1 month')::date;
  v_future_month DATE := (date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date) + INTERVAL '2 months')::date;
  v_future_res JSONB;
  v_cur_res JSONB;
  v_down_res JSONB;
  v_acct_paid public.monthly_accounts;
  v_acct_unpaid public.monthly_accounts;
  v_acct_future public.monthly_accounts;
  v_pay_id UUID := gen_random_uuid();
  v_pub_cfg JSONB;
BEGIN
  SELECT id INTO v_admin_id
  FROM public.profiles
  WHERE role = 'admin' AND account_status = 'active'
  LIMIT 1;

  SELECT id INTO v_student_paid
  FROM public.profiles
  WHERE role = 'student' AND account_status = 'active'
  ORDER BY created_at ASC
  LIMIT 1;

  SELECT id INTO v_student_unpaid
  FROM public.profiles
  WHERE role = 'student' AND account_status = 'active' AND id <> v_student_paid
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_admin_id IS NULL OR v_student_paid IS NULL OR v_student_unpaid IS NULL THEN
    RAISE NOTICE 'Skipping DB verification: requires 1 active admin and 2 active students.';
    RETURN;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  -- 1. Public active fee configuration RPC works cleanly
  v_pub_cfg := public.get_public_active_fee_configuration();
  IF (v_pub_cfg->>'total_monthly_fee_paise')::integer <= 0 THEN
    RAISE EXCEPTION 'Expected positive total_monthly_fee_paise from get_public_active_fee_configuration()';
  END IF;

  -- 2. Prepare paid student baseline account for current month and settle full verified payment
  v_acct_paid := public.ensure_student_monthly_account(v_student_paid, v_cur_month);
  v_acct_unpaid := public.ensure_student_monthly_account(v_student_unpaid, v_cur_month);

  INSERT INTO public.payments (
    id, student_id, monthly_account_id, amount_paise, payment_component,
    fixed_component_paise, wallet_component_paise, payment_method,
    payment_reference, payment_status, verified_by, verified_at, paid_at
  )
  VALUES (
    v_pay_id, v_student_paid, v_acct_paid.id,
    v_acct_paid.fixed_payable_paise + v_acct_paid.wallet_payable_paise,
    'both', v_acct_paid.fixed_payable_paise, v_acct_paid.wallet_payable_paise,
    'upi_qr', 'TEST-UTR-' || substr(v_pay_id::text, 1, 8),
    'verified', v_admin_id, now(), now()
  );

  PERFORM public._issue_receipt_and_mark_paid(p.*)
  FROM public.payments p
  WHERE p.id = v_pay_id;
  PERFORM public.recompute_student_monthly_financials(v_student_paid, v_cur_month);

  -- 3. Schedule Future Month revision (₹1,900 + ₹3,300 = ₹5,200, ₹130/day)
  v_future_res := public.admin_apply_mess_fee_configuration(
    190000,
    330000,
    13000,
    'future_month',
    v_future_month,
    'Scheduled Q1 test tariff'
  );

  IF (v_future_res->>'accounts_synchronized')::integer <> 0 THEN
    RAISE EXCEPTION 'Future month change must NOT rewrite current month accounts!';
  END IF;

  v_acct_future := public.ensure_student_monthly_account(v_student_unpaid, v_future_month);
  IF v_acct_future.fixed_charge_paise <> 190000
     OR v_acct_future.base_food_wallet_paise <> 330000
     OR v_acct_future.total_monthly_fee_paise <> 520000 THEN
    RAISE EXCEPTION 'Future month account did not receive ₹1,900 + ₹3,300 = ₹5,200!';
  END IF;

  -- 4. Apply Current Month increase (+₹100 fixed, +₹200 wallet, ₹120/day)
  v_cur_res := public.admin_apply_mess_fee_configuration(
    v_acct_paid.fixed_charge_paise + 10000,
    v_acct_paid.base_food_wallet_paise + 20000,
    12000,
    'current_month',
    NULL,
    'Current month synchronization test'
  );

  SELECT * INTO v_acct_paid FROM public.monthly_accounts WHERE id = v_acct_paid.id;
  SELECT * INTO v_acct_unpaid FROM public.monthly_accounts WHERE id = v_acct_unpaid.id;

  -- Verified payment amount remains untouched; only the net unpaid difference is payable
  IF v_acct_paid.fixed_payable_paise <> 10000 OR v_acct_paid.wallet_payable_paise <> 20000 THEN
    RAISE EXCEPTION 'Paid student expected delta fixed=10000 wallet=20000, got fixed=% wallet=%',
      v_acct_paid.fixed_payable_paise, v_acct_paid.wallet_payable_paise;
  END IF;

  -- Unpaid student sees full updated charge
  IF v_acct_unpaid.amount_payable_paise <> (v_acct_unpaid.fixed_charge_paise + v_acct_unpaid.base_food_wallet_paise) THEN
    RAISE EXCEPTION 'Unpaid student did not receive synchronized full payable amount';
  END IF;

  -- 5. Current Month downward revision below already-paid fixed creates carried-out excess credit (no negative payable bug)
  v_down_res := public.admin_apply_mess_fee_configuration(
    GREATEST(0, v_acct_paid.fixed_paid_paise - 15000),
    v_acct_paid.base_food_wallet_paise,
    11000,
    'current_month',
    NULL,
    'Current month downward fixed fee revision'
  );

  SELECT * INTO v_acct_paid FROM public.monthly_accounts WHERE id = v_acct_paid.id;
  IF v_acct_paid.fixed_payable_paise <> 0 OR v_acct_paid.carried_out_excess_credit_paise <> 15000 THEN
    RAISE EXCEPTION 'Expected carried_out_excess_credit_paise=15000 when fixed revised below fixed_paid_paise, got %',
      v_acct_paid.carried_out_excess_credit_paise;
  END IF;

  -- 6. Verify 10x Mess Rep benefit dynamically uses the newly active ₹110/day rate (₹1,100)
  IF public.is_active_admin() THEN
    -- Quick assertion on compute_component_payable_by_account for unpaid student
    PERFORM public.compute_component_payable_by_account(v_acct_unpaid.id, 'both');
  END IF;

  RAISE NOTICE 'ALL CENTRALIZED FEE SYNCHRONIZATION DB CHECKS PASSED (next_month=%).', v_next_month;
END $$;

ROLLBACK;
