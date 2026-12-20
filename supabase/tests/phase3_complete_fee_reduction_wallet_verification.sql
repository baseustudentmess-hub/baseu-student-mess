-- ============================================================================
-- Verification Script: Phase 3 — Complete Mess Fee, Reduction & Wallet System
-- ============================================================================
-- Executes all DB-level Phase 3 scenarios inside an atomic ROLLBACK block.
-- Zero production rows are modified.
-- ============================================================================
BEGIN;

DO $$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_stu_a UUID := gen_random_uuid();
  v_stu_b UUID := gen_random_uuid();
  v_stu_rep UUID := gen_random_uuid();
  v_today_ist DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_batch_cross JSONB;
  v_batch_cross_id UUID;
  v_batch_full JSONB;
  v_batch_full_id UUID;
  v_batch_att JSONB;
  v_batch_att_id UUID;
  v_req_cancel_id UUID;
  v_req_keep_id UUID;
  v_bulk_res JSONB;
  v_rep_assign JSONB;
  v_acct_a public.monthly_accounts;
  v_acct_rep public.monthly_accounts;
  v_acct_full public.monthly_accounts;
  v_conf_id UUID;
  v_settle_1 JSONB;
  v_settle_2 JSONB;
  v_pipe_res JSONB;
  v_kitchen JSONB;
  v_analytics JSONB;
  v_stmt JSONB;
  v_preview JSONB;
  v_cycle public.billing_cycles;
  v_att_res1 JSONB;
  v_att_res2 JSONB;
