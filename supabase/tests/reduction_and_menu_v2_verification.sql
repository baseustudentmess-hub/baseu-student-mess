-- ============================================================================
-- Verification Script: Date-Range Mess Reductions & Official 4-Week Menu v2
-- ============================================================================
BEGIN;

DO $$
DECLARE
  v_admin_id UUID;
  v_student_a UUID;
  v_batch_res JSONB;
  v_batch_id UUID;
  v_tomorrow DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date + 1;
  v_range_start DATE := (date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date) + INTERVAL '1 month + 9 days')::date;
  v_menu public.mess_menus;
  v_entry public.mess_menu_entries;
  v_cnt INTEGER;
  v_credit_tx_cnt INTEGER;
  v_credit_sum INTEGER;
  v_prov_cnt INTEGER;
BEGIN
  SELECT id INTO v_admin_id
  FROM public.profiles
  WHERE role = 'admin' AND account_status = 'active'
  LIMIT 1;

  SELECT id INTO v_student_a
  FROM public.profiles
  WHERE role = 'student' AND account_status = 'active'
  LIMIT 1;

  IF v_admin_id IS NULL OR v_student_a IS NULL THEN
    RAISE NOTICE 'Skipping live DB checks: seed active admin + student first.';
    RETURN;
  END IF;

  -- 1. Student advances date-range submission tests
  PERFORM set_config('request.jwt.claim.sub', v_student_a::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;

  -- Must reject same-day / past date
  BEGIN
    PERFORM public.submit_date_range_reduction_request(
      (now() AT TIME ZONE 'Asia/Kolkata')::date,
      v_tomorrow + 2,
      'Invalid same day start',
      '2026.1',
      TRUE
    );
    RAISE EXCEPTION 'SECURITY FAILURE: Allowed same-day reduction date!';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  -- Valid 3-day range cleanly inside next calendar month
  SELECT public.submit_date_range_reduction_request(
    v_range_start,
    v_range_start + 2,
    'Academic field study',
    '2026.1',
    TRUE
  ) INTO v_batch_res;

  v_batch_id := (v_batch_res->'batch'->>'id')::uuid;

  -- Duplicate overlap must fail cleanly
  BEGIN
    PERFORM public.submit_date_range_reduction_request(
      v_range_start + 1,
      v_range_start + 3,
      'Overlapping dates',
      '2026.1',
      TRUE
    );
    RAISE EXCEPTION 'INTEGRITY FAILURE: Allowed duplicate overlapping date range!';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;

  -- Student must NOT self-approve
  BEGIN
    PERFORM public.admin_review_reduction_batch(v_batch_id, 'approved', NULL, NULL);
    RAISE EXCEPTION 'SECURITY FAILURE: Student approved own batch!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  -- 2. Admin approves complete batch -> provisional during absence month, settled into ₹300 wallet_transaction at month-end, cannot double-approve
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM public.admin_review_reduction_batch(v_batch_id, 'approved', NULL, 'Verified travel letter');

  SELECT COUNT(*) INTO v_prov_cnt
  FROM public.reduction_requests rr
  WHERE rr.batch_id = v_batch_id
    AND rr.status = 'approved'
    AND rr.settlement_status = 'provisional';

  IF v_prov_cnt <> 3 THEN
    RAISE EXCEPTION 'PROVISIONAL FAILURE: Expected 3 provisional approved dates, got %', v_prov_cnt;
  END IF;

  PERFORM public.admin_settle_month_reductions(date_trunc('month', v_range_start)::date, 'admin_manual', FALSE);

  SELECT COUNT(*), COALESCE(SUM(wt.amount_paise), 0)
  INTO v_credit_tx_cnt, v_credit_sum
  FROM public.wallet_transactions wt
  WHERE wt.student_id = v_student_a
    AND wt.transaction_type = 'reduction_credit'
    AND wt.amount_paise >= 30000;

  IF v_credit_tx_cnt < 1 OR v_credit_sum < 30000 THEN
    RAISE EXCEPTION 'FINANCIAL FAILURE: Expected settled reduction credit >= ₹300, got count=% sum=%', v_credit_tx_cnt, v_credit_sum;
  END IF;

  BEGIN
    PERFORM public.admin_review_reduction_batch(v_batch_id, 'approved', NULL, NULL);
    RAISE EXCEPTION 'IDEMPOTENCY FAILURE: Repeated batch approval succeeded!';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;

  -- 3. Menu draft invisibility + published meal edit tracking
  SELECT * INTO v_menu
  FROM public.admin_create_mess_menu('BASEU Test Menu', DATE '2026-12-07', 'Note', NULL);

  PERFORM set_config('request.jwt.claim.sub', v_student_a::text, true);
  SELECT COUNT(*) INTO v_cnt FROM public.mess_menus WHERE id = v_menu.id;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'RLS FAILURE: Student read draft mess_menus row!';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  SELECT * INTO v_entry
  FROM public.mess_menu_entries
  WHERE menu_id = v_menu.id AND day_of_week = 1 AND meal_category = 'breakfast' AND schedule_variant = 'week_1_3'
  LIMIT 1;

  PERFORM public.admin_update_mess_menu_entry(v_entry.id, ARRAY['Idli', 'Vada'], NULL, NULL);
  PERFORM public.admin_set_mess_menu_status(v_menu.id, 'published', NULL);
  PERFORM public.admin_update_mess_menu_entry(v_entry.id, ARRAY['Idli', 'Medu Vada'], NULL, 'Changed due to availability');

  SELECT * INTO v_entry FROM public.mess_menu_entries WHERE id = v_entry.id;
  IF NOT v_entry.is_changed_after_publish THEN
    RAISE EXCEPTION 'AUDIT FAILURE: Published meal change was not flagged!';
  END IF;

  RAISE NOTICE 'ALL PART A & PART B SECURITY AND FINANCIAL CHECKS PASSED.';
END $$;

ROLLBACK;
