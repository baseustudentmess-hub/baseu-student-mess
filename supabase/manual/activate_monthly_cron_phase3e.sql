-- ============================================================================
-- MANUAL ACTIVATION SCRIPT (DO NOT RUN AUTOMATICALLY)
-- Student-Run Mess Committee, BASEU — Phase 3E Monthly Settlement & Billing Cron
-- ============================================================================
-- Schedule:
--   Job Name : baseu_monthly_settlement_and_billing_ist
--   UTC Cron : '35 18 * * *'  (18:35 UTC daily)
--   IST Time : 00:05 AM IST daily (Asia/Kolkata = UTC + 05:30)
--
-- Behavior:
--   * Day 1 IST: settles previous month approved reductions, then generates
--     current month bills.
--   * Days 2..31 IST: skips immediately if current month succeeded; otherwise
--     safely retries incomplete/failed current-month settlement & billing with
--     trigger_source = 'recovery_retry' (never backfills older months).
-- ============================================================================

-- 1. Enable pg_cron (available free on Supabase PostgreSQL 17.12, v1.6.4)
CREATE EXTENSION IF NOT EXISTS pg_cron;

-- 2. Register daily 00:05 AM IST trigger (idempotent re-schedule)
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

-- 3. MONITORING QUERIES (read-only)
-- SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobname = 'baseu_monthly_settlement_and_billing_ist';
-- SELECT * FROM cron.job_run_details ORDER BY start_time DESC LIMIT 20;
-- SELECT * FROM public.scheduled_job_runs ORDER BY started_at DESC LIMIT 20;
-- SELECT * FROM public.reduction_settlement_runs ORDER BY started_at DESC LIMIT 12;

-- 4. MANUAL RECOVERY PROCEDURE (run as active admin or trusted postgres session)
-- SELECT public.run_monthly_cron_pipeline(now(), 'admin_manual', FALSE);

-- 5. EMERGENCY DISABLE PROCEDURE
-- SELECT cron.unschedule('baseu_monthly_settlement_and_billing_ist');
