-- ============================================================================
-- BASE University Student Mess Portal — First-Login Password Change Support
-- ============================================================================
-- Supports predictable initial passwords created during bulk roster onboarding
-- by requiring affected accounts to set a personal password on first sign-in.
-- ============================================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION public.guard_profile_privilege_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
  v_allow_flag TEXT := COALESCE(current_setting('app.allow_password_flag_clear', true), '');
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

  IF NEW.must_change_password IS DISTINCT FROM OLD.must_change_password AND v_allow_flag <> 'on' THEN
    RAISE EXCEPTION 'Unauthorized: password change requirement must be cleared via RPC.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.clear_must_change_password()
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_updated public.profiles;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('app.allow_password_flag_clear', 'on', true);

  UPDATE public.profiles
  SET must_change_password = FALSE
  WHERE id = v_uid
  RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

GRANT EXECUTE ON FUNCTION public.clear_must_change_password() TO authenticated;
