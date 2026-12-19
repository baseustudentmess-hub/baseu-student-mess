-- ============================================================================
-- Verification Script: Digital Mess Menu & Personal Mess History Security/Integrity
-- ============================================================================
-- Run in PostgreSQL / Supabase SQL Editor inside a rolled-back transaction
-- or staging database after applying migrations 0001 through 0006.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_admin_id UUID;
  v_student_a UUID;
  v_student_b UUID;
  v_week public.menu_weeks;
  v_meal_id UUID;
  v_item public.menu_items;
  v_visible_count INTEGER;
  v_history JSONB;
BEGIN
  SELECT id INTO v_admin_id
  FROM public.profiles
  WHERE role = 'admin' AND account_status = 'active'
  LIMIT 1;

  SELECT id INTO v_student_a
  FROM public.profiles
  WHERE role = 'student' AND account_status = 'active'
  ORDER BY created_at ASC
  LIMIT 1;

  SELECT id INTO v_student_b
  FROM public.profiles
  WHERE role = 'student' AND account_status = 'active' AND id <> v_student_a
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_admin_id IS NULL OR v_student_a IS NULL THEN
    RAISE NOTICE 'Skipping live DB checks: seed at least one active admin and active student first.';
    RETURN;
  END IF;

  -- 1. Simulate Admin creating a draft weekly menu & adding items
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;

  SELECT * INTO v_week
  FROM public.admin_create_or_get_menu_week(DATE '2026-12-21', 'Test Week Menu');

  SELECT mm.id INTO v_meal_id
  FROM public.menu_meals mm
  JOIN public.menu_days md ON md.id = mm.menu_day_id
  WHERE md.menu_week_id = v_week.id
    AND md.day_of_week = 1
    AND mm.meal_category = 'breakfast'
  LIMIT 1;

  SELECT * INTO v_item
  FROM public.admin_upsert_menu_item(v_meal_id, 'Idli, Sambar & Coconut Chutney', NULL);

  -- 2. Verify Draft is INVISIBLE to active Student A via RLS
  PERFORM set_config('request.jwt.claim.sub', v_student_a::text, true);
  SELECT COUNT(*) INTO v_visible_count
  FROM public.menu_weeks
  WHERE id = v_week.id;

  IF v_visible_count <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAILURE: Student could read a draft weekly menu!';
  END IF;

  -- 3. Verify Student A CANNOT mutate menu items directly or via admin RPC
  BEGIN
    PERFORM public.admin_upsert_menu_item(v_meal_id, 'Unauthorized Item', NULL);
    RAISE EXCEPTION 'SECURITY FAILURE: Student could call admin_upsert_menu_item!';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL; -- Expected
  END;

  BEGIN
    INSERT INTO public.menu_items (menu_meal_id, item_name)
    VALUES (v_meal_id, 'Direct RLS Bypass Attempt');
    RAISE EXCEPTION 'SECURITY FAILURE: Student inserted into menu_items directly!';
  EXCEPTION WHEN insufficient_privilege OR SQLSTATE '42501' THEN
    NULL; -- Expected
  END;

  -- 4. Publish menu as Admin & verify visibility + update-after-publish flag
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM public.admin_set_menu_week_status(v_week.id, 'published');
  PERFORM public.admin_upsert_menu_item(v_meal_id, 'Masala Dosa & Chutney', v_item.id);

  SELECT * INTO v_week FROM public.menu_weeks WHERE id = v_week.id;
  IF v_week.status <> 'published' OR NOT v_week.is_modified_after_publish THEN
    RAISE EXCEPTION 'INTEGRITY FAILURE: Published menu edit did not mark is_modified_after_publish!';
  END IF;

  -- Student A can now see the published menu
  PERFORM set_config('request.jwt.claim.sub', v_student_a::text, true);
  SELECT COUNT(*) INTO v_visible_count
  FROM public.menu_weeks
  WHERE id = v_week.id;

  IF v_visible_count <> 1 THEN
    RAISE EXCEPTION 'FUNCTIONAL FAILURE: Published menu was not visible to active student!';
  END IF;

  -- 5. Verify Student A get_my_mess_history returns authoritative server data & isolates Student B
  SELECT public.get_my_mess_history(NULL) INTO v_history;
  IF (v_history->'fee_structure'->>'total_monthly_fee_paise')::INTEGER <> 470000 THEN
    RAISE EXCEPTION 'FINANCIAL FAILURE: Fee structure mismatch in get_my_mess_history!';
  END IF;

  IF v_student_b IS NOT NULL THEN
    SELECT COUNT(*) INTO v_visible_count
    FROM public.monthly_accounts
    WHERE student_id = v_student_b;
    IF v_visible_count <> 0 THEN
      RAISE EXCEPTION 'RLS ISOLATION FAILURE: Student A queried Student B monthly_accounts!';
    END IF;
  END IF;

  RAISE NOTICE 'ALL DIGITAL MENU & PERSONAL MESS HISTORY VERIFICATION CHECKS PASSED.';
END $$;

ROLLBACK;
