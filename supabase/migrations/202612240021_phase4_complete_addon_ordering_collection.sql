-- ============================================================================
-- Migration 0021: Phase 4 — Complete Smart Add-on Ordering & Collection System
-- Student-Run Mess Committee, BASEU
-- ============================================================================
-- Extends existing 18 addon_* tables (ZERO duplicate order/payment systems):
--   1. Reusable Dish Library (`public.addon_dishes`) + optional dish_id FK on
--      `public.addon_listings`, plus `pause_new_orders` & `special_instructions`.
--   2. Verified Faculty Directory (`public.approved_faculty_directory`) so
--      public "Teacher" orders require verified directory eligibility (zero
--      public enumeration).
--   3. Admin-controlled add-on payment mode (`gateway_only` | `manual_upi_only`
--      | `both` | `neither`) & approved add-on UPI destination on
--      `public.portal_settings` (defaults strictly to 'neither' until owner
--      explicitly configures a destination).
--   4. Manual UPI QR payment submission & admin verification with atomic
--      late-payment stock reacquisition OR payment-exception preservation
--      (never drops received money, never oversells stock, never issues QR
--      without verified payment + allocated stock).
--   5. Staff-scoped Kitchen Prep summary, recent collection log view, Serving
--      List generator (separating confirmed paid vs pending verification),
--      and 1-click listing duplication.
--   6. Preserves all Phase 1–3E/3F functionality, RLS, and append-only ledgers.
-- ============================================================================

-- 1. Reusable Dish Library
CREATE TABLE IF NOT EXISTS public.addon_dishes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dish_name TEXT NOT NULL CHECK (char_length(trim(dish_name)) >= 2),
  description TEXT NOT NULL DEFAULT '',
  ingredients TEXT NOT NULL DEFAULT '',
  allergens TEXT NOT NULL DEFAULT '',
  portion_size TEXT NOT NULL DEFAULT '1 plate',
  unit_of_sale TEXT NOT NULL DEFAULT 'plate',
  dietary_category TEXT NOT NULL CHECK (dietary_category IN ('veg', 'non_veg', 'egg')),
  default_price_paise INTEGER NOT NULL CHECK (default_price_paise > 0),
  image_url TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_addon_dishes_active_name
  ON public.addon_dishes (is_active, lower(dish_name));

DROP TRIGGER IF EXISTS trg_addon_dishes_updated_at ON public.addon_dishes;
CREATE TRIGGER trg_addon_dishes_updated_at
  BEFORE UPDATE ON public.addon_dishes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.addon_dishes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS addon_dishes_select ON public.addon_dishes;
CREATE POLICY addon_dishes_select ON public.addon_dishes
  FOR SELECT USING (is_active = TRUE OR public.is_active_admin());

DROP POLICY IF EXISTS addon_dishes_admin_all ON public.addon_dishes;
CREATE POLICY addon_dishes_admin_all ON public.addon_dishes
  FOR ALL USING (public.is_active_admin()) WITH CHECK (public.is_active_admin());

ALTER TABLE public.addon_listings
  ADD COLUMN IF NOT EXISTS dish_id UUID REFERENCES public.addon_dishes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS pause_new_orders BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS special_instructions TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS allowed_payment_mode TEXT NOT NULL DEFAULT 'inherit';

ALTER TABLE public.addon_listings
  DROP CONSTRAINT IF EXISTS chk_addon_listings_payment_mode;
ALTER TABLE public.addon_listings
  ADD CONSTRAINT chk_addon_listings_payment_mode
  CHECK (allowed_payment_mode IN ('inherit', 'gateway_only', 'manual_upi_only', 'both'));

-- 2. Approved Faculty Directory (prevents unrestricted public "Teacher" orders)
CREATE TABLE IF NOT EXISTS public.approved_faculty_directory (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  faculty_code TEXT NOT NULL,
  department TEXT NOT NULL DEFAULT '',
  university_email TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  added_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_approved_faculty_code UNIQUE (faculty_code)
);

CREATE INDEX IF NOT EXISTS idx_approved_faculty_active
  ON public.approved_faculty_directory (is_active, upper(faculty_code));

DROP TRIGGER IF EXISTS trg_approved_faculty_updated_at ON public.approved_faculty_directory;
CREATE TRIGGER trg_approved_faculty_updated_at
  BEFORE UPDATE ON public.approved_faculty_directory
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.approved_faculty_directory ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS approved_faculty_admin_only ON public.approved_faculty_directory;
CREATE POLICY approved_faculty_admin_only ON public.approved_faculty_directory
  FOR ALL USING (public.is_active_admin()) WITH CHECK (public.is_active_admin());

-- 3. Admin-Controlled Add-on Payment Settings (defaults strictly to 'neither')
ALTER TABLE public.portal_settings
  ADD COLUMN IF NOT EXISTS addon_payment_mode TEXT NOT NULL DEFAULT 'neither',
  ADD COLUMN IF NOT EXISTS addon_payment_destination_id TEXT NOT NULL DEFAULT 'baseu_addon_primary',
  ADD COLUMN IF NOT EXISTS addon_upi_recipient_name TEXT,
  ADD COLUMN IF NOT EXISTS addon_upi_id TEXT,
  ADD COLUMN IF NOT EXISTS addon_upi_qr_storage_path TEXT,
  ADD COLUMN IF NOT EXISTS addon_payment_instructions TEXT,
  ADD COLUMN IF NOT EXISTS addon_default_booking_close_ist TIME NOT NULL DEFAULT TIME '19:30:00';

ALTER TABLE public.portal_settings
  DROP CONSTRAINT IF EXISTS chk_portal_settings_addon_payment_mode;
ALTER TABLE public.portal_settings
  ADD CONSTRAINT chk_portal_settings_addon_payment_mode
  CHECK (addon_payment_mode IN ('gateway_only', 'manual_upi_only', 'both', 'neither'));

-- 4. Extend addon_payments for Manual UPI QR & Late-Payment Exception Handling
ALTER TABLE public.addon_payments
  DROP CONSTRAINT IF EXISTS addon_payments_gateway_provider_check;
ALTER TABLE public.addon_payments
  ADD CONSTRAINT addon_payments_gateway_provider_check
  CHECK (gateway_provider IN ('razorpay', 'cashfree', 'payu', 'manual_upi', 'complimentary'));

ALTER TABLE public.addon_payments
  DROP CONSTRAINT IF EXISTS addon_payments_payment_status_check;
ALTER TABLE public.addon_payments
  ADD CONSTRAINT addon_payments_payment_status_check
  CHECK (payment_status IN (
    'initiated',
    'pending',
    'pending_verification',
    'verified',
    'rejected',
    'failed',
    'late_conflict',
    'refunded',
    'partially_refunded'
  ));

ALTER TABLE public.addon_payments
  ADD COLUMN IF NOT EXISTS payment_channel TEXT NOT NULL DEFAULT 'gateway',
  ADD COLUMN IF NOT EXISTS upi_utr TEXT,
  ADD COLUMN IF NOT EXISTS proof_storage_path TEXT,
  ADD COLUMN IF NOT EXISTS payment_destination_id TEXT,
  ADD COLUMN IF NOT EXISTS payment_destination_label TEXT,
  ADD COLUMN IF NOT EXISTS verified_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT,
  ADD COLUMN IF NOT EXISTS exception_type TEXT,
  ADD COLUMN IF NOT EXISTS exception_status TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS exception_note TEXT;

ALTER TABLE public.addon_payments
  DROP CONSTRAINT IF EXISTS chk_addon_payments_channel;
