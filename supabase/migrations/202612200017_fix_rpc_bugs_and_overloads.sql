-- ============================================================================
-- Student-Run Mess Committee, BASEU — Migration 0017
-- Fix Production DB RPC Bugs Uncovered by Phase 1B Full SQL Verification
-- ============================================================================
-- Non-destructive migration:
--   1. public.addon_admin_cancel_listing: replace SELECT DISTINCT ... FOR UPDATE
--      with EXISTS (...) so listing cancellation with paid orders works cleanly.
--   2. public.admin_apply_mess_fee_configuration: set effective_to to
--      (v_eff_month - INTERVAL '1 month')::date so it satisfies the table check
--      constraint effective_to = date_trunc('month', effective_to)::date.
--   3. Drop legacy 3-argument overload public.review_reduction_request(UUID, TEXT, TEXT)
--      from Migration 0002 so the canonical 4-argument overload resolves without
--      SQLSTATE 42725 ambiguity.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Fix addon_admin_cancel_listing (Remove illegal DISTINCT + FOR UPDATE)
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
  v_res public.addon_reservations;
  v_hold RECORD;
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

  -- Idempotency guard against duplicate or concurrent cancellation requests
  IF v_listing.status = 'cancelled' THEN
    RETURN jsonb_build_object(
      'listing_id', p_listing_id,
      'affected_reservations', 0,
      'already_cancelled', TRUE
    );
  END IF;

  UPDATE public.addon_listings
  SET status = 'cancelled',
      cancellation_reason = trim(COALESCE(p_reason, 'Cancelled by committee')),
      updated_by = v_admin_id
  WHERE id = p_listing_id;

  FOR v_res IN
    SELECT r.*
    FROM public.addon_reservations r
    WHERE EXISTS (
      SELECT 1
      FROM public.addon_reservation_items ri
      WHERE ri.reservation_id = r.id
        AND ri.listing_id = p_listing_id
    )
      AND r.status IN ('confirmed', 'pending_payment')
    FOR UPDATE OF r
  LOOP
    IF v_res.payment_id IS NOT NULL AND v_res.status = 'confirmed' THEN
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

    -- Release any active pending checkout holds tied to this reservation
    FOR v_hold IN
      SELECT * FROM public.addon_stock_holds
      WHERE reservation_id = v_res.id AND hold_status = 'active'
      FOR UPDATE
    LOOP
      UPDATE public.addon_listings
      SET held_qty = GREATEST(0, held_qty - v_hold.quantity)
      WHERE id = v_hold.listing_id;

      UPDATE public.addon_stock_holds
      SET hold_status = 'released', released_at = now()
      WHERE id = v_hold.id;
    END LOOP;

    IF v_res.payment_id IS NOT NULL AND v_res.status = 'pending_payment' THEN
      UPDATE public.addon_payments
      SET payment_status = 'failed',
          public_cancel_token_hash = NULL
      WHERE id = v_res.payment_id AND payment_status IN ('initiated', 'pending');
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

