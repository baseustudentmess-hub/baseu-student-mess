-- ============================================================================
-- BASE University Student Mess Portal — Student Registration, Invitations,
-- Verification, Approval, Activation & Account Lifecycle Management
-- ============================================================================
-- Preserves all Phase 1-3 tables, fee structures (₹1,700 + ₹3,000 = ₹4,700),
-- reduction rules (₹100 next-month credit), and payment verification policies.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Extend portal_settings with Configurable Token Expiry Periods
-- ----------------------------------------------------------------------------
ALTER TABLE public.portal_settings
  ADD COLUMN IF NOT EXISTS activation_expiry_hours INTEGER NOT NULL DEFAULT 48,
  ADD COLUMN IF NOT EXISTS invitation_expiry_days INTEGER NOT NULL DEFAULT 7;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_portal_settings_activation_expiry'
  ) THEN
    ALTER TABLE public.portal_settings
      ADD CONSTRAINT chk_portal_settings_activation_expiry
      CHECK (activation_expiry_hours BETWEEN 1 AND 168);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_portal_settings_invitation_expiry'
  ) THEN
    ALTER TABLE public.portal_settings
      ADD CONSTRAINT chk_portal_settings_invitation_expiry
      CHECK (invitation_expiry_days BETWEEN 1 AND 30);
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Extend public.profiles for Academic Metadata, Login Tracking & Lifecycle
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS academic_year TEXT,
  ADD COLUMN IF NOT EXISTS mobile_number TEXT,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_account_status_check;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_account_status_check
  CHECK (account_status IN ('pending', 'active', 'suspended', 'deactivated', 'invited'));

-- Update admin_update_student_status to support active, suspended, and deactivated
-- while preserving all financial history and wallet transactions.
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

  IF p_new_status NOT IN ('active', 'suspended', 'deactivated') THEN
    RAISE EXCEPTION 'Invalid account status (%). Allowed: active, suspended, deactivated.', p_new_status
      USING ERRCODE = '22023';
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
      'new_status', p_new_status,
      'student_roll_no', v_target.student_roll_no
    )
  );

  RETURN v_updated;
END;
$$;

-- Safe login timestamp recorder for authenticated users (respects column immutability)
CREATE OR REPLACE FUNCTION public.record_my_login()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.profiles
  SET last_login_at = now()
  WHERE id = v_uid;
END;
$$;

GRANT EXECUTE ON FUNCTION public.record_my_login() TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Student Invitations Table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_name TEXT NOT NULL CHECK (char_length(trim(student_name)) >= 2),
  registration_number TEXT NOT NULL CHECK (char_length(trim(registration_number)) >= 3),
  university_email TEXT NOT NULL CHECK (university_email = lower(university_email)),
  programme TEXT,
  academic_year TEXT,
  invitation_token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'expired', 'cancelled')),
  invited_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_invitation_reg_uppercase CHECK (registration_number = upper(trim(registration_number)))
);

-- Prevent concurrent active (pending) invitations for the same email or reg number
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_invitation_email
  ON public.student_invitations (lower(university_email))
  WHERE status = 'pending';

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_invitation_reg_no
  ON public.student_invitations (upper(registration_number))
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_student_invitations_status_created
  ON public.student_invitations (status, created_at DESC);

DROP TRIGGER IF EXISTS trg_student_invitations_updated_at ON public.student_invitations;
CREATE TRIGGER trg_student_invitations_updated_at
  BEFORE UPDATE ON public.student_invitations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. Student Registration Requests Table (Self-Reg & Invited Pipeline)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_registration_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  registration_number TEXT NOT NULL CHECK (char_length(trim(registration_number)) >= 3),
  university_email TEXT NOT NULL CHECK (university_email = lower(university_email)),
  programme TEXT NOT NULL CHECK (char_length(trim(programme)) >= 2),
  academic_year TEXT NOT NULL CHECK (char_length(trim(academic_year)) >= 1),
  mobile_number TEXT,
  registration_method TEXT NOT NULL
    CHECK (registration_method IN ('self_registration', 'admin_invitation')),
  invitation_id UUID REFERENCES public.student_invitations(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending_email_verification'
    CHECK (status IN (
      'pending_email_verification',
      'pending_admin_approval',
      'correction_requested',
      'approved_pending_activation',
      'active',
      'rejected'
    )),
  email_verified_at TIMESTAMPTZ,
  email_verification_token_hash TEXT UNIQUE,
  email_verification_expires_at TIMESTAMPTZ,
  correction_token_hash TEXT UNIQUE,
  correction_expires_at TIMESTAMPTZ,
  activation_token_hash TEXT UNIQUE,
  activation_expires_at TIMESTAMPTZ,
  activated_at TIMESTAMPTZ,
  verification_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  reviewed_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT,
  correction_message TEXT,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_reg_req_reg_uppercase CHECK (registration_number = upper(trim(registration_number))),
  CONSTRAINT chk_reg_req_rejection_reason CHECK (
    status <> 'rejected' OR (rejection_reason IS NOT NULL AND char_length(trim(rejection_reason)) >= 3)
  ),
  CONSTRAINT chk_reg_req_correction_msg CHECK (
    status <> 'correction_requested' OR (correction_message IS NOT NULL AND char_length(trim(correction_message)) >= 3)
  ),
  CONSTRAINT chk_reg_req_approval_verified CHECK (
    status NOT IN ('approved_pending_activation', 'active') OR verification_confirmed = TRUE
  )
);

