-- ============================================================================
-- Student-Run Mess Committee, BASEU — Migration 0016 Security Verification
-- Safe transactional test suite (BEGIN ... ROLLBACK).
-- Run in Supabase SQL Editor AFTER applying migration 202612200016.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_student UUID := gen_random_uuid();
  v_open_user UUID := gen_random_uuid();
  v_initial_domain TEXT;
  v_meta JSONB;
  v_acct public.monthly_accounts;
  v_pay_id UUID;
  v_updated_prof public.profiles;
  v_listing_id UUID;
  v_listing_2 UUID;
  v_hold JSONB;
  v_hold_pay public.addon_payments;
  v_cancel_res JSONB;
  v_overlap_cnt INTEGER;
  v_red_batch JSONB;
  v_red_id UUID;
BEGIN
  SELECT COALESCE(NULLIF(trim(approved_email_domains[1]), ''), 'example.org')
  INTO v_initial_domain
  FROM public.portal_settings
  WHERE id = 1;
  v_initial_domain := COALESCE(v_initial_domain, 'example.org');

  INSERT INTO auth.users (id, email)
  VALUES
    (v_admin, 'sec.admin@test.edu'),
    (v_student, 'sec.student@' || v_initial_domain);

  INSERT INTO public.profiles (id, full_name, student_roll_no, university_email, role, account_status)
  VALUES
    (v_admin, 'Security Admin', 'ADMIN-SEC-01', 'sec.admin@test.edu', 'admin', 'active'),
    (v_student, 'Security Student', '24SEC001', 'sec.student@' || v_initial_domain, 'student', 'active');

  -- 1. When approved_email_domains = '{}', arbitrary valid emails must be permitted
  UPDATE public.portal_settings SET approved_email_domains = '{}'::TEXT[] WHERE id = 1;
  INSERT INTO auth.users (id, email) VALUES (v_open_user, 'open.domain@example.org');
  INSERT INTO public.profiles (id, full_name, student_roll_no, university_email, role, account_status)
  VALUES (v_open_user, 'Open Domain Student', '24OPEN01', 'open.domain@example.org', 'student', 'pending');

  -- 2. Safe public metadata RPC exposes only allowed fields and never private settings
  PERFORM set_config('request.jwt.claim.role', 'anon', true);
  v_meta := public.get_public_login_metadata();
  IF v_meta ? 'official_upi_id' OR v_meta ? 'whatsapp_excluded_student_ids' OR NOT (v_meta ? 'approved_email_domains') THEN
    RAISE EXCEPTION 'CHECK 2 FAILED: get_public_login_metadata exposed private keys or missed domains!';
  END IF;

  -- 3. Monthly payment amount mismatch must fail cleanly
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_acct := public.ensure_student_monthly_account(
    v_student,
    date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date
  );

  INSERT INTO public.payments (
    student_id, monthly_account_id, payment_component,
    fixed_component_paise, wallet_component_paise, amount_paise,
    payment_method, gateway_provider, gateway_order_id, payment_status
  )
  VALUES (
    v_student, v_acct.id, 'fixed_only',
    v_acct.fixed_charge_paise, 0, v_acct.fixed_charge_paise,
    'razorpay_online', 'razorpay', 'order_sec_mismatch', 'initiated'
  )
  RETURNING id INTO v_pay_id;

  BEGIN
    PERFORM public.finalize_verified_gateway_payment(
      'order_sec_mismatch',
      'pay_sec_1',
      NULL,
      '{"amount": 100, "currency": "INR"}'::jsonb
    );
    RAISE EXCEPTION 'CHECK 3 FAILED: mismatched payment amount was accepted!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%amount mismatch%' THEN
      RAISE;
    END IF;
  END;

  -- Valid amount succeeds and second retry is idempotent
  PERFORM public.finalize_verified_gateway_payment(
    'order_sec_mismatch',
    'pay_sec_1',
    NULL,
    jsonb_build_object('amount', v_acct.fixed_charge_paise, 'currency', 'INR')
  );
  PERFORM public.finalize_verified_gateway_payment(
    'order_sec_mismatch',
    'pay_sec_1',
    NULL,
    jsonb_build_object('amount', v_acct.fixed_charge_paise, 'currency', 'INR')
  );

  -- 4. Single-use public_cancel_token_hash cleared on hold release
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  INSERT INTO public.addon_listings (
    dish_name, dietary_category, meal_category, serving_date,
    price_paise, total_stock, booking_opens_at, booking_closes_at,
    collection_starts_at, collection_ends_at, status, created_by
  )
  VALUES (
    'Sec Test Dish', 'veg', 'lunch', (now() AT TIME ZONE 'Asia/Kolkata')::date,
    5000, 10, now() - INTERVAL '1 hour', now() + INTERVAL '2 hours',
    now() + INTERVAL '2 hours', now() + INTERVAL '4 hours', 'published', v_admin
  )
  RETURNING id INTO v_listing_id;

  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_hold := public.addon_create_checkout_hold(
    NULL, 'razorpay', 'order_pub_cancel_1', 'standard', NULL, NULL,
    jsonb_build_array(jsonb_build_object('listing_id', v_listing_id, 'quantity', 1)),
    'external', 'public_page', 'Public Guest', NULL, 'external_guest', NULL,
    'hash_abc_123'
  );

  SELECT * INTO v_hold_pay FROM public.addon_payments WHERE gateway_order_id = 'order_pub_cancel_1';
  IF v_hold_pay.public_cancel_token_hash <> 'hash_abc_123' THEN
    RAISE EXCEPTION 'CHECK 4 FAILED: public_cancel_token_hash was not stored';
  END IF;

  PERFORM public.addon_release_hold_for_payment('order_pub_cancel_1', 'Cancelled by test');
  SELECT * INTO v_hold_pay FROM public.addon_payments WHERE gateway_order_id = 'order_pub_cancel_1';
  IF v_hold_pay.public_cancel_token_hash IS NOT NULL THEN
    RAISE EXCEPTION 'CHECK 4 FAILED: public_cancel_token_hash not cleared on release';
  END IF;

  -- 5. admin_update_student_profile enforces admin check and audits updates
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_student::text, true);
  BEGIN
    PERFORM public.admin_update_student_profile(v_student, 'Hacker', '24SEC001');
    RAISE EXCEPTION 'CHECK 5 FAILED: non-admin updated profile via admin RPC';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Unauthorized%' THEN
      RAISE;
    END IF;
  END;

  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_updated_prof := public.admin_update_student_profile(v_student, 'Verified Student Name', '24SEC001', 'M.Sc. Economics', '1st Year');
  IF v_updated_prof.full_name <> 'Verified Student Name' THEN
    RAISE EXCEPTION 'CHECK 5 FAILED: admin profile correction did not persist';
  END IF;

  -- 6. Regression: addon_admin_cancel_listing multi-item/hold release + idempotency
  INSERT INTO public.addon_listings (
    dish_name, dietary_category, meal_category, serving_date,
    price_paise, total_stock, booking_opens_at, booking_closes_at,
    collection_starts_at, collection_ends_at, status, created_by
  )
  VALUES (
    'Regress Cancel Dish', 'veg', 'dinner', (now() AT TIME ZONE 'Asia/Kolkata')::date,
    6000, 10, now() - INTERVAL '1 hour', now() + INTERVAL '2 hours',
    now() + INTERVAL '2 hours', now() + INTERVAL '4 hours', 'published', v_admin
  )
  RETURNING id INTO v_listing_2;

  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM public.addon_create_checkout_hold(
    v_student, 'razorpay', 'order_regress_cancel_2', 'standard', NULL, NULL,
    jsonb_build_array(jsonb_build_object('listing_id', v_listing_2, 'quantity', 2))
  );

  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_cancel_res := public.addon_admin_cancel_listing(v_listing_2, 'Kitchen outage', 'automatic_refund', NULL);
  IF COALESCE((v_cancel_res->>'affected_reservations')::integer, 0) <> 1 THEN
    RAISE EXCEPTION 'CHECK 6 FAILED: expected 1 affected reservation on cancel, got %', v_cancel_res;
  END IF;
  IF EXISTS (SELECT 1 FROM public.addon_listings WHERE id = v_listing_2 AND held_qty <> 0) THEN
    RAISE EXCEPTION 'CHECK 6 FAILED: held_qty was not released to 0 on listing cancel';
  END IF;
  v_cancel_res := public.addon_admin_cancel_listing(v_listing_2, 'Duplicate call', 'automatic_refund', NULL);
  IF COALESCE((v_cancel_res->>'already_cancelled')::boolean, false) <> TRUE THEN
    RAISE EXCEPTION 'CHECK 6 FAILED: duplicate cancel did not return already_cancelled=true';
  END IF;

  -- 7. Regression: Dynamic mess fee scheduling across year-end & month-end boundaries (0 overlap, 0 gap)
  PERFORM public.admin_schedule_mess_fee_change(180000, 320000, 11000, DATE '2027-01-01', 'Year-end 2027 tariff');
  PERFORM public.admin_schedule_mess_fee_change(190000, 330000, 12000, DATE '2027-03-01', 'Month-end post-Feb tariff');

  IF (public.resolve_fee_configuration_for_month(DATE '2026-12-31')).total_monthly_fee_paise <> 470000 THEN
    RAISE EXCEPTION 'CHECK 7 FAILED: year-end Dec 2026 rate altered unexpectedly';
  END IF;
  IF (public.resolve_fee_configuration_for_month(DATE '2027-01-01')).total_monthly_fee_paise <> 500000
     OR (public.resolve_fee_configuration_for_month(DATE '2027-02-28')).total_monthly_fee_paise <> 500000 THEN
    RAISE EXCEPTION 'CHECK 7 FAILED: Jan/month-end Feb 2027 resolution gap/mismatch';
  END IF;
  IF (public.resolve_fee_configuration_for_month(DATE '2027-03-01')).total_monthly_fee_paise <> 520000 THEN
    RAISE EXCEPTION 'CHECK 7 FAILED: Mar 2027 resolution mismatch';
  END IF;

  SELECT COUNT(*) INTO v_overlap_cnt
  FROM public.mess_fee_configurations a
  JOIN public.mess_fee_configurations b ON a.id < b.id
  WHERE a.is_active_version = TRUE AND b.is_active_version = TRUE
    AND daterange(a.effective_from, COALESCE(a.effective_to, DATE '9999-12-31'), '[]')
     && daterange(b.effective_from, COALESCE(b.effective_to, DATE '9999-12-31'), '[]');
  IF v_overlap_cnt <> 0 THEN
    RAISE EXCEPTION 'CHECK 7 FAILED: found % overlapping active fee configurations', v_overlap_cnt;
  END IF;

  -- Current-month update must update active current month without violating portal_settings constraints
  PERFORM public.admin_apply_mess_fee_configuration(175000, 305000, 10500, 'current_month', NULL, 'Mid-term check');
  IF (public.resolve_fee_configuration_for_month(date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date)).total_monthly_fee_paise <> 480000 THEN
    RAISE EXCEPTION 'CHECK 7 FAILED: current_month configuration not resolved cleanly';
  END IF;

  -- 8. Regression: review_reduction_request unambiguous overload + duplicate-credit prevention
  PERFORM set_config('request.jwt.claim.sub', v_student::text, true);
  v_red_batch := public.submit_date_range_reduction_request(
    (now() AT TIME ZONE 'Asia/Kolkata')::date + 2,
    (now() AT TIME ZONE 'Asia/Kolkata')::date + 2,
    'Regression check',
    COALESCE((SELECT active_rules_version FROM public.portal_settings WHERE id = 1), '2026.1'),
    TRUE
  );
  v_red_id := (v_red_batch->'dates'->0->>'id')::uuid;

  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM public.review_reduction_request(v_red_id, 'approved', NULL);
  BEGIN
    PERFORM public.review_reduction_request(v_red_id, 'approved', NULL);
    RAISE EXCEPTION 'CHECK 8 FAILED: duplicate review_reduction_request succeeded!';
  EXCEPTION WHEN SQLSTATE '23505' THEN
    NULL;
  END;

  RAISE NOTICE 'ALL PHASE 1 SECURITY HARDENING CHECKS PASSED.';
END $$;

ROLLBACK;
