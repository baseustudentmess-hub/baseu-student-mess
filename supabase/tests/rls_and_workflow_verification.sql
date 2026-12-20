-- ============================================================================
-- Phase 2 RLS & Transactional Integrity Verification Script (PostgreSQL)
-- Run inside a rolled-back transaction (`BEGIN; ... ROLLBACK;`) against a seeded
-- Supabase / Postgres database to verify all Phase 2 security & financial rules.
-- ============================================================================

BEGIN;

-- Create two test auth users (Student A, Student B) and one Admin
INSERT INTO auth.users (id, email)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'student.a@base.ac.in'),
  ('22222222-2222-2222-2222-222222222222', 'student.b@base.ac.in'),
  ('33333333-3333-3333-3333-333333333333', 'mess.admin@base.ac.in')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, full_name, student_roll_no, university_email, role, account_status)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'Student A', 'BASE-TEST-001', 'student.a@base.ac.in', 'student', 'active'),
  ('22222222-2222-2222-2222-222222222222', 'Student B', 'BASE-TEST-002', 'student.b@base.ac.in', 'student', 'active'),
  ('33333333-3333-3333-3333-333333333333', 'Mess Admin', NULL, 'mess.admin@base.ac.in', 'admin', 'active')
ON CONFLICT (id) DO NOTHING;

-- 1. Simulate Student A session
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

-- Verify Student A cannot read Student B's profile
DO $$
DECLARE v_count INT;
BEGIN
  SELECT count(*) INTO v_count FROM public.profiles WHERE id = '22222222-2222-2222-2222-222222222222';
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'FAIL: Student A read Student B profile!';
  END IF;
END $$;

-- Verify Student A cannot elevate their role to admin
DO $$
BEGIN
  UPDATE public.profiles SET role = 'admin' WHERE id = '11111111-1111-1111-1111-111111111111';
  RAISE EXCEPTION 'FAIL: Student A was able to elevate role!';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;

-- Verify Student A cannot submit late request (for today in IST)
DO $$
DECLARE v_today DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  PERFORM public.submit_reduction_request(v_today, 'Late test', '2026.1', TRUE);
  RAISE EXCEPTION 'FAIL: Late reduction request succeeded!';
EXCEPTION WHEN invalid_parameter_value THEN
  NULL;
END $$;

-- Verify Student A cannot submit without accepting rules
DO $$
DECLARE v_tomorrow DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date + 1;
BEGIN
  PERFORM public.submit_reduction_request(v_tomorrow, 'No rules test', '2026.1', FALSE);
  RAISE EXCEPTION 'FAIL: Submission without rules acceptance succeeded!';
EXCEPTION WHEN invalid_parameter_value THEN
  NULL;
END $$;

-- Verify Student A CAN submit an eligible request for tomorrow IST
DO $$
DECLARE
  v_tomorrow DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date + 1;
  v_req public.reduction_requests;
BEGIN
  v_req := public.submit_reduction_request(v_tomorrow, 'Valid academic visit', '2026.1', TRUE);
  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'FAIL: Submitted request not pending!';
  END IF;
END $$;

-- Verify duplicate submission for same date fails
DO $$
DECLARE v_tomorrow DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date + 1;
BEGIN
  PERFORM public.submit_reduction_request(v_tomorrow, 'Duplicate test', '2026.1', TRUE);
  RAISE EXCEPTION 'FAIL: Duplicate date request succeeded!';
EXCEPTION WHEN unique_violation THEN
  NULL;
END $$;

-- Verify Student A cannot approve their own request
DO $$
DECLARE v_req_id UUID;
BEGIN
  SELECT id INTO v_req_id FROM public.reduction_requests WHERE student_id = '11111111-1111-1111-1111-111111111111' LIMIT 1;
  PERFORM public.review_reduction_request(v_req_id, 'approved', NULL);
  RAISE EXCEPTION 'FAIL: Student approved own request!';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;

-- 2. Switch to Admin session
SELECT set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);

-- Approve Student A's request and verify ₹100 credit goes to next month while fixed charges stay ₹1,700
DO $$
DECLARE
  v_req_id UUID;
  v_req_date DATE;
  v_dest_month DATE;
  v_acct public.monthly_accounts;
  v_tx_count INT;
BEGIN
  SELECT id, requested_date INTO v_req_id, v_req_date
  FROM public.reduction_requests
  WHERE student_id = '11111111-1111-1111-1111-111111111111'
  LIMIT 1;

  PERFORM public.review_reduction_request(v_req_id, 'approved', NULL);

  v_dest_month := (date_trunc('month', v_req_date)::date + INTERVAL '1 month')::date;

  -- Confirm approval keeps credit provisional until month-end settlement
  IF EXISTS (
    SELECT 1 FROM public.monthly_accounts
    WHERE student_id = '11111111-1111-1111-1111-111111111111'
      AND billing_month = v_dest_month
      AND reduction_credit_paise > 0
  ) THEN
    RAISE EXCEPTION 'FAIL: Credit applied prior to month-end settlement!';
  END IF;

  -- Settle absence month -> credits ₹100 to next month food wallet while fixed charges stay ₹1,700
  PERFORM public.admin_settle_month_reductions(date_trunc('month', v_req_date)::date, 'admin_manual', FALSE);

  SELECT * INTO v_acct
  FROM public.monthly_accounts
  WHERE student_id = '11111111-1111-1111-1111-111111111111'
    AND billing_month = v_dest_month;

  IF v_acct.fixed_charge_paise <> 170000 OR v_acct.reduction_credit_paise <> 10000 OR v_acct.wallet_payable_paise <> 290000 OR v_acct.amount_payable_paise <> 460000 THEN
    RAISE EXCEPTION 'FAIL: Unexpected monthly_accounts balances: %', row_to_json(v_acct);
  END IF;

  SELECT count(*) INTO v_tx_count
  FROM public.wallet_transactions
  WHERE monthly_account_id = v_acct.id AND transaction_type = 'reduction_credit';

  IF v_tx_count <> 1 THEN
    RAISE EXCEPTION 'FAIL: Expected 1 reduction_credit transaction, found %', v_tx_count;
  END IF;

  -- Re-approving the same request must fail and not duplicate credits
  BEGIN
    PERFORM public.review_reduction_request(v_req_id, 'approved', NULL);
    RAISE EXCEPTION 'FAIL: Duplicate approval succeeded!';
  EXCEPTION WHEN SQLSTATE '23505' THEN
    NULL;
  END;
END $$;

ROLLBACK;
