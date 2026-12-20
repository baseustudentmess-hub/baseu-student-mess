-- ============================================================================
-- Verification Script: Phase 3F — Billing Readiness & First-Month Automation Gate
-- ============================================================================
BEGIN;

DO $$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_stu_a UUID := gen_random_uuid();
  v_stu_rep UUID := gen_random_uuid();
  v_skip_dec JSONB;
  v_skip_dec31 JSONB;
  v_preview JSONB;
  v_accts_before INTEGER;
  v_tx_before INTEGER;
  v_accts_after INTEGER;
  v_tx_after INTEGER;
  v_rep_assign JSONB;
  v_batch_red JSONB;
  v_batch_id UUID;
BEGIN
  INSERT INTO auth.users (id, email) VALUES
    (v_admin, 'p3f.admin@base.ac.in'),
    (v_stu_a, 'p3f.stua@base.ac.in'),
    (v_stu_rep, 'p3f.rep@base.ac.in');

  INSERT INTO public.profiles (id, full_name, student_roll_no, university_email, role, account_status) VALUES
    (v_admin, 'P3F Admin', 'ADM-P3F', 'p3f.admin@base.ac.in', 'admin', 'active'),
    (v_stu_a, 'P3F Student A', '26P3FA01', 'p3f.stua@base.ac.in', 'student', 'active'),
    (v_stu_rep, 'P3F Rep Student', '26P3FR01', 'p3f.rep@base.ac.in', 'student', 'active');

  -- 1. Ensure default first_automated_billing_month is 2027-01-01
  IF (SELECT first_automated_billing_month FROM public.portal_settings WHERE id = 1) <> DATE '2027-01-01' THEN
    RAISE EXCEPTION 'GATE FAILURE: Expected default first_automated_billing_month = 2027-01-01!';
  END IF;

  -- 2. Unauthorized student CANNOT invoke readiness simulation or modify gate
  PERFORM set_config('request.jwt.claim.sub', v_stu_a::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;

  BEGIN
    PERFORM public.admin_preview_monthly_billing_readiness('2027-01-01'::date);
    RAISE EXCEPTION 'SECURITY FAILURE: Student read billing readiness preview!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  BEGIN
    PERFORM public.admin_set_first_automated_billing_month('2026-12-01'::date);
    RAISE EXCEPTION 'SECURITY FAILURE: Student modified first_automated_billing_month!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  -- 3. Student submits 5-day Jan 2027 reduction (for Feb 2027 billing preview)
  v_batch_red := public.submit_date_range_reduction_request('2027-01-10'::date, '2027-01-14'::date, 'Preview test', '2026.1', TRUE);
  v_batch_id := (v_batch_red->'batch'->>'id')::uuid;

  -- 4. Admin verifies pre-Jan-1 gate strictly skips Dec 20 and Dec 31, 2026
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  SELECT count(*) INTO v_accts_before FROM public.monthly_accounts;
  SELECT count(*) INTO v_tx_before FROM public.wallet_transactions;

  v_skip_dec := public.run_monthly_cron_pipeline('2026-12-20T00:05:00+05:30'::timestamptz, 'pg_cron', TRUE);
  IF NOT COALESCE((v_skip_dec->>'skipped')::boolean, FALSE) THEN
    RAISE EXCEPTION 'PRE-JAN GATE FAILURE: Pipeline ran on Dec 20, 2026! %', v_skip_dec;
  END IF;

  v_skip_dec31 := public.run_monthly_cron_pipeline('2026-12-31T23:55:00+05:30'::timestamptz, 'pg_cron', TRUE);
  IF NOT COALESCE((v_skip_dec31->>'skipped')::boolean, FALSE) THEN
    RAISE EXCEPTION 'PRE-JAN GATE FAILURE: Pipeline ran on Dec 31, 2026! %', v_skip_dec31;
  END IF;

  -- Verify ZERO November settlements or December bills were created
  SELECT count(*) INTO v_accts_after FROM public.monthly_accounts;
  SELECT count(*) INTO v_tx_after FROM public.wallet_transactions;
  IF v_accts_after <> v_accts_before OR v_tx_after <> v_tx_before THEN
    RAISE EXCEPTION 'PRE-JAN SIDE EFFECT FAILURE: Accounts/tx changed during skipped run!';
  END IF;

  -- 5. Approve 5-day Jan reduction & assign monthly rep, then run strictly READ-ONLY Feb 2027 preview
  PERFORM public.admin_review_reduction_batch(v_batch_id, 'approved', NULL, 'Preview approved');
  v_rep_assign := public.admin_assign_mess_representative(v_stu_rep, 'monthly', TRUE);

  SELECT count(*) INTO v_accts_before FROM public.monthly_accounts;
  SELECT count(*) INTO v_tx_before FROM public.wallet_transactions;

  v_preview := public.admin_preview_monthly_billing_readiness('2027-02-01'::date);

  IF NOT COALESCE((v_preview->>'is_read_only_simulation')::boolean, FALSE) THEN
    RAISE EXCEPTION 'PREVIEW FAILURE: Missing is_read_only_simulation flag!';
  END IF;

  IF (v_preview->'summary'->>'approved_provisional_days')::int < 5 THEN
    RAISE EXCEPTION 'PREVIEW FAILURE: Expected >=5 approved_provisional_days, got %', v_preview->'summary';
  END IF;

  IF (v_preview->'summary'->>'expected_rep_benefit_paise')::bigint < 100000 THEN
    RAISE EXCEPTION 'PREVIEW FAILURE: Expected >=100000 expected_rep_benefit_paise, got %', v_preview->'summary';
  END IF;

  -- Confirm zero DB writes from simulation
  SELECT count(*) INTO v_accts_after FROM public.monthly_accounts;
  SELECT count(*) INTO v_tx_after FROM public.wallet_transactions;
  IF v_accts_after <> v_accts_before OR v_tx_after <> v_tx_before THEN
    RAISE EXCEPTION 'READ-ONLY VIOLATION: Billing preview mutated tables!';
  END IF;

  -- 6. Confirm Jan 2027 preview shows is_before_first_automated_month = false
  v_preview := public.admin_preview_monthly_billing_readiness('2027-01-01'::date);
  IF COALESCE((v_preview->>'is_before_first_automated_month')::boolean, TRUE) THEN
    RAISE EXCEPTION 'GATE PREVIEW FAILURE: Jan 2027 flagged as before first automated month!';
  END IF;

  RAISE NOTICE 'ALL PHASE 3F BILLING READINESS & AUTOMATION GATE CHECKS PASSED.';
END $$;

ROLLBACK;
