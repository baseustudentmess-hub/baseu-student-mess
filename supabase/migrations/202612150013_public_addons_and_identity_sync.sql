-- ============================================================================
-- Student-Run Mess Committee, BASEU — Migration 0013
-- Public Permanent Ordering (/addons), Date-wise Single Checkout Constraint,
-- Automatic BASEU Identity Association, External Customer Lookup Rate Limiting,
-- and Strict Reception QR vs Order Ticket QR Separation.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Public Ordering Availability Flag & Nullable User Support
-- ----------------------------------------------------------------------------
ALTER TABLE public.portal_settings
  ADD COLUMN IF NOT EXISTS addon_public_ordering_enabled BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE public.addon_payments
  ALTER COLUMN user_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS customer_category TEXT NOT NULL DEFAULT 'baseu_student'
    CHECK (customer_category IN ('baseu_student', 'baseu_teacher', 'external')),
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS customer_reg_no TEXT,
  ADD COLUMN IF NOT EXISTS order_source TEXT NOT NULL DEFAULT 'portal'
    CHECK (order_source IN ('portal', 'public_page', 'admin_manual'));

ALTER TABLE public.addon_reservations
  ALTER COLUMN user_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS customer_category TEXT NOT NULL DEFAULT 'baseu_student'
    CHECK (customer_category IN ('baseu_student', 'baseu_teacher', 'external')),
  ADD COLUMN IF NOT EXISTS order_source TEXT NOT NULL DEFAULT 'portal'
    CHECK (order_source IN ('portal', 'public_page', 'admin_manual')),
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS customer_reg_no TEXT,
  ADD COLUMN IF NOT EXISTS identity_match_status TEXT NOT NULL DEFAULT 'verified_account'
    CHECK (identity_match_status IN ('verified_account', 'flagged_review', 'external_guest')),
  ADD COLUMN IF NOT EXISTS identity_flag_reason TEXT,
  ADD COLUMN IF NOT EXISTS access_code_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_addon_reservations_category_source
  ON public.addon_reservations (customer_category, order_source, serving_date DESC);

ALTER TABLE public.addon_stock_holds
  ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE public.addon_receipts
  ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE public.addon_qr_tickets
  ALTER COLUMN owner_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS holder_name_snapshot TEXT,
  ADD COLUMN IF NOT EXISTS holder_reg_no_snapshot TEXT;

ALTER TABLE public.addon_refunds
  ALTER COLUMN user_id DROP NOT NULL;

-- Backfill customer_name / customer_category cleanly for existing rows where needed
UPDATE public.addon_reservations r
SET customer_name = COALESCE(r.customer_name, p.full_name),
    customer_reg_no = COALESCE(r.customer_reg_no, p.student_roll_no),
    customer_category = CASE WHEN p.role = 'teacher' THEN 'baseu_teacher' ELSE 'baseu_student' END
FROM public.profiles p
WHERE r.user_id = p.id
  AND (r.customer_name IS NULL OR r.customer_reg_no IS NULL);

-- ----------------------------------------------------------------------------
-- 2. Rate-Limiting Log Table for External Order Lookup (Server-Only)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.addon_public_lookup_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_key TEXT NOT NULL,
  order_code TEXT NOT NULL,
  succeeded BOOLEAN NOT NULL DEFAULT FALSE,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_addon_lookup_rate_client
  ON public.addon_public_lookup_attempts (client_key, attempted_at DESC);
CREATE INDEX IF NOT EXISTS idx_addon_lookup_rate_order
  ON public.addon_public_lookup_attempts (order_code, attempted_at DESC);

