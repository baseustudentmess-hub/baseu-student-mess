-- ============================================================================
-- Non-Destructive Rollback Script: 0021 -> Phase 3F (0020 Baseline)
-- ============================================================================
-- Preserves all Phase 1–3F data, existing addon_* orders, payments, receipts,
-- and audit logs. Drops only new Phase 4 RPCs and nullable extension columns
-- only if unused.
-- ============================================================================

DROP FUNCTION IF EXISTS public.addon_admin_upsert_dish(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT);
DROP FUNCTION IF EXISTS public.addon_admin_archive_dish(UUID, BOOLEAN);
DROP FUNCTION IF EXISTS public.addon_admin_upsert_faculty(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.addon_admin_update_payment_settings(TEXT, TEXT, TEXT, TEXT, TEXT, TIME);
DROP FUNCTION IF EXISTS public.addon_admin_duplicate_listing(UUID, DATE);
DROP FUNCTION IF EXISTS public.addon_admin_verify_manual_payment(UUID, TEXT, INTEGER, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.addon_admin_resolve_payment_exception(UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.addon_staff_get_kitchen_summary(DATE);
DROP FUNCTION IF EXISTS public.addon_admin_get_serving_list(DATE, BOOLEAN);
DROP FUNCTION IF EXISTS public.addon_submit_manual_upi_payment(JSONB, TEXT, TEXT, TEXT, TEXT, TEXT);

DROP INDEX IF EXISTS public.uq_addon_payments_utr_dest;

-- Note: Retain addon_dishes & approved_faculty_directory tables if real rows exist;
-- restore default payment mode safely to 'neither' only when migration 0021 is present.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'portal_settings'
      AND column_name = 'addon_payment_mode'
  ) THEN
    UPDATE public.portal_settings
    SET addon_payment_mode = 'neither'
    WHERE id = 1;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
