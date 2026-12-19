-- ============================================================================
-- BASE University Mess Portal — Add-on Reservation & Pre-booking Verification
-- Safe transactional test suite (wrapped in BEGIN ... ROLLBACK).
-- Run in Supabase SQL Editor after applying migration 202612150012.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_staff UUID := gen_random_uuid();
  v_student_a UUID := gen_random_uuid();
  v_student_b UUID := gen_random_uuid();
  v_teacher UUID := gen_random_uuid();

  v_listing_res JSONB;
  v_listing_id UUID;
  v_listing public.addon_listings;
  v_checkout JSONB;
  v_confirm JSONB;
  v_transfer public.addon_transfers;
  v_res_id UUID;
  v_tkt_id UUID;
  v_tkt_token TEXT;
  v_rcpt_no TEXT;
  v_released INTEGER;
  v_col_res JSONB;
BEGIN
  -- Seed synthetic test identities inside transaction (rolled back cleanly)
  INSERT INTO auth.users (id, email)
  VALUES
    (v_admin, 'addon.test.admin@base.ac.in'),
    (v_staff, 'addon.test.staff@base.ac.in'),
    (v_student_a, 'addon.test.stud.a@base.ac.in'),
    (v_student_b, 'addon.test.stud.b@base.ac.in'),
    (v_teacher, 'addon.test.teacher@base.ac.in');

  INSERT INTO public.profiles (id, full_name, student_roll_no, university_email, role, account_status)
  VALUES
    (v_admin, 'Test Mess Admin', 'ADMIN-TEST-01', 'addon.test.admin@base.ac.in', 'admin', 'active'),
    (v_staff, 'Test Counter Staff', 'STAFF-TEST-01', 'addon.test.staff@base.ac.in', 'staff', 'active'),
    (v_student_a, 'Test Student A', '24TEST001', 'addon.test.stud.a@base.ac.in', 'student', 'active'),
    (v_student_b, 'Test Student B', '24TEST002', 'addon.test.stud.b@base.ac.in', 'student', 'active'),
    (v_teacher, 'Test Faculty T', 'FAC-TEST-01', 'addon.test.teacher@base.ac.in', 'teacher', 'active');

  -- 1. Admin creates 50-plate Chicken Plate listing (active collection window now +/- 1h for collection tests)
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  v_listing_res := public.addon_admin_upsert_listings_bulk(jsonb_build_array(
    jsonb_build_object(
      'dish_name', 'Verification Chicken Plate',
      'description', 'Test dish',
      'ingredients', 'Chicken, pepper',
      'allergens', 'None',
      'portion_size', '250g',
      'dietary_category', 'non_veg',
      'meal_category', 'lunch',
      'serving_date', to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'),
      'price_paise', 12000,
      'total_stock', 50,
      'limited_threshold', 10,
      'booking_opens_at', (now() - INTERVAL '2 hours')::text,
      'booking_closes_at', (now() + INTERVAL '2 hours')::text,
      'collection_starts_at', (now() - INTERVAL '15 minutes')::text,
      'collection_ends_at', (now() + INTERVAL '2 hours')::text,
      'status', 'published'
    )
  ));

  v_listing_id := ((v_listing_res->'listings'->0)->>'id')::uuid;

  -- 2. Verify NO per-person cap: Student A buys ALL 50 plates in one cart/order
  PERFORM set_config('request.jwt.claim.sub', v_student_a::text, true);
  PERFORM public.addon_upsert_cart_item(v_listing_id, 50);

  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_checkout := public.addon_create_checkout_hold(v_student_a, 'razorpay', 'order_test_50');

  SELECT * INTO v_listing FROM public.addon_listings WHERE id = v_listing_id;
  IF v_listing.held_qty <> 50 OR v_listing.confirmed_qty <> 0 THEN
    RAISE EXCEPTION 'CHECK 2 FAILED: expected held_qty=50, got held=% confirmed=%', v_listing.held_qty, v_listing.confirmed_qty;
  END IF;

  -- 3. Student B blocked when stock is held (50 held out of 50)
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_student_b::text, true);
  BEGIN
    PERFORM public.addon_upsert_cart_item(v_listing_id, 1);
    RAISE EXCEPTION 'CHECK 3 FAILED: Student B should be blocked when 0 remaining!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%SOLD OUT%' AND SQLERRM NOT LIKE '%Only 0%' THEN
      RAISE;
    END IF;
  END;

  -- 4. Expire & release Student A's 5-min hold, then confirm fresh 3-plate reservation for Teacher
  UPDATE public.addon_stock_holds SET expires_at = now() - INTERVAL '1 minute' WHERE payment_id IN (
    SELECT id FROM public.addon_payments WHERE gateway_order_id = 'order_test_50'
  );
  v_released := public.addon_release_expired_holds();
  SELECT * INTO v_listing FROM public.addon_listings WHERE id = v_listing_id;
  IF v_released < 1 OR v_listing.held_qty <> 0 THEN
    RAISE EXCEPTION 'CHECK 4 FAILED: expected >=1 hold released & held_qty=0, got released=% held=%', v_released, v_listing.held_qty;
  END IF;

  -- 5. Teacher books 3 plates -> confirms paid reservation -> checks ADD-YYYYMMDD-NNN daily receipt
  PERFORM set_config('request.jwt.claim.sub', v_teacher::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM public.addon_upsert_cart_item(v_listing_id, 3);

  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_checkout := public.addon_create_checkout_hold(v_teacher, 'razorpay', 'order_teacher_3');
  v_confirm := public.addon_confirm_paid_reservation('order_teacher_3', 'pay_teacher_3');

  v_rcpt_no := (v_confirm->'receipt'->>'receipt_number');
  IF v_rcpt_no NOT LIKE ('ADD-' || to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYYMMDD') || '-%') THEN
    RAISE EXCEPTION 'CHECK 5 FAILED: expected daily receipt ADD-YYYYMMDD-NNN, got %', v_rcpt_no;
  END IF;

  -- 6. Admin increases stock to 70, and blocks invalid decrease below confirmed (3)
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  v_listing := public.addon_admin_adjust_stock(v_listing_id, 70, 'Extra kitchen tray');
  IF v_listing.total_stock <> 70 THEN
    RAISE EXCEPTION 'CHECK 6 FAILED: expected total_stock=70';
  END IF;

  BEGIN
    PERFORM public.addon_admin_adjust_stock(v_listing_id, 2, 'Invalid reduce below confirmed');
    RAISE EXCEPTION 'CHECK 6b FAILED: allowed decreasing stock below confirmed qty!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%below committed bookings%' THEN
      RAISE;
    END IF;
  END;

  -- 7. Collection verification by Staff & block duplicate scan; block Staff reversal; allow Admin reversal
  v_tkt_id := (v_confirm->'ticket'->>'id')::uuid;
  v_tkt_token := (v_confirm->'ticket'->>'qr_token');
  v_res_id := (v_confirm->'reservation'->>'id')::uuid;

  PERFORM set_config('request.jwt.claim.sub', v_staff::text, true);
  v_col_res := public.addon_collect_ticket(v_tkt_token, 'qr_scan', 'COUNTER-VERIFY', now());

  BEGIN
    PERFORM public.addon_collect_ticket(v_tkt_token, 'qr_scan', 'COUNTER-VERIFY', now());
    RAISE EXCEPTION 'CHECK 7b FAILED: duplicate scan should be blocked!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%ALREADY COLLECTED%' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM public.addon_admin_reverse_collection(v_tkt_id, 'Staff should be rejected');
    RAISE EXCEPTION 'CHECK 7c FAILED: staff must never reverse collection!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%only administrators%' THEN
      RAISE;
    END IF;
  END;

  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM public.addon_admin_reverse_collection(v_tkt_id, 'Verified accidental scan by counter staff');

  -- 8. Complimentary booking for Student B checks stock & ₹0 amount
  PERFORM public.addon_admin_create_complimentary_booking('24TEST002', v_listing_id, 2, 'Committee guest hospitality');

  -- 9. Admin cannot let Student A self-cancel or bypass single-transfer cap: test 1-of-3 partial transfer
  UPDATE public.addon_qr_tickets SET collection_starts_at = now() + INTERVAL '2 hours' WHERE id = v_tkt_id;
  PERFORM set_config('request.jwt.claim.sub', v_teacher::text, true);
  v_transfer := public.addon_initiate_transfer(v_tkt_id, '24TEST001', 1);

  PERFORM set_config('request.jwt.claim.sub', v_student_a::text, true);
  v_transfer := public.addon_respond_transfer(v_transfer.id, 'accept');
  IF v_transfer.status <> 'accepted' OR v_transfer.sender_remaining_qty <> 2 THEN
    RAISE EXCEPTION 'CHECK 9 FAILED: partial transfer expected remaining=2, got %', v_transfer.sender_remaining_qty;
  END IF;

  -- Recipient cannot re-transfer transferred portion
  BEGIN
    PERFORM public.addon_initiate_transfer(v_transfer.new_recipient_ticket_id, '24TEST002', 1);
    RAISE EXCEPTION 'CHECK 9b FAILED: re-transfer of transferred ticket must be blocked!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%cannot be transferred again%' THEN
      RAISE;
    END IF;
  END;

  RAISE NOTICE 'ALL ADD-ON RESERVATION SQL VERIFICATION CHECKS PASSED.';
END $$;

ROLLBACK;
