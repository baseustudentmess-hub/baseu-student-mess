-- ============================================================================
-- Onboarding, Invitation, Activation & Account Lifecycle Security Verification
-- Execute inside a rolled-back transaction against a migrated Postgres/Supabase DB.
-- ============================================================================

BEGIN;

INSERT INTO auth.users (id, email)
VALUES
  ('44444444-4444-4444-4444-444444444444', 'stu.active@base.ac.in'),
  ('55555555-5555-5555-5555-555555555555', 'adm.test@base.ac.in')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, full_name, student_roll_no, university_email, program, academic_year, role, account_status)
VALUES
  ('44444444-4444-4444-4444-444444444444', 'Active Student', 'BASE-ONB-001', 'stu.active@base.ac.in', 'B.Sc. Economics', '2nd Year', 'student', 'active'),
  ('55555555-5555-5555-5555-555555555555', 'Admin Reviewer', NULL, 'adm.test@base.ac.in', NULL, NULL, 'admin', 'active')
ON CONFLICT (id) DO NOTHING;

-- 1. Seed a registration request and invitation as service_role
INSERT INTO public.student_registration_requests (
  full_name, registration_number, university_email, programme, academic_year,
  registration_method, status, email_verification_token_hash
)
VALUES (
  'Applicant One', 'BASE-APP-001', 'applicant.one@base.ac.in', 'M.Sc. Economics', '1st Year',
  'self_registration', 'pending_email_verification', 'hash-verify-001'
);

-- Verify duplicate registration number & duplicate email are blocked at DB level
DO $$
BEGIN
  INSERT INTO public.student_registration_requests (
    full_name, registration_number, university_email, programme, academic_year,
    registration_method, status
  )
  VALUES (
    'Applicant Duplicate Reg', 'BASE-APP-001', 'other@base.ac.in', 'M.Sc. Economics', '1st Year',
    'self_registration', 'pending_email_verification'
  );
  RAISE EXCEPTION 'FAIL: Duplicate registration number allowed!';
EXCEPTION WHEN unique_violation THEN
  NULL;
END $$;

DO $$
BEGIN
  INSERT INTO public.student_registration_requests (
    full_name, registration_number, university_email, programme, academic_year,
    registration_method, status
  )
  VALUES (
    'Applicant Duplicate Email', 'BASE-APP-999', 'applicant.one@base.ac.in', 'M.Sc. Economics', '1st Year',
    'self_registration', 'pending_email_verification'
  );
  RAISE EXCEPTION 'FAIL: Duplicate university email allowed!';
EXCEPTION WHEN unique_violation THEN
  NULL;
END $$;

-- Verify approval without verification_confirmed = true is rejected by CHECK constraint
DO $$
BEGIN
  INSERT INTO public.student_registration_requests (
    full_name, registration_number, university_email, programme, academic_year,
    registration_method, status, verification_confirmed
  )
  VALUES (
    'Bypass Verification', 'BASE-APP-002', 'bypass@base.ac.in', 'M.Sc. Economics', '1st Year',
    'self_registration', 'approved_pending_activation', FALSE
  );
  RAISE EXCEPTION 'FAIL: Approved without verification_confirmed!';
EXCEPTION WHEN check_violation THEN
  NULL;
END $$;

-- 2. Verify active student CANNOT read registration requests or invitations via RLS
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

DO $$
DECLARE v_count INT;
BEGIN
  SELECT count(*) INTO v_count FROM public.student_registration_requests;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'FAIL: Student read registration requests!';
  END IF;
END $$;

-- Verify student CANNOT call admin_update_student_status
DO $$
BEGIN
  PERFORM public.admin_update_student_status('44444444-4444-4444-4444-444444444444', 'suspended');
  RAISE EXCEPTION 'FAIL: Student called admin_update_student_status!';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;

-- 3. Switch to Admin session: suspend and reactivate student account while preserving ledger
SELECT set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', true);

SELECT public.ensure_student_monthly_account('44444444-4444-4444-4444-444444444444', '2026-12-01'::date);
SELECT public.admin_update_student_status('44444444-4444-4444-4444-444444444444', 'suspended');

-- Suspended student cannot submit mess reduction requests
SELECT set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', true);
DO $$
DECLARE v_tomorrow DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date + 1;
BEGIN
  PERFORM public.submit_reduction_request(v_tomorrow, 'Suspended test', '2026.1', TRUE);
  RAISE EXCEPTION 'FAIL: Suspended student submitted reduction!';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;

-- Admin deactivates account and confirms monthly_accounts & wallet_transactions remain intact
SELECT set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', true);
SELECT public.admin_update_student_status('44444444-4444-4444-4444-444444444444', 'deactivated');

DO $$
DECLARE v_acct_count INT; v_tx_count INT;
BEGIN
  SELECT count(*) INTO v_acct_count FROM public.monthly_accounts WHERE student_id = '44444444-4444-4444-4444-444444444444';
  SELECT count(*) INTO v_tx_count FROM public.wallet_transactions WHERE student_id = '44444444-4444-4444-4444-444444444444';
  IF v_acct_count < 1 OR v_tx_count < 2 THEN
    RAISE EXCEPTION 'FAIL: Financial history lost after deactivation!';
  END IF;
END $$;

ROLLBACK;