BEGIN
  INSERT INTO auth.users (id, email)
  VALUES
    (v_admin, 'p3.admin@base.ac.in'),
    (v_stu_a, 'p3.stua@base.ac.in'),
    (v_stu_b, 'p3.stub@base.ac.in'),
    (v_stu_rep, 'p3.rep@base.ac.in');

  INSERT INTO public.profiles (id, full_name, student_roll_no, university_email, role, account_status)
  VALUES
    (v_admin, 'Phase 3 Admin', 'ADM-P3', 'p3.admin@base.ac.in', 'admin', 'active'),
    (v_stu_a, 'Phase 3 Student A', '26P3A001', 'p3.stua@base.ac.in', 'student', 'active'),
    (v_stu_b, 'Phase 3 Student B', '26P3B002', 'p3.stub@base.ac.in', 'student', 'active'),
    (v_stu_rep, 'Phase 3 Rep Student', '26P3R003', 'p3.rep@base.ac.in', 'student', 'active');

  -- 1. Unauthorized student access guard checks
  PERFORM set_config('request.jwt.claim.sub', v_stu_a::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;

  BEGIN
    PERFORM public.admin_settle_month_reductions('2027-01-01'::date);
    RAISE EXCEPTION 'SECURITY FAILURE: Student triggered month-end settlement!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  BEGIN
    PERFORM public.admin_close_billing_month('2027-01-01'::date);
    RAISE EXCEPTION 'SECURITY FAILURE: Student closed billing month!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  -- 2. Deadline checks: today IST and past dates strictly rejected
  BEGIN
    PERFORM public.submit_date_range_reduction_request(v_today_ist, v_today_ist, 'Same day test', '2026.1', TRUE);
    RAISE EXCEPTION 'DEADLINE FAILURE: Same-day reduction allowed!';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  BEGIN
    PERFORM public.submit_date_range_reduction_request((v_today_ist - 1), (v_today_ist - 1), 'Past day test', '2026.1', TRUE);
    RAISE EXCEPTION 'DEADLINE FAILURE: Retrospective reduction allowed!';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  -- 3. Cross-month + Cross-year application (Dec 25 2027 .. Jan 05 2028 = 12 days)
  v_batch_cross := public.submit_date_range_reduction_request('2027-12-25'::date, '2028-01-05'::date, 'Winter break', '2026.1', TRUE);
  v_batch_cross_id := (v_batch_cross->'batch'->>'id')::uuid;
  IF (v_batch_cross->'batch'->>'total_days')::int <> 12 THEN
    RAISE EXCEPTION 'CROSS-YEAR FAILURE: Expected 12 days, got %', v_batch_cross->'batch'->>'total_days';
  END IF;

  -- 4. Duplicate/overlapping application rejected
  BEGIN
    PERFORM public.submit_date_range_reduction_request('2027-12-30'::date, '2028-01-02'::date, 'Overlap test', '2026.1', TRUE);
    RAISE EXCEPTION 'DUPLICATE FAILURE: Overlapping reduction range was allowed!';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;

  -- 5. Full-month 31-day reduction (May 2028) & Leap-year February (Feb 2028 = 29 days)
  v_batch_full := public.submit_date_range_reduction_request('2028-05-01'::date, '2028-05-31'::date, 'May vacation', '2026.1', TRUE);
  v_batch_full_id := (v_batch_full->'batch'->>'id')::uuid;

  PERFORM set_config('request.jwt.claim.sub', v_stu_b::text, true);
  PERFORM public.submit_date_range_reduction_request('2028-02-01'::date, '2028-02-29'::date, 'Leap Feb break', '2026.1', TRUE);

  -- Student A also applies 5 days for Jan 2028 attendance conflict & selective cancellation test (Jan 10..Jan 14 2028)
  PERFORM set_config('request.jwt.claim.sub', v_stu_a::text, true);
  v_batch_att := public.submit_date_range_reduction_request('2028-01-10'::date, '2028-01-14'::date, 'Trip', '2026.1', TRUE);
  v_batch_att_id := (v_batch_att->'batch'->>'id')::uuid;

  -- Student Rep submits 25 days in Mar 2028 (gross ₹2,500 -> combined with ₹1,000 rep in Apr 2028 = ₹3,500 -> cap ₹3,000!)
  PERFORM set_config('request.jwt.claim.sub', v_stu_rep::text, true);
  PERFORM public.submit_date_range_reduction_request('2028-03-01'::date, '2028-03-25'::date, 'Research visit', '2026.1', TRUE);

  -- 6. Student CANNOT approve own batch
  BEGIN
    PERFORM public.admin_review_reduction_batch(v_batch_cross_id, 'approved', NULL, NULL);
    RAISE EXCEPTION 'SECURITY FAILURE: Student approved own batch!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  -- 7. Admin Bulk Approval (with server-side validation) -> leaves credits strictly PROVISIONAL!
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_bulk_res := public.admin_bulk_review_reduction_batches(
    ARRAY[
      v_batch_cross_id,
      v_batch_full_id,
      v_batch_att_id,
      (SELECT id FROM public.reduction_request_batches WHERE student_id = v_stu_rep LIMIT 1)
    ],
    'approved',
    NULL,
    'Bulk verified'
  );
  IF (v_bulk_res->>'succeeded_count')::int <> 4 THEN
    RAISE EXCEPTION 'BULK APPROVAL FAILURE: Expected 4 succeeded, got %', v_bulk_res;
  END IF;

  -- Verify Dec 2027 approval did NOT credit Jan 2028 wallet before settlement!
  IF EXISTS (
    SELECT 1 FROM public.monthly_accounts
    WHERE student_id = v_stu_a AND billing_month = '2028-01-01'::date AND reduction_credit_paise > 0
  ) THEN
    RAISE EXCEPTION 'PROVISIONAL FAILURE: Credit applied before month-end settlement!';
  END IF;

  -- 8. Student flexible self-cancellation of future approved date (cancels 2028-01-14 without admin approval!)
  PERFORM set_config('request.jwt.claim.sub', v_stu_a::text, true);
  SELECT id INTO v_req_cancel_id FROM public.reduction_requests
  WHERE batch_id = v_batch_att_id AND requested_date = '2028-01-14'::date;
  SELECT id INTO v_req_keep_id FROM public.reduction_requests
  WHERE batch_id = v_batch_att_id AND requested_date = '2028-01-10'::date;

  PERFORM public.student_cancel_reduction_dates(ARRAY[v_req_cancel_id], 'Returned early');
  IF (SELECT status FROM public.reduction_requests WHERE id = v_req_cancel_id) <> 'cancelled' THEN
    RAISE EXCEPTION 'CANCELLATION FAILURE: Approved future date not cancelled!';
  END IF;

  -- Student cannot access Student B modification history
  IF EXISTS (SELECT 1 FROM public.reduction_modification_history WHERE student_id = v_stu_b) THEN
    RAISE EXCEPTION 'ISOLATION FAILURE: Student A read Student B modification history!';
  END IF;

  -- 9. Attendance conflict detection (2 punches on same day 2028-01-10 -> 1 conflict held, ZERO automatic financial reversal!)
  RESET ROLE;
  v_att_res1 := public.reconcile_attendance_log_entry('DEV-P3', '26P3A001', '2028-01-10T08:15:00+05:30'::timestamptz);
  v_att_res2 := public.reconcile_attendance_log_entry('DEV-P3', '26P3A001', '2028-01-10T13:10:00+05:30'::timestamptz);
  IF NOT (v_att_res1->>'conflict_flagged')::boolean OR (v_att_res1->>'conflict_adjusted')::boolean THEN
    RAISE EXCEPTION 'CONFLICT DETECTION FAILURE: Expected flagged=true, auto-adjusted=false!';
  END IF;
  IF (SELECT meal_punch_count FROM public.reduction_attendance_conflicts WHERE reduction_request_id = v_req_keep_id) <> 2 THEN
    RAISE EXCEPTION 'CONFLICT DEDUP FAILURE: Multiple same-day punches did not consolidate into meal_punch_count=2!';
  END IF;

  -- 10. Month-end settlement for Jan 2028: holds unresolved conflict on Jan 10, settles Jan 1..Jan 5 + Jan 11..13 (8 days = ₹800 -> Feb 2028)!
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;

  v_settle_1 := public.admin_settle_month_reductions('2028-01-01'::date, 'admin_manual', FALSE);
  SELECT * INTO v_acct_a FROM public.monthly_accounts WHERE student_id = v_stu_a AND billing_month = '2028-02-01'::date;
  IF v_acct_a.reduction_credit_paise <> 80000 THEN
    RAISE EXCEPTION 'SETTLEMENT HOLD FAILURE: Expected ₹800 in Feb 2028 (holding Jan 10 & excluding cancelled Jan 14), got %', v_acct_a.reduction_credit_paise;
  END IF;

  -- Duplicate settlement without resolved holds does NOT duplicate credits!
  v_settle_2 := public.admin_settle_month_reductions('2028-01-01'::date, 'admin_manual', FALSE);
  IF NOT (v_settle_2->>'already_settled')::boolean THEN
    RAISE EXCEPTION 'IDEMPOTENCY FAILURE: Duplicate settlement re-executed!';
  END IF;

  -- Admin dismisses Jan 10 conflict & runs Settle Resolved Holds -> adds ₹100 (total ₹900)
  SELECT id INTO v_conf_id FROM public.reduction_attendance_conflicts WHERE reduction_request_id = v_req_keep_id;
  PERFORM public.admin_resolve_attendance_conflict(v_conf_id, 'dismiss', 'Biometric clock drift dismissed');
  PERFORM public.admin_settle_month_reductions('2028-01-01'::date, 'recovery_retry', TRUE);
  SELECT * INTO v_acct_a FROM public.monthly_accounts WHERE student_id = v_stu_a AND billing_month = '2028-02-01'::date;
  IF v_acct_a.reduction_credit_paise <> 90000 OR v_acct_a.amount_payable_paise <> 380000 THEN
    RAISE EXCEPTION 'HELD CONFLICT SETTLE FAILURE: Expected ₹900 credit / ₹3,800 payable, got credit=%, pay=%',
      v_acct_a.reduction_credit_paise, v_acct_a.amount_payable_paise;
  END IF;

  -- 11. Full-month 31-day reduction (May 2028 = ₹3,100 gross -> capped at ₹3,000 in June 2028, fixed ₹1,700 compulsory, ₹100 forfeited!)
  PERFORM public.admin_settle_month_reductions('2028-05-01'::date, 'admin_manual', FALSE);
  SELECT * INTO v_acct_full FROM public.monthly_accounts WHERE student_id = v_stu_a AND billing_month = '2028-06-01'::date;
  IF v_acct_full.reduction_credit_paise <> 300000 OR v_acct_full.excess_benefit_forfeited_paise <> 10000 OR v_acct_full.fixed_payable_paise <> 170000 OR v_acct_full.amount_payable_paise <> 170000 THEN
    RAISE EXCEPTION 'FULL-MONTH CAP FAILURE: Expected credit=300000 forfeited=10000 payable=170000, got credit=% forfeited=% pay=%',
      v_acct_full.reduction_credit_paise, v_acct_full.excess_benefit_forfeited_paise, v_acct_full.amount_payable_paise;
  END IF;

  -- 12. Combined Rep (₹1,000) + Reduction (₹2,500) in Apr 2028 -> capped at ₹3,000, ₹500 forfeited, ₹1,700 payable (Example 3!)
  v_rep_assign := public.admin_assign_mess_representative(v_stu_rep, 'monthly', FALSE);
  PERFORM public.admin_issue_monthly_rep_benefit((v_rep_assign->'representative'->>'id')::uuid, '2028-04-01'::date);
  PERFORM public.admin_settle_month_reductions('2028-03-01'::date, 'admin_manual', FALSE);
  SELECT * INTO v_acct_rep FROM public.monthly_accounts WHERE student_id = v_stu_rep AND billing_month = '2028-04-01'::date;
  IF v_acct_rep.representative_benefit_paise <> 100000 OR v_acct_rep.reduction_credit_paise <> 200000 OR v_acct_rep.excess_benefit_forfeited_paise <> 50000 OR v_acct_rep.amount_payable_paise <> 170000 THEN
    RAISE EXCEPTION 'COMBINED CAP FAILURE (Ex 3): rep=% red=% forfeited=% payable=%',
      v_acct_rep.representative_benefit_paise, v_acct_rep.reduction_credit_paise, v_acct_rep.excess_benefit_forfeited_paise, v_acct_rep.amount_payable_paise;
  END IF;

  -- 13. Fee impact preview, Monthly Billing Pipeline, Kitchen Planning, Analytics, Adjustments & Closing
  v_preview := public.admin_preview_mess_fee_impact(180000, 330000, 11000, 'future_month', '2028-07-01'::date);
  IF (v_preview->'proposed'->>'total_monthly_fee_paise')::int <> 510000 THEN
    RAISE EXCEPTION 'FEE PREVIEW FAILURE: %', v_preview;
  END IF;

  v_pipe_res := public.run_monthly_cron_pipeline('2028-04-01T00:05:00+05:30'::timestamptz, 'pg_cron', TRUE);
  IF (v_pipe_res->>'status') IS NULL THEN
    RAISE EXCEPTION 'CRON PIPELINE FAILURE: %', v_pipe_res;
  END IF;

  v_kitchen := public.get_kitchen_planning_summary('2028-05-10'::date, 7);
  IF NOT (v_kitchen->>'is_estimate')::boolean THEN
    RAISE EXCEPTION 'KITCHEN PLANNING FAILURE: is_estimate must be true!';
  END IF;

  v_analytics := public.get_reduction_analytics('2028-01-01'::date, '2028-05-31'::date);
  IF (v_analytics->'kpis'->>'approved_absence_days')::int < 50 THEN
    RAISE EXCEPTION 'ANALYTICS FAILURE: Unexpected absence day count %', v_analytics;
  END IF;

  -- 14. Authorized Account Adjustment + Monthly Close + Locked Regeneration + Post-Close Adjustment
  PERFORM public.admin_adjust_monthly_account(v_acct_a.id, 'food_wallet', 'credit', -20000, 'Mess committee fee waiver adjustment', 'MIN-2028-02');
  v_cycle := public.admin_close_billing_month('2028-02-01'::date, 'Books closed cleanly');
  IF NOT v_cycle.is_closed THEN
    RAISE EXCEPTION 'MONTHLY CLOSE FAILURE: Cycle not locked!';
  END IF;

  BEGIN
    PERFORM public.admin_generate_monthly_billing('2028-02-01'::date, NULL, 'admin_manual');
    RAISE EXCEPTION 'CLOSED MONTH GUARD FAILURE: Closed cycle regenerated!';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  PERFORM public.admin_adjust_monthly_account(v_acct_a.id, 'fixed_charge', 'post_close_correction', -10000, 'Authorized post-close audit waiver', 'AUD-09');
  v_stmt := public.get_monthly_statement_data(v_stu_a, '2028-02-01'::date);
  IF NOT (v_stmt->>'is_closed')::boolean OR jsonb_array_length(v_stmt->'adjustments') <> 2 THEN
    RAISE EXCEPTION 'STATEMENT FAILURE: Expected closed=true and 2 adjustments, got %', v_stmt;
  END IF;

  -- 15. Automatic Day-2 Recovery Retry & Day-3 Idempotent Skip
  v_pipe_res := public.run_monthly_cron_pipeline('2028-09-02T00:05:00+05:30'::timestamptz, 'pg_cron', TRUE);
  IF (v_pipe_res->>'trigger_source') <> 'recovery_retry' OR (v_pipe_res->>'status') NOT IN ('succeeded', 'succeeded_with_warnings') THEN
    RAISE EXCEPTION 'RECOVERY RETRY FAILURE: Expected recovery_retry success on day 2, got %', v_pipe_res;
  END IF;

  v_pipe_res := public.run_monthly_cron_pipeline('2028-09-03T00:05:00+05:30'::timestamptz, 'pg_cron', TRUE);
  IF NOT COALESCE((v_pipe_res->>'skipped')::boolean, FALSE) THEN
    RAISE EXCEPTION 'IDEMPOTENT SKIP FAILURE: Expected skipped=true on day 3 after success, got %', v_pipe_res;
  END IF;

  -- 16. Missing JWT claims with simulated PostgREST request.headers MUST reject with 42501
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.headers', '{"host":"ldwdjfoxpdpljadrgfbi.supabase.co"}', true);

  BEGIN
    PERFORM public.run_monthly_cron_pipeline('2028-10-01T00:05:00+05:30'::timestamptz, 'pg_cron', TRUE);
    RAISE EXCEPTION 'SECURITY FAILURE: Missing JWT with PostgREST headers executed pipeline!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  BEGIN
    PERFORM public.admin_settle_month_reductions('2028-09-01'::date, 'admin_manual', FALSE);
    RAISE EXCEPTION 'SECURITY FAILURE: Missing JWT with PostgREST headers executed settlement!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  BEGIN
    PERFORM public.admin_generate_monthly_billing('2028-10-01'::date, NULL, 'admin_manual');
    RAISE EXCEPTION 'SECURITY FAILURE: Missing JWT with PostgREST headers executed billing!';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  PERFORM set_config('request.headers', '', true);

  RAISE NOTICE 'ALL PHASE 3 COMPLETE FEE, REDUCTION & WALLET DB VERIFICATION CHECKS PASSED.';
END $$;

ROLLBACK;
