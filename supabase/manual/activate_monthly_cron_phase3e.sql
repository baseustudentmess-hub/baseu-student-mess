-- ============================================================================
-- MANUAL ACTIVATION SCRIPT (DO NOT RUN AUTOMATICALLY)
-- Student-Run Mess Committee, BASEU — Phase 3F Monthly Settlement & Billing Cron
-- ============================================================================
-- Proposed First Permitted Automated Billing Month: January 2027 ('2027-01-01')
--   * If enabled before Jan 1, 2027, run_monthly_cron_pipeline skips ALL runs
--     (zero November 2026 settlement, zero December 2026 bill regeneration).
--
-- Schedule:
--   Job Name : baseu_monthly_settlement_and_billing_ist
--   UTC Cron : '35 18 * * *'  (18:35 UTC daily)
--   IST Time : 00:05 AM IST daily (Asia/Kolkata = UTC + 05:30)
--
-- Pipeline Order:
--   1. Settle previous month approved reductions (excluding cancelled/disqualified,
--      holding unresolved attendance conflicts).
--   2. Generate current month accounts using centralized fee configuration and
--      combined benefit cap (Rep benefit first, then reduction credits).
--   3. Days 2..31 IST: skip immediately if current month succeeded; otherwise
--      retry safely with trigger_source = 'recovery_retry' (only when
--      current_month >= portal_settings.first_automated_billing_month).
-- ============================================================================

-- 0. Verify explicit start month gate BEFORE enabling cron:
-- SELECT first_automated_billing_month FROM public.portal_settings WHERE id = 1;
-- (Expected: 2027-01-01; change only via admin_set_first_automated_billing_month('YYYY-MM-01'::date))

-- 1. Preview January 2027 read-only simulation BEFORE enabling cron:
-- SELECT public.admin_preview_monthly_billing_readiness('2027-01-01'::date);

-- 2. Enable pg_cron (available free on Supabase PostgreSQL 17.12, v1.6.4)
CREATE EXTENSION IF NOT EXISTS pg_cron;

-- 3. Register daily 00:05 AM IST trigger (idempotent re-schedule)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'baseu_monthly_settlement_and_billing_ist') THEN
    PERFORM cron.unschedule('baseu_monthly_settlement_and_billing_ist');
  END IF;

  PERFORM cron.schedule(
    'baseu_monthly_settlement_and_billing_ist',
    '35 18 * * *',
    $cron$SELECT public.run_monthly_cron_pipeline(now(), 'pg_cron', TRUE);$cron$
  );
END $$;

-- 4. MONITORING QUERIES (read-only)
-- SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobname = 'baseu_monthly_settlement_and_billing_ist';
-- SELECT * FROM cron.job_run_details ORDER BY start_time DESC LIMIT 20;
-- SELECT * FROM public.scheduled_job_runs ORDER BY started_at DESC LIMIT 20;
-- SELECT * FROM public.reduction_settlement_runs ORDER BY started_at DESC LIMIT 12;

-- 5. MANUAL RECOVERY PROCEDURE (run as active admin or trusted postgres session)
-- SELECT public.run_monthly_cron_pipeline(now(), 'admin_manual', FALSE);

-- 6. EMERGENCY DISABLE / DEACTIVATE PROCEDURE
-- SELECT cron.unschedule('baseu_monthly_settlement_and_billing_ist');
