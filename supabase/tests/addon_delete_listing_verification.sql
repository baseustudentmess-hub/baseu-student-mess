-- ============================================================================
-- BASE University Mess Portal — Safe Add-on Listing Deletion Verification
-- Run inside Supabase SQL Editor AFTER applying 202612190014_addon_delete_listing.sql.
-- Wrapped in BEGIN ... ROLLBACK so zero test records persist.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_student UUID := gen_random_uuid();
  v_listing_empty UUID;
  v_listing_paid UUID;
  v_checkout JSONB;
  v_del_result JSONB;
  v_audit_cnt INTEGER;
  v_res_cnt INTEGER;
  v_pay_cnt INTEGER;
  v_tkt_cnt INTEGER;
  v_rcpt_cnt INTEGER;
BEGIN
  INSERT INTO auth.users (id, email)
  VALUES
    (v_admin, 'del.test.admin@base.ac.in'),
    (v_student, 'del.test.stud@base.ac.in');

  INSERT INTO public.profiles (id, full_name, student_roll_no, university_email, role, account_status)
  VALUES
    (v_admin, 'Delete Test Admin', 'ADMIN-DEL-01', 'del.test.admin@base.ac.in', 'admin', 'active'),
    (v_student, 'Delete Test Student', '24DEL001', 'del.test.stud@base.ac.in', 'student', 'active');

  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  -- Create two listings: one unused, one with a paid order
  SELECT ((public.addon_admin_upsert_listings_bulk(jsonb_build_array(
    jsonb_build_object(
      'dish_name', 'Delete Unused Dish',
      'dietary_category', 'veg',
      'meal_category', 'snacks',
      'serving_date', to_char(((now() AT TIME ZONE 'Asia/Kolkata')::date + 2), 'YYYY-MM-DD'),
      'price_paise', 5000,
      'total_stock', 20,
      'booking_opens_at', (now() - INTERVAL '1 hour')::text,
      'booking_closes_at', (now() + INTERVAL '24 hours')::text,
      'collection_starts_at', (now() + INTERVAL '25 hours')::text,
      'collection_ends_at', (now() + INTERVAL '27 hours')::text,
      'status', 'published'
    ),
    jsonb_build_object(
      'dish_name', 'Delete Paid Order Dish',
      'dietary_category', 'non_veg',
      'meal_category', 'dinner',
      'serving_date', to_char(((now() AT TIME ZONE 'Asia/Kolkata')::date + 2), 'YYYY-MM-DD'),
      'price_paise', 12000,
      'total_stock', 20,
      'booking_opens_at', (now() - INTERVAL '1 hour')::text,
      'booking_closes_at', (now() + INTERVAL '24 hours')::text,
      'collection_starts_at', (now() + INTERVAL '25 hours')::text,
      'collection_ends_at', (now() + INTERVAL '27 hours')::text,
      'status', 'published'
    )
  )))->'listings'->0->>'id')::uuid INTO v_listing_empty;

  SELECT id INTO v_listing_paid
  FROM public.addon_listings
  WHERE dish_name = 'Delete Paid Order Dish'
  ORDER BY created_at DESC LIMIT 1;

  -- 1. Non-admin student CANNOT delete any listing
  PERFORM set_config('request.jwt.claim.sub', v_student::text, true);
  BEGIN
    PERFORM public.addon_admin_delete_listing(v_listing_empty);
    RAISE EXCEPTION 'CHECK 1 FAILED: student was allowed to delete listing!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Unauthorized%' THEN
      RAISE;
    END IF;
  END;

  -- 2. Admin CAN permanently delete listing with NO orders
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_del_result := public.addon_admin_delete_listing(v_listing_empty);
  IF COALESCE((v_del_result->>'deleted')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'CHECK 2 FAILED: expected unused listing deletion to succeed';
  END IF;

  IF EXISTS (SELECT 1 FROM public.addon_listings WHERE id = v_listing_empty) THEN
    RAISE EXCEPTION 'CHECK 2 FAILED: deleted listing still exists in addon_listings';
  END IF;

  SELECT COUNT(*) INTO v_audit_cnt
  FROM public.addon_audit_logs
  WHERE action = 'delete_addon_listing' AND related_id = v_listing_empty;
  IF v_audit_cnt <> 1 THEN
    RAISE EXCEPTION 'CHECK 2 FAILED: missing delete_addon_listing audit log';
  END IF;

  -- 3. Create a paid reservation on v_listing_paid -> deletion MUST BE BLOCKED
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_checkout := public.addon_create_checkout_hold(
    v_student,
    'razorpay',
    'order_del_test_paid',
    'standard',
    NULL,
    NULL,
    jsonb_build_array(jsonb_build_object('listing_id', v_listing_paid, 'quantity', 2))
  );
  PERFORM public.addon_confirm_paid_reservation('order_del_test_paid', 'pay_del_test_paid');

  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  BEGIN
    PERFORM public.addon_admin_delete_listing(v_listing_paid);
    RAISE EXCEPTION 'CHECK 3 FAILED: deletion succeeded despite active paid order!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Cancel and resolve existing orders%' THEN
      RAISE;
    END IF;
  END;

  -- 4. Cancel & resolve the listing orders first -> deletion now succeeds AND preserves purchase history, payment, receipt & ticket!
  PERFORM public.addon_admin_cancel_listing(
    v_listing_paid,
    'Supply cancelled before kitchen prep',
    'automatic_refund',
    NULL
  );

  v_del_result := public.addon_admin_delete_listing(v_listing_paid);
  IF (v_del_result->>'preserved_historical_orders')::integer <> 1 THEN
    RAISE EXCEPTION 'CHECK 4 FAILED: expected preserved_historical_orders = 1, got %', v_del_result->>'preserved_historical_orders';
  END IF;

  SELECT COUNT(*) INTO v_res_cnt
  FROM public.addon_reservations
  WHERE id = (v_checkout->>'reservation_id')::uuid;
  SELECT COUNT(*) INTO v_pay_cnt
  FROM public.addon_payments
  WHERE gateway_order_id = 'order_del_test_paid';
  SELECT COUNT(*) INTO v_rcpt_cnt
  FROM public.addon_receipts
  WHERE reservation_id = (v_checkout->>'reservation_id')::uuid;
  SELECT COUNT(*) INTO v_tkt_cnt
  FROM public.addon_qr_tickets
  WHERE reservation_id = (v_checkout->>'reservation_id')::uuid;

  IF v_res_cnt <> 1 OR v_pay_cnt <> 1 OR v_rcpt_cnt <> 1 OR v_tkt_cnt <> 1 THEN
    RAISE EXCEPTION 'CHECK 4 FAILED: historical reservation/payment/receipt/ticket lost after delete (res=%, pay=%, rcpt=%, tkt=%)',
      v_res_cnt, v_pay_cnt, v_rcpt_cnt, v_tkt_cnt;
  END IF;

  RAISE NOTICE 'ALL 4 SAFE ADD-ON DELETION CHECKS PASSED.';
END $$;

ROLLBACK;
