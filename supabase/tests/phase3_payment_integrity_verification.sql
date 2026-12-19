-- ============================================================================
-- Phase 3 Financial Integrity & Payment Isolation Verification Script
-- Execute inside a rolled-back transaction against a seeded Postgres/Supabase DB.
-- ============================================================================

BEGIN;

INSERT INTO auth.users (id, email)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'student.a@base.ac.in'),
  ('22222222-2222-2222-2222-222222222222', 'student.b@base.ac.in'),
  ('33333333-3333-3333-3333-333333333333', 'mess.admin@base.ac.in')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, full_name, student_roll_no, university_email, role, account_status)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'Student A', 'BASE-P3-001', 'student.a@base.ac.in', 'student', 'active'),
  ('22222222-2222-2222-2222-222222222222', 'Student B', 'BASE-P3-002', 'student.b@base.ac.in', 'student', 'active'),
  ('33333333-3333-3333-3333-333333333333', 'Mess Admin', NULL, 'mess.admin@base.ac.in', 'admin', 'active')
ON CONFLICT (id) DO NOTHING;

-- 1. Admin configures UPI settings and runs monthly billing twice (idempotency check)
UPDATE public.portal_settings SET bank_qr_enabled = TRUE WHERE id = 1;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT public.admin_update_payment_settings(
  'baseuniversity@sbi',
  'BASE University Mess Account',
  NULL,
  'Pay exact ₹4,700 and submit UTR.',
  10,
  'sandbox'
);

SELECT public.admin_generate_monthly_billing('2026-12-01'::date, '2026-12-10'::date);
SELECT public.admin_generate_monthly_billing('2026-12-01'::date, '2026-12-10'::date);

-- Confirm only 1 monthly account per student and amount_payable_paise = 470000
DO $$
DECLARE v_count INT; v_payable INT;
BEGIN
  SELECT count(*), max(amount_payable_paise) INTO v_count, v_payable
  FROM public.monthly_accounts
  WHERE student_id = '11111111-1111-1111-1111-111111111111' AND billing_month = '2026-12-01';
  IF v_count <> 1 OR v_payable <> 470000 THEN
    RAISE EXCEPTION 'FAIL: Monthly billing check failed (count=%, payable=%)', v_count, v_payable;
  END IF;
END $$;

-- 2. Student A submits UPI QR payment
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);

DO $$
DECLARE
  v_acct_id UUID;
  v_pay public.payments;
  v_rec_count INT;
BEGIN
  SELECT id INTO v_acct_id
  FROM public.monthly_accounts
  WHERE student_id = '11111111-1111-1111-1111-111111111111' AND billing_month = '2026-12-01';

  v_pay := public.submit_upi_qr_payment(v_acct_id, 'UTR1234567890', NULL);
  IF v_pay.payment_status <> 'pending_verification' OR v_pay.amount_paise <> 470000 THEN
    RAISE EXCEPTION 'FAIL: UPI submission unexpected state %', row_to_json(v_pay);
  END IF;

  -- Confirm NO receipt exists while unverified
  SELECT count(*) INTO v_rec_count FROM public.payment_receipts WHERE payment_id = v_pay.id;
  IF v_rec_count <> 0 THEN
    RAISE EXCEPTION 'FAIL: Receipt created before payment verification!';
  END IF;

  -- Confirm student cannot verify own payment
  BEGIN
    PERFORM public.admin_verify_upi_payment(v_pay.id, 'verified', NULL);
    RAISE EXCEPTION 'FAIL: Student verified own UPI payment!';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END $$;

-- 3. Student B cannot reuse Student A's UTR or read Student A's payment
SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);

DO $$
DECLARE v_count INT; v_acct_b UUID;
BEGIN
  SELECT count(*) INTO v_count
  FROM public.payments
  WHERE student_id = '11111111-1111-1111-1111-111111111111';
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'FAIL: Student B read Student A payment!';
  END IF;

  SELECT id INTO v_acct_b
  FROM public.monthly_accounts
  WHERE student_id = '22222222-2222-2222-2222-222222222222' AND billing_month = '2026-12-01';

  BEGIN
    PERFORM public.submit_upi_qr_payment(v_acct_b, 'UTR1234567890', NULL);
    RAISE EXCEPTION 'FAIL: Duplicate UTR accepted across students!';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END $$;

-- 4. Admin verifies Student A's UPI payment -> receipt issued & account marked paid
SELECT set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);

DO $$
DECLARE
  v_pay_id UUID;
  v_verified public.payments;
  v_rec public.payment_receipts;
BEGIN
  SELECT id INTO v_pay_id
  FROM public.payments
  WHERE upi_utr = 'UTR1234567890'
  LIMIT 1;

  v_verified := public.admin_verify_upi_payment(v_pay_id, 'verified', NULL);
  IF v_verified.payment_status <> 'verified' OR v_verified.receipt_number IS NULL THEN
    RAISE EXCEPTION 'FAIL: Payment not verified properly: %', row_to_json(v_verified);
  END IF;

  SELECT * INTO v_rec FROM public.payment_receipts WHERE payment_id = v_pay_id;
  IF NOT FOUND OR v_rec.amount_paise <> 470000 THEN
    RAISE EXCEPTION 'FAIL: Digital receipt missing or wrong amount!';
  END IF;
END $$;

ROLLBACK;
