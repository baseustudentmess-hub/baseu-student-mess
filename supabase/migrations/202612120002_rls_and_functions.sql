-- ============================================================================
-- BASE University Student Mess Portal — Phase 2 Security, Triggers, RLS & RPCs
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Timestamp & Immutability Triggers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_monthly_accounts_updated_at ON public.monthly_accounts;
CREATE TRIGGER trg_monthly_accounts_updated_at
  BEFORE UPDATE ON public.monthly_accounts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Prevent students or non-service callers from changing role or account_status directly
CREATE OR REPLACE FUNCTION public.guard_profile_privilege_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
BEGIN
  IF v_jwt_role = 'service_role' OR current_user IN ('postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Unauthorized: role cannot be modified via client profile update.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.account_status IS DISTINCT FROM OLD.account_status THEN
    RAISE EXCEPTION 'Unauthorized: account status must be managed through admin RPC.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.student_roll_no IS DISTINCT FROM OLD.student_roll_no THEN
    RAISE EXCEPTION 'Unauthorized: student_roll_no is institutionally locked.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.university_email IS DISTINCT FROM OLD.university_email THEN
    RAISE EXCEPTION 'Unauthorized: university_email cannot be altered directly.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_privileges ON public.profiles;
CREATE TRIGGER trg_guard_profile_privileges
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_privilege_columns();

-- Validate university email domain against portal_settings
CREATE OR REPLACE FUNCTION public.validate_profile_university_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_domains TEXT[];
  v_domain TEXT;
BEGIN
  NEW.university_email := lower(trim(NEW.university_email));
  v_domain := split_part(NEW.university_email, '@', 2);

  SELECT approved_email_domains INTO v_domains
  FROM public.portal_settings
  WHERE id = 1;

  IF NEW.role = 'student' AND NOT (v_domain = ANY(COALESCE(v_domains, ARRAY['base.ac.in']::TEXT[]))) THEN
    RAISE EXCEPTION 'Invalid university email domain (%). Approved domains: %', v_domain, v_domains
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_profile_email ON public.profiles;
CREATE TRIGGER trg_validate_profile_email
  BEFORE INSERT OR UPDATE OF university_email, role ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.validate_profile_university_email();

-- Make wallet_transactions & admin_audit_logs strictly append-only
CREATE OR REPLACE FUNCTION public.prevent_append_only_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Ledger table % is append-only; UPDATE and DELETE are prohibited.', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_wallet_tx_append_only ON public.wallet_transactions;
CREATE TRIGGER trg_wallet_tx_append_only
  BEFORE UPDATE OR DELETE ON public.wallet_transactions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON public.admin_audit_logs;
CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.admin_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- ----------------------------------------------------------------------------
-- 2. Trusted Role & Domain Helpers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_active_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'admin'
      AND account_status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_active_student()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'student'
      AND account_status = 'active'
  );
$$;

-- Centralized Credit Destination Month Calculation (Confirmed Rule):
-- Always credits the calendar month immediately following requested_date.
CREATE OR REPLACE FUNCTION public.resolve_credit_billing_month(
  p_requested_date DATE,
  p_reviewed_at TIMESTAMPTZ DEFAULT now()
)
RETURNS DATE
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mode TEXT;
BEGIN
  SELECT credit_destination_mode INTO v_mode
  FROM public.portal_settings
  WHERE id = 1;

  -- Confirmed rule: next month from requested_date
  RETURN (date_trunc('month', p_requested_date)::date + INTERVAL '1 month')::date;
END;
$$;

-- Idempotently ensure a monthly_accounts row + initial ledger entries exist
CREATE OR REPLACE FUNCTION public.ensure_student_monthly_account(
  p_student_id UUID,
  p_billing_month DATE
)
RETURNS public.monthly_accounts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_month DATE := date_trunc('month', p_billing_month)::date;
  v_account public.monthly_accounts;
  v_inserted BOOLEAN := FALSE;
