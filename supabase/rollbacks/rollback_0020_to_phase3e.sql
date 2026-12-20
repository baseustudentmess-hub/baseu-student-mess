-- ============================================================================
-- Non-Destructive Rollback Script: 0020 -> Phase 3E (0019 Baseline)
-- ============================================================================
DROP FUNCTION IF EXISTS public.admin_preview_monthly_billing_readiness(DATE);
DROP FUNCTION IF EXISTS public.admin_set_first_automated_billing_month(DATE);

ALTER TABLE public.portal_settings
  DROP CONSTRAINT IF EXISTS chk_portal_settings_first_auto_month_dom,
  DROP COLUMN IF EXISTS first_automated_billing_month;

NOTIFY pgrst, 'reload schema';
