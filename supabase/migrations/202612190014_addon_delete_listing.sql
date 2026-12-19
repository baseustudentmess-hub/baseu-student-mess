-- ============================================================================
-- BASE University Mess Portal — Migration 0014: Safe Add-on Listing Deletion
-- Preserves all historical orders, payment records, refunds, receipts, QR
-- tickets, and immutable financial audit logs when an admin deletes an eligible
-- add-on listing. Strictly blocks deletion if unpaid holds or active/paid orders
-- have not yet been cancelled/resolved.
-- ============================================================================

-- 1. Allow resolved historical reservation items & transfers to retain their
--    immutable dish/price/qty snapshots if the parent listing is permanently
--    deleted after cancellation/resolution.
ALTER TABLE public.addon_reservation_items
  ALTER COLUMN listing_id DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS addon_reservation_items_listing_id_fkey,
  ADD CONSTRAINT addon_reservation_items_listing_id_fkey
    FOREIGN KEY (listing_id) REFERENCES public.addon_listings(id) ON DELETE SET NULL;

ALTER TABLE public.addon_transfers
  ALTER COLUMN listing_id DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS addon_transfers_listing_id_fkey,
  ADD CONSTRAINT addon_transfers_listing_id_fkey
    FOREIGN KEY (listing_id) REFERENCES public.addon_listings(id) ON DELETE SET NULL;

-- 2. Admin-only RPC to safely & permanently delete an add-on listing
CREATE OR REPLACE FUNCTION public.addon_admin_delete_listing(
  p_listing_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_listing public.addon_listings;
  v_blocking_orders INTEGER := 0;
  v_active_holds INTEGER := 0;
  v_resolved_orders INTEGER := 0;
  v_pending_transfers INTEGER := 0;
BEGIN
  -- Strictly restrict deletion to active Mess Office Administrators
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only authorized administrators can delete add-on listings.'
      USING ERRCODE = '42501';
  END IF;

  -- Release expired 5-minute stock holds so abandoned holds do not falsely block deletion
  PERFORM public.addon_release_expired_holds();

  SELECT * INTO v_listing
  FROM public.addon_listings
  WHERE id = p_listing_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Add-on listing not found.' USING ERRCODE = 'P0002';
  END IF;

  -- Inspect all orders referencing this listing
  SELECT
    COUNT(DISTINCT r.id) FILTER (
      WHERE r.status IN ('confirmed', 'collected', 'pending_payment', 'payment_conflict')
    ),
    COUNT(DISTINCT r.id) FILTER (
      WHERE r.status IN ('cancelled', 'expired')
    )
  INTO v_blocking_orders, v_resolved_orders
  FROM public.addon_reservation_items ri
  JOIN public.addon_reservations r ON r.id = ri.reservation_id
  WHERE ri.listing_id = p_listing_id;

  SELECT COUNT(*)
  INTO v_active_holds
  FROM public.addon_stock_holds h
  JOIN public.addon_reservations r ON r.id = h.reservation_id
  WHERE h.listing_id = p_listing_id
    AND h.hold_status = 'active'
    AND r.status = 'pending_payment';

  SELECT COUNT(*)
  INTO v_pending_transfers
  FROM public.addon_transfers
  WHERE listing_id = p_listing_id
    AND status = 'pending';

  IF v_blocking_orders > 0 OR v_active_holds > 0 OR v_pending_transfers > 0 THEN
    RAISE EXCEPTION 'Cannot delete "%": % paid or active order(s) remain. Cancel and resolve existing orders using the Cancel workflow first.',
      v_listing.dish_name, GREATEST(v_blocking_orders, v_active_holds, v_pending_transfers)
      USING ERRCODE = '22023';
  END IF;

  IF v_listing.confirmed_qty > 0 AND v_listing.status <> 'cancelled' THEN
    RAISE EXCEPTION 'Cannot delete "%": listing has confirmed stock (% plates). Cancel the listing first before deleting.',
      v_listing.dish_name, v_listing.confirmed_qty
      USING ERRCODE = '22023';
  END IF;

  -- Record permanent financial/administrative audit trail BEFORE deleting the listing row
  INSERT INTO public.addon_audit_logs (
    actor_id,
    action,
    target_table,
    related_id,
    reason,
    previous_value,
    new_value
  )
  VALUES (
    v_admin_id,
    'delete_addon_listing',
    'addon_listings',
    p_listing_id,
    'Permanent listing deletion by authorized administrator',
    jsonb_build_object(
      'dish_name', v_listing.dish_name,
      'meal_category', v_listing.meal_category,
      'serving_date', v_listing.serving_date,
      'price_paise', v_listing.price_paise,
      'total_stock', v_listing.total_stock,
      'confirmed_qty', v_listing.confirmed_qty,
      'held_qty', v_listing.held_qty,
      'status', v_listing.status,
      'resolved_historical_orders', v_resolved_orders
    ),
    jsonb_build_object(
      'deleted', TRUE,
      'preserved_historical_orders', v_resolved_orders
    )
  );

  DELETE FROM public.addon_listings
  WHERE id = p_listing_id;

  RETURN jsonb_build_object(
    'deleted', TRUE,
    'listing_id', p_listing_id,
    'dish_name', v_listing.dish_name,
    'preserved_historical_orders', v_resolved_orders
  );
END;
$$;

REVOKE ALL ON FUNCTION public.addon_admin_delete_listing(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.addon_admin_delete_listing(UUID) TO authenticated;
