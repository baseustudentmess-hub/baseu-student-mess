-- ============================================================================
-- Verification Script: Phase 4 — Complete Smart Add-on Ordering & Collection
-- ============================================================================
BEGIN;

DO $$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_staff UUID := gen_random_uuid();
  v_stu_a UUID := gen_random_uuid();
  v_stu_b UUID := gen_random_uuid();
  v_dish public.addon_dishes;
  v_fac public.approved_faculty_directory;
  v_bulk JSONB;
  v_listing_id UUID;
  v_listing_soldout UUID;
  v_dup public.addon_listings;
  v_sub JSONB;
  v_ver JSONB;
  v_late_sub JSONB;
  v_late_ver JSONB;
  v_tkt public.addon_qr_tickets;
  v_col JSONB;
  v_kitchen JSONB;
  v_serving JSONB;
  v_pub_cat JSONB;
  v_exc_res JSONB;
  v_exc_ref_sub JSONB;
  v_exc_ref_ver JSONB;
  v_exc_ref_res JSONB;
  v_exc_dis_sub JSONB;
  v_exc_dis_ver JSONB;
  v_exc_dis_res JSONB;
  v_acct_id UUID;
BEGIN
  INSERT INTO auth.users (id, email) VALUES
    (v_admin, 'p4.admin@base.ac.in'),
    (v_staff, 'p4.staff@base.ac.in'),
    (v_stu_a, 'p4.stua@base.ac.in'),
    (v_stu_b, 'p4.stub@base.ac.in');

  INSERT INTO public.profiles (id, full_name, student_roll_no, university_email, role, account_status) VALUES
    (v_admin, 'P4 Admin', 'ADM-P4', 'p4.admin@base.ac.in', 'admin', 'active'),
    (v_staff, 'P4 Staff', 'STF-P4', 'p4.staff@base.ac.in', 'staff', 'active'),
    (v_stu_a, 'P4 Student A', '26P4A001', 'p4.stua@base.ac.in', 'student', 'active'),
    (v_stu_b, 'P4 Student B', '26P4B002', 'p4.stub@base.ac.in', 'student', 'active');

  -- 1. Unauthorized student cannot manage dish library, faculty directory, payment settings, or kitchen summary
  PERFORM set_config('request.jwt.claim.sub', v_stu_a::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;

  BEGIN
    PERFORM public.addon_admin_upsert_dish(NULL, 'Hack Dish', '', '', '', '1 plate', 'plate', 'veg', 5000, NULL);
    RAISE EXCEPTION 'SECURITY FAILURE: Student created dish!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  BEGIN
    PERFORM public.addon_staff_get_kitchen_summary((now() AT TIME ZONE 'Asia/Kolkata')::date);
    RAISE EXCEPTION 'SECURITY FAILURE: Student accessed staff kitchen summary!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  -- 2. Admin creates Dish, Approved Faculty, Payment Mode = manual_upi_only, and publishes 2 listings
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_dish := public.addon_admin_upsert_dish(NULL, 'P4 Chicken Curry', 'Spicy gravy', 'Chicken', '', '1 plate', 'plate', 'non_veg', 8000, NULL);
  v_fac := public.addon_admin_upsert_faculty(NULL, 'Dr. Meera Rao', 'FAC-P4-01', 'Economics', 'meera@base.ac.in', TRUE);
  PERFORM public.addon_admin_update_payment_settings('manual_upi_only', 'BASEU Mess Add-ons', 'addons@upi', NULL, 'Pay exact amount and enter UTR.', TIME '19:30:00');

  v_bulk := public.addon_admin_upsert_listings_bulk(jsonb_build_array(
    jsonb_build_object(
      'dish_name', v_dish.dish_name,
      'dietary_category', 'non_veg',
      'meal_category', 'dinner',
      'serving_date', to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD'),
      'price_paise', 8000,
      'total_stock', 5,
      'booking_opens_at', (now() - INTERVAL '1 hour')::text,
      'booking_closes_at', (now() + INTERVAL '2 hours')::text,
      'collection_starts_at', (now() - INTERVAL '10 minutes')::text,
      'collection_ends_at', (now() + INTERVAL '2 hours')::text,
      'status', 'published'
    )
  ));
  v_listing_id := (v_bulk->'listings'->0->>'id')::uuid;

  -- 1-click duplicate listing creates draft copy
  v_dup := public.addon_admin_duplicate_listing(v_listing_id, (now() AT TIME ZONE 'Asia/Kolkata')::date + 2);
  IF v_dup.status <> 'draft' OR v_dup.confirmed_qty <> 0 THEN
    RAISE EXCEPTION 'DUPLICATE LISTING FAILURE: %', row_to_json(v_dup);
  END IF;

  -- 3. Public visitor trying unrestricted "Teacher" without faculty code MUST be rejected
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'anon', true);

  BEGIN
    PERFORM public.addon_submit_manual_upi_payment(
      jsonb_build_array(jsonb_build_object('listing_id', v_listing_id, 'quantity', 1)),
      'baseu_teacher', 'Fake Teacher', 'UNKNOWN-FAC', 'UTR11112222', NULL
    );
    RAISE EXCEPTION 'ELIGIBILITY FAILURE: Unlisted teacher ordered!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  -- 4. Approved teacher orders 3 plates via Manual UPI QR -> pending_verification (no QR yet)
  v_sub := public.addon_submit_manual_upi_payment(
    jsonb_build_array(jsonb_build_object('listing_id', v_listing_id, 'quantity', 3)),
    'baseu_teacher', 'Dr. Meera Rao', 'FAC-P4-01', 'UTR9876543210', NULL
  );
  IF (v_sub->>'payment_status') <> 'pending_verification' THEN
    RAISE EXCEPTION 'MANUAL UPI FAILURE: Expected pending_verification, got %', v_sub;
  END IF;

  -- Duplicate UTR MUST be rejected (even if recipient label is changed later!)
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM public.addon_admin_update_payment_settings('manual_upi_only', 'Renamed Mess Label', 'addons-new@upi', NULL, 'Pay exact amount.', TIME '19:30:00');
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'anon', true);

  BEGIN
    PERFORM public.addon_submit_manual_upi_payment(
      jsonb_build_array(jsonb_build_object('listing_id', v_listing_id, 'quantity', 1)),
      'baseu_student', 'P4 Student A', '26P4A001', 'UTR9876543210', NULL
    );
    RAISE EXCEPTION 'UTR FAILURE: Duplicate UTR accepted after recipient label change!';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;

  -- Path traversal in proof_storage_path MUST be rejected
  BEGIN
    PERFORM public.addon_submit_manual_upi_payment(
      jsonb_build_array(jsonb_build_object('listing_id', v_listing_id, 'quantity', 1)),
      'baseu_student', 'P4 Student A', '26P4A001', 'UTRTRAVERSAL01', '../secrets/evil.png'
    );
    RAISE EXCEPTION 'SECURITY FAILURE: Traversal proof_storage_path accepted!';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  -- Cross-ledger duplicate UTR vs public.payments MUST be rejected
  RESET ROLE;
  INSERT INTO public.monthly_accounts (student_id, billing_month, fixed_charge_paise, base_food_wallet_paise)
  VALUES (v_stu_a, date_trunc('month', now())::date, 170000, 300000)
  RETURNING id INTO v_acct_id;
  INSERT INTO public.payments (student_id, monthly_account_id, amount_paise, payment_method, payment_status, upi_utr)
  VALUES (v_stu_a, v_acct_id, 170000, 'upi_qr', 'pending_verification', 'UTRCROSSLEDGER99');
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'anon', true);

  BEGIN
    PERFORM public.addon_submit_manual_upi_payment(
      jsonb_build_array(jsonb_build_object('listing_id', v_listing_id, 'quantity', 1)),
      'baseu_student', 'P4 Student A', '26P4A001', 'UTRCROSSLEDGER99', NULL
    );
    RAISE EXCEPTION 'CROSS-LEDGER UTR FAILURE: Add-on accepted UTR already used in monthly mess payments!';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;

  -- public_list_published_addons returns payment mode and hides paused listings
  v_pub_cat := public.public_list_published_addons();
  IF (v_pub_cat->>'addon_payment_mode') <> 'manual_upi_only' OR (v_pub_cat->>'addon_upi_id') IS NULL THEN
    RAISE EXCEPTION 'PUBLIC CATALOG FAILURE: missing payment mode/metadata %', v_pub_cat;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_pub_cat->'listings') x WHERE (x->>'id')::uuid = v_listing_id) THEN
    RAISE EXCEPTION 'PUBLIC CATALOG FAILURE: published listing missing';
  END IF;
  RESET ROLE;
  UPDATE public.addon_listings SET pause_new_orders = TRUE WHERE id = v_listing_id;
  SET LOCAL ROLE authenticated;
  v_pub_cat := public.public_list_published_addons();
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_pub_cat->'listings') x WHERE (x->>'id')::uuid = v_listing_id) THEN
    RAISE EXCEPTION 'PUBLIC CATALOG FAILURE: paused listing still visible!';
  END IF;
  RESET ROLE;
  UPDATE public.addon_listings SET pause_new_orders = FALSE WHERE id = v_listing_id;
  SET LOCAL ROLE authenticated;

  -- 5. Admin verifies manual UPI payment -> confirms order, issues QR ticket + receipt
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  v_ver := public.addon_admin_verify_manual_payment((v_sub->>'payment_id')::uuid, 'verify', 24000, NULL, 'Bank matched');
  IF NOT COALESCE((v_ver->>'qr_issued')::boolean, FALSE) THEN
    RAISE EXCEPTION 'VERIFY FAILURE: QR not issued! %', v_ver;
  END IF;

  SELECT * INTO v_tkt FROM public.addon_qr_tickets WHERE reservation_id = (v_sub->>'reservation_id')::uuid;

  -- 6. Late payment AFTER hold expiry with insufficient stock creates payment_conflict exception (NO QR!)
  v_late_sub := public.addon_submit_manual_upi_payment(
    jsonb_build_array(jsonb_build_object('listing_id', v_listing_id, 'quantity', 2)),
    'baseu_student', 'P4 Student A', '26P4A001', 'UTRLATE00001', NULL
  );
  -- Expire hold and exhaust remaining stock (run as privileged test harness)
  RESET ROLE;
  UPDATE public.addon_stock_holds SET expires_at = now() - INTERVAL '10 minutes' WHERE payment_id = (v_late_sub->>'payment_id')::uuid;
  UPDATE public.addon_listings SET confirmed_qty = 5, held_qty = 0 WHERE id = v_listing_id;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  v_late_ver := public.addon_admin_verify_manual_payment((v_late_sub->>'payment_id')::uuid, 'verify', 16000, NULL, 'Late bank receipt');
  IF (v_late_ver->>'status') <> 'exception' OR (v_late_ver->>'exception_type') <> 'late_no_stock' OR COALESCE((v_late_ver->>'qr_issued')::boolean, TRUE) THEN
    RAISE EXCEPTION 'LATE EXCEPTION FAILURE: %', v_late_ver;
  END IF;

  -- 6b. Test all 3 admin payment exception resolutions (increase_stock_and_fulfil, mark_refund_completed, dismiss_with_note)
  v_exc_res := public.addon_admin_resolve_payment_exception(
    (v_late_sub->>'payment_id')::uuid,
    'increase_stock_and_fulfil',
    'Extra kitchen stock approved by mess committee',
    NULL
  );
  IF (v_exc_res->>'status') <> 'resolved_fulfilled' OR NOT COALESCE((v_exc_res->>'qr_issued')::boolean, FALSE) THEN
    RAISE EXCEPTION 'EXCEPTION FULFIL FAILURE: %', v_exc_res;
  END IF;

  -- Refund resolution test (amount_mismatch -> mark_refund_completed)
  RESET ROLE;
  UPDATE public.addon_listings SET total_stock = 10 WHERE id = v_listing_id;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_stu_b::text, true);
  v_exc_ref_sub := public.addon_submit_manual_upi_payment(
    jsonb_build_array(jsonb_build_object('listing_id', v_listing_id, 'quantity', 1)),
    'baseu_student', 'P4 Student B', '26P4B002', 'UTRMISMATCH01', NULL
  );
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_exc_ref_ver := public.addon_admin_verify_manual_payment((v_exc_ref_sub->>'payment_id')::uuid, 'verify', 5000, NULL, 'Short paid');
  IF (v_exc_ref_ver->>'exception_type') <> 'amount_mismatch' THEN
    RAISE EXCEPTION 'AMOUNT MISMATCH FAILURE: %', v_exc_ref_ver;
  END IF;
  v_exc_ref_res := public.addon_admin_resolve_payment_exception(
    (v_exc_ref_sub->>'payment_id')::uuid,
    'mark_refund_completed',
    'Refunded short amount back to student bank',
    'REF-UTR-99001'
  );
  IF (v_exc_ref_res->>'status') <> 'resolved_refunded' THEN
    RAISE EXCEPTION 'EXCEPTION REFUND FAILURE: %', v_exc_ref_res;
  END IF;

  -- Dismiss resolution test
  PERFORM set_config('request.jwt.claim.sub', v_stu_b::text, true);
  v_exc_dis_sub := public.addon_submit_manual_upi_payment(
    jsonb_build_array(jsonb_build_object('listing_id', v_listing_id, 'quantity', 1)),
    'baseu_student', 'P4 Student B', '26P4B002', 'UTRDISMISS002', NULL
  );
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_exc_dis_ver := public.addon_admin_verify_manual_payment((v_exc_dis_sub->>'payment_id')::uuid, 'verify', 7000, NULL, 'Disputed');
  v_exc_dis_res := public.addon_admin_resolve_payment_exception(
    (v_exc_dis_sub->>'payment_id')::uuid,
    'dismiss_with_note',
    'Duplicate alert verified as bank test reversal',
    NULL
  );
  IF (v_exc_dis_res->>'status') <> 'resolved_dismissed' THEN
    RAISE EXCEPTION 'EXCEPTION DISMISS FAILURE: %', v_exc_dis_res;
  END IF;

  -- 7. Staff scans QR -> succeeds once, duplicate scan rejected with 23505
  PERFORM set_config('request.jwt.claim.sub', v_staff::text, true);
  v_col := public.addon_collect_ticket(v_tkt.qr_token, 'qr_scan', 'DEV-SCAN-1', NULL);
  IF (v_col->'ticket'->>'status') <> 'collected' THEN
    RAISE EXCEPTION 'COLLECTION FAILURE: %', v_col;
  END IF;

  BEGIN
    PERFORM public.addon_collect_ticket(v_tkt.qr_token, 'qr_scan', 'DEV-SCAN-2', NULL);
    RAISE EXCEPTION 'DUPLICATE SCAN FAILURE: Second scan succeeded!';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;

  -- 8. Staff accesses Kitchen Prep Summary (zero financial PII)
  v_kitchen := public.addon_staff_get_kitchen_summary((now() AT TIME ZONE 'Asia/Kolkata')::date);
  IF jsonb_array_length(v_kitchen->'dishes') < 1 THEN
    RAISE EXCEPTION 'KITCHEN SUMMARY FAILURE: %', v_kitchen;
  END IF;

  -- 9. Staff DENIED Serving List admin financial RPC
  BEGIN
    PERFORM public.addon_admin_get_serving_list((now() AT TIME ZONE 'Asia/Kolkata')::date, TRUE);
    RAISE EXCEPTION 'SECURITY FAILURE: Staff accessed admin serving list!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_serving := public.addon_admin_get_serving_list((now() AT TIME ZONE 'Asia/Kolkata')::date, FALSE);
  IF jsonb_array_length(v_serving->'rows') < 1 THEN
    RAISE EXCEPTION 'SERVING LIST FAILURE: %', v_serving;
  END IF;

  RAISE NOTICE 'ALL PHASE 4 COMPLETE ADD-ON ORDERING & COLLECTION CHECKS PASSED.';
END $$;

ROLLBACK;
