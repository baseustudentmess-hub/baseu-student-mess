-- ============================================================================
-- Student-Run Mess Committee, BASEU — Migration 0016
-- Phase 1 Core Security Hardening, Safe Public Metadata & Onboarding Support
-- ============================================================================
-- Non-destructive migration:
--   1. Revokes anonymous full-row SELECT access on public.portal_settings and
--      provides sanitized RPC public.get_public_login_metadata().
--   2. Makes university email domain validation dynamic (only enforced when
--      portal_settings.approved_email_domains is non-empty; never assumes a
--      hardcoded domain if unconfirmed).
--   3. Enforces integer-paise amount & INR currency match in
--      public.finalize_verified_gateway_payment() before receipt issuance.
--   4. Adds single-use hashed public_cancel_token_hash protection on
--      public.addon_payments for unauthenticated public /addons cancellations.
--   5. Adds non-destructive batch & has_password_set metadata to registration/
--      invitation tables plus admin_update_student_profile() audit-logged RPC.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Lock Down public.portal_settings (Remove Anonymous Direct Table Read)
-- ----------------------------------------------------------------------------
REVOKE SELECT ON public.portal_settings FROM anon;

DROP POLICY IF EXISTS portal_settings_read ON public.portal_settings;
CREATE POLICY portal_settings_read
  ON public.portal_settings
  FOR SELECT
  TO authenticated
  USING (auth.uid() IS NOT NULL);

-- Safe public RPC returning strictly non-sensitive metadata required by the
-- public login & self-registration pages (zero bank details, zero UPI IDs,
-- zero excluded student UUID lists).
CREATE OR REPLACE FUNCTION public.get_public_login_metadata()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_settings public.portal_settings;
  v_cfg public.mess_fee_configurations;
  v_batches JSONB := '[]'::jsonb;