BEGIN
  INSERT INTO public.monthly_accounts (
    student_id,
    billing_month,
    fixed_charge_paise,
    base_food_wallet_paise,
    reduction_credit_paise
  )
  VALUES (
    p_student_id,
    v_month,
    170000,
    300000,
    0
  )
  ON CONFLICT (student_id, billing_month) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  SELECT * INTO v_account
  FROM public.monthly_accounts
  WHERE student_id = p_student_id
    AND billing_month = v_month
  FOR UPDATE;

  IF v_inserted THEN
    INSERT INTO public.wallet_transactions (
      student_id,
      monthly_account_id,
      transaction_type,
      amount_paise,
      description,
      reference_id
    )
    VALUES
      (
        p_student_id,
        v_account.id,
        'fixed_charge',
        -170000,
        'Compulsory monthly fixed mess & establishment fee (' || to_char(v_month, 'Mon YYYY') || ')',
        NULL
      ),
      (
        p_student_id,
        v_account.id,
        'base_wallet',
        300000,
        'Monthly base food wallet allocation (' || to_char(v_month, 'Mon YYYY') || ')',
        NULL
      );
  END IF;

  RETURN v_account;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Student RPC: Submit One-Day Mess Reduction Request (IST Enforced)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_reduction_request(
  p_requested_date DATE,
  p_reason TEXT,
  p_rules_version TEXT,
  p_rules_accepted BOOLEAN
)
RETURNS public.reduction_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_now_ist TIMESTAMP := (now() AT TIME ZONE 'Asia/Kolkata');
  v_today_ist DATE := v_now_ist::date;
  v_active_rules_version TEXT;
  v_clean_reason TEXT := trim(COALESCE(p_reason, ''));
  v_created public.reduction_requests;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Only active student accounts may submit mess reduction requests.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT COALESCE(p_rules_accepted, FALSE) THEN
    RAISE EXCEPTION 'You must accept the mess reduction rules before submitting.'
      USING ERRCODE = '22023';
  END IF;

  SELECT active_rules_version INTO v_active_rules_version
  FROM public.portal_settings
  WHERE id = 1;

  IF COALESCE(p_rules_version, '') <> COALESCE(v_active_rules_version, '2026.1') THEN
    RAISE EXCEPTION 'Outdated rules version (%). Please review and accept the current rules (%).',
      p_rules_version, v_active_rules_version
      USING ERRCODE = '22023';
  END IF;

  IF char_length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'Please provide a brief reason (at least 3 characters).'
      USING ERRCODE = '22023';
  END IF;

  -- Server-side IST deadline check:
  -- Deadline is 11:59 PM IST on the preceding calendar day (so requested_date must be > today in IST).
  IF p_requested_date IS NULL OR p_requested_date <= v_today_ist THEN
    RAISE EXCEPTION 'Deadline passed: requests must be submitted before 11:59 PM IST on the preceding calendar day (current IST date: %).',
      to_char(v_today_ist, 'YYYY-MM-DD')
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.reduction_requests
    WHERE student_id = v_uid
      AND requested_date = p_requested_date
  ) THEN
    RAISE EXCEPTION 'A mess reduction request for % has already been submitted.',
      to_char(p_requested_date, 'DD Mon YYYY')
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.reduction_requests (
    student_id,
    requested_date,
    submitted_at,
    reason,
    status,
    rules_version,
    rules_accepted_at
  )
  VALUES (
    v_uid,
    p_requested_date,
    now(),
    v_clean_reason,
    'pending',
    v_active_rules_version,
    now()
  )
  RETURNING * INTO v_created;

  RETURN v_created;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Admin RPC: Atomic Approval / Rejection + Idempotent ₹100 Credit
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.review_reduction_request(
  p_request_id UUID,
  p_decision TEXT,
  p_rejection_reason TEXT DEFAULT NULL
)
RETURNS public.reduction_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_req public.reduction_requests;
  v_updated public.reduction_requests;
  v_dest_month DATE;
  v_dest_account public.monthly_accounts;
  v_clean_rejection TEXT := trim(COALESCE(p_rejection_reason, ''));
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may review reduction requests.'
      USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid decision (%). Must be approved or rejected.', p_decision
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_req
  FROM public.reduction_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reduction request not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_req.student_id = v_admin_id THEN
    RAISE EXCEPTION 'Security violation: self-approval is forbidden.'
      USING ERRCODE = '42501';
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'This request has already been % and cannot be processed twice.', v_req.status
      USING ERRCODE = '23505';
  END IF;

  IF p_decision = 'rejected' THEN
    IF char_length(v_clean_rejection) < 3 THEN
      RAISE EXCEPTION 'A rejection reason (at least 3 characters) is required.'
        USING ERRCODE = '22023';
    END IF;

    UPDATE public.reduction_requests
    SET status = 'rejected',
        reviewed_by = v_admin_id,
        reviewed_at = now(),
        rejection_reason = v_clean_rejection
    WHERE id = p_request_id
    RETURNING * INTO v_updated;

    INSERT INTO public.admin_audit_logs (
      acting_admin_id,
      action,
      target_table,
      target_id,
      metadata
    )
    VALUES (
      v_admin_id,
      'reject_reduction_request',
      'reduction_requests',
      v_updated.id,
      jsonb_build_object(
        'student_id', v_updated.student_id,
        'requested_date', v_updated.requested_date,
        'rejection_reason', v_clean_rejection
      )
    );

    RETURN v_updated;
  END IF;

  -- Decision = 'approved': atomic status update + next-month account + ₹100 credit + audit log
  v_dest_month := public.resolve_credit_billing_month(v_req.requested_date, now());
  v_dest_account := public.ensure_student_monthly_account(v_req.student_id, v_dest_month);

  INSERT INTO public.wallet_transactions (
    student_id,
    monthly_account_id,
    transaction_type,
    amount_paise,
    description,
    reference_id
  )
  VALUES (
    v_req.student_id,
    v_dest_account.id,
    'reduction_credit',
    10000,
    'Approved 1-day mess reduction credit for ' || to_char(v_req.requested_date, 'DD Mon YYYY')
      || ' (credited to ' || to_char(v_dest_month, 'Mon YYYY') || ' food wallet)',
    v_req.id
  );

  UPDATE public.monthly_accounts
  SET reduction_credit_paise = reduction_credit_paise + 10000
  WHERE id = v_dest_account.id;

  UPDATE public.reduction_requests
  SET status = 'approved',
      reviewed_by = v_admin_id,
      reviewed_at = now(),
      rejection_reason = NULL
  WHERE id = p_request_id
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id,
    action,
    target_table,
    target_id,
    metadata
  )
  VALUES (
    v_admin_id,
    'approve_reduction_request',
    'reduction_requests',
    v_updated.id,
    jsonb_build_object(
      'student_id', v_updated.student_id,
      'requested_date', v_updated.requested_date,
      'credit_paise', 10000,
      'destination_billing_month', v_dest_month,
      'monthly_account_id', v_dest_account.id
    )
  );

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Admin RPC: Manage Student Account Status (Audit Logged)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_update_student_status(
  p_student_id UUID,
  p_new_status TEXT
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_target public.profiles;
  v_updated public.profiles;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may change account status.'
      USING ERRCODE = '42501';
  END IF;

  IF p_new_status NOT IN ('active', 'suspended') THEN
    RAISE EXCEPTION 'Invalid status (%).', p_new_status USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_target
  FROM public.profiles
  WHERE id = p_student_id
    AND role = 'student'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student profile not found.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.profiles
  SET account_status = p_new_status
  WHERE id = p_student_id
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id,
    action,
    target_table,
    target_id,
    metadata
  )
  VALUES (
    v_admin_id,
    'update_student_account_status',
    'profiles',
    p_student_id,
    jsonb_build_object(
      'previous_status', v_target.account_status,
      'new_status', p_new_status
    )
  );

  RETURN v_updated;
