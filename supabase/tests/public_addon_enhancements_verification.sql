-- ============================================================================
-- BASE University Mess Portal — Public Ordering & Identity Sync Verification
-- Safe transactional test suite (wrapped in BEGIN ... ROLLBACK).
-- Run in Supabase SQL Editor AFTER applying migration 202612150013.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_staff UUID := gen_random_uuid();
  v_student UUID := gen_random_uuid();
  v_listing_day1 UUID;
  v_listing_day2 UUID;
  v_pub_payload JSONB;
  v_res_ext JSONB;
  v_confirm_ext JSONB;
  v_ext_tkt_token TEXT;
  v_flagged_checkout JSONB;
  v_flagged_confirm JSONB;
  v_flagged_res public.addon_reservations;
  v_col JSONB;
  v_assoc public.addon_reservations;
BEGIN
  INSERT INTO auth.users (id, email)
  VALUES
    (v_admin, 'pub.test.admin@base.ac.in'),
    (v_staff, 'pub.test.staff@base.ac.in'),
    (v_student, 'pub.test.stud@base.ac.in');

  INSERT INTO public.profiles (id, full_name, student_roll_no, university_email, role, account_status)
  VALUES
    (v_admin, 'Pub Test Admin', 'ADMIN-PUB-01', 'pub.test.admin@base.ac.in', 'admin', 'active'),
    (v_staff, 'Pub Test Staff', 'STAFF-PUB-01', 'pub.test.staff@base.ac.in', 'staff', 'active'),
    (v_student, 'Pub Test Student', '24PUB001', 'pub.test.stud@base.ac.in', 'student', 'active');

  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  SELECT ((public.addon_admin_upsert_listings_bulk(jsonb_build_array(
    jsonb_build_object(
      'dish_name', 'Day 1 Veg Paneer',
      'dietary_category', 'veg',
      'meal_category', 'lunch',
      'serving_date', to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD'),
      'price_paise', 10000,
      'total_stock', 20,
      'booking_opens_at', (now() - INTERVAL '1 hour')::text,
      'booking_closes_at', (now() + INTERVAL '2 hours')::text,
      'collection_starts_at', (now() - INTERVAL '10 minutes')::text,
      'collection_ends_at', (now() + INTERVAL '2 hours')::text,
      'status', 'published'
    ),
    jsonb_build_object(
      'dish_name', 'Day 2 Special Egg',
      'dietary_category', 'egg',
      'meal_category', 'dinner',
      'serving_date', to_char(((now() AT TIME ZONE 'Asia/Kolkata')::date + 1), 'YYYY-MM-DD'),
      'price_paise', 6000,
      'total_stock', 20,
      'booking_opens_at', (now() - INTERVAL '1 hour')::text,
      'booking_closes_at', (now() + INTERVAL '24 hours')::text,
      'collection_starts_at', (now() + INTERVAL '25 hours')::text,
      'collection_ends_at', (now() + INTERVAL '27 hours')::text,
      'status', 'published'
    )
  )))->'listings') INTO v_pub_payload;

  v_listing_day1 := (v_pub_payload->0->>'id')::uuid;
  v_listing_day2 := (v_pub_payload->1->>'id')::uuid;

  -- 1. Verify permanent public_list_published_addons returns both upcoming dates cleanly
  PERFORM set_config('request.jwt.claim.role', 'anon', true);
  v_pub_payload := public.public_list_published_addons();
  IF COALESCE((v_pub_payload->>'public_ordering_enabled')::boolean, false) <> TRUE
     OR jsonb_array_length(v_pub_payload->'listings') < 2 THEN
    RAISE EXCEPTION 'CHECK 1 FAILED: public catalog missing published dishes';
  END IF;

  -- 2. Enforce strict date-wise cart separation on portal cart
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_student::text, true);
  PERFORM public.addon_upsert_cart_item(v_listing_day1, 1);

  BEGIN
    PERFORM public.addon_upsert_cart_item(v_listing_day2, 1);
    RAISE EXCEPTION 'CHECK 2 FAILED: should block mixing different serving dates in one cart!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Separate serving dates require separate checkouts%' THEN
      RAISE;
    END IF;
  END;

  -- 3. External Customer checkout without profile -> unpredictable ORD- code & collection ticket
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_res_ext := public.addon_create_checkout_hold(
    NULL,
    'razorpay',
    'order_ext_pub_1',
    'standard',
    NULL,
    NULL,
    jsonb_build_array(jsonb_build_object('listing_id', v_listing_day1, 'quantity', 2)),
    'external',
    'public_page',
    'External Visitor',
    NULL,
    'external_guest',
    NULL
  );

  IF (v_res_ext->>'reservation_code') NOT LIKE 'ORD-%' THEN
    RAISE EXCEPTION 'CHECK 3 FAILED: expected unpredictable ORD- code, got %', v_res_ext->>'reservation_code';
  END IF;

  v_confirm_ext := public.addon_confirm_paid_reservation('order_ext_pub_1', 'pay_ext_pub_1');
  v_ext_tkt_token := v_confirm_ext->'ticket'->>'qr_token';

  -- 4. Permanent Reception QR must ALWAYS be rejected at collection counter
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_staff::text, true);
  BEGIN
    PERFORM public.addon_collect_ticket('https://mess.base.ac.in/addons', 'qr_scan', 'COUNTER-1', now());
    RAISE EXCEPTION 'CHECK 4 FAILED: reception ordering QR must never work as collection ticket!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Reception Ordering QR scanned%' THEN
      RAISE;
    END IF;
  END;

  -- 5. Valid External Order QR succeeds at counter
  v_col := public.addon_collect_ticket(v_ext_tkt_token, 'qr_scan', 'COUNTER-1', now());
  IF (v_col->'holder'->>'full_name') <> 'External Visitor' THEN
    RAISE EXCEPTION 'CHECK 5 FAILED: external customer holder name mismatch';
  END IF;

  -- 6. Uncertain/flagged public student order retained safely, then linked by Admin
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_flagged_checkout := public.addon_create_checkout_hold(
    NULL,
    'razorpay',
    'order_flag_pub_1',
    'standard',
    NULL,
    NULL,
    jsonb_build_array(jsonb_build_object('listing_id', v_listing_day1, 'quantity', 1)),
    'baseu_student',
    'public_page',
    'Pub Test Typo',
    '24PUB999',
    'flagged_review',
    'Submitted registration number did not match an active student account.'
  );
  v_flagged_confirm := public.addon_confirm_paid_reservation('order_flag_pub_1', 'pay_flag_pub_1');

  SELECT * INTO v_flagged_res FROM public.addon_reservations WHERE id = (v_flagged_confirm->'reservation'->>'id')::uuid;
  IF v_flagged_res.user_id IS NOT NULL OR v_flagged_res.identity_match_status <> 'flagged_review' THEN
    RAISE EXCEPTION 'CHECK 6 FAILED: uncertain match must stay flagged without attaching wrong user';
  END IF;

  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_assoc := public.addon_admin_associate_public_order(v_flagged_res.id, v_student, 'Verified ID card at mess office');
  IF v_assoc.user_id <> v_student OR v_assoc.identity_match_status <> 'verified_account' THEN
    RAISE EXCEPTION 'CHECK 6b FAILED: admin association did not link reservation to student account';
  END IF;

  RAISE NOTICE 'ALL PUBLIC ADD-ON ENHANCEMENTS SQL VERIFICATION CHECKS PASSED.';
END $$;

ROLLBACK;
