-- ============================================================================
-- Non-Destructive Rollback Script: 0019 -> Phase 2E (0018 Baseline)
-- ============================================================================
-- Preserves all Phase 1B & Phase 2E security hardening, payment collection
-- centre tables, receipts, and historical student/financial data.
-- Removes Phase 3 cron schedules and restores Phase 2E RPC signatures/columns.
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'baseu_monthly_settlement_and_billing_ist') THEN
      PERFORM cron.unschedule('baseu_monthly_settlement_and_billing_ist');
    END IF;
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

DROP FUNCTION IF EXISTS public.admin_bulk_review_reduction_batches(UUID[], TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.student_cancel_reduction_dates(UUID[], TEXT);
DROP FUNCTION IF EXISTS public.admin_cancel_reduction_dates(UUID[], TEXT);
DROP FUNCTION IF EXISTS public.admin_resolve_attendance_conflict(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.admin_settle_month_reductions(DATE, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.admin_generate_monthly_billing(DATE, DATE, TEXT);
DROP FUNCTION IF EXISTS public.run_monthly_cron_pipeline(TIMESTAMPTZ, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.admin_adjust_monthly_account(UUID, TEXT, TEXT, INTEGER, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.admin_close_billing_month(DATE, TEXT);
DROP FUNCTION IF EXISTS public.admin_reopen_billing_month(DATE, TEXT);
DROP FUNCTION IF EXISTS public.admin_preview_mess_fee_impact(INTEGER, INTEGER, INTEGER, TEXT, DATE);
DROP FUNCTION IF EXISTS public.get_my_reduction_credit_summary(UUID);
DROP FUNCTION IF EXISTS public.get_kitchen_planning_summary(DATE, INTEGER);
DROP FUNCTION IF EXISTS public.get_reduction_analytics(DATE, DATE);
DROP FUNCTION IF EXISTS public.internal_reapply_monthly_benefit_caps(UUID);

-- Restore 0010 generated columns on monthly_accounts cleanly (without touching financial rows)
ALTER TABLE public.monthly_accounts
  DROP COLUMN IF EXISTS amount_payable_paise,
  DROP COLUMN IF EXISTS fixed_payable_paise,
  DROP COLUMN IF EXISTS wallet_payable_paise,
  DROP COLUMN IF EXISTS signed_fixed_balance_paise,
  DROP COLUMN IF EXISTS total_food_wallet_paise,
  DROP COLUMN IF EXISTS applied_combined_benefit_paise,
  DROP COLUMN IF EXISTS net_food_wallet_charge_paise;

ALTER TABLE public.monthly_accounts
  ADD COLUMN total_food_wallet_paise INTEGER GENERATED ALWAYS AS (
    base_food_wallet_paise + reduction_credit_paise + representative_benefit_paise
  ) STORED,
  ADD COLUMN fixed_payable_paise INTEGER GENERATED ALWAYS AS (
    GREATEST(0, fixed_charge_paise - carried_in_excess_credit_paise - reduction_credit_adjusted_paise - fixed_paid_paise)
  ) STORED,
  ADD COLUMN wallet_payable_paise INTEGER GENERATED ALWAYS AS (
    CASE
      WHEN is_full_month_opt_out THEN 0
      ELSE GREATEST(0, base_food_wallet_paise - wallet_paid_paise)
    END
  ) STORED,
  ADD COLUMN signed_fixed_balance_paise INTEGER GENERATED ALWAYS AS (
    fixed_charge_paise - carried_in_excess_credit_paise - reduction_credit_adjusted_paise - fixed_paid_paise
  ) STORED,
  ADD COLUMN amount_payable_paise INTEGER GENERATED ALWAYS AS (
    GREATEST(0, fixed_charge_paise - carried_in_excess_credit_paise - reduction_credit_adjusted_paise - fixed_paid_paise)
    + CASE
        WHEN is_full_month_opt_out THEN 0
        ELSE GREATEST(0, base_food_wallet_paise - wallet_paid_paise)
      END
  ) STORED;

NOTIFY pgrst, 'reload schema';