END;
$$;

-- Student helper RPC: ensure current month ledger exists for logged-in student
CREATE OR REPLACE FUNCTION public.ensure_my_current_monthly_account()
RETURNS public.monthly_accounts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_current_month_ist DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  RETURN public.ensure_student_monthly_account(v_uid, v_current_month_ist);
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Row Level Security Policies & Table Privileges
-- ----------------------------------------------------------------------------
ALTER TABLE public.portal_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monthly_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reduction_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;

-- Restrict direct write privileges from authenticated users (writes go through SECURITY DEFINER RPCs)
REVOKE ALL ON public.portal_settings FROM anon, authenticated;
REVOKE ALL ON public.profiles FROM anon, authenticated;
REVOKE ALL ON public.monthly_accounts FROM anon, authenticated;
REVOKE ALL ON public.reduction_requests FROM anon, authenticated;
REVOKE ALL ON public.wallet_transactions FROM anon, authenticated;
REVOKE ALL ON public.payments FROM anon, authenticated;
REVOKE ALL ON public.admin_audit_logs FROM anon, authenticated;

GRANT SELECT ON public.portal_settings TO anon, authenticated;
GRANT SELECT ON public.profiles TO authenticated;
GRANT UPDATE (full_name, hostel_block, program) ON public.profiles TO authenticated;
GRANT SELECT ON public.monthly_accounts TO authenticated;
GRANT SELECT ON public.reduction_requests TO authenticated;
GRANT SELECT ON public.wallet_transactions TO authenticated;
GRANT SELECT ON public.payments TO authenticated;
GRANT SELECT ON public.admin_audit_logs TO authenticated;