ALTER TABLE public.addon_payments
  ADD CONSTRAINT chk_addon_payments_channel
  CHECK (payment_channel IN ('gateway', 'manual_upi', 'complimentary'));

ALTER TABLE public.addon_payments
  DROP CONSTRAINT IF EXISTS chk_addon_payments_exception_type;
ALTER TABLE public.addon_payments
  ADD CONSTRAINT chk_addon_payments_exception_type
  CHECK (exception_type IS NULL OR exception_type IN ('late_no_stock', 'amount_mismatch', 'duplicate_utr', 'fulfilment_failure'));

ALTER TABLE public.addon_payments
  DROP CONSTRAINT IF EXISTS chk_addon_payments_exception_status;
ALTER TABLE public.addon_payments
  ADD CONSTRAINT chk_addon_payments_exception_status
  CHECK (exception_status IN ('none', 'open', 'resolved_fulfilled', 'resolved_refunded', 'resolved_dismissed'));

DROP INDEX IF EXISTS public.uq_addon_payments_utr_dest;
CREATE UNIQUE INDEX uq_addon_payments_utr_dest
  ON public.addon_payments (upper(trim(upi_utr)), COALESCE(payment_destination_id, 'baseu_addon_primary'))
  WHERE upi_utr IS NOT NULL AND payment_status NOT IN ('failed', 'rejected');

-- Ensure public checkout can store unauthenticated reservation/payment/hold rows safely
ALTER TABLE public.addon_payments ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.addon_stock_holds ALTER COLUMN user_id DROP NOT NULL;

-- 5. Dish Library Admin RPCs
CREATE OR REPLACE FUNCTION public.addon_admin_upsert_dish(
  p_dish_id UUID DEFAULT NULL,
  p_dish_name TEXT DEFAULT NULL,
  p_description TEXT DEFAULT '',
  p_ingredients TEXT DEFAULT '',
  p_allergens TEXT DEFAULT '',
  p_portion_size TEXT DEFAULT '1 plate',
  p_unit_of_sale TEXT DEFAULT 'plate',
  p_dietary_category TEXT DEFAULT 'veg',
  p_default_price_paise INTEGER DEFAULT 0,
  p_image_url TEXT DEFAULT NULL
)
RETURNS public.addon_dishes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_row public.addon_dishes;
  v_clean_name TEXT := trim(COALESCE(p_dish_name, ''));
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may manage the dish library.' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_name) < 2 THEN
    RAISE EXCEPTION 'Dish name must be at least 2 characters.' USING ERRCODE = '22023';
  END IF;

  IF p_dietary_category NOT IN ('veg', 'non_veg', 'egg') THEN
    RAISE EXCEPTION 'Invalid dietary category.' USING ERRCODE = '22023';
  END IF;

  IF p_default_price_paise IS NULL OR p_default_price_paise <= 0 THEN
    RAISE EXCEPTION 'Default selling price must be greater than zero paise.' USING ERRCODE = '22023';
  END IF;

  IF p_dish_id IS NOT NULL THEN
    UPDATE public.addon_dishes
    SET
      dish_name = v_clean_name,
      description = COALESCE(trim(p_description), ''),
      ingredients = COALESCE(trim(p_ingredients), ''),
      allergens = COALESCE(trim(p_allergens), ''),
      portion_size = COALESCE(NULLIF(trim(p_portion_size), ''), '1 plate'),
      unit_of_sale = COALESCE(NULLIF(trim(p_unit_of_sale), ''), 'plate'),
      dietary_category = p_dietary_category,
      default_price_paise = p_default_price_paise,
      image_url = COALESCE(NULLIF(trim(p_image_url), ''), image_url),
      updated_by = v_admin_id
    WHERE id = p_dish_id
    RETURNING * INTO v_row;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Dish not found.' USING ERRCODE = 'P0002';
    END IF;
  ELSE
    INSERT INTO public.addon_dishes (
      dish_name, description, ingredients, allergens, portion_size, unit_of_sale,
      dietary_category, default_price_paise, image_url, is_active, created_by, updated_by
    )
    VALUES (
      v_clean_name,
      COALESCE(trim(p_description), ''),
      COALESCE(trim(p_ingredients), ''),
      COALESCE(trim(p_allergens), ''),
      COALESCE(NULLIF(trim(p_portion_size), ''), '1 plate'),
      COALESCE(NULLIF(trim(p_unit_of_sale), ''), 'plate'),
      p_dietary_category,
      p_default_price_paise,
      NULLIF(trim(COALESCE(p_image_url, '')), ''),
      TRUE,
      v_admin_id,
      v_admin_id
    )
    RETURNING * INTO v_row;
  END IF;

  INSERT INTO public.addon_audit_logs (actor_id, action, target_table, related_id, new_value)
  VALUES (v_admin_id, 'upsert_dish', 'addon_dishes', v_row.id, to_jsonb(v_row));

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.addon_admin_archive_dish(
  p_dish_id UUID,
  p_archive BOOLEAN DEFAULT TRUE
)
RETURNS public.addon_dishes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_row public.addon_dishes;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may archive dishes.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.addon_dishes
  SET is_active = NOT COALESCE(p_archive, TRUE), updated_by = v_admin_id
  WHERE id = p_dish_id
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dish not found.' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.addon_audit_logs (actor_id, action, target_table, related_id, new_value)
  VALUES (v_admin_id, CASE WHEN p_archive THEN 'archive_dish' ELSE 'restore_dish' END, 'addon_dishes', v_row.id, to_jsonb(v_row));

  RETURN v_row;
END;
$$;

-- 6. Approved Faculty Directory Admin RPCs
CREATE OR REPLACE FUNCTION public.addon_admin_upsert_faculty(
  p_faculty_id UUID DEFAULT NULL,
  p_full_name TEXT DEFAULT NULL,
  p_faculty_code TEXT DEFAULT NULL,
  p_department TEXT DEFAULT '',
  p_university_email TEXT DEFAULT NULL,
  p_is_active BOOLEAN DEFAULT TRUE
)
RETURNS public.approved_faculty_directory
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_name TEXT := trim(COALESCE(p_full_name, ''));
  v_code TEXT := upper(trim(COALESCE(p_faculty_code, '')));
  v_row public.approved_faculty_directory;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may manage the approved faculty directory.' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_name) < 2 OR char_length(v_code) < 2 THEN
    RAISE EXCEPTION 'Full name and faculty identifier code are required.' USING ERRCODE = '22023';
  END IF;

  IF p_faculty_id IS NOT NULL THEN
    UPDATE public.approved_faculty_directory
    SET
      full_name = v_name,
      faculty_code = v_code,
      department = COALESCE(trim(p_department), ''),
      university_email = NULLIF(lower(trim(COALESCE(p_university_email, ''))), ''),
      is_active = COALESCE(p_is_active, TRUE)
    WHERE id = p_faculty_id
    RETURNING * INTO v_row;
    IF NOT FOUND THEN RAISE EXCEPTION 'Faculty record not found.' USING ERRCODE = 'P0002'; END IF;
  ELSE
    INSERT INTO public.approved_faculty_directory (
      full_name, faculty_code, department, university_email, is_active, added_by
    )
    VALUES (
      v_name, v_code, COALESCE(trim(p_department), ''),
      NULLIF(lower(trim(COALESCE(p_university_email, ''))), ''),
      COALESCE(p_is_active, TRUE), v_admin_id
    )
    ON CONFLICT (faculty_code) DO UPDATE SET
      full_name = EXCLUDED.full_name,
      department = EXCLUDED.department,
      university_email = EXCLUDED.university_email,
      is_active = EXCLUDED.is_active
    RETURNING * INTO v_row;
  END IF;

  INSERT INTO public.addon_audit_logs (actor_id, action, target_table, related_id, new_value)
  VALUES (v_admin_id, 'upsert_faculty', 'approved_faculty_directory', v_row.id, to_jsonb(v_row));

  RETURN v_row;