-- Race-condition-safe uniqueness across non-rejected registration applications
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_registration_email
  ON public.student_registration_requests (lower(university_email))
  WHERE status <> 'rejected';

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_registration_reg_no
  ON public.student_registration_requests (upper(registration_number))
  WHERE status <> 'rejected';

CREATE INDEX IF NOT EXISTS idx_registration_requests_status_created
  ON public.student_registration_requests (status, created_at DESC);

DROP TRIGGER IF EXISTS trg_student_registration_requests_updated_at ON public.student_registration_requests;
CREATE TRIGGER trg_student_registration_requests_updated_at
  BEFORE UPDATE ON public.student_registration_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. Complete History of Application Status Changes
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.registration_status_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES public.student_registration_requests(id) ON DELETE CASCADE,
  previous_status TEXT,
  new_status TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('student', 'admin', 'system')),
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reg_history_request_created
  ON public.registration_status_history (request_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_reg_history_append_only ON public.registration_status_history;
CREATE TRIGGER trg_reg_history_append_only
  BEFORE UPDATE OR DELETE ON public.registration_status_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- ----------------------------------------------------------------------------
-- 6. Server-Side Rate Limiting & Email Dispatch Audit Logs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.onboarding_rate_limits (
  action_type TEXT NOT NULL,
  rate_key TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (action_type, rate_key, window_start)
);

CREATE OR REPLACE FUNCTION public.consume_onboarding_rate_limit(
  p_action_type TEXT,
  p_rate_key TEXT,
  p_max_attempts INTEGER DEFAULT 5,
  p_window_minutes INTEGER DEFAULT 15
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bucket TIMESTAMPTZ;
  v_count INTEGER;
BEGIN
  v_bucket := to_timestamp(
    floor(extract(epoch FROM now()) / (p_window_minutes * 60)) * (p_window_minutes * 60)
  );

  INSERT INTO public.onboarding_rate_limits (action_type, rate_key, window_start, attempt_count)
  VALUES (p_action_type, lower(trim(p_rate_key)), v_bucket, 1)
  ON CONFLICT (action_type, rate_key, window_start)
  DO UPDATE SET attempt_count = public.onboarding_rate_limits.attempt_count + 1
  RETURNING attempt_count INTO v_count;

  RETURN v_count <= p_max_attempts;
END;
$$;

CREATE TABLE IF NOT EXISTS public.email_dispatch_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_email TEXT NOT NULL,
  template_name TEXT NOT NULL,
  subject TEXT NOT NULL,
  provider TEXT NOT NULL,
  delivery_status TEXT NOT NULL CHECK (delivery_status IN ('sent', 'not_configured', 'failed')),
  error_message TEXT,
  related_entity_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_dispatch_logs_created
  ON public.email_dispatch_logs (created_at DESC);

-- ----------------------------------------------------------------------------
-- 7. Row Level Security & Privilege Isolation
-- ----------------------------------------------------------------------------
ALTER TABLE public.student_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_registration_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registration_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.onboarding_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_dispatch_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.student_invitations FROM anon, authenticated;
REVOKE ALL ON public.student_registration_requests FROM anon, authenticated;
REVOKE ALL ON public.registration_status_history FROM anon, authenticated;
REVOKE ALL ON public.onboarding_rate_limits FROM anon, authenticated;
REVOKE ALL ON public.email_dispatch_logs FROM anon, authenticated;

GRANT SELECT ON public.student_invitations TO authenticated;
GRANT SELECT ON public.student_registration_requests TO authenticated;
GRANT SELECT ON public.registration_status_history TO authenticated;
GRANT SELECT ON public.email_dispatch_logs TO authenticated;

REVOKE ALL ON FUNCTION public.consume_onboarding_rate_limit(TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_onboarding_rate_limit(TEXT, TEXT, INTEGER, INTEGER) TO service_role;

DROP POLICY IF EXISTS student_invitations_admin_select ON public.student_invitations;
CREATE POLICY student_invitations_admin_select
  ON public.student_invitations
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

DROP POLICY IF EXISTS student_registration_requests_admin_select ON public.student_registration_requests;
CREATE POLICY student_registration_requests_admin_select
  ON public.student_registration_requests
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

DROP POLICY IF EXISTS reg_history_admin_select ON public.registration_status_history;
CREATE POLICY reg_history_admin_select
  ON public.registration_status_history
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

DROP POLICY IF EXISTS email_dispatch_logs_admin_select ON public.email_dispatch_logs;
CREATE POLICY email_dispatch_logs_admin_select
  ON public.email_dispatch_logs
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

NOTIFY pgrst, 'reload schema';