ALTER TABLE public.addon_public_lookup_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.addon_public_lookup_attempts FROM anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Public Read-Only Add-on Discovery RPC (/addons permanent page)
-- Returns ONLY non-PII dish metadata for active published dates.
-- Never returns draft, unpublished, cancelled, or expired booking listings.
-- ----------------------------------------------------------------------------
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
      'listings', '[]'::jsonb
    );
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', l.id,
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
    'version', l.version
  ) ORDER BY l.serving_date ASC, l.meal_category ASC, l.dish_name ASC), '[]'::jsonb)
  INTO v_listings
  FROM public.addon_listings l
  WHERE l.status = 'published'
    AND l.serving_date >= v_today
    AND l.serving_date <= v_max_date
    AND l.booking_closes_at >= now();

  RETURN jsonb_build_object(
    'public_ordering_enabled', TRUE,
    'limited_threshold', COALESCE(v_settings.addon_limited_stock_threshold, 10),
    'listings', v_listings
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.public_list_published_addons() TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 4. Update Admin Settings RPC (adds public ordering toggle cleanly)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.addon_admin_update_settings(INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, BOOLEAN, BOOLEAN);

CREATE OR REPLACE FUNCTION public.addon_admin_update_settings(
  p_visibility_days INTEGER,
  p_cart_expiry_minutes INTEGER,
  p_limited_threshold INTEGER,
  p_booking_reminder_minutes INTEGER,
  p_collection_reminder_minutes INTEGER,
  p_notifications_in_app BOOLEAN,
  p_notifications_email BOOLEAN,
  p_public_ordering_enabled BOOLEAN DEFAULT TRUE
)
RETURNS public.portal_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_updated public.portal_settings;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: admin access required.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.portal_settings
  SET
    addon_visibility_days = p_visibility_days,
    addon_cart_expiry_minutes = p_cart_expiry_minutes,
    addon_limited_stock_threshold = p_limited_threshold,
    addon_booking_reminder_minutes = p_booking_reminder_minutes,
    addon_collection_reminder_minutes = p_collection_reminder_minutes,
    addon_notifications_in_app = COALESCE(p_notifications_in_app, TRUE),
    addon_notifications_email = COALESCE(p_notifications_email, FALSE),
    addon_public_ordering_enabled = COALESCE(p_public_ordering_enabled, TRUE)
  WHERE id = 1
  RETURNING * INTO v_updated;

  INSERT INTO public.addon_audit_logs (actor_id, action, target_table, related_id, reason, new_value)
  VALUES (
    v_admin_id,
    'update_addon_settings',
    'portal_settings',
    NULL,
    'Updated Add-on portal & permanent public ordering configuration',
    jsonb_build_object(
      'visibility_days', p_visibility_days,
      'cart_expiry_minutes', p_cart_expiry_minutes,
      'limited_threshold', p_limited_threshold,
      'public_ordering_enabled', COALESCE(p_public_ordering_enabled, TRUE)
    )
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Enforce Single-Serving-Date Cart Rule on Portal Carts
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.addon_upsert_cart_item(
  p_listing_id UUID,
  p_quantity INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_listing public.addon_listings;
  v_cart public.addon_carts;
  v_exp_mins INTEGER := 30;
  v_available INTEGER;
  v_other_date DATE;
  v_item public.addon_cart_items;
BEGIN
  IF v_uid IS NULL OR NOT public.is_eligible_addon_booker() THEN
    RAISE EXCEPTION 'Only registered BASEU students and teachers can manage an add-on cart.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public.addon_release_expired_holds();

  SELECT COALESCE(addon_cart_expiry_minutes, 30) INTO v_exp_mins
  FROM public.portal_settings WHERE id = 1;

  INSERT INTO public.addon_carts (user_id, expires_at)
  VALUES (v_uid, now() + make_interval(mins => v_exp_mins))
  ON CONFLICT (user_id)
  DO UPDATE SET expires_at = now() + make_interval(mins => v_exp_mins)
  RETURNING * INTO v_cart;

  IF p_quantity <= 0 THEN
    DELETE FROM public.addon_cart_items
    WHERE cart_id = v_cart.id AND listing_id = p_listing_id;
    RETURN jsonb_build_object('cart_id', v_cart.id, 'removed', TRUE);
  END IF;

  SELECT * INTO v_listing FROM public.addon_listings WHERE id = p_listing_id;
  IF NOT FOUND OR v_listing.status <> 'published' THEN
    RAISE EXCEPTION 'This add-on dish is no longer available.' USING ERRCODE = '22023';
  END IF;

  -- Enforce strict date-wise cart separation (one serving date per checkout)
  SELECT ci.snapshot_serving_date INTO v_other_date
  FROM public.addon_cart_items ci
  WHERE ci.cart_id = v_cart.id
    AND ci.listing_id <> p_listing_id
    AND ci.snapshot_serving_date <> v_listing.serving_date
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Your cart already has dishes for %. Separate serving dates require separate checkouts — clear or finish that cart first.',
      to_char(v_other_date, 'DD Mon YYYY')
      USING ERRCODE = '22023';
  END IF;

  IF now() < v_listing.booking_opens_at OR now() > v_listing.booking_closes_at THEN
    RAISE EXCEPTION 'Booking window is closed for %.', v_listing.dish_name USING ERRCODE = '22023';
  END IF;

  v_available := v_listing.total_stock - v_listing.confirmed_qty - v_listing.held_qty;
  IF v_available <= 0 THEN
    RAISE EXCEPTION '% is SOLD OUT (0 plates remaining).', v_listing.dish_name USING ERRCODE = '22023';
  END IF;

  IF p_quantity > v_available THEN
    RAISE EXCEPTION 'Only % plate(s) remaining for %.', v_available, v_listing.dish_name USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.addon_cart_items (
    cart_id, user_id, listing_id, quantity, snapshot_version, snapshot_price_paise,
    snapshot_dish_name, snapshot_serving_date, snapshot_meal_category,
    snapshot_collection_starts_at, snapshot_collection_ends_at
  )
  VALUES (
    v_cart.id, v_uid, v_listing.id, p_quantity, v_listing.version, v_listing.price_paise,
    v_listing.dish_name, v_listing.serving_date, v_listing.meal_category,
    v_listing.collection_starts_at, v_listing.collection_ends_at
  )
  ON CONFLICT (cart_id, listing_id)
  DO UPDATE SET
    quantity = EXCLUDED.quantity,
    snapshot_version = EXCLUDED.snapshot_version,
    snapshot_price_paise = EXCLUDED.snapshot_price_paise,
    snapshot_dish_name = EXCLUDED.snapshot_dish_name,
    snapshot_serving_date = EXCLUDED.snapshot_serving_date,
    snapshot_meal_category = EXCLUDED.snapshot_meal_category,
    snapshot_collection_starts_at = EXCLUDED.snapshot_collection_starts_at,
    snapshot_collection_ends_at = EXCLUDED.snapshot_collection_ends_at
  RETURNING * INTO v_item;

  RETURN jsonb_build_object('cart', row_to_json(v_cart), 'item', row_to_json(v_item));
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Extend Checkout Hold & Payment Confirmation for Public Page Orders
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.addon_create_checkout_hold(UUID, TEXT, TEXT, TEXT, UUID, TEXT, JSONB);

CREATE OR REPLACE FUNCTION public.addon_create_checkout_hold(
  p_user_id UUID,
  p_provider TEXT,
  p_order_id TEXT,
  p_booking_type TEXT DEFAULT 'standard',
  p_admin_id UUID DEFAULT NULL,
  p_admin_reason TEXT DEFAULT NULL,
  p_items_override JSONB DEFAULT NULL,
  p_customer_category TEXT DEFAULT 'baseu_student',
  p_order_source TEXT DEFAULT 'portal',
  p_customer_name TEXT DEFAULT NULL,
  p_customer_reg_no TEXT DEFAULT NULL,
  p_identity_match_status TEXT DEFAULT 'verified_account',
  p_identity_flag_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
  v_item RECORD;
  v_profile public.profiles;
  v_total_paise INTEGER := 0;
  v_pay public.addon_payments;
  v_res public.addon_reservations;
  v_seq BIGINT;
  v_code TEXT;
  v_serving_date DATE;
  v_distinct_dates INTEGER;
  v_col_start TIMESTAMPTZ;
  v_col_end TIMESTAMPTZ;
  v_hold_exp TIMESTAMPTZ := now() + INTERVAL '5 minutes';
  v_eff_name TEXT;
  v_eff_reg TEXT;
  v_eff_cat TEXT := COALESCE(p_customer_category, 'baseu_student');
  v_eff_source TEXT := COALESCE(p_order_source, 'portal');
  v_eff_match TEXT := COALESCE(p_identity_match_status, 'verified_account');
BEGIN
  IF v_jwt_role <> 'service_role' AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Restricted to trusted server functions.' USING ERRCODE = '42501';
  END IF;

  PERFORM public.addon_release_expired_holds();

  IF p_user_id IS NOT NULL THEN
    SELECT * INTO v_profile FROM public.profiles WHERE id = p_user_id;
    v_eff_name := COALESCE(NULLIF(trim(COALESCE(p_customer_name, '')), ''), v_profile.full_name);
    v_eff_reg := COALESCE(NULLIF(trim(COALESCE(p_customer_reg_no, '')), ''), v_profile.student_roll_no);
    IF p_customer_category IS NULL AND v_profile.role = 'teacher' THEN
      v_eff_cat := 'baseu_teacher';
    END IF;
  ELSE
    v_eff_name := NULLIF(trim(COALESCE(p_customer_name, '')), '');
    v_eff_reg := NULLIF(trim(COALESCE(p_customer_reg_no, '')), '');
  END IF;

  IF v_eff_name IS NULL THEN
    RAISE EXCEPTION 'Customer full name is required.' USING ERRCODE = '22023';
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _tmp_checkout_lines (
    listing_id UUID,
    quantity INTEGER
  ) ON COMMIT DROP;
  TRUNCATE _tmp_checkout_lines;

  IF p_items_override IS NOT NULL THEN
    INSERT INTO _tmp_checkout_lines (listing_id, quantity)
    SELECT (el->>'listing_id')::uuid, (el->>'quantity')::integer
    FROM jsonb_array_elements(p_items_override) el;
  ELSE
    IF p_user_id IS NULL THEN
      RAISE EXCEPTION 'Items payload is required for public checkout.' USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.addon_carts WHERE user_id = p_user_id AND expires_at > now()
    ) THEN
      RAISE EXCEPTION 'Your cart has expired. Please re-add your items cleanly.' USING ERRCODE = '22023';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.addon_cart_items ci
      JOIN public.addon_listings l ON l.id = ci.listing_id
      WHERE ci.user_id = p_user_id
        AND (ci.snapshot_version <> l.version OR ci.snapshot_price_paise <> l.price_paise)
    ) THEN
      RAISE EXCEPTION 'Listing details changed since added to cart. Review and accept changes before checkout.'
        USING ERRCODE = '22023';
    END IF;

    INSERT INTO _tmp_checkout_lines (listing_id, quantity)
    SELECT listing_id, quantity FROM public.addon_cart_items WHERE user_id = p_user_id;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM _tmp_checkout_lines) THEN
    RAISE EXCEPTION 'No items in cart for checkout.' USING ERRCODE = '22023';
  END IF;

  -- Enforce strict date-wise single checkout
  SELECT COUNT(DISTINCT l.serving_date) INTO v_distinct_dates
  FROM _tmp_checkout_lines cl
  JOIN public.addon_listings l ON l.id = cl.listing_id;

  IF v_distinct_dates <> 1 THEN
    RAISE EXCEPTION 'Separate serving dates cannot be combined in a single checkout.' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN
    SELECT cl.listing_id, cl.quantity, l.*
    FROM _tmp_checkout_lines cl
    JOIN public.addon_listings l ON l.id = cl.listing_id
    ORDER BY cl.listing_id ASC
    FOR UPDATE OF l
  LOOP
    IF v_item.status <> 'published' THEN
      RAISE EXCEPTION '% is no longer published or available.', v_item.dish_name USING ERRCODE = '22023';
    END IF;
    IF p_booking_type = 'standard' AND (now() < v_item.booking_opens_at OR now() > v_item.booking_closes_at) THEN
      RAISE EXCEPTION 'Booking window has closed for %.', v_item.dish_name USING ERRCODE = '22023';
    END IF;
    IF (v_item.total_stock - v_item.confirmed_qty - v_item.held_qty) < v_item.quantity THEN
      RAISE EXCEPTION 'Insufficient stock for %: % plate(s) remaining.',
        v_item.dish_name, (v_item.total_stock - v_item.confirmed_qty - v_item.held_qty)
        USING ERRCODE = '22023';
    END IF;

    v_total_paise := v_total_paise + (v_item.price_paise * v_item.quantity);
    v_serving_date := COALESCE(v_serving_date, v_item.serving_date);
    v_col_start := COALESCE(LEAST(v_col_start, v_item.collection_starts_at), v_item.collection_starts_at);
    v_col_end := COALESCE(GREATEST(v_col_end, v_item.collection_ends_at), v_item.collection_ends_at);
  END LOOP;

  IF v_total_paise <= 0 THEN
    RAISE EXCEPTION 'Online payment total must exceed ₹0.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.addon_payments (
    user_id, amount_paise, currency, gateway_provider, gateway_order_id, payment_status,
    customer_category, customer_name, customer_reg_no, order_source
  )
  VALUES (
    p_user_id, v_total_paise, 'INR', p_provider, p_order_id, 'initiated',
    v_eff_cat, v_eff_name, v_eff_reg, v_eff_source
  )
  RETURNING * INTO v_pay;

  -- Public orders always use unpredictable non-sequential reservation Order IDs
  IF v_eff_source = 'public_page' OR v_eff_cat = 'external' THEN
    v_code := 'ORD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  ELSE
    v_seq := nextval('public.addon_res_code_seq');
    v_code := 'ADD-RES-' || to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYYMMDD') || '-' || lpad(v_seq::text, 5, '0');
  END IF;

  INSERT INTO public.addon_reservations (
    reservation_code, user_id, payment_id, serving_date, collection_starts_at,
    collection_ends_at, total_amount_paise, status, booking_type, admin_reason, created_by_admin,
    customer_category, order_source, customer_name, customer_reg_no, identity_match_status, identity_flag_reason
  )
  VALUES (
    v_code, p_user_id, v_pay.id, v_serving_date, v_col_start, v_col_end,
    v_total_paise, 'pending_payment', COALESCE(p_booking_type, 'standard'), p_admin_reason, p_admin_id,
    v_eff_cat, v_eff_source, v_eff_name, v_eff_reg, v_eff_match, p_identity_flag_reason
  )
  RETURNING * INTO v_res;

  FOR v_item IN
    SELECT cl.listing_id, cl.quantity, l.dish_name, l.meal_category, l.portion_size, l.dietary_category, l.price_paise
    FROM _tmp_checkout_lines cl
    JOIN public.addon_listings l ON l.id = cl.listing_id
  LOOP
    INSERT INTO public.addon_reservation_items (
      reservation_id, listing_id, dish_name, meal_category, portion_size,
      dietary_category, quantity, unit_price_paise, subtotal_paise
    )
    VALUES (
      v_res.id, v_item.listing_id, v_item.dish_name, v_item.meal_category,
      v_item.portion_size, v_item.dietary_category, v_item.quantity,
      v_item.price_paise, v_item.price_paise * v_item.quantity
    );

    INSERT INTO public.addon_stock_holds (
      reservation_id, payment_id, listing_id, user_id, quantity, hold_status, expires_at
    )
    VALUES (
      v_res.id, v_pay.id, v_item.listing_id, p_user_id, v_item.quantity, 'active', v_hold_exp
    );

    UPDATE public.addon_listings
    SET held_qty = held_qty + v_item.quantity
    WHERE id = v_item.listing_id;
  END LOOP;

  RETURN jsonb_build_object(
    'payment_id', v_pay.id,
    'reservation_id', v_res.id,
    'reservation_code', v_res.reservation_code,
    'amount_paise', v_total_paise,
    'hold_expires_at', v_hold_exp
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.addon_confirm_paid_reservation(
  p_gateway_order_id TEXT,
  p_gateway_payment_id TEXT,
  p_gateway_signature TEXT DEFAULT NULL,
  p_gateway_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
  v_pay public.addon_payments;
  v_res public.addon_reservations;
  v_holder public.profiles;
  v_existing_receipt public.addon_receipts;
  v_hold RECORD;
  v_listing public.addon_listings;
  v_conflict BOOLEAN := FALSE;
  v_receipt_no TEXT;
  v_receipt public.addon_receipts;
  v_ticket public.addon_qr_tickets;
  v_items_json JSONB;
  v_tkt_seq BIGINT;
  v_holder_name TEXT;
  v_holder_roll TEXT;
BEGIN
  IF v_jwt_role <> 'service_role' AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Restricted to server functions.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_pay FROM public.addon_payments WHERE gateway_order_id = p_gateway_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Add-on payment order % not found.', p_gateway_order_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_res FROM public.addon_reservations WHERE payment_id = v_pay.id FOR UPDATE;

  IF v_pay.payment_status = 'verified' THEN
    SELECT * INTO v_existing_receipt FROM public.addon_receipts WHERE payment_id = v_pay.id;
    SELECT * INTO v_ticket FROM public.addon_qr_tickets WHERE reservation_id = v_res.id LIMIT 1;
    RETURN jsonb_build_object(
      'status', 'verified',
      'receipt', row_to_json(v_existing_receipt),
      'ticket', row_to_json(v_ticket),
      'reservation', row_to_json(v_res)
    );
  END IF;

  IF v_res.user_id IS NOT NULL THEN
    SELECT * INTO v_holder FROM public.profiles WHERE id = v_res.user_id;
  END IF;
  v_holder_name := COALESCE(v_holder.full_name, v_res.customer_name, 'External Customer');
  v_holder_roll := COALESCE(
    v_holder.student_roll_no,
    v_res.customer_reg_no,
    CASE
      WHEN v_res.customer_category = 'baseu_teacher' THEN 'BASEU-FACULTY'
      WHEN v_res.customer_category = 'baseu_student' THEN 'UNVERIFIED-REG'
      ELSE 'EXTERNAL'
    END
  );

  FOR v_hold IN
    SELECT * FROM public.addon_stock_holds
    WHERE reservation_id = v_res.id
    ORDER BY listing_id ASC
    FOR UPDATE
  LOOP
    SELECT * INTO v_listing FROM public.addon_listings WHERE id = v_hold.listing_id FOR UPDATE;
    IF v_hold.hold_status <> 'active' THEN
      IF (v_listing.total_stock - v_listing.confirmed_qty - v_listing.held_qty) < v_hold.quantity THEN
        v_conflict := TRUE;
      END IF;
    END IF;
  END LOOP;

  IF v_conflict THEN
    UPDATE public.addon_payments
    SET payment_status = 'late_conflict',
        gateway_payment_id = p_gateway_payment_id,
        gateway_signature = COALESCE(p_gateway_signature, gateway_signature),
        gateway_payload = COALESCE(p_gateway_payload, gateway_payload),
        paid_at = COALESCE(paid_at, now())
    WHERE id = v_pay.id;

    UPDATE public.addon_reservations
    SET status = 'payment_conflict',
        admin_reason = 'Payment captured after 5-minute hold expired with insufficient remaining stock; queued for admin refund/resolution.'
    WHERE id = v_res.id
    RETURNING * INTO v_res;

    IF v_res.user_id IS NOT NULL THEN
      INSERT INTO public.student_notifications (student_id, notification_type, title, message)
      VALUES (
        v_res.user_id,
        'addon_refund_updated',
        'Payment Received After Stock Expiry (' || v_res.reservation_code || ')',
        'Your payment for ' || v_res.reservation_code || ' succeeded after the 5-minute stock hold expired and remaining stock sold out. Student-Run Mess Committee, BASEU has flagged it for immediate resolution/refund.'
      );
    END IF;

    RETURN jsonb_build_object('status', 'late_conflict', 'reservation', row_to_json(v_res));
  END IF;

  FOR v_hold IN
    SELECT * FROM public.addon_stock_holds
    WHERE reservation_id = v_res.id
    ORDER BY listing_id ASC
    FOR UPDATE
  LOOP
    IF v_hold.hold_status = 'active' THEN
      UPDATE public.addon_listings
      SET held_qty = GREATEST(0, held_qty - v_hold.quantity),
          confirmed_qty = confirmed_qty + v_hold.quantity
      WHERE id = v_hold.listing_id;
    ELSE
      UPDATE public.addon_listings
      SET confirmed_qty = confirmed_qty + v_hold.quantity
      WHERE id = v_hold.listing_id;
    END IF;

    UPDATE public.addon_stock_holds
    SET hold_status = 'consumed',
        consumed_at = now()
    WHERE id = v_hold.id;
  END LOOP;

  UPDATE public.addon_payments
  SET payment_status = 'verified',
      gateway_payment_id = p_gateway_payment_id,
      gateway_signature = COALESCE(p_gateway_signature, gateway_signature),
      gateway_payload = COALESCE(p_gateway_payload, gateway_payload),
      paid_at = COALESCE(paid_at, now())
  WHERE id = v_pay.id;

  UPDATE public.addon_reservations
  SET status = 'confirmed'
  WHERE id = v_res.id
  RETURNING * INTO v_res;

  IF v_res.booking_type = 'standard' AND v_res.order_source = 'portal' AND v_res.user_id IS NOT NULL THEN
    DELETE FROM public.addon_cart_items WHERE user_id = v_res.user_id;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'listing_id', ri.listing_id,
    'dish_name', ri.dish_name,
    'meal_category', ri.meal_category,
    'portion_size', ri.portion_size,
    'quantity', ri.quantity,
    'unit_price_paise', ri.unit_price_paise,
    'subtotal_paise', ri.subtotal_paise
  )), '[]'::jsonb)
  INTO v_items_json
  FROM public.addon_reservation_items ri
  WHERE ri.reservation_id = v_res.id;

  v_receipt_no := public._next_addon_receipt_number((now() AT TIME ZONE 'Asia/Kolkata')::date);

  INSERT INTO public.addon_receipts (
    receipt_number, committee_name, reservation_id, payment_id, user_id,
    holder_name, holder_roll_no, total_amount_paise, payment_reference,
    serving_date, collection_window, items_snapshot
  )
  VALUES (
    v_receipt_no,
    'Student-Run Mess Committee, BASEU',
    v_res.id,
    v_pay.id,
    v_res.user_id,
    v_holder_name,
    v_holder_roll,
    v_pay.amount_paise,
    p_gateway_payment_id,
    v_res.serving_date,
    to_char(v_res.collection_starts_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM')
      || ' – ' || to_char(v_res.collection_ends_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM IST'),
    v_items_json
  )
  RETURNING * INTO v_receipt;

  v_tkt_seq := nextval('public.addon_tkt_code_seq');
  INSERT INTO public.addon_qr_tickets (
    ticket_code, reservation_id, original_reservation_id, owner_id,
    holder_name_snapshot, holder_reg_no_snapshot,
    is_transferred_portion, items_summary, serving_date, collection_starts_at, collection_ends_at
  )
  VALUES (
    'TKT-' || to_char(v_res.serving_date, 'YYYYMMDD') || '-' || lpad(v_tkt_seq::text, 5, '0'),
    v_res.id,
    v_res.id,
    v_res.user_id,
    v_holder_name,
    v_holder_roll,
    FALSE,
    v_items_json,
    v_res.serving_date,
    v_res.collection_starts_at,
    v_res.collection_ends_at
  )
  RETURNING * INTO v_ticket;

  IF v_res.user_id IS NOT NULL THEN
    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_res.user_id,
      'addon_booking_confirmed',
      'Add-on Confirmed · Receipt ' || v_receipt_no,
      'Reservation ' || v_res.reservation_code || ' (' || format('₹%s', (v_pay.amount_paise / 100)::text)
        || ') is confirmed for ' || to_char(v_res.serving_date, 'DD Mon YYYY') || '. Your QR ticket is ready.'
    );
  END IF;

  RETURN jsonb_build_object(
    'status', 'verified',
    'receipt', row_to_json(v_receipt),
    'ticket', row_to_json(v_ticket),
    'reservation', row_to_json(v_res)
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Update Cancel / Date-Change / Override / Reminders / Collection for NULL user_id
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.addon_admin_cancel_listing(
  p_listing_id UUID,
  p_reason TEXT,
  p_resolution_type TEXT DEFAULT 'automatic_refund',
  p_alternative_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_listing public.addon_listings;
  v_res RECORD;
  v_affected INTEGER := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  IF p_resolution_type NOT IN ('automatic_refund', 'manual_refund', 'alternative_item') THEN
    RAISE EXCEPTION 'Invalid resolution type.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_listing FROM public.addon_listings WHERE id = p_listing_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Listing not found.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.addon_listings
  SET status = 'cancelled',
      cancellation_reason = trim(COALESCE(p_reason, 'Cancelled by committee')),
      updated_by = v_admin_id
  WHERE id = p_listing_id;

  FOR v_res IN
    SELECT DISTINCT r.*, ri.subtotal_paise
    FROM public.addon_reservations r
    JOIN public.addon_reservation_items ri ON ri.reservation_id = r.id
    WHERE ri.listing_id = p_listing_id
      AND r.status IN ('confirmed', 'pending_payment')
    FOR UPDATE OF r
  LOOP
    IF v_res.payment_id IS NOT NULL THEN
      INSERT INTO public.addon_refunds (
        payment_id, reservation_id, user_id, resolution_type, refund_amount_paise,
        alternative_description, reason, status, created_by
      )
      VALUES (
        v_res.payment_id,
        v_res.id,
        v_res.user_id,
        p_resolution_type,
        CASE WHEN p_resolution_type = 'alternative_item' THEN 0 ELSE v_res.total_amount_paise END,
        p_alternative_note,
        trim(COALESCE(p_reason, 'Committee cancelled add-on')),
        'initiated',
        v_admin_id
      );
    END IF;

    UPDATE public.addon_reservations
    SET status = 'cancelled',
        admin_reason = trim(COALESCE(p_reason, 'Committee cancelled add-on'))
    WHERE id = v_res.id;

    UPDATE public.addon_qr_tickets
    SET status = 'cancelled'
    WHERE reservation_id = v_res.id AND status = 'active';

    IF v_res.user_id IS NOT NULL THEN
      INSERT INTO public.student_notifications (student_id, notification_type, title, message)
      VALUES (
        v_res.user_id,
        'addon_cancelled',
        'Add-on Cancelled: ' || v_listing.dish_name,
        v_listing.dish_name || ' (' || to_char(v_listing.serving_date, 'DD Mon') || ') was cancelled by Student-Run Mess Committee, BASEU. Resolution: '
          || replace(p_resolution_type, '_', ' ')
          || CASE WHEN p_alternative_note IS NOT NULL THEN ' (' || p_alternative_note || ')' ELSE '' END
      );
    END IF;

    v_affected := v_affected + 1;
  END LOOP;

  INSERT INTO public.addon_audit_logs (
    actor_id, action, target_table, related_id, reason, previous_value, new_value
  )
  VALUES (
    v_admin_id, 'cancel_addon_listing', 'addon_listings', p_listing_id, p_reason,
    jsonb_build_object('status', v_listing.status),
    jsonb_build_object('status', 'cancelled', 'resolution_type', p_resolution_type, 'affected_reservations', v_affected)
  );

  RETURN jsonb_build_object('listing_id', p_listing_id, 'affected_reservations', v_affected);
END;
$$;

CREATE OR REPLACE FUNCTION public.addon_admin_propose_date_change(
  p_listing_id UUID,
  p_new_serving_date DATE,
  p_reason TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_listing public.addon_listings;
  v_res RECORD;
  v_count INTEGER := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_listing FROM public.addon_listings WHERE id = p_listing_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Listing not found.' USING ERRCODE = 'P0002';
  END IF;

  FOR v_res IN
    SELECT DISTINCT r.*
    FROM public.addon_reservations r
    JOIN public.addon_reservation_items ri ON ri.reservation_id = r.id
    WHERE ri.listing_id = p_listing_id AND r.status = 'confirmed'
  LOOP
    UPDATE public.addon_reservations
    SET proposed_serving_date = p_new_serving_date,
        date_change_status = 'proposed',
        date_change_reason = trim(COALESCE(p_reason, 'Committee schedule adjustment'))
    WHERE id = v_res.id;

    IF v_res.user_id IS NOT NULL THEN
      INSERT INTO public.student_notifications (student_id, notification_type, title, message)
      VALUES (
        v_res.user_id,
        'addon_date_change_proposed',
        'Serving Date Change Proposed (' || v_res.reservation_code || ')',
        v_listing.dish_name || ' is proposed to move from ' || to_char(v_res.serving_date, 'DD Mon')
          || ' to ' || to_char(p_new_serving_date, 'DD Mon YYYY') || '. Please accept or reject in your Add-on Reservations.'
      );
    END IF;
    v_count := v_count + 1;
  END LOOP;

  INSERT INTO public.addon_audit_logs (
    actor_id, action, target_table, related_id, reason, previous_value, new_value
  )
  VALUES (
    v_admin_id, 'propose_serving_date_change', 'addon_listings', p_listing_id, p_reason,
    jsonb_build_object('serving_date', v_listing.serving_date),
    jsonb_build_object('proposed_serving_date', p_new_serving_date, 'affected_reservations', v_count)
  );

  RETURN v_count;
END;
$$;

-- Guard Reception Ordering QR & Support External Tickets in Collection Counter
CREATE OR REPLACE FUNCTION public.addon_collect_ticket(
  p_ticket_lookup TEXT,
  p_mode TEXT DEFAULT 'qr_scan',
  p_device_id TEXT DEFAULT NULL,
  p_client_recorded_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_tkt public.addon_qr_tickets;
  v_res public.addon_reservations;
  v_holder public.profiles;
  v_clean TEXT := trim(COALESCE(p_ticket_lookup, ''));
  v_check_time TIMESTAMPTZ := CASE
    WHEN p_mode = 'offline_sync' THEN COALESCE(p_client_recorded_at, now())
    ELSE now()
  END;
  v_holder_name TEXT;
  v_holder_reg TEXT;
  v_holder_role TEXT;
BEGIN
  IF v_actor IS NULL OR NOT public.is_addon_collection_operator() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_mode = 'offline_sync' AND v_check_time > (now() + INTERVAL '5 minutes') THEN
    RAISE EXCEPTION 'Invalid offline collection timestamp in the future.' USING ERRCODE = '22023';
  END IF;

  -- Permanently block reception ordering QR URLs from ever functioning as collection tickets
  IF v_clean ~* '^https?://' OR position('/addons' in lower(v_clean)) > 0 THEN
    RAISE EXCEPTION 'Reception Ordering QR scanned — only Individual Order QR Tickets are valid for meal collection.'
      USING ERRCODE = '22023';
  END IF;

  SELECT t.* INTO v_tkt
  FROM public.addon_qr_tickets t
  JOIN public.addon_reservations r ON r.id = t.reservation_id
  WHERE t.qr_token = v_clean
     OR upper(t.ticket_code) = upper(v_clean)
     OR upper(r.reservation_code) = upper(v_clean)
  ORDER BY (t.status = 'active') DESC, t.created_at DESC
  LIMIT 1
  FOR UPDATE OF t;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ticket / reservation % not found.', v_clean USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_res FROM public.addon_reservations WHERE id = v_tkt.reservation_id FOR UPDATE;
  IF v_tkt.owner_id IS NOT NULL THEN
    SELECT * INTO v_holder FROM public.profiles WHERE id = v_tkt.owner_id;
  END IF;

  v_holder_name := COALESCE(v_holder.full_name, v_tkt.holder_name_snapshot, v_res.customer_name, 'External Customer');
  v_holder_reg := COALESCE(v_holder.student_roll_no, v_tkt.holder_reg_no_snapshot, v_res.customer_reg_no);
  v_holder_role := COALESCE(v_holder.role, v_res.customer_category, 'external');

  IF v_tkt.status = 'collected' THEN
    INSERT INTO public.addon_collection_logs (
      ticket_id, reservation_id, action_type, mode, actor_id, device_id, client_recorded_at, reason
    )
    VALUES (
      v_tkt.id, v_res.id,
      CASE WHEN p_mode = 'offline_sync' THEN 'offline_conflict' ELSE 'duplicate_scan_blocked' END,
      p_mode, v_actor, p_device_id, p_client_recorded_at,
      'Ticket already collected at ' || COALESCE(to_char(v_tkt.collected_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH12:MI AM'), 'earlier')
    );

    RAISE EXCEPTION 'ALREADY COLLECTED at %. Repeated scan rejected.',
      COALESCE(to_char(v_tkt.collected_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY HH12:MI AM'), 'previous time')
      USING ERRCODE = '23505';
  END IF;

  IF v_tkt.status IN ('invalidated', 'cancelled', 'expired') THEN
    RAISE EXCEPTION 'Ticket cannot be collected (status: %).', v_tkt.status USING ERRCODE = '22023';
  END IF;

  IF v_check_time < v_tkt.collection_starts_at OR v_check_time > v_tkt.collection_ends_at THEN
    RAISE EXCEPTION 'Outside configured collection window (% – %).',
      to_char(v_tkt.collection_starts_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH12:MI AM'),
      to_char(v_tkt.collection_ends_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH12:MI AM IST')
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.addon_qr_tickets
  SET status = 'collected',
      collected_at = v_check_time,
      collected_by = v_actor,
      collection_mode = p_mode,
      collection_device_id = p_device_id
  WHERE id = v_tkt.id
  RETURNING * INTO v_tkt;

  IF NOT EXISTS (
    SELECT 1 FROM public.addon_qr_tickets WHERE reservation_id = v_res.id AND status = 'active'
  ) THEN
    UPDATE public.addon_reservations SET status = 'collected' WHERE id = v_res.id;
  END IF;

  INSERT INTO public.addon_collection_logs (
    ticket_id, reservation_id, action_type, mode, actor_id, device_id, client_recorded_at, metadata
  )
  VALUES (
    v_tkt.id, v_res.id, 'collected', p_mode, v_actor, p_device_id, p_client_recorded_at,
    jsonb_build_object('ticket_code', v_tkt.ticket_code, 'items', v_tkt.items_summary, 'customer_category', v_res.customer_category)
  );

  IF v_tkt.owner_id IS NOT NULL THEN
    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_tkt.owner_id,
      'addon_collected',
      'Add-on Order Collected (' || v_tkt.ticket_code || ')',
      'Your add-on order ' || v_tkt.ticket_code || ' was marked collected at the mess counter.'
    );
  END IF;

  RETURN jsonb_build_object(
    'ticket', row_to_json(v_tkt),
    'holder', jsonb_build_object(
      'full_name', v_holder_name,
      'student_roll_no', v_holder_reg,
      'role', v_holder_role
    )
  );
END;
$$;

-- Safe Payment Override handling nullable user_id
CREATE OR REPLACE FUNCTION public.addon_admin_resolve_payment_override(
  p_payment_id UUID,
  p_action TEXT,
  p_reason TEXT,
  p_reference TEXT DEFAULT NULL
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
  v_clean_reason TEXT := trim(COALESCE(p_reason, ''));
  v_res_json JSONB;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_clean_reason) < 5 THEN
    RAISE EXCEPTION 'Mandatory reason (min 5 characters) required for payment override.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_pay FROM public.addon_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment % not found.', p_payment_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_res FROM public.addon_reservations WHERE payment_id = v_pay.id;

  IF p_action = 'confirm_override' THEN
    IF v_pay.gateway_order_id IS NULL THEN
      UPDATE public.addon_payments
      SET gateway_order_id = 'OVR-' || v_pay.id::text
      WHERE id = v_pay.id
      RETURNING * INTO v_pay;
    END IF;

    v_res_json := public.addon_confirm_paid_reservation(
      v_pay.gateway_order_id,
      COALESCE(NULLIF(trim(COALESCE(p_reference, '')), ''), v_pay.gateway_payment_id, 'ADMIN-OVR-' || to_char(now(), 'YYYYMMDDHH24MISS')),
      NULL,
      jsonb_build_object('admin_override', TRUE, 'reason', v_clean_reason)
    );

    UPDATE public.addon_payments
    SET override_reason = v_clean_reason,
        override_by = v_admin_id
    WHERE id = v_pay.id;

    INSERT INTO public.addon_payment_reconciliation_logs (
      addon_payment_id, checked_by, source, gateway_status, amount_matched, outcome, note
    )
    VALUES (
      v_pay.id, v_admin_id, 'admin_override', v_res_json->>'status', TRUE, 'override_applied', v_clean_reason
    );

    INSERT INTO public.addon_audit_logs (
      actor_id, action, target_table, related_id, reason, previous_value, new_value
    )
    VALUES (
      v_admin_id, 'addon_payment_override', 'addon_payments', v_pay.id, v_clean_reason,
      jsonb_build_object('payment_status', v_pay.payment_status),
      jsonb_build_object('outcome', v_res_json->>'status')
    );

    RETURN v_res_json;
  ELSIF p_action = 'issue_refund' THEN
    INSERT INTO public.addon_refunds (
      payment_id, reservation_id, user_id, resolution_type, refund_amount_paise,
      reason, status, reference_no, created_by
    )
    VALUES (
      v_pay.id, v_res.id, v_pay.user_id, 'manual_refund', v_pay.amount_paise,
      v_clean_reason, 'completed', p_reference, v_admin_id
    );

    UPDATE public.addon_payments
    SET payment_status = 'refunded', override_reason = v_clean_reason, override_by = v_admin_id
    WHERE id = v_pay.id;

    UPDATE public.addon_reservations
    SET status = 'cancelled', admin_reason = v_clean_reason
    WHERE id = v_res.id;

    UPDATE public.addon_qr_tickets
    SET status = 'cancelled'
    WHERE reservation_id = v_res.id AND status = 'active';

    INSERT INTO public.addon_audit_logs (
      actor_id, action, target_table, related_id, reason, previous_value, new_value
    )
    VALUES (
      v_admin_id, 'addon_conflict_refund', 'addon_payments', v_pay.id, v_clean_reason,
      jsonb_build_object('payment_status', v_pay.payment_status),
      jsonb_build_object('payment_status', 'refunded', 'reference_no', p_reference)
    );

    IF v_pay.user_id IS NOT NULL THEN
      INSERT INTO public.student_notifications (student_id, notification_type, title, message)
      VALUES (
        v_pay.user_id, 'addon_refund_updated',
        'Refund Processed (' || v_res.reservation_code || ')',
        'Your payment of ₹' || (v_pay.amount_paise / 100) || ' for ' || v_res.reservation_code || ' has been refunded (' || v_clean_reason || ').'
      );
    END IF;

    RETURN jsonb_build_object('status', 'refunded', 'payment_id', v_pay.id);
  ELSE
    RAISE EXCEPTION 'Invalid override action %.', p_action USING ERRCODE = '22023';
  END IF;
END;
$$;

-- Safe Reminders skipping unassociated public orders without user_id
CREATE OR REPLACE FUNCTION public.addon_dispatch_due_reminders()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.portal_settings;
  v_item RECORD;
  v_res RECORD;
  v_sent INTEGER := 0;
BEGIN
  IF NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_settings FROM public.portal_settings WHERE id = 1;
  IF NOT COALESCE(v_settings.addon_notifications_in_app, TRUE) THEN
    RETURN 0;
  END IF;

  FOR v_item IN
    SELECT DISTINCT ci.user_id, l.id AS listing_id, l.dish_name, l.serving_date, l.booking_closes_at
    FROM public.addon_cart_items ci
    JOIN public.addon_listings l ON l.id = ci.listing_id
    WHERE l.status = 'published'
      AND l.booking_closes_at > now()
      AND l.booking_closes_at <= now() + make_interval(mins => COALESCE(v_settings.addon_booking_reminder_minutes, 120))
      AND NOT EXISTS (
        SELECT 1 FROM public.student_notifications sn
        WHERE sn.student_id = ci.user_id
          AND sn.notification_type = 'addon_booking_deadline'
          AND sn.message LIKE '%' || l.dish_name || '%' || to_char(l.serving_date, 'DD Mon') || '%'
      )
  LOOP
    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_item.user_id,
      'addon_booking_deadline',
      'Booking Closing Soon: ' || v_item.dish_name,
      v_item.dish_name || ' (' || to_char(v_item.serving_date, 'DD Mon YYYY') || ') closes at '
        || to_char(v_item.booking_closes_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM IST') || '.'
    );
    v_sent := v_sent + 1;
  END LOOP;

  FOR v_res IN
    SELECT t.owner_id, t.ticket_code, t.serving_date, t.collection_starts_at
    FROM public.addon_qr_tickets t
    WHERE t.status = 'active'
      AND t.owner_id IS NOT NULL
      AND t.collection_starts_at > now()
      AND t.collection_starts_at <= now() + make_interval(mins => COALESCE(v_settings.addon_collection_reminder_minutes, 30))
      AND NOT EXISTS (
        SELECT 1 FROM public.student_notifications sn
        WHERE sn.student_id = t.owner_id
          AND sn.notification_type = 'addon_collection_approaching'
          AND sn.message LIKE '%' || t.ticket_code || '%'
      )
  LOOP
    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_res.owner_id,
      'addon_collection_approaching',
      'Collection Window Starting (' || v_res.ticket_code || ')',
      'Your add-on ticket ' || v_res.ticket_code || ' collection opens at '
        || to_char(v_res.collection_starts_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM IST') || '.'
    );
    v_sent := v_sent + 1;
  END LOOP;

  RETURN v_sent;
END;
$$;

-- Allow portal account holders to view receipts for reservations linked later (while keeping addon_receipts strictly append-only)
DROP POLICY IF EXISTS addon_receipts_own_or_admin ON public.addon_receipts;
CREATE POLICY addon_receipts_own_or_admin
  ON public.addon_receipts FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_active_admin()
    OR EXISTS (
      SELECT 1 FROM public.addon_reservations r
      WHERE r.id = reservation_id AND r.user_id = auth.uid()
    )
  );

-- ----------------------------------------------------------------------------
-- 8. Admin Secure Account Association for Flagged Public Orders
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.addon_admin_associate_public_order(
  p_reservation_id UUID,
  p_profile_id UUID,
  p_reason TEXT
)
RETURNS public.addon_reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_res public.addon_reservations;
  v_prof public.profiles;
  v_clean_reason TEXT := trim(COALESCE(p_reason, ''));
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: admin access required.' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_clean_reason) < 5 THEN
    RAISE EXCEPTION 'Enter an audit reason (min 5 characters).' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_res FROM public.addon_reservations WHERE id = p_reservation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reservation not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_prof
  FROM public.profiles
  WHERE id = p_profile_id AND role IN ('student', 'teacher') AND account_status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active BASEU student or teacher profile not found.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.addon_reservations
  SET user_id = v_prof.id,
      customer_category = CASE WHEN v_prof.role = 'teacher' THEN 'baseu_teacher' ELSE 'baseu_student' END,
      customer_name = v_prof.full_name,
      customer_reg_no = COALESCE(v_prof.student_roll_no, customer_reg_no),
      identity_match_status = 'verified_account',
      identity_flag_reason = v_clean_reason
  WHERE id = v_res.id
  RETURNING * INTO v_res;

  IF v_res.payment_id IS NOT NULL THEN
    UPDATE public.addon_payments
    SET user_id = v_prof.id,
        customer_name = v_prof.full_name,
        customer_reg_no = COALESCE(v_prof.student_roll_no, customer_reg_no)
    WHERE id = v_res.payment_id;
  END IF;

  -- Note: addon_receipts is strictly append-only (never updated); RLS addon_receipts_own_or_admin grants access via addon_reservations.user_id

  UPDATE public.addon_qr_tickets
  SET owner_id = v_prof.id,
      holder_name_snapshot = v_prof.full_name,
      holder_reg_no_snapshot = COALESCE(v_prof.student_roll_no, holder_reg_no_snapshot)
  WHERE reservation_id = v_res.id;

  INSERT INTO public.addon_audit_logs (
    actor_id, action, target_table, related_id, reason, new_value
  )
  VALUES (
    v_admin_id, 'associate_public_addon_order', 'addon_reservations', v_res.id, v_clean_reason,
    jsonb_build_object('profile_id', v_prof.id, 'reg_no', v_prof.student_roll_no)
  );

  INSERT INTO public.student_notifications (student_id, notification_type, title, message)
  VALUES (
    v_prof.id,
    'addon_booking_confirmed',
    'Public Add-on Order Linked (' || v_res.reservation_code || ')',
    'Your add-on order ' || v_res.reservation_code || ' from ' || to_char(v_res.serving_date, 'DD Mon YYYY') || ' has been linked to your portal history.'
  );

  RETURN v_res;
END;
$$;