END;
$$;

-- 7. Admin Add-on Payment Settings RPC
CREATE OR REPLACE FUNCTION public.addon_admin_update_payment_settings(
  p_payment_mode TEXT,
  p_upi_recipient_name TEXT DEFAULT NULL,
  p_upi_id TEXT DEFAULT NULL,
  p_upi_qr_storage_path TEXT DEFAULT NULL,
  p_payment_instructions TEXT DEFAULT NULL,
  p_default_booking_close_ist TIME DEFAULT TIME '19:30:00'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_clean_mode TEXT := COALESCE(p_payment_mode, 'neither');
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may update add-on payment settings.' USING ERRCODE = '42501';
  END IF;

  IF v_clean_mode NOT IN ('gateway_only', 'manual_upi_only', 'both', 'neither') THEN
    RAISE EXCEPTION 'Invalid add-on payment mode: %', v_clean_mode USING ERRCODE = '22023';
  END IF;

  IF v_clean_mode IN ('manual_upi_only', 'both') AND NULLIF(trim(COALESCE(p_upi_id, '')), '') IS NULL AND NULLIF(trim(COALESCE(p_upi_qr_storage_path, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Configure an approved UPI ID or QR image before enabling manual UPI payments.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.portal_settings
  SET
    addon_payment_mode = v_clean_mode,
    addon_upi_recipient_name = NULLIF(trim(COALESCE(p_upi_recipient_name, '')), ''),
    addon_upi_id = NULLIF(trim(COALESCE(p_upi_id, '')), ''),
    addon_upi_qr_storage_path = NULLIF(trim(COALESCE(p_upi_qr_storage_path, '')), ''),
    addon_payment_instructions = NULLIF(trim(COALESCE(p_payment_instructions, '')), ''),
    addon_default_booking_close_ist = COALESCE(p_default_booking_close_ist, TIME '19:30:00'),
    updated_at = now()
  WHERE id = 1;

  INSERT INTO public.addon_audit_logs (actor_id, action, target_table, new_value)
  VALUES (
    v_admin_id, 'update_addon_payment_settings', 'portal_settings',
    jsonb_build_object(
      'addon_payment_mode', v_clean_mode,
      'has_upi_id', NULLIF(trim(COALESCE(p_upi_id, '')), '') IS NOT NULL,
      'has_qr', NULLIF(trim(COALESCE(p_upi_qr_storage_path, '')), '') IS NOT NULL,
      'default_booking_close_ist', p_default_booking_close_ist
    )
  );

  RETURN jsonb_build_object('addon_payment_mode', v_clean_mode, 'updated', TRUE);
END;
$$;

-- 8. 1-Click Listing Duplication & Pause/Resume RPC
CREATE OR REPLACE FUNCTION public.addon_admin_duplicate_listing(
  p_listing_id UUID,
  p_new_serving_date DATE
)
RETURNS public.addon_listings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_src public.addon_listings;
  v_new public.addon_listings;
  v_day_offset INTEGER;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may duplicate listings.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_src FROM public.addon_listings WHERE id = p_listing_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source listing not found.' USING ERRCODE = 'P0002'; END IF;
  IF p_new_serving_date IS NULL THEN RAISE EXCEPTION 'Target serving date required.' USING ERRCODE = '22023'; END IF;

  v_day_offset := p_new_serving_date - v_src.serving_date;

  INSERT INTO public.addon_listings (
    dish_id, dish_name, description, ingredients, allergens, portion_size,
    dietary_category, meal_category, serving_date, image_url, price_paise,
    total_stock, confirmed_qty, held_qty, limited_threshold,
    booking_opens_at, booking_closes_at, collection_starts_at, collection_ends_at,
    status, version, pause_new_orders, special_instructions, allowed_payment_mode,
    created_by, updated_by
  )
  VALUES (
    v_src.dish_id, v_src.dish_name, v_src.description, v_src.ingredients, v_src.allergens, v_src.portion_size,
    v_src.dietary_category, v_src.meal_category, p_new_serving_date, v_src.image_url, v_src.price_paise,
    v_src.total_stock, 0, 0, v_src.limited_threshold,
    v_src.booking_opens_at + (v_day_offset || ' days')::interval,
    v_src.booking_closes_at + (v_day_offset || ' days')::interval,
    v_src.collection_starts_at + (v_day_offset || ' days')::interval,
    v_src.collection_ends_at + (v_day_offset || ' days')::interval,
    'draft', 1, FALSE, v_src.special_instructions, v_src.allowed_payment_mode,
    v_admin_id, v_admin_id
  )
  RETURNING * INTO v_new;

  INSERT INTO public.addon_audit_logs (actor_id, action, target_table, related_id, new_value)
  VALUES (v_admin_id, 'duplicate_listing', 'addon_listings', v_new.id, jsonb_build_object('source_id', p_listing_id, 'new_serving_date', p_new_serving_date));

  RETURN v_new;
END;
$$;

-- 9. Manual UPI QR Checkout & Verification (with Atomic Late-Payment Reacquisition / Exception)
CREATE OR REPLACE FUNCTION public.addon_submit_manual_upi_payment(
  p_lines JSONB,
  p_customer_category TEXT,
  p_customer_name TEXT,
  p_identifier TEXT,
  p_upi_utr TEXT,
  p_proof_storage_path TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_settings public.portal_settings;
  v_cat TEXT := COALESCE(p_customer_category, 'baseu_student');
  v_clean_name TEXT := trim(COALESCE(p_customer_name, ''));
  v_clean_id TEXT := upper(trim(COALESCE(p_identifier, '')));
  v_clean_utr TEXT := upper(regexp_replace(trim(COALESCE(p_upi_utr, '')), '[^A-Za-z0-9]', '', 'g'));
  v_dest_label TEXT;
  v_matched_user UUID := NULL;
  v_serving_date DATE;
  v_min_collect TIMESTAMPTZ;
  v_max_collect TIMESTAMPTZ;
  v_total_paise INTEGER := 0;
  v_line JSONB;
  v_listing public.addon_listings;
  v_qty INTEGER;
  v_hold_expires TIMESTAMPTZ := now() + INTERVAL '5 minutes';
  v_payment public.addon_payments;
  v_res public.addon_reservations;
  v_res_code TEXT;
  v_recovery_token TEXT;
  v_items_snapshot JSONB := '[]'::jsonb;
  v_distinct_dates INTEGER := 0;
BEGIN
  SELECT * INTO v_settings FROM public.portal_settings WHERE id = 1;
  IF COALESCE(v_settings.addon_payment_mode, 'neither') NOT IN ('manual_upi_only', 'both') THEN
    RAISE EXCEPTION 'Manual UPI QR payment is currently disabled by the committee.' USING ERRCODE = '22023';
  END IF;

  IF char_length(v_clean_utr) < 8 OR char_length(v_clean_utr) > 35 THEN
    RAISE EXCEPTION 'Enter a valid UPI UTR / transaction reference (8–35 alphanumeric characters).' USING ERRCODE = '22023';
  END IF;

  IF v_cat NOT IN ('baseu_student', 'baseu_teacher') THEN
    RAISE EXCEPTION 'Only eligible BASEU students and teachers may order add-ons.' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_name) < 2 THEN
    RAISE EXCEPTION 'Full name is required.' USING ERRCODE = '22023';
  END IF;

  -- Eligibility verification (generic error prevents enumeration)
  IF v_uid IS NOT NULL THEN
    SELECT id INTO v_matched_user
    FROM public.profiles
    WHERE id = v_uid AND account_status = 'active' AND role IN ('student', 'teacher', 'admin', 'staff');
    IF v_matched_user IS NULL THEN
      RAISE EXCEPTION 'Unable to verify eligibility. Please contact the Mess Office.' USING ERRCODE = '42501';
    END IF;
  ELSIF v_cat = 'baseu_student' THEN
    SELECT id INTO v_matched_user
    FROM public.profiles
    WHERE upper(trim(COALESCE(student_roll_no, ''))) = v_clean_id
      AND role = 'student'
      AND account_status = 'active'
    LIMIT 1;
    IF v_matched_user IS NULL THEN
      RAISE EXCEPTION 'Unable to verify eligibility. Please check your details or contact the Mess Office.' USING ERRCODE = '42501';
    END IF;
  ELSE
    -- Teacher requires verified entry in approved_faculty_directory
    IF NOT EXISTS (
      SELECT 1 FROM public.approved_faculty_directory f
      WHERE upper(trim(f.faculty_code)) = v_clean_id
        AND f.is_active = TRUE
    ) THEN
      RAISE EXCEPTION 'Unable to verify eligibility. Please check your details or contact the Mess Office.' USING ERRCODE = '42501';
    END IF;
  END IF;

  v_dest_label := COALESCE(NULLIF(trim(COALESCE(v_settings.addon_upi_id, '')), ''), COALESCE(v_settings.addon_upi_recipient_name, 'BASEU Add-on UPI'));

  -- Validate proof_storage_path cannot traverse or reference arbitrary locations
  IF NULLIF(trim(COALESCE(p_proof_storage_path, '')), '') IS NOT NULL THEN
    IF position('..' in p_proof_storage_path) > 0
       OR trim(p_proof_storage_path) !~ '^[a-zA-Z0-9/_.-]+$' THEN
      RAISE EXCEPTION 'Invalid payment proof upload path.' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Duplicate UTR detection across BOTH add-on ledger (by stable destination ID)
  -- and monthly mess fee payments ledger (when same UTR is reused)
  IF EXISTS (
    SELECT 1 FROM public.addon_payments
    WHERE upper(trim(upi_utr)) = v_clean_utr
      AND COALESCE(payment_destination_id, COALESCE(payment_destination_label, 'default'))
          = COALESCE(v_settings.addon_payment_destination_id, 'baseu_addon_primary')
      AND payment_status NOT IN ('failed', 'rejected')
  ) OR EXISTS (
    SELECT 1 FROM public.payments
    WHERE upper(trim(COALESCE(upi_utr, ''))) = v_clean_utr
      AND payment_status NOT IN ('failed', 'rejected', 'cancelled')
  ) THEN
    RAISE EXCEPTION 'Duplicate UTR detected: this transaction reference has already been submitted.' USING ERRCODE = '23505';
  END IF;

  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'Select at least one add-on dish and quantity.' USING ERRCODE = '22023';
  END IF;

  -- Release any expired holds before atomic stock check
  PERFORM public.addon_release_expired_holds();

  CREATE TEMP TABLE IF NOT EXISTS _tmp_p4_lines (
    listing_id UUID,
    qty INTEGER
  ) ON COMMIT DROP;
  TRUNCATE _tmp_p4_lines;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
  LOOP
    v_qty := COALESCE((v_line->>'quantity')::int, 0);
    IF v_qty <= 0 THEN
      RAISE EXCEPTION 'Quantity must be at least 1.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO _tmp_p4_lines (listing_id, qty)
    VALUES ((v_line->>'listing_id')::uuid, v_qty);
  END LOOP;

  -- Lock listings deterministically to avoid deadlocks
  FOR v_listing IN
    SELECT al.*
    FROM public.addon_listings al
    JOIN (SELECT listing_id, SUM(qty)::int AS qty FROM _tmp_p4_lines GROUP BY listing_id) req
      ON req.listing_id = al.id
    ORDER BY al.id ASC
    FOR UPDATE OF al
  LOOP
    SELECT SUM(qty)::int INTO v_qty FROM _tmp_p4_lines WHERE listing_id = v_listing.id;

    IF v_listing.status <> 'published' OR COALESCE(v_listing.pause_new_orders, FALSE) THEN
      RAISE EXCEPTION '% is currently unavailable for ordering.', v_listing.dish_name USING ERRCODE = '22023';
    END IF;

    IF now() < v_listing.booking_opens_at OR now() > v_listing.booking_closes_at THEN
      RAISE EXCEPTION '% is outside its booking window.', v_listing.dish_name USING ERRCODE = '22023';
    END IF;

    IF (v_listing.total_stock - v_listing.confirmed_qty - v_listing.held_qty) < v_qty THEN
      RAISE EXCEPTION 'Insufficient stock for % (available: %, requested: %).',
        v_listing.dish_name, GREATEST(0, v_listing.total_stock - v_listing.confirmed_qty - v_listing.held_qty), v_qty
        USING ERRCODE = '22023';
    END IF;

    IF v_serving_date IS NULL THEN
      v_serving_date := v_listing.serving_date;
      v_min_collect := v_listing.collection_starts_at;
      v_max_collect := v_listing.collection_ends_at;
    ELSE
      IF v_listing.serving_date <> v_serving_date THEN
        v_distinct_dates := v_distinct_dates + 1;
      END IF;
      v_min_collect := LEAST(v_min_collect, v_listing.collection_starts_at);
      v_max_collect := GREATEST(v_max_collect, v_listing.collection_ends_at);
    END IF;

    v_total_paise := v_total_paise + (v_listing.price_paise * v_qty);
    v_items_snapshot := v_items_snapshot || jsonb_build_array(jsonb_build_object(
      'listing_id', v_listing.id,
      'dish_name', v_listing.dish_name,
      'meal_category', v_listing.meal_category,
      'portion_size', v_listing.portion_size,
      'dietary_category', v_listing.dietary_category,
      'quantity', v_qty,
      'unit_price_paise', v_listing.price_paise,
      'subtotal_paise', v_listing.price_paise * v_qty
    ));
  END LOOP;

  IF v_distinct_dates > 0 THEN
    RAISE EXCEPTION 'Different serving dates require separate checkouts.' USING ERRCODE = '22023';
  END IF;

  IF v_total_paise <= 0 THEN
    RAISE EXCEPTION 'Invalid order total.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.addon_payments (
    user_id, amount_paise, currency, gateway_provider, payment_channel,
    payment_status, upi_utr, proof_storage_path, payment_destination_id, payment_destination_label,
    is_complimentary
  )
  VALUES (
    v_matched_user, v_total_paise, 'INR', 'manual_upi', 'manual_upi',
    'pending_verification', v_clean_utr, NULLIF(trim(COALESCE(p_proof_storage_path, '')), ''),
    COALESCE(v_settings.addon_payment_destination_id, 'baseu_addon_primary'), v_dest_label,
    FALSE
  )
  RETURNING * INTO v_payment;

  v_res_code := 'ADD-' || to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  v_recovery_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');

  INSERT INTO public.addon_reservations (
    reservation_code, user_id, payment_id, serving_date, collection_starts_at, collection_ends_at,
    total_amount_paise, status, booking_type, customer_category, order_source,
    customer_name, customer_reg_no, identity_match_status, created_by_admin
  )
  VALUES (
    v_res_code, v_matched_user, v_payment.id, v_serving_date, v_min_collect, v_max_collect,
    v_total_paise, 'pending_payment', 'standard', v_cat,
    CASE WHEN v_uid IS NOT NULL THEN 'portal' ELSE 'public_page' END,
    v_clean_name, v_clean_id,
    CASE WHEN v_matched_user IS NOT NULL THEN 'verified_account' ELSE 'flagged_review' END,
    NULL
  )
  RETURNING * INTO v_res;

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_items_snapshot)
  LOOP
    INSERT INTO public.addon_reservation_items (
      reservation_id, listing_id, dish_name, meal_category, portion_size,
      dietary_category, quantity, unit_price_paise, subtotal_paise
    )
    VALUES (
      v_res.id, (v_line->>'listing_id')::uuid, v_line->>'dish_name', v_line->>'meal_category',
      v_line->>'portion_size', v_line->>'dietary_category', (v_line->>'quantity')::int,
      (v_line->>'unit_price_paise')::int, (v_line->>'subtotal_paise')::int
    );

    INSERT INTO public.addon_stock_holds (reservation_id, payment_id, listing_id, user_id, quantity, hold_status, expires_at)
    VALUES (v_res.id, v_payment.id, (v_line->>'listing_id')::uuid, v_matched_user, (v_line->>'quantity')::int, 'active', v_hold_expires);

    UPDATE public.addon_listings
    SET held_qty = held_qty + (v_line->>'quantity')::int
    WHERE id = (v_line->>'listing_id')::uuid;
  END LOOP;

  IF v_matched_user IS NOT NULL THEN
    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_matched_user,
      'addon_order_submitted',
      'Add-on Payment Pending Verification (' || v_res_code || ')',
      'Your manual UPI payment (₹' || round(v_total_paise / 100.0, 2)::text || ', UTR: ' || v_clean_utr || ') is awaiting committee verification. Order is not confirmed until verified.'
    );
  END IF;

  RETURN jsonb_build_object(
    'payment_id', v_payment.id,
    'reservation_id', v_res.id,
    'reservation_code', v_res_code,
    'total_amount_paise', v_total_paise,
    'payment_status', 'pending_verification',
    'hold_expires_at', v_hold_expires,
    'recovery_token', v_recovery_token,
    'notice', 'Payment submission is NOT an order confirmation. Collection QR is issued only after committee verification and stock allocation.'
  );
END;
$$;

-- Admin Verification of Manual UPI Payment (handles valid hold, late w/ stock, AND late w/o stock!)
CREATE OR REPLACE FUNCTION public.addon_admin_verify_manual_payment(
  p_payment_id UUID,
  p_decision TEXT,
  p_received_amount_paise INTEGER DEFAULT NULL,
  p_rejection_reason TEXT DEFAULT NULL,
  p_admin_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_pay public.addon_payments;
  v_res public.addon_reservations;
  v_item RECORD;
  v_listing public.addon_listings;
  v_hold public.addon_stock_holds;
  v_can_fulfil BOOLEAN := TRUE;
  v_missing_note TEXT := '';
  v_tkt public.addon_qr_tickets;
  v_rcpt public.addon_receipts;
  v_rcpt_no TEXT;
  v_items_snap JSONB := '[]'::jsonb;
  v_clean_rej TEXT := NULLIF(trim(COALESCE(p_rejection_reason, '')), '');
  v_now TIMESTAMPTZ := now();
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may verify manual add-on payments.' USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('verify', 'reject') THEN
    RAISE EXCEPTION 'Decision must be verify or reject.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_pay FROM public.addon_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Add-on payment not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_res FROM public.addon_reservations WHERE payment_id = v_pay.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Associated add-on reservation not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_pay.payment_status IN ('verified', 'refunded') THEN
    RAISE EXCEPTION 'Payment % has already been finalized (%).', v_pay.id, v_pay.payment_status USING ERRCODE = '23505';
  END IF;

  PERFORM public.addon_release_expired_holds();

  IF p_decision = 'reject' THEN
    IF v_clean_rej IS NULL OR char_length(v_clean_rej) < 3 THEN
      RAISE EXCEPTION 'Rejection reason is mandatory (min 3 chars).' USING ERRCODE = '22023';
    END IF;

    -- Release any still-active holds
    FOR v_hold IN SELECT * FROM public.addon_stock_holds WHERE payment_id = v_pay.id AND hold_status = 'active' FOR UPDATE
    LOOP
      UPDATE public.addon_stock_holds SET hold_status = 'released', released_at = v_now WHERE id = v_hold.id;
      UPDATE public.addon_listings SET held_qty = GREATEST(0, held_qty - v_hold.quantity) WHERE id = v_hold.listing_id;
    END LOOP;

    UPDATE public.addon_payments
    SET payment_status = 'rejected', rejection_reason = v_clean_rej, verified_by = v_admin_id, verified_at = v_now
    WHERE id = v_pay.id RETURNING * INTO v_pay;

    UPDATE public.addon_reservations SET status = 'cancelled', admin_reason = v_clean_rej WHERE id = v_res.id;

    INSERT INTO public.addon_audit_logs (actor_id, action, target_table, related_id, reason, new_value)
    VALUES (v_admin_id, 'reject_manual_upi', 'addon_payments', v_pay.id, v_clean_rej, jsonb_build_object('reservation_code', v_res.reservation_code));

    RETURN jsonb_build_object('status', 'rejected', 'payment_id', v_pay.id, 'reservation_status', 'cancelled');
  END IF;

  -- Check amount mismatch before confirming
  IF p_received_amount_paise IS NOT NULL AND p_received_amount_paise <> v_pay.amount_paise THEN
    UPDATE public.addon_payments
    SET payment_status = 'late_conflict',
        exception_type = 'amount_mismatch',
        exception_status = 'open',
        exception_note = 'Expected ₹' || round(v_pay.amount_paise / 100.0, 2)::text || ', received ₹' || round(p_received_amount_paise / 100.0, 2)::text,
        verified_by = v_admin_id,
        verified_at = v_now
    WHERE id = v_pay.id;

    UPDATE public.addon_reservations SET status = 'payment_conflict' WHERE id = v_res.id;

    INSERT INTO public.addon_audit_logs (actor_id, action, target_table, related_id, reason, new_value)
    VALUES (v_admin_id, 'flag_amount_mismatch', 'addon_payments', v_pay.id, p_admin_note, jsonb_build_object('expected', v_pay.amount_paise, 'received', p_received_amount_paise));

    RETURN jsonb_build_object('status', 'exception', 'exception_type', 'amount_mismatch', 'qr_issued', FALSE);
  END IF;

  -- Check stock availability (either active hold still owned OR atomic reacquisition if expired)
  FOR v_item IN
    SELECT * FROM public.addon_reservation_items WHERE reservation_id = v_res.id ORDER BY listing_id ASC
  LOOP
    SELECT * INTO v_listing FROM public.addon_listings WHERE id = v_item.listing_id FOR UPDATE;
    SELECT * INTO v_hold FROM public.addon_stock_holds
    WHERE payment_id = v_pay.id AND listing_id = v_item.listing_id AND hold_status = 'active' AND expires_at > v_now
    LIMIT 1;

    IF v_hold.id IS NOT NULL THEN
      -- Active hold still valid; convertible to confirmed_qty
      CONTINUE;
    END IF;

    -- Hold expired: attempt atomic reacquisition from remaining stock
    IF v_listing.id IS NULL OR (v_listing.total_stock - v_listing.confirmed_qty - v_listing.held_qty) < v_item.quantity THEN
      v_can_fulfil := FALSE;
      v_missing_note := v_missing_note || v_item.dish_name || ' (need ' || v_item.quantity || ', avail ' ||
        GREATEST(0, COALESCE(v_listing.total_stock - v_listing.confirmed_qty - v_listing.held_qty, 0)) || '); ';
    END IF;
  END LOOP;

  IF NOT v_can_fulfil THEN
    -- Preserve evidence, create open payment exception, PREVENT QR issuance
    UPDATE public.addon_payments
    SET payment_status = 'late_conflict',
        exception_type = 'late_no_stock',
        exception_status = 'open',
        exception_note = 'Late verification after hold expiry — insufficient stock: ' || v_missing_note,
        verified_by = v_admin_id,
        verified_at = v_now,
        paid_at = COALESCE(paid_at, v_now)
    WHERE id = v_pay.id;

    UPDATE public.addon_reservations SET status = 'payment_conflict' WHERE id = v_res.id;

    INSERT INTO public.addon_audit_logs (actor_id, action, target_table, related_id, reason, new_value)
    VALUES (v_admin_id, 'late_payment_no_stock_exception', 'addon_payments', v_pay.id, v_missing_note, jsonb_build_object('reservation_code', v_res.reservation_code));

    RETURN jsonb_build_object('status', 'exception', 'exception_type', 'late_no_stock', 'detail', v_missing_note, 'qr_issued', FALSE);
  END IF;

  -- Atomically allocate stock & confirm order
  FOR v_item IN
    SELECT * FROM public.addon_reservation_items WHERE reservation_id = v_res.id ORDER BY listing_id ASC
  LOOP
    SELECT * INTO v_hold FROM public.addon_stock_holds
    WHERE payment_id = v_pay.id AND listing_id = v_item.listing_id AND hold_status = 'active' AND expires_at > v_now
    FOR UPDATE;

    IF v_hold.id IS NOT NULL THEN
      UPDATE public.addon_stock_holds SET hold_status = 'consumed', consumed_at = v_now WHERE id = v_hold.id;
      UPDATE public.addon_listings
      SET held_qty = GREATEST(0, held_qty - v_hold.quantity),
          confirmed_qty = confirmed_qty + v_item.quantity
      WHERE id = v_item.listing_id;
    ELSE
      -- Reacquired after hold expiry
      UPDATE public.addon_listings
      SET confirmed_qty = confirmed_qty + v_item.quantity
      WHERE id = v_item.listing_id;
    END IF;

    v_items_snap := v_items_snap || jsonb_build_array(jsonb_build_object(
      'listing_id', v_item.listing_id,
      'dish_name', v_item.dish_name,
      'meal_category', v_item.meal_category,
      'portion_size', v_item.portion_size,
      'quantity', v_item.quantity,
      'unit_price_paise', v_item.unit_price_paise,
      'subtotal_paise', v_item.subtotal_paise
    ));
  END LOOP;

  UPDATE public.addon_payments
  SET payment_status = 'verified', verified_by = v_admin_id, verified_at = v_now, paid_at = COALESCE(paid_at, v_now), exception_status = 'none'
  WHERE id = v_pay.id RETURNING * INTO v_pay;

  UPDATE public.addon_reservations
  SET status = 'confirmed', admin_reason = COALESCE(NULLIF(trim(COALESCE(p_admin_note, '')), ''), admin_reason)
  WHERE id = v_res.id RETURNING * INTO v_res;

  v_rcpt_no := public._next_addon_receipt_number((v_now AT TIME ZONE 'Asia/Kolkata')::date);

  INSERT INTO public.addon_receipts (
    receipt_number, committee_name, reservation_id, payment_id, user_id,
    holder_name, holder_roll_no, total_amount_paise, payment_reference,
    serving_date, collection_window, items_snapshot
  )
  VALUES (
    v_rcpt_no, 'Student-Run Mess Committee, BASEU', v_res.id, v_pay.id, v_res.user_id,
    COALESCE(v_res.customer_name, 'BASEU Resident'), COALESCE(v_res.customer_reg_no, 'N/A'),
    v_res.total_amount_paise, v_pay.upi_utr, v_res.serving_date,
    to_char(v_res.collection_starts_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM') || ' – ' ||
      to_char(v_res.collection_ends_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM "IST"'),
    v_items_snap
  )
  RETURNING * INTO v_rcpt;

  INSERT INTO public.addon_qr_tickets (
    ticket_code, qr_token, reservation_id, original_reservation_id, owner_id,
    holder_name_snapshot, holder_reg_no_snapshot, is_transferred_portion,
    items_summary, serving_date, collection_starts_at, collection_ends_at, status
  )
  VALUES (
    'TKT-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
    encode(extensions.gen_random_bytes(24), 'hex'),
    v_res.id, v_res.id, v_res.user_id,
    v_res.customer_name, v_res.customer_reg_no, FALSE,
    v_items_snap, v_res.serving_date, v_res.collection_starts_at, v_res.collection_ends_at, 'active'
  )
  RETURNING * INTO v_tkt;

  INSERT INTO public.addon_audit_logs (actor_id, action, target_table, related_id, reason, new_value)
  VALUES (v_admin_id, 'verify_manual_upi', 'addon_payments', v_pay.id, p_admin_note, jsonb_build_object('ticket_code', v_tkt.ticket_code, 'receipt_number', v_rcpt.receipt_number));

  IF v_res.user_id IS NOT NULL THEN
    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_res.user_id,
      'addon_order_confirmed',
      'Add-on Order Confirmed (' || v_res.reservation_code || ')',
      'Payment verified (UTR: ' || v_pay.upi_utr || '). Your digital collection QR ticket (' || v_tkt.ticket_code || ') is ready.'
    );
  END IF;

  RETURN jsonb_build_object(
    'status', 'verified',
    'qr_issued', TRUE,
    'ticket_code', v_tkt.ticket_code,
    'receipt_number', v_rcpt.receipt_number,
    'reservation_code', v_res.reservation_code
  );
END;
$$;

-- 10. Staff-Scoped Kitchen Preparation Summary (NO payment screenshots or financial PII)
CREATE OR REPLACE FUNCTION public.addon_staff_get_kitchen_summary(
  p_serving_date DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_date DATE := COALESCE(p_serving_date, (now() AT TIME ZONE 'Asia/Kolkata')::date);
  v_dishes JSONB;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_addon_collection_operator() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required.' USING ERRCODE = '42501';
  END IF;

  PERFORM public.addon_release_expired_holds();

  SELECT COALESCE(jsonb_agg(row_to_json(d) ORDER BY d.collection_starts_at ASC, d.dish_name ASC), '[]'::jsonb)
  INTO v_dishes
  FROM (
    SELECT
      al.id AS listing_id,
      al.dish_name,
      al.meal_category,
      al.dietary_category,
      al.portion_size,
      al.total_stock,
      al.confirmed_qty,
      al.held_qty,
      GREATEST(0, al.total_stock - al.confirmed_qty - al.held_qty) AS remaining_stock,
      al.collection_starts_at,
      al.collection_ends_at,
      COALESCE((
        SELECT SUM((it->>'quantity')::int)
        FROM public.addon_qr_tickets t, jsonb_array_elements(t.items_summary) it
        WHERE t.serving_date = v_date
          AND t.status = 'collected'
          AND (it->>'listing_id')::uuid = al.id
      ), 0)::int AS collected_qty
    FROM public.addon_listings al
    WHERE al.serving_date = v_date AND al.status IN ('published', 'unpublished')
  ) d;

  RETURN jsonb_build_object(
    'serving_date', v_date,
    'dishes', v_dishes
  );
END;
$$;

-- 11. Serving List RPC (separates Confirmed Paid vs Pending Verification)
CREATE OR REPLACE FUNCTION public.addon_admin_get_serving_list(
  p_serving_date DATE DEFAULT NULL,
  p_include_pending BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_date DATE := COALESCE(p_serving_date, (now() AT TIME ZONE 'Asia/Kolkata')::date);
  v_rows JSONB;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may export serving lists.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(s) ORDER BY s.dish_name ASC, s.reservation_code ASC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      r.reservation_code,
      COALESCE(r.customer_name, 'BASEU Resident') AS customer_name,
      ri.dish_name,
      ri.quantity,
      ri.meal_category,
      r.status AS order_status,
      COALESCE(p.payment_status, 'verified') AS payment_status,
      (r.status IN ('confirmed', 'collected')) AS is_guaranteed_fulfilment,
      (r.status = 'collected') AS is_collected,
      r.collection_starts_at,
      r.collection_ends_at
    FROM public.addon_reservations r
    JOIN public.addon_reservation_items ri ON ri.reservation_id = r.id
    LEFT JOIN public.addon_payments p ON p.id = r.payment_id
    WHERE r.serving_date = v_date
      AND (
        r.status IN ('confirmed', 'collected')
        OR (COALESCE(p_include_pending, FALSE) AND r.status = 'pending_payment')
      )
  ) s;

  RETURN jsonb_build_object('serving_date', v_date, 'include_pending', COALESCE(p_include_pending, FALSE), 'rows', v_rows);
END;
$$;

-- 12. Ensure student_notifications check includes new Phase 4 add-on notifications
ALTER TABLE public.student_notifications
  DROP CONSTRAINT IF EXISTS student_notifications_notification_type_check;

ALTER TABLE public.student_notifications
  ADD CONSTRAINT student_notifications_notification_type_check
  CHECK (notification_type IN (
    'reduction_submitted',
    'reduction_approved',
    'reduction_rejected',
    'reduction_cancelled',
    'reduction_cancelled_by_student',
    'reduction_cancelled_by_admin',
    'reduction_conflict_detected',
    'reduction_conflict_resolved',
    'reduction_credit_finalized',
    'reduction_credit_applied',
    'cancellation_requested',
    'cancellation_approved',
    'cancellation_denied',
    'cancellation_rejected',
    'attendance_adjustment',
    'monthly_bill_generated',
    'monthly_statement_ready',
    'representative_benefit_applied',
    'settlement_failed',
    'payment_submitted',
    'payment_verified',
    'payment_pending_verification',
    'payment_correction_required',
    'payment_rejected',
    'payment_corrected',
    'payment_refunded',
    'refund_initiated',
    'refund_completed',
    'fee_configuration_changed',
    'addon_booking_confirmed',
    'addon_payment_verified',
    'addon_booking_deadline',
    'addon_collection_approaching',
    'addon_collected',
    'addon_transfer_requested',
    'addon_transfer_accepted',
    'addon_transfer_rejected',
    'addon_transfer_withdrawn',
    'addon_transfer_expired',
    'addon_date_change_proposed',
    'addon_cancelled',
    'addon_refund_updated',
    'addon_listing_cancelled',
    'addon_refund_processed',
    'addon_order_submitted',
    'addon_order_confirmed',
    'addon_late_conflict'
  ));

-- 12b. Admin Resolution of Open Payment Exceptions (Fulfil w/ stock increase / Refund / Dismiss)
CREATE OR REPLACE FUNCTION public.addon_admin_resolve_payment_exception(
  p_payment_id UUID,
  p_resolution TEXT,
  p_note TEXT,
  p_refund_ref TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_pay public.addon_payments;
  v_res public.addon_reservations;
  v_item RECORD;
  v_listing public.addon_listings;
  v_shortfall INTEGER;
  v_clean_note TEXT := NULLIF(trim(COALESCE(p_note, '')), '');
  v_items_snap JSONB := '[]'::jsonb;
  v_rcpt_no TEXT;
  v_tkt public.addon_qr_tickets;
  v_now TIMESTAMPTZ := now();
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Only active admins may resolve add-on payment exceptions.' USING ERRCODE = '42501';
  END IF;

  IF p_resolution NOT IN ('increase_stock_and_fulfil', 'mark_refund_completed', 'dismiss_with_note') THEN
    RAISE EXCEPTION 'Invalid exception resolution action.' USING ERRCODE = '22023';
  END IF;

  IF v_clean_note IS NULL OR char_length(v_clean_note) < 5 THEN
    RAISE EXCEPTION 'Mandatory resolution note (min 5 characters) required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_pay FROM public.addon_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_res FROM public.addon_reservations WHERE payment_id = v_pay.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reservation not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_pay.exception_status <> 'open' THEN
    RAISE EXCEPTION 'Payment does not have an open exception (status: %).', v_pay.exception_status USING ERRCODE = '22023';
  END IF;

  IF p_resolution = 'dismiss_with_note' THEN
    UPDATE public.addon_payments
    SET exception_status = 'resolved_dismissed', exception_note = v_clean_note
    WHERE id = v_pay.id;

    INSERT INTO public.addon_audit_logs (actor_id, action, target_table, related_id, reason)
    VALUES (v_admin_id, 'dismiss_payment_exception', 'addon_payments', v_pay.id, v_clean_note);

    RETURN jsonb_build_object('status', 'resolved_dismissed', 'payment_id', v_pay.id);
  END IF;

  IF p_resolution = 'mark_refund_completed' THEN
    IF v_res.user_id IS NOT NULL THEN
      INSERT INTO public.addon_refunds (
        payment_id, reservation_id, user_id, resolution_type,
        refund_amount_paise, reason, status, reference_no, created_by
      )
      VALUES (
        v_pay.id, v_res.id, v_res.user_id, 'manual_refund',
        v_pay.amount_paise, v_clean_note, 'completed',
        NULLIF(trim(COALESCE(p_refund_ref, '')), ''), v_admin_id
      );
    END IF;

    UPDATE public.addon_payments
    SET payment_status = 'refunded', exception_status = 'resolved_refunded', exception_note = v_clean_note
    WHERE id = v_pay.id;

    UPDATE public.addon_reservations
    SET status = 'cancelled', admin_reason = 'Refunded exception: ' || v_clean_note
    WHERE id = v_res.id;

    INSERT INTO public.addon_audit_logs (actor_id, action, target_table, related_id, reason, new_value)
    VALUES (v_admin_id, 'refund_payment_exception', 'addon_payments', v_pay.id, v_clean_note, jsonb_build_object('refund_ref', p_refund_ref));

    RETURN jsonb_build_object('status', 'resolved_refunded', 'payment_id', v_pay.id);
  END IF;

  -- p_resolution = 'increase_stock_and_fulfil': explicitly raise stock to cover shortfall, then issue QR
  FOR v_item IN
    SELECT * FROM public.addon_reservation_items WHERE reservation_id = v_res.id ORDER BY listing_id ASC
  LOOP
    SELECT * INTO v_listing FROM public.addon_listings WHERE id = v_item.listing_id FOR UPDATE;
    v_shortfall := GREATEST(0, (v_listing.confirmed_qty + v_listing.held_qty + v_item.quantity) - v_listing.total_stock);
    UPDATE public.addon_listings
    SET total_stock = total_stock + v_shortfall,
        confirmed_qty = confirmed_qty + v_item.quantity
    WHERE id = v_item.listing_id;

    v_items_snap := v_items_snap || jsonb_build_array(jsonb_build_object(
      'listing_id', v_item.listing_id, 'dish_name', v_item.dish_name,
      'meal_category', v_item.meal_category, 'portion_size', v_item.portion_size,
      'quantity', v_item.quantity, 'unit_price_paise', v_item.unit_price_paise,
      'subtotal_paise', v_item.subtotal_paise
    ));
  END LOOP;

  UPDATE public.addon_payments
  SET payment_status = 'verified', exception_status = 'resolved_fulfilled', exception_note = v_clean_note,
      verified_by = v_admin_id, verified_at = v_now, paid_at = COALESCE(paid_at, v_now)
  WHERE id = v_pay.id;

  UPDATE public.addon_reservations SET status = 'confirmed', admin_reason = v_clean_note WHERE id = v_res.id;

  v_rcpt_no := public._next_addon_receipt_number((v_now AT TIME ZONE 'Asia/Kolkata')::date);
  INSERT INTO public.addon_receipts (
    receipt_number, committee_name, reservation_id, payment_id, user_id,
    holder_name, holder_roll_no, total_amount_paise, payment_reference,
    serving_date, collection_window, items_snapshot
  )
  VALUES (
    v_rcpt_no, 'Student-Run Mess Committee, BASEU', v_res.id, v_pay.id, v_res.user_id,
    COALESCE(v_res.customer_name, 'BASEU Resident'), COALESCE(v_res.customer_reg_no, 'N/A'),
    v_res.total_amount_paise, COALESCE(v_pay.upi_utr, 'EXC-' || v_res.reservation_code), v_res.serving_date,
    to_char(v_res.collection_starts_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM') || ' – ' ||
      to_char(v_res.collection_ends_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM "IST"'),
    v_items_snap
  );

  INSERT INTO public.addon_qr_tickets (
    ticket_code, qr_token, reservation_id, original_reservation_id, owner_id,
    holder_name_snapshot, holder_reg_no_snapshot, is_transferred_portion,
    items_summary, serving_date, collection_starts_at, collection_ends_at, status
  )
  VALUES (
    'TKT-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
    encode(extensions.gen_random_bytes(24), 'hex'),
    v_res.id, v_res.id, v_res.user_id,
    v_res.customer_name, v_res.customer_reg_no, FALSE,
    v_items_snap, v_res.serving_date, v_res.collection_starts_at, v_res.collection_ends_at, 'active'
  )
  RETURNING * INTO v_tkt;

  INSERT INTO public.addon_audit_logs (actor_id, action, target_table, related_id, reason, new_value)
  VALUES (v_admin_id, 'fulfil_payment_exception', 'addon_payments', v_pay.id, v_clean_note, jsonb_build_object('ticket_code', v_tkt.ticket_code, 'receipt_number', v_rcpt_no));

  RETURN jsonb_build_object('status', 'resolved_fulfilled', 'qr_issued', TRUE, 'ticket_code', v_tkt.ticket_code, 'receipt_number', v_rcpt_no);
END;
$$;

-- 12c. Upgrade public_list_published_addons to include payment mode, safe UPI display metadata, and hide paused items
CREATE OR REPLACE FUNCTION public.public_list_published_addons()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.portal_settings;
  v_today DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_max_date DATE;
  v_listings JSONB;
BEGIN
  PERFORM public.addon_release_expired_holds();

  SELECT * INTO v_settings FROM public.portal_settings WHERE id = 1;
  v_max_date := v_today + COALESCE(v_settings.addon_visibility_days, 14);

  IF NOT COALESCE(v_settings.addon_public_ordering_enabled, TRUE) THEN
    RETURN jsonb_build_object(
      'public_ordering_enabled', FALSE,
      'limited_threshold', COALESCE(v_settings.addon_limited_stock_threshold, 10),
      'addon_payment_mode', COALESCE(v_settings.addon_payment_mode, 'neither'),
      'listings', '[]'::jsonb
    );
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', l.id,
    'dish_id', l.dish_id,
    'dish_name', l.dish_name,
    'description', l.description,
    'ingredients', l.ingredients,
    'allergens', l.allergens,
    'portion_size', l.portion_size,
    'dietary_category', l.dietary_category,
    'meal_category', l.meal_category,
    'serving_date', l.serving_date,
    'image_url', l.image_url,
    'price_paise', l.price_paise,
    'total_stock', l.total_stock,
    'confirmed_qty', l.confirmed_qty,
    'held_qty', l.held_qty,
    'limited_threshold', l.limited_threshold,
    'booking_opens_at', l.booking_opens_at,
    'booking_closes_at', l.booking_closes_at,
    'collection_starts_at', l.collection_starts_at,
    'collection_ends_at', l.collection_ends_at,
    'status', l.status,
    'version', l.version,
    'special_instructions', l.special_instructions,
    'allowed_payment_mode', l.allowed_payment_mode
  ) ORDER BY l.serving_date ASC, l.meal_category ASC, l.dish_name ASC), '[]'::jsonb)
  INTO v_listings
  FROM public.addon_listings l
  WHERE l.status = 'published'
    AND COALESCE(l.pause_new_orders, FALSE) = FALSE
    AND l.serving_date >= v_today
    AND l.serving_date <= v_max_date
    AND l.booking_closes_at >= now();

  RETURN jsonb_build_object(
    'public_ordering_enabled', TRUE,
    'limited_threshold', COALESCE(v_settings.addon_limited_stock_threshold, 10),
    'addon_payment_mode', COALESCE(v_settings.addon_payment_mode, 'neither'),
    'addon_payment_destination_id', COALESCE(v_settings.addon_payment_destination_id, 'baseu_addon_primary'),
    'addon_upi_recipient_name', CASE WHEN COALESCE(v_settings.addon_payment_mode, 'neither') IN ('manual_upi_only', 'both') THEN v_settings.addon_upi_recipient_name ELSE NULL END,
    'addon_upi_id', CASE WHEN COALESCE(v_settings.addon_payment_mode, 'neither') IN ('manual_upi_only', 'both') THEN v_settings.addon_upi_id ELSE NULL END,
    'addon_upi_qr_storage_path', CASE WHEN COALESCE(v_settings.addon_payment_mode, 'neither') IN ('manual_upi_only', 'both') THEN v_settings.addon_upi_qr_storage_path ELSE NULL END,
    'addon_payment_instructions', CASE WHEN COALESCE(v_settings.addon_payment_mode, 'neither') IN ('manual_upi_only', 'both') THEN v_settings.addon_payment_instructions ELSE NULL END,
    'listings', v_listings
  );
END;
$$;

-- 13. Explicit RPC Permissions
REVOKE ALL ON FUNCTION public.addon_admin_upsert_dish(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.addon_admin_archive_dish(UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.addon_admin_upsert_faculty(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.addon_admin_update_payment_settings(TEXT, TEXT, TEXT, TEXT, TEXT, TIME) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.addon_admin_duplicate_listing(UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.addon_admin_verify_manual_payment(UUID, TEXT, INTEGER, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.addon_admin_resolve_payment_exception(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.addon_staff_get_kitchen_summary(DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.addon_admin_get_serving_list(DATE, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.addon_submit_manual_upi_payment(JSONB, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.addon_admin_upsert_dish(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.addon_admin_archive_dish(UUID, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.addon_admin_upsert_faculty(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.addon_admin_update_payment_settings(TEXT, TEXT, TEXT, TEXT, TEXT, TIME) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.addon_admin_duplicate_listing(UUID, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.addon_admin_verify_manual_payment(UUID, TEXT, INTEGER, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.addon_admin_resolve_payment_exception(UUID, TEXT, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.addon_staff_get_kitchen_summary(DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.addon_admin_get_serving_list(DATE, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.addon_submit_manual_upi_payment(JSONB, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.public_list_published_addons() TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