BEGIN
  SELECT * INTO v_settings FROM public.portal_settings WHERE id = 1;
  v_cfg := public.resolve_fee_configuration_for_month(v_current_ist_month);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', b.id,
        'batch_code', b.code,
        'batch_name', b.name
      )
      ORDER BY b.code ASC
    ),
    '[]'::jsonb
  )
  INTO v_batches
  FROM public.batches b
  WHERE b.is_active = TRUE;

  RETURN jsonb_build_object(
    'approved_email_domains', COALESCE(v_settings.approved_email_domains, '{}'::TEXT[]),
    'active_rules_version', COALESCE(v_settings.active_rules_version, '2026.1'),
    'rules_summary', v_settings.rules_summary,
    'fixed_charge_paise', COALESCE(v_cfg.fixed_charge_paise, 170000),
    'monthly_meal_allocation_paise', COALESCE(v_cfg.monthly_meal_allocation_paise, 300000),
    'daily_meal_price_paise', COALESCE(v_cfg.daily_meal_price_paise, 10000),
    'total_monthly_fee_paise', COALESCE(v_cfg.total_monthly_fee_paise, 470000),
    'effective_from', COALESCE(v_cfg.effective_from, DATE '2026-01-01'),
    'public_batches', v_batches
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_login_metadata() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_login_metadata() TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. Configurable Email Domain Validation (No Hardcoded Domain Assumption)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_profile_university_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_domains TEXT[];
  v_domain TEXT;
BEGIN
  NEW.university_email := lower(trim(NEW.university_email));
  v_domain := split_part(NEW.university_email, '@', 2);

  IF NEW.university_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' THEN
    RAISE EXCEPTION 'Invalid email format: %', NEW.university_email
      USING ERRCODE = '22023';
  END IF;

  SELECT approved_email_domains INTO v_domains
  FROM public.portal_settings
  WHERE id = 1;

  -- Enforce domain restriction only when approved_email_domains is explicitly configured.
  IF NEW.role IN ('student', 'teacher')
     AND v_domains IS NOT NULL
     AND COALESCE(array_length(v_domains, 1), 0) > 0
     AND NOT (v_domain = ANY(v_domains)) THEN
    RAISE EXCEPTION 'Invalid university email domain (%). Approved domains: %', v_domain, v_domains
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Monthly Mess Payment Finalization: Exact Paise & Currency Guard
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finalize_verified_gateway_payment(
  p_gateway_order_id TEXT,
  p_gateway_payment_id TEXT,
  p_gateway_signature TEXT DEFAULT NULL,
  p_gateway_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS public.payment_receipts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
  v_pay public.payments;
  v_receipt public.payment_receipts;
  v_payload_amount BIGINT;
  v_payload_currency TEXT;
BEGIN
  IF v_jwt_role <> 'service_role' AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Unauthorized: gateway payment finalization is restricted to trusted server functions.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_pay
  FROM public.payments
  WHERE gateway_order_id = p_gateway_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gateway order % not found.', p_gateway_order_id
      USING ERRCODE = 'P0002';
  END IF;

  -- Idempotency: duplicate callbacks or webhook retries return existing receipt cleanly
  IF v_pay.payment_status = 'verified' THEN
    SELECT * INTO v_receipt FROM public.payment_receipts WHERE payment_id = v_pay.id;
    RETURN v_receipt;
  END IF;

  IF p_gateway_payload IS NOT NULL AND p_gateway_payload ? 'amount' THEN
    v_payload_amount := NULLIF(trim(COALESCE(p_gateway_payload->>'amount', '')), '')::BIGINT;
    IF v_payload_amount IS NULL OR v_payload_amount <> v_pay.amount_paise THEN
      RAISE EXCEPTION 'Gateway amount mismatch (received %, expected % paise).',
        COALESCE(v_payload_amount::text, 'null'), v_pay.amount_paise
        USING ERRCODE = '22023';
    END IF;
  END IF;

  v_payload_currency := upper(COALESCE(NULLIF(trim(COALESCE(p_gateway_payload->>'currency', '')), ''), 'INR'));
  IF v_payload_currency <> 'INR' THEN
    RAISE EXCEPTION 'Unsupported gateway currency (%). Expected INR.', v_payload_currency
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.payments
  SET payment_status = 'verified',
      gateway_payment_id = p_gateway_payment_id,
      gateway_signature = COALESCE(p_gateway_signature, gateway_signature),
      gateway_payload = COALESCE(p_gateway_payload, gateway_payload),
      payment_reference = p_gateway_payment_id,
      paid_at = COALESCE(paid_at, now())
  WHERE id = v_pay.id
  RETURNING * INTO v_pay;

  v_receipt := public._issue_receipt_and_mark_paid(v_pay);
  RETURN v_receipt;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Public Add-on Single-Use Checkout Cancellation Token
-- ----------------------------------------------------------------------------
ALTER TABLE public.addon_payments
  ADD COLUMN IF NOT EXISTS public_cancel_token_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_addon_payments_cancel_token_hash
  ON public.addon_payments (public_cancel_token_hash)
  WHERE public_cancel_token_hash IS NOT NULL;

DROP FUNCTION IF EXISTS public.addon_create_checkout_hold(
  UUID, TEXT, TEXT, TEXT, UUID, TEXT, JSONB, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
);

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
  p_identity_flag_reason TEXT DEFAULT NULL,
  p_public_cancel_token_hash TEXT DEFAULT NULL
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
    customer_category, customer_name, customer_reg_no, order_source, public_cancel_token_hash
  )
  VALUES (
    p_user_id, v_total_paise, 'INR', p_provider, p_order_id, 'initiated',
    v_eff_cat, v_eff_name, v_eff_reg, v_eff_source, p_public_cancel_token_hash
  )
  RETURNING * INTO v_pay;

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

REVOKE ALL ON FUNCTION public.addon_create_checkout_hold(
  UUID, TEXT, TEXT, TEXT, UUID, TEXT, JSONB, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.addon_create_checkout_hold(
  UUID, TEXT, TEXT, TEXT, UUID, TEXT, JSONB, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) TO service_role;

CREATE OR REPLACE FUNCTION public.addon_release_hold_for_payment(
  p_gateway_order_id TEXT,
  p_reason TEXT DEFAULT 'Payment failed or cancelled'
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
  v_pay public.addon_payments;
  v_hold RECORD;
BEGIN
  IF v_jwt_role <> 'service_role' AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Restricted to trusted server functions.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_pay FROM public.addon_payments WHERE gateway_order_id = p_gateway_order_id FOR UPDATE;
  IF NOT FOUND OR v_pay.payment_status = 'verified' THEN RETURN; END IF;

  FOR v_hold IN
    SELECT * FROM public.addon_stock_holds
    WHERE payment_id = v_pay.id AND hold_status = 'active'
    FOR UPDATE
  LOOP
    UPDATE public.addon_listings
    SET held_qty = GREATEST(0, held_qty - v_hold.quantity)
    WHERE id = v_hold.listing_id;

    UPDATE public.addon_stock_holds
    SET hold_status = 'released', released_at = now()
    WHERE id = v_hold.id;
  END LOOP;

  -- Invalidate single-use public_cancel_token_hash once consumed
  UPDATE public.addon_payments
  SET payment_status = 'failed',
      public_cancel_token_hash = NULL,
      gateway_payload = gateway_payload || jsonb_build_object('failure_reason', p_reason)
  WHERE id = v_pay.id AND payment_status IN ('initiated', 'pending');

  UPDATE public.addon_reservations
  SET status = 'cancelled', admin_reason = p_reason
  WHERE payment_id = v_pay.id AND status = 'pending_payment';
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Registration Batch Support & Admin Student Correction RPC
-- ----------------------------------------------------------------------------
ALTER TABLE public.student_invitations
  ADD COLUMN IF NOT EXISTS batch_id UUID REFERENCES public.batches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS batch_name TEXT;

ALTER TABLE public.student_registration_requests
  ADD COLUMN IF NOT EXISTS batch_id UUID REFERENCES public.batches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS batch_name TEXT,
  ADD COLUMN IF NOT EXISTS has_password_set BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION public.admin_update_student_profile(
  p_student_id UUID,
  p_full_name TEXT,
  p_student_roll_no TEXT,
  p_program TEXT DEFAULT NULL,
  p_academic_year TEXT DEFAULT NULL,
  p_hostel_block TEXT DEFAULT NULL,
  p_mobile_number TEXT DEFAULT NULL,
  p_batch_id UUID DEFAULT NULL
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_target public.profiles;
  v_updated public.profiles;
  v_clean_name TEXT := trim(COALESCE(p_full_name, ''));
  v_clean_roll TEXT := upper(trim(COALESCE(p_student_roll_no, '')));
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_name) < 2 OR char_length(v_clean_roll) < 3 THEN
    RAISE EXCEPTION 'Student name (min 2 chars) and registration number (min 3 chars) are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_target
  FROM public.profiles
  WHERE id = p_student_id AND role = 'student'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student profile not found.' USING ERRCODE = 'P0002';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.profiles
    WHERE upper(student_roll_no) = v_clean_roll AND id <> p_student_id
  ) THEN
    RAISE EXCEPTION 'Registration number % is already assigned to another account.', v_clean_roll
      USING ERRCODE = '23505';
  END IF;

  IF p_batch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.batches WHERE id = p_batch_id) THEN
    RAISE EXCEPTION 'Selected batch does not exist.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.profiles
  SET full_name = v_clean_name,
      student_roll_no = v_clean_roll,
      program = NULLIF(trim(COALESCE(p_program, '')), ''),
      academic_year = NULLIF(trim(COALESCE(p_academic_year, '')), ''),
      hostel_block = NULLIF(trim(COALESCE(p_hostel_block, '')), ''),
      mobile_number = NULLIF(trim(COALESCE(p_mobile_number, '')), ''),
      batch_id = p_batch_id
  WHERE id = p_student_id
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    'update_student_profile',
    'profiles',
    p_student_id,
    jsonb_build_object(
      'previous_name', v_target.full_name,
      'new_name', v_clean_name,
      'previous_roll_no', v_target.student_roll_no,
      'new_roll_no', v_clean_roll,
      'previous_batch_id', v_target.batch_id,
      'new_batch_id', p_batch_id
    )
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_student_profile(
  UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_update_student_profile(
  UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID
) TO authenticated;