-- ----------------------------------------------------------------------------
-- 2. Fix admin_apply_mess_fee_configuration (month-start effective_to)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_apply_mess_fee_configuration(
  p_fixed_charge_paise INTEGER,
  p_monthly_meal_allocation_paise INTEGER,
  p_daily_meal_price_paise INTEGER,
  p_apply_mode TEXT,
  p_effective_from_month DATE DEFAULT NULL,
  p_change_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_mode TEXT := COALESCE(p_apply_mode, 'future_month');
  v_eff_month DATE;
  v_prev public.mess_fee_configurations;
  v_created public.mess_fee_configurations;
  v_clean_reason TEXT := NULLIF(trim(COALESCE(p_change_reason, '')), '');
  v_fixed_diff INTEGER := 0;
  v_meal_diff INTEGER := 0;
  v_daily_diff INTEGER := 0;
  v_total_diff INTEGER := 0;
  v_acct RECORD;
  v_stu RECORD;
  v_old_fixed INTEGER;
  v_old_wallet INTEGER;
  v_new_wallet INTEGER;
  v_fixed_delta INTEGER;
  v_wallet_delta INTEGER;
  v_accounts_updated INTEGER := 0;
  v_already_paid_count INTEGER := 0;
  v_pending_verif_count INTEGER := 0;
  v_unpaid_count INTEGER := 0;
  v_msg TEXT;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.' USING ERRCODE = '42501';
  END IF;

  IF p_fixed_charge_paise < 0 OR p_monthly_meal_allocation_paise < 0 OR p_daily_meal_price_paise <= 0 THEN
    RAISE EXCEPTION 'Invalid fee amounts: fixed/meal allocations must be >= 0 and daily meal price > 0.'
      USING ERRCODE = '22023';
  END IF;

  IF v_mode NOT IN ('current_month', 'future_month') THEN
    RAISE EXCEPTION 'Invalid application mode: %.', v_mode USING ERRCODE = '22023';
  END IF;

  IF v_mode = 'current_month' THEN
    v_eff_month := v_current_ist_month;
  ELSE
    IF p_effective_from_month IS NULL THEN
      RAISE EXCEPTION 'Effective month is required for future-month fee changes.' USING ERRCODE = '22023';
    END IF;
    v_eff_month := date_trunc('month', p_effective_from_month)::date;
    IF v_eff_month <= v_current_ist_month THEN
      RAISE EXCEPTION 'Future-month fee change must target a calendar month strictly after %.',
        to_char(v_current_ist_month, 'Mon YYYY') USING ERRCODE = '22023';
    END IF;
  END IF;

  v_prev := public.resolve_fee_configuration_for_month(v_eff_month);

  IF v_prev.id IS NOT NULL THEN
    v_fixed_diff := p_fixed_charge_paise - v_prev.fixed_charge_paise;
    v_meal_diff := p_monthly_meal_allocation_paise - v_prev.monthly_meal_allocation_paise;
    v_daily_diff := p_daily_meal_price_paise - v_prev.daily_meal_price_paise;
    v_total_diff := (p_fixed_charge_paise + p_monthly_meal_allocation_paise) - v_prev.total_monthly_fee_paise;
  END IF;

  UPDATE public.mess_fee_configurations
  SET is_active_version = FALSE,
      effective_to = CASE
        WHEN effective_from < v_eff_month AND (effective_to IS NULL OR effective_to >= v_eff_month)
          THEN (v_eff_month - INTERVAL '1 month')::date
        ELSE effective_to
      END
  WHERE is_active_version = TRUE AND effective_from >= v_eff_month;

  UPDATE public.mess_fee_configurations
  SET effective_to = (v_eff_month - INTERVAL '1 month')::date
  WHERE is_active_version = TRUE
    AND effective_from < v_eff_month
    AND (effective_to IS NULL OR effective_to >= v_eff_month);

  INSERT INTO public.mess_fee_configurations (
    fixed_charge_paise,
    monthly_meal_allocation_paise,
    daily_meal_price_paise,
    previous_fixed_charge_paise,
    previous_monthly_meal_allocation_paise,
    previous_daily_meal_price_paise,
    previous_total_monthly_fee_paise,
    fixed_diff_paise,
    meal_diff_paise,
    daily_diff_paise,
    total_diff_paise,
    application_scope,
    is_active_version,
    effective_from,
    effective_to,
    created_by,
    change_reason
  )
  VALUES (
    p_fixed_charge_paise,
    p_monthly_meal_allocation_paise,
    p_daily_meal_price_paise,
    v_prev.fixed_charge_paise,
    v_prev.monthly_meal_allocation_paise,
    v_prev.daily_meal_price_paise,
    v_prev.total_monthly_fee_paise,
    v_fixed_diff,
    v_meal_diff,
    v_daily_diff,
    v_total_diff,
    v_mode,
    TRUE,
    v_eff_month,
    NULL,
    v_admin_id,
    v_clean_reason
  )
  RETURNING * INTO v_created;

  IF v_mode = 'current_month' THEN
    UPDATE public.portal_settings
    SET monthly_fixed_charge_paise = p_fixed_charge_paise,
        base_food_wallet_paise = p_monthly_meal_allocation_paise,
        reduction_credit_per_day_paise = p_daily_meal_price_paise
    WHERE id = 1;

    FOR v_acct IN
      SELECT ma.*
      FROM public.monthly_accounts ma
      JOIN public.profiles p ON p.id = ma.student_id
      WHERE ma.billing_month = v_current_ist_month
        AND p.role = 'student'
        AND p.account_status = 'active'
      FOR UPDATE
    LOOP
      v_old_fixed := v_acct.fixed_charge_paise;
      v_old_wallet := v_acct.base_food_wallet_paise;
      v_new_wallet := CASE WHEN v_acct.is_full_month_opt_out THEN 0 ELSE p_monthly_meal_allocation_paise END;

      v_fixed_delta := p_fixed_charge_paise - v_old_fixed;
      v_wallet_delta := v_new_wallet - v_old_wallet;

      IF v_acct.payment_status = 'paid' THEN
        v_already_paid_count := v_already_paid_count + 1;
      ELSIF v_acct.payment_status = 'pending_verification' THEN
        v_pending_verif_count := v_pending_verif_count + 1;
      ELSE
        v_unpaid_count := v_unpaid_count + 1;
      END IF;

      UPDATE public.monthly_accounts
      SET fee_configuration_id = v_created.id,
          fixed_charge_paise = p_fixed_charge_paise,
          base_food_wallet_paise = v_new_wallet
      WHERE id = v_acct.id;

      IF v_fixed_delta <> 0 THEN
        INSERT INTO public.wallet_transactions (
          student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
        )
        VALUES (
          v_acct.student_id,
          v_acct.id,
          'fee_revision_fixed',
          -v_fixed_delta,
          'Current-month fixed fee revision (' || to_char(v_current_ist_month, 'Mon YYYY') || ': ₹'
            || (v_old_fixed / 100)::text || ' → ₹' || (p_fixed_charge_paise / 100)::text || ')',
          v_created.id
        )
        ON CONFLICT (monthly_account_id, reference_id)
          WHERE transaction_type = 'fee_revision_fixed' AND reference_id IS NOT NULL
        DO NOTHING;
      END IF;

      IF v_wallet_delta <> 0 THEN
        INSERT INTO public.wallet_transactions (
          student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
        )
        VALUES (
          v_acct.student_id,
          v_acct.id,
          'fee_revision_wallet',
          v_wallet_delta,
          'Current-month food wallet revision (' || to_char(v_current_ist_month, 'Mon YYYY') || ': ₹'
            || (v_old_wallet / 100)::text || ' → ₹' || (v_new_wallet / 100)::text || ')',
          v_created.id
        )
        ON CONFLICT (monthly_account_id, reference_id)
          WHERE transaction_type = 'fee_revision_wallet' AND reference_id IS NOT NULL
        DO NOTHING;
      END IF;

      PERFORM public.recompute_student_monthly_financials(v_acct.student_id, v_current_ist_month);
      v_accounts_updated := v_accounts_updated + 1;
    END LOOP;
  END IF;

  -- Notify active students about fee configuration change
  v_msg := 'Tariff effective ' || to_char(v_eff_month, 'Mon YYYY') || ': ₹'
    || (COALESCE(v_prev.total_monthly_fee_paise, 470000) / 100) || ' → ₹'
    || (v_created.total_monthly_fee_paise / 100)
    || ' (Fixed: ₹' || (p_fixed_charge_paise / 100)
    || ', Wallet: ₹' || (p_monthly_meal_allocation_paise / 100)
    || ', Daily Meal: ₹' || (p_daily_meal_price_paise / 100) || ')'
    || CASE WHEN v_clean_reason IS NOT NULL THEN '. Reason: ' || v_clean_reason ELSE '.' END;

  FOR v_stu IN
    SELECT id FROM public.profiles WHERE role = 'student' AND account_status = 'active'
  LOOP
    PERFORM public._log_payment_notification(
      v_stu.id,
      'fee_configuration_changed',
      'Mess Fee Updated (' || to_char(v_eff_month, 'Mon YYYY') || ')',
      v_msg,
      v_created.id::text,
      'fee_cfg_' || v_created.id::text || '_' || v_stu.id::text,
      v_admin_id,
      'fee_configuration_changed'
    );
  END LOOP;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    CASE WHEN v_mode = 'current_month' THEN 'apply_current_month_fee_change' ELSE 'schedule_mess_fee_change' END,
    'mess_fee_configurations',
    v_created.id,
    jsonb_build_object(
      'application_scope', v_mode,
      'effective_from', v_eff_month,
      'fixed_charge_paise', p_fixed_charge_paise,
      'monthly_meal_allocation_paise', p_monthly_meal_allocation_paise,
      'daily_meal_price_paise', p_daily_meal_price_paise,
      'total_monthly_fee_paise', v_created.total_monthly_fee_paise,
      'accounts_synchronized', v_accounts_updated,
      'already_paid_accounts', v_already_paid_count,
      'pending_verification_accounts', v_pending_verif_count,
      'unpaid_accounts', v_unpaid_count,
      'change_reason', v_clean_reason
    )
  );

  RETURN jsonb_build_object(
    'configuration', row_to_json(v_created),
    'accounts_synchronized', v_accounts_updated,
    'already_paid_accounts', v_already_paid_count,
    'pending_verification_accounts', v_pending_verif_count,
    'unpaid_accounts', v_unpaid_count
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Remove Ambiguous Legacy 3-Arg review_reduction_request Overload
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.review_reduction_request(UUID, TEXT, TEXT);

-- ----------------------------------------------------------------------------
-- 4. Relax Legacy Hardcoded Equality Checks on portal_settings Fee Columns
--    so Centralized Dynamic Fee Configuration Can Sync Current-Month Changes
-- ----------------------------------------------------------------------------
ALTER TABLE public.portal_settings
  DROP CONSTRAINT IF EXISTS chk_portal_settings_fixed_charge,
  DROP CONSTRAINT IF EXISTS chk_portal_settings_base_wallet,
  DROP CONSTRAINT IF EXISTS chk_portal_settings_reduction_credit;

ALTER TABLE public.portal_settings
  ADD CONSTRAINT chk_portal_settings_fixed_charge CHECK (monthly_fixed_charge_paise >= 0),
  ADD CONSTRAINT chk_portal_settings_base_wallet CHECK (base_food_wallet_paise >= 0),
  ADD CONSTRAINT chk_portal_settings_reduction_credit CHECK (reduction_credit_per_day_paise > 0);

-- ----------------------------------------------------------------------------
-- 5. Remove Legacy Hardcoded ₹100 (10000 paise) Equality Check on Reduction
--    Batches so Dynamic Daily Meal Rates Never Fail Student Submissions
-- ----------------------------------------------------------------------------
ALTER TABLE public.reduction_request_batches
  DROP CONSTRAINT IF EXISTS reduction_request_batches_check;