GRANT EXECUTE ON FUNCTION public.submit_reduction_request(DATE, TEXT, TEXT, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.review_reduction_request(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_student_status(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_my_current_monthly_account() TO authenticated;

-- portal_settings: readable by clients (to check active rules & configured domains)
DROP POLICY IF EXISTS portal_settings_read ON public.portal_settings;
CREATE POLICY portal_settings_read
  ON public.portal_settings
  FOR SELECT
  TO anon, authenticated
  USING (true);

-- profiles: students see only their own row; active admins see all rows
DROP POLICY IF EXISTS profiles_select_own_or_admin ON public.profiles;
CREATE POLICY profiles_select_own_or_admin
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (id = auth.uid() OR public.is_active_admin());

DROP POLICY IF EXISTS profiles_update_own_safe_fields ON public.profiles;
CREATE POLICY profiles_update_own_safe_fields
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid());

-- monthly_accounts: students read own; admins read all
DROP POLICY IF EXISTS monthly_accounts_select ON public.monthly_accounts;
CREATE POLICY monthly_accounts_select
  ON public.monthly_accounts
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() OR public.is_active_admin());

-- reduction_requests: students read own; admins read all (inserts/updates via RPCs only)
DROP POLICY IF EXISTS reduction_requests_select ON public.reduction_requests;
CREATE POLICY reduction_requests_select
  ON public.reduction_requests
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() OR public.is_active_admin());

-- wallet_transactions: students read own; admins read all
DROP POLICY IF EXISTS wallet_transactions_select ON public.wallet_transactions;
CREATE POLICY wallet_transactions_select
  ON public.wallet_transactions
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() OR public.is_active_admin());

-- payments: students read own; admins read all
DROP POLICY IF EXISTS payments_select ON public.payments;
CREATE POLICY payments_select
  ON public.payments
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() OR public.is_active_admin());

-- admin_audit_logs: strictly admins only
DROP POLICY IF EXISTS admin_audit_logs_admin_only ON public.admin_audit_logs;
CREATE POLICY admin_audit_logs_admin_only
  ON public.admin_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());
