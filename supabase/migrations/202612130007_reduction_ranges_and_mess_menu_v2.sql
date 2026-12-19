-- ============================================================================
-- BASE University Student Mess Portal
-- Migration 0007: Date-Range Mess Reductions & Official 4-Week Digital Mess Menu
-- ============================================================================
-- Non-destructive extension preserving all Phase 2, Phase 3, Onboarding,
-- Financial ledger (`monthly_accounts`, `wallet_transactions`, `payments`),
-- and `get_my_mess_history` invariants.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- PART A1: Date-Range Reduction Batches, Blocked Dates & Student Notifications
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.reduction_batch_seq START 1001;

CREATE TABLE IF NOT EXISTS public.reduction_request_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_code TEXT NOT NULL UNIQUE,
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  total_days INTEGER NOT NULL CHECK (total_days >= 1 AND total_days <= 31),
  potential_credit_paise INTEGER NOT NULL CHECK (potential_credit_paise = total_days * 10000),
  reason TEXT CHECK (reason IS NULL OR char_length(reason) <= 400),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancellation_requested', 'cancelled')),
  reviewed_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT,
  admin_note TEXT CHECK (admin_note IS NULL OR char_length(admin_note) <= 500),
  cancellation_reason TEXT CHECK (cancellation_reason IS NULL OR char_length(cancellation_reason) <= 400),
  cancellation_requested_at TIMESTAMPTZ,
  cancellation_reviewed_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  cancellation_reviewed_at TIMESTAMPTZ,
  rules_version TEXT NOT NULL,
  rules_accepted_at TIMESTAMPTZ NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_batch_dates_order CHECK (to_date >= from_date AND (to_date - from_date + 1) = total_days)
);

CREATE INDEX IF NOT EXISTS idx_reduction_batches_student_submitted
  ON public.reduction_request_batches (student_id, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_reduction_batches_status_from
  ON public.reduction_request_batches (status, from_date DESC);

DROP TRIGGER IF EXISTS trg_reduction_batches_updated_at ON public.reduction_request_batches;
CREATE TRIGGER trg_reduction_batches_updated_at
  BEFORE UPDATE ON public.reduction_request_batches
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Committee-blocked reduction dates (optional official blackout dates)
CREATE TABLE IF NOT EXISTS public.reduction_blocked_dates (
  blocked_date DATE PRIMARY KEY,
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) >= 3 AND char_length(reason) <= 300),
  created_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Extend reduction_requests cleanly without losing existing records
ALTER TABLE public.reduction_requests
  ADD COLUMN IF NOT EXISTS batch_id UUID REFERENCES public.reduction_request_batches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS admin_note TEXT;

ALTER TABLE public.reduction_requests
  ALTER COLUMN reason DROP NOT NULL;

ALTER TABLE public.reduction_requests
  DROP CONSTRAINT IF EXISTS reduction_requests_reason_check,
  DROP CONSTRAINT IF EXISTS reduction_requests_status_check,
  DROP CONSTRAINT IF EXISTS chk_reviewed_fields_consistency,
  DROP CONSTRAINT IF EXISTS uq_reduction_requests_student_date;

ALTER TABLE public.reduction_requests
  ADD CONSTRAINT reduction_requests_reason_check
    CHECK (reason IS NULL OR char_length(reason) <= 400),
  ADD CONSTRAINT reduction_requests_status_check
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  ADD CONSTRAINT chk_reviewed_fields_consistency CHECK (
    (status IN ('pending', 'cancelled') AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR (status IN ('approved', 'rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
  );

-- Allow re-applying for previously cancelled dates, while preventing any duplicate active/pending/approved/rejected dates
CREATE UNIQUE INDEX IF NOT EXISTS uq_reduction_requests_student_active_date
  ON public.reduction_requests (student_id, requested_date)
  WHERE status <> 'cancelled';

CREATE INDEX IF NOT EXISTS idx_reduction_requests_batch
  ON public.reduction_requests (batch_id);

-- In-app Student Notifications
CREATE TABLE IF NOT EXISTS public.student_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  batch_id UUID REFERENCES public.reduction_request_batches(id) ON DELETE SET NULL,
  reduction_request_id UUID REFERENCES public.reduction_requests(id) ON DELETE SET NULL,
  notification_type TEXT NOT NULL
    CHECK (notification_type IN ('reduction_submitted', 'reduction_approved', 'reduction_rejected', 'cancellation_requested', 'cancellation_approved', 'cancellation_denied')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_student_notifications_student_created
  ON public.student_notifications (student_id, created_at DESC);

-- RLS Policies for Part A tables
ALTER TABLE public.reduction_request_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reduction_blocked_dates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_notifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.reduction_request_batches FROM anon, authenticated;
REVOKE ALL ON public.reduction_blocked_dates FROM anon, authenticated;
REVOKE ALL ON public.student_notifications FROM anon, authenticated;

GRANT SELECT ON public.reduction_request_batches TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.reduction_blocked_dates TO authenticated;
GRANT SELECT, UPDATE ON public.student_notifications TO authenticated;

DROP POLICY IF EXISTS reduction_batches_student_select_own ON public.reduction_request_batches;
CREATE POLICY reduction_batches_student_select_own
  ON public.reduction_request_batches
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() AND public.is_active_student());

DROP POLICY IF EXISTS reduction_batches_admin_select_all ON public.reduction_request_batches;
CREATE POLICY reduction_batches_admin_select_all
  ON public.reduction_request_batches
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

DROP POLICY IF EXISTS blocked_dates_select_auth ON public.reduction_blocked_dates;
CREATE POLICY blocked_dates_select_auth
  ON public.reduction_blocked_dates
  FOR SELECT
  TO authenticated
  USING (public.is_active_student() OR public.is_active_admin());

DROP POLICY IF EXISTS blocked_dates_admin_manage ON public.reduction_blocked_dates;
CREATE POLICY blocked_dates_admin_manage
  ON public.reduction_blocked_dates
  FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS student_notifications_select_own ON public.student_notifications;
CREATE POLICY student_notifications_select_own
  ON public.student_notifications
  FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() AND public.is_active_student());

DROP POLICY IF EXISTS student_notifications_mark_read_own ON public.student_notifications;
CREATE POLICY student_notifications_mark_read_own
  ON public.student_notifications
  FOR UPDATE
  TO authenticated
  USING (student_id = auth.uid() AND public.is_active_student())
  WITH CHECK (student_id = auth.uid() AND public.is_active_student());

-- ----------------------------------------------------------------------------
-- PART A2: Server-Side Date-Range Submission, Cancellation & Atomic Review RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_date_range_reduction_request(
  p_from_date DATE,
  p_to_date DATE,
  p_reason TEXT DEFAULT NULL,
  p_rules_version TEXT DEFAULT '2026.1',
  p_rules_accepted BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_now_ist TIMESTAMP := (now() AT TIME ZONE 'Asia/Kolkata');
  v_today_ist DATE := v_now_ist::date;
  v_active_rules_version TEXT;
  v_clean_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_total_days INTEGER;
  v_conflict_dates TEXT;
  v_blocked_dates TEXT;
  v_batch public.reduction_request_batches;
  v_seq BIGINT;
  v_code TEXT;
  v_cur_date DATE;
  v_created_rows JSONB;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Only active student accounts may submit mess reduction requests.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT COALESCE(p_rules_accepted, FALSE) THEN
    RAISE EXCEPTION 'You must confirm that you will not consume meals and accept the mess reduction rules.'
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

  IF v_clean_reason IS NOT NULL AND char_length(v_clean_reason) > 400 THEN
    RAISE EXCEPTION 'Reason must be 400 characters or fewer.'
      USING ERRCODE = '22023';
  END IF;

  IF p_from_date IS NULL OR p_to_date IS NULL THEN
    RAISE EXCEPTION 'Both From Date and To Date are required.'
      USING ERRCODE = '22023';
  END IF;

  -- Server-side IST advance-notice deadline check (11:59 PM IST on preceding day)
  IF p_from_date <= v_today_ist THEN
    RAISE EXCEPTION 'Deadline passed: From Date (%) must be tomorrow or later in IST (current IST date: %).',
      to_char(p_from_date, 'DD Mon YYYY'), to_char(v_today_ist, 'YYYY-MM-DD')
      USING ERRCODE = '22023';
  END IF;

  IF p_to_date < p_from_date THEN
    RAISE EXCEPTION 'To Date cannot be earlier than From Date.'
      USING ERRCODE = '22023';
  END IF;

  v_total_days := (p_to_date - p_from_date + 1);
  IF v_total_days < 1 OR v_total_days > 31 THEN
    RAISE EXCEPTION 'A single reduction range must cover between 1 and 31 days (received % days).',
      v_total_days
      USING ERRCODE = '22023';
  END IF;

  -- Reject if any date in range is officially blocked by the committee
  SELECT string_agg(to_char(blocked_date, 'DD Mon YYYY'), ', ' ORDER BY blocked_date)
  INTO v_blocked_dates
  FROM public.reduction_blocked_dates
  WHERE blocked_date BETWEEN p_from_date AND p_to_date;

  IF v_blocked_dates IS NOT NULL THEN
    RAISE EXCEPTION 'Blocked dates in range (%): the Mess Committee has disabled reductions on these dates.',
      v_blocked_dates
      USING ERRCODE = '22023';
  END IF;

  -- Reject if any date overlaps an existing non-cancelled request for this student
  SELECT string_agg(to_char(requested_date, 'DD Mon YYYY'), ', ' ORDER BY requested_date)
  INTO v_conflict_dates
  FROM public.reduction_requests
  WHERE student_id = v_uid
    AND requested_date BETWEEN p_from_date AND p_to_date
    AND status <> 'cancelled';

  IF v_conflict_dates IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate date conflict: you already have requests covering %.',
      v_conflict_dates
      USING ERRCODE = '23505';
  END IF;

  v_seq := nextval('public.reduction_batch_seq');
  v_code := 'RED-' || to_char(v_today_ist, 'YYYYMM') || '-' || lpad(v_seq::text, 5, '0');

  INSERT INTO public.reduction_request_batches (
    request_code,
    student_id,
    from_date,
    to_date,
    total_days,
    potential_credit_paise,
    reason,
    status,
    rules_version,
    rules_accepted_at,
    submitted_at
  )
  VALUES (
    v_code,
    v_uid,
    p_from_date,
    p_to_date,
    v_total_days,
    v_total_days * 10000,
    v_clean_reason,
    'pending',
    COALESCE(v_active_rules_version, '2026.1'),
    now(),
    now()
  )
  RETURNING * INTO v_batch;

  v_cur_date := p_from_date;
  WHILE v_cur_date <= p_to_date LOOP
    INSERT INTO public.reduction_requests (
      batch_id,
      student_id,
      requested_date,
      submitted_at,
      reason,
      status,
      rules_version,
      rules_accepted_at
    )
    VALUES (
      v_batch.id,
      v_uid,
      v_cur_date,
      v_batch.submitted_at,
      v_clean_reason,
      'pending',
      v_batch.rules_version,
      v_batch.rules_accepted_at
    );
    v_cur_date := v_cur_date + 1;
  END LOOP;

  SELECT COALESCE(jsonb_agg(row_to_json(rr) ORDER BY rr.requested_date ASC), '[]'::jsonb)
  INTO v_created_rows
  FROM public.reduction_requests rr
  WHERE rr.batch_id = v_batch.id;

  INSERT INTO public.student_notifications (
    student_id,
    batch_id,
    notification_type,
    title,
    message
  )
  VALUES (
    v_uid,
    v_batch.id,
    'reduction_submitted',
    'Reduction request submitted (' || v_batch.request_code || ')',
    'Submitted ' || v_total_days || ' day(s) from ' || to_char(p_from_date, 'DD Mon YYYY') || ' to ' || to_char(p_to_date, 'DD Mon YYYY') || ' for Mess Committee review. Estimated potential credit: ₹' || (v_total_days * 100) || '.'
  );

  RETURN jsonb_build_object(
    'batch', row_to_json(v_batch),
    'dates', v_created_rows
  );
END;
$$;

-- Extended individual date review (preserves Phase 2 single-date review + optional note + notification)
CREATE OR REPLACE FUNCTION public.review_reduction_request(
  p_request_id UUID,
  p_decision TEXT,
  p_rejection_reason TEXT DEFAULT NULL,
  p_admin_note TEXT DEFAULT NULL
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
  v_clean_note TEXT := NULLIF(trim(COALESCE(p_admin_note, '')), '');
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
    RAISE EXCEPTION 'Reduction request not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_req.student_id = v_admin_id THEN
    RAISE EXCEPTION 'Security violation: self-approval is forbidden.' USING ERRCODE = '42501';
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'This request has already been % and cannot be processed twice.', v_req.status
      USING ERRCODE = '23505';
  END IF;

  IF p_decision = 'rejected' THEN
    IF char_length(v_clean_rejection) < 3 THEN
      RAISE EXCEPTION 'A rejection reason (at least 3 characters) is required.' USING ERRCODE = '22023';
    END IF;

    UPDATE public.reduction_requests
    SET status = 'rejected',
        reviewed_by = v_admin_id,
        reviewed_at = now(),
        rejection_reason = v_clean_rejection,
        admin_note = COALESCE(v_clean_note, admin_note)
    WHERE id = p_request_id
    RETURNING * INTO v_updated;

    INSERT INTO public.admin_audit_logs (
      acting_admin_id, action, target_table, target_id, metadata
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

    INSERT INTO public.student_notifications (
      student_id, batch_id, reduction_request_id, notification_type, title, message
    )
    VALUES (
      v_updated.student_id,
      v_updated.batch_id,
      v_updated.id,
      'reduction_rejected',
      'Mess reduction date rejected',
      'Your request for ' || to_char(v_updated.requested_date, 'DD Mon YYYY') || ' was rejected: ' || v_clean_rejection
    );

    RETURN v_updated;
  END IF;

  v_dest_month := public.resolve_credit_billing_month(v_req.requested_date, now());
  v_dest_account := public.ensure_student_monthly_account(v_req.student_id, v_dest_month);

  INSERT INTO public.wallet_transactions (
    student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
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
      rejection_reason = NULL,
      admin_note = COALESCE(v_clean_note, admin_note)
  WHERE id = p_request_id
  RETURNING * INTO v_updated;

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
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

  INSERT INTO public.student_notifications (
    student_id, batch_id, reduction_request_id, notification_type, title, message
  )
  VALUES (
    v_updated.student_id,
    v_updated.batch_id,
    v_updated.id,
    'reduction_approved',
    'Mess reduction approved (+₹100)',
    'Approved reduction for ' || to_char(v_updated.requested_date, 'DD Mon YYYY') || '. ₹100 credited to your ' || to_char(v_dest_month, 'Mon YYYY') || ' food wallet.'
  );

  RETURN v_updated;
END;
$$;

-- Atomic Complete Date-Range Batch Approval / Rejection (writes separate ₹100 wallet_transactions per date)
CREATE OR REPLACE FUNCTION public.admin_review_reduction_batch(
  p_batch_id UUID,
  p_decision TEXT,
  p_rejection_reason TEXT DEFAULT NULL,
  p_admin_note TEXT DEFAULT NULL
)
RETURNS public.reduction_request_batches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_batch public.reduction_request_batches;
  v_updated public.reduction_request_batches;
  v_req RECORD;
  v_dest_month DATE;
  v_dest_account public.monthly_accounts;
  v_processed_count INTEGER := 0;
  v_clean_rejection TEXT := trim(COALESCE(p_rejection_reason, ''));
  v_clean_note TEXT := NULLIF(trim(COALESCE(p_admin_note, '')), '');
  v_alloc_summary TEXT := '';
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only active administrators may review reduction requests.'
      USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid decision (%).', p_decision USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_batch
  FROM public.reduction_request_batches
  WHERE id = p_batch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reduction request batch not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_batch.student_id = v_admin_id THEN
    RAISE EXCEPTION 'Security violation: self-approval is forbidden.' USING ERRCODE = '42501';
  END IF;

  IF v_batch.status NOT IN ('pending', 'cancellation_requested') THEN
    RAISE EXCEPTION 'This batch has already been % and cannot be processed again.', v_batch.status
      USING ERRCODE = '23505';
  END IF;

  IF p_decision = 'rejected' THEN
    IF char_length(v_clean_rejection) < 3 THEN
      RAISE EXCEPTION 'A rejection reason (at least 3 characters) is required.' USING ERRCODE = '22023';
    END IF;

    UPDATE public.reduction_requests
    SET status = 'rejected',
        reviewed_by = v_admin_id,
        reviewed_at = now(),
        rejection_reason = v_clean_rejection,
        admin_note = COALESCE(v_clean_note, admin_note)
    WHERE batch_id = p_batch_id
      AND status = 'pending';

    UPDATE public.reduction_request_batches
    SET status = 'rejected',
        reviewed_by = v_admin_id,
        reviewed_at = now(),
        rejection_reason = v_clean_rejection,
        admin_note = COALESCE(v_clean_note, admin_note)
    WHERE id = p_batch_id
    RETURNING * INTO v_updated;

    INSERT INTO public.admin_audit_logs (
      acting_admin_id, action, target_table, target_id, metadata
    )
    VALUES (
      v_admin_id,
      'reject_reduction_batch',
      'reduction_request_batches',
      v_updated.id,
      jsonb_build_object(
        'request_code', v_updated.request_code,
        'student_id', v_updated.student_id,
        'from_date', v_updated.from_date,
        'to_date', v_updated.to_date,
        'rejection_reason', v_clean_rejection
      )
    );

    INSERT INTO public.student_notifications (
      student_id, batch_id, notification_type, title, message
    )
    VALUES (
      v_updated.student_id,
      v_updated.id,
      'reduction_rejected',
      'Reduction request rejected (' || v_updated.request_code || ')',
      'Your request for ' || to_char(v_updated.from_date, 'DD Mon') || ' – ' || to_char(v_updated.to_date, 'DD Mon YYYY') || ' was rejected: ' || v_clean_rejection
    );

    RETURN v_updated;
  END IF;

  -- Approve each pending child date atomically with its own unique ₹100 wallet transaction
  FOR v_req IN
    SELECT * FROM public.reduction_requests
    WHERE batch_id = p_batch_id
      AND status = 'pending'
    ORDER BY requested_date ASC
    FOR UPDATE
  LOOP
    v_dest_month := public.resolve_credit_billing_month(v_req.requested_date, now());
    v_dest_account := public.ensure_student_monthly_account(v_req.student_id, v_dest_month);

    INSERT INTO public.wallet_transactions (
      student_id, monthly_account_id, transaction_type, amount_paise, description, reference_id
    )
    VALUES (
      v_req.student_id,
      v_dest_account.id,
      'reduction_credit',
      10000,
      'Approved 1-day mess reduction credit for ' || to_char(v_req.requested_date, 'DD Mon YYYY')
        || ' [' || v_batch.request_code || '] (credited to ' || to_char(v_dest_month, 'Mon YYYY') || ' food wallet)',
      v_req.id
    );

    UPDATE public.monthly_accounts
    SET reduction_credit_paise = reduction_credit_paise + 10000
    WHERE id = v_dest_account.id;

    UPDATE public.reduction_requests
    SET status = 'approved',
        reviewed_by = v_admin_id,
        reviewed_at = now(),
        rejection_reason = NULL,
        admin_note = COALESCE(v_clean_note, admin_note)
    WHERE id = v_req.id;

    v_processed_count := v_processed_count + 1;
  END LOOP;

  IF v_processed_count = 0 THEN
    RAISE EXCEPTION 'No pending dates found to approve inside batch %.', v_batch.request_code
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.reduction_request_batches
  SET status = 'approved',
      reviewed_by = v_admin_id,
      reviewed_at = now(),
      rejection_reason = NULL,
      admin_note = COALESCE(v_clean_note, admin_note)
  WHERE id = p_batch_id
  RETURNING * INTO v_updated;

  SELECT string_agg(DISTINCT to_char(public.resolve_credit_billing_month(requested_date, now()), 'Mon YYYY'), ' & ')
  INTO v_alloc_summary
  FROM public.reduction_requests
  WHERE batch_id = p_batch_id AND status = 'approved';

  INSERT INTO public.admin_audit_logs (
    acting_admin_id, action, target_table, target_id, metadata
  )
  VALUES (
    v_admin_id,
    'approve_reduction_batch',
    'reduction_request_batches',
    v_updated.id,
    jsonb_build_object(
      'request_code', v_updated.request_code,
      'student_id', v_updated.student_id,
      'approved_days', v_processed_count,
      'total_credit_paise', v_processed_count * 10000,
      'allocation_months', v_alloc_summary
    )
  );

  INSERT INTO public.student_notifications (
    student_id, batch_id, notification_type, title, message
  )
  VALUES (
    v_updated.student_id,
    v_updated.id,
    'reduction_approved',
    'Reduction approved: +₹' || (v_processed_count * 100) || ' (' || v_updated.request_code || ')',
    v_processed_count || ' day(s) approved (' || to_char(v_updated.from_date, 'DD Mon') || ' – ' || to_char(v_updated.to_date, 'DD Mon YYYY') || '). ₹' || (v_processed_count * 100) || ' added to your ' || COALESCE(v_alloc_summary, 'next month') || ' food wallet.'
  );

  RETURN v_updated;
END;
$$;

-- Student Cancellation Request (Pending + Strictly Future Dates Only)
CREATE OR REPLACE FUNCTION public.student_request_reduction_cancellation(
  p_batch_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS public.reduction_request_batches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_today_ist DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_batch public.reduction_request_batches;
  v_updated public.reduction_request_batches;
  v_clean_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Unauthorized: active student session required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_batch
  FROM public.reduction_request_batches
  WHERE id = p_batch_id
    AND student_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reduction request not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_batch.status <> 'pending' THEN
    RAISE EXCEPTION 'Only pending requests can be cancelled. Already approved requests cannot be automatically reversed.'
      USING ERRCODE = '22023';
  END IF;

  IF v_batch.from_date <= v_today_ist THEN
    RAISE EXCEPTION 'Cancellation is only allowed when all reduction dates remain strictly in the future.'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.reduction_request_batches
  SET status = 'cancellation_requested',
      cancellation_reason = v_clean_reason,
      cancellation_requested_at = now()
  WHERE id = p_batch_id
  RETURNING * INTO v_updated;

  INSERT INTO public.student_notifications (
    student_id, batch_id, notification_type, title, message
  )
  VALUES (
    v_uid,
    v_updated.id,
    'cancellation_requested',
    'Cancellation requested (' || v_updated.request_code || ')',
    'Cancellation request submitted for ' || to_char(v_updated.from_date, 'DD Mon') || ' – ' || to_char(v_updated.to_date, 'DD Mon YYYY') || '. Pending Mess Committee approval.'
  );

  RETURN v_updated;
END;
$$;

-- Admin Cancellation Approval / Denial (Never touches already-allocated credits)
CREATE OR REPLACE FUNCTION public.admin_review_cancellation_request(
  p_batch_id UUID,
  p_approve_cancellation BOOLEAN,
  p_admin_note TEXT DEFAULT NULL
)
RETURNS public.reduction_request_batches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_batch public.reduction_request_batches;
  v_updated public.reduction_request_batches;
  v_clean_note TEXT := NULLIF(trim(COALESCE(p_admin_note, '')), '');
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_batch
  FROM public.reduction_request_batches
  WHERE id = p_batch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reduction request batch not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_batch.status <> 'cancellation_requested' THEN
    RAISE EXCEPTION 'No pending cancellation request exists on this batch.' USING ERRCODE = '22023';
  END IF;

  IF p_approve_cancellation THEN
    UPDATE public.reduction_requests
    SET status = 'cancelled',
        admin_note = COALESCE(v_clean_note, admin_note)
    WHERE batch_id = p_batch_id
      AND status = 'pending';

    UPDATE public.reduction_request_batches
    SET status = 'cancelled',
        cancellation_reviewed_by = v_admin_id,
        cancellation_reviewed_at = now(),
        admin_note = COALESCE(v_clean_note, admin_note)
    WHERE id = p_batch_id
    RETURNING * INTO v_updated;

    INSERT INTO public.admin_audit_logs (
      acting_admin_id, action, target_table, target_id, metadata
    )
    VALUES (
      v_admin_id,
      'approve_reduction_cancellation',
      'reduction_request_batches',
      v_updated.id,
      jsonb_build_object('request_code', v_updated.request_code, 'student_id', v_updated.student_id)
    );

    INSERT INTO public.student_notifications (
      student_id, batch_id, notification_type, title, message
    )
    VALUES (
      v_updated.student_id,
      v_updated.id,
      'cancellation_approved',
      'Cancellation approved (' || v_updated.request_code || ')',
      'Your reduction request for ' || to_char(v_updated.from_date, 'DD Mon') || ' – ' || to_char(v_updated.to_date, 'DD Mon YYYY') || ' has been cancelled.'
    );
  ELSE
    UPDATE public.reduction_request_batches
    SET status = 'pending',
        cancellation_reviewed_by = v_admin_id,
        cancellation_reviewed_at = now(),
        admin_note = COALESCE(v_clean_note, admin_note)
    WHERE id = p_batch_id
    RETURNING * INTO v_updated;

    INSERT INTO public.admin_audit_logs (
      acting_admin_id, action, target_table, target_id, metadata
    )
    VALUES (
      v_admin_id,
      'deny_reduction_cancellation',
      'reduction_request_batches',
      v_updated.id,
      jsonb_build_object('request_code', v_updated.request_code, 'student_id', v_updated.student_id)
    );

    INSERT INTO public.student_notifications (
      student_id, batch_id, notification_type, title, message
    )
    VALUES (
      v_updated.student_id,
      v_updated.id,
      'cancellation_denied',
      'Cancellation declined (' || v_updated.request_code || ')',
      'Your cancellation request for ' || v_updated.request_code || ' was declined; the application remains pending review.'
    );
  END IF;

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_batch_note(
  p_batch_id UUID,
  p_admin_note TEXT
)
RETURNS public.reduction_request_batches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_updated public.reduction_request_batches;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.reduction_request_batches
  SET admin_note = NULLIF(trim(COALESCE(p_admin_note, '')), '')
  WHERE id = p_batch_id
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reduction request batch not found.' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_date_range_reduction_request(DATE, DATE, TEXT, TEXT, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.review_reduction_request(UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_review_reduction_batch(UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.student_request_reduction_cancellation(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_review_cancellation_request(UUID, BOOLEAN, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_update_batch_note(UUID, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.submit_date_range_reduction_request(DATE, DATE, TEXT, TEXT, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.review_reduction_request(UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_review_reduction_batch(UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_request_reduction_cancellation(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_review_cancellation_request(UUID, BOOLEAN, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_batch_note(UUID, TEXT) TO authenticated;

-- ----------------------------------------------------------------------------
-- PART B: Official 4-Week Schedule Menu Tables (`mess_menus`, `mess_menu_entries`)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mess_menus (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL CHECK (char_length(trim(title)) >= 3 AND char_length(title) <= 160),
  effective_from DATE NOT NULL,
  effective_to DATE,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published', 'archived')),
  version_number INTEGER NOT NULL DEFAULT 1,
  footer_note TEXT,
  published_at TIMESTAMPTZ,
  published_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mess_menus_status_effective
  ON public.mess_menus (status, effective_from DESC);

DROP TRIGGER IF EXISTS trg_mess_menus_updated_at ON public.mess_menus;
CREATE TRIGGER trg_mess_menus_updated_at
  BEFORE UPDATE ON public.mess_menus
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.mess_menu_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_id UUID NOT NULL REFERENCES public.mess_menus(id) ON DELETE CASCADE,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
  day_name TEXT NOT NULL CHECK (
    day_name IN ('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday')
  ),
  meal_category TEXT NOT NULL CHECK (
    meal_category IN ('breakfast', 'lunch', 'evening_snacks', 'dinner')
  ),
  schedule_variant TEXT NOT NULL CHECK (
    (meal_category = 'breakfast' AND schedule_variant IN ('week_1_3', 'week_2_4'))
    OR (meal_category <> 'breakfast' AND schedule_variant = 'common')
  ),
  items TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  notes TEXT,
  is_changed_after_publish BOOLEAN NOT NULL DEFAULT FALSE,
  change_note TEXT CHECK (change_note IS NULL OR char_length(change_note) <= 400),
  last_changed_at TIMESTAMPTZ,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_mess_menu_entries_slot UNIQUE (menu_id, day_of_week, meal_category, schedule_variant)
);

CREATE INDEX IF NOT EXISTS idx_mess_menu_entries_menu
  ON public.mess_menu_entries (menu_id, day_of_week);

DROP TRIGGER IF EXISTS trg_mess_menu_entries_updated_at ON public.mess_menu_entries;
CREATE TRIGGER trg_mess_menu_entries_updated_at
  BEFORE UPDATE ON public.mess_menu_entries
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.mess_menu_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_id UUID REFERENCES public.mess_menus(id) ON DELETE SET NULL,
  acting_admin_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_mess_menu_audit_append_only ON public.mess_menu_audit_logs;
CREATE TRIGGER trg_mess_menu_audit_append_only
  BEFORE UPDATE OR DELETE ON public.mess_menu_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- RLS for Official Menu Tables
ALTER TABLE public.mess_menus ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mess_menu_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mess_menu_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.mess_menus FROM anon, authenticated;
REVOKE ALL ON public.mess_menu_entries FROM anon, authenticated;
REVOKE ALL ON public.mess_menu_audit_logs FROM anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.mess_menus TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.mess_menu_entries TO authenticated;
GRANT SELECT, INSERT ON public.mess_menu_audit_logs TO authenticated;

DROP POLICY IF EXISTS mess_menus_admin_all ON public.mess_menus;
CREATE POLICY mess_menus_admin_all
  ON public.mess_menus
  FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS mess_menus_student_select_published ON public.mess_menus;
CREATE POLICY mess_menus_student_select_published
  ON public.mess_menus
  FOR SELECT
  TO authenticated
  USING (public.is_active_student() AND status IN ('published', 'archived'));

DROP POLICY IF EXISTS mess_menu_entries_admin_all ON public.mess_menu_entries;
CREATE POLICY mess_menu_entries_admin_all
  ON public.mess_menu_entries
  FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS mess_menu_entries_student_select_published ON public.mess_menu_entries;
CREATE POLICY mess_menu_entries_student_select_published
  ON public.mess_menu_entries
  FOR SELECT
  TO authenticated
  USING (
    public.is_active_student()
    AND EXISTS (
      SELECT 1 FROM public.mess_menus mm
      WHERE mm.id = mess_menu_entries.menu_id
        AND mm.status IN ('published', 'archived')
    )
  );

DROP POLICY IF EXISTS mess_menu_audit_admin_select ON public.mess_menu_audit_logs;
CREATE POLICY mess_menu_audit_admin_select
  ON public.mess_menu_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

DROP POLICY IF EXISTS mess_menu_audit_admin_insert ON public.mess_menu_audit_logs;
CREATE POLICY mess_menu_audit_admin_insert
  ON public.mess_menu_audit_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_active_admin() AND acting_admin_id = auth.uid());

-- Admin RPCs for Versioned Menus, Editing, Effective Date, and Publishing
CREATE OR REPLACE FUNCTION public.admin_create_mess_menu(
  p_title TEXT,
  p_effective_from DATE,
  p_footer_note TEXT DEFAULT 'Subject to changes across the entire menu.',
  p_copy_from_menu_id UUID DEFAULT NULL
)
RETURNS public.mess_menus
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_next_ver INTEGER;
  v_menu public.mess_menus;
  v_day_names TEXT[] := ARRAY['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  v_dow SMALLINT;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(MAX(version_number), 0) + 1 INTO v_next_ver FROM public.mess_menus;

  INSERT INTO public.mess_menus (
    title,
    effective_from,
    status,
    version_number,
    footer_note,
    created_by,
    updated_by
  )
  VALUES (
    COALESCE(NULLIF(trim(COALESCE(p_title, '')), ''), 'BASEU Student-Run Mess — Official Menu'),
    date_trunc('week', p_effective_from)::date,
    'draft',
    v_next_ver,
    NULLIF(trim(COALESCE(p_footer_note, '')), ''),
    v_admin_id,
    v_admin_id
  )
  RETURNING * INTO v_menu;

  IF p_copy_from_menu_id IS NOT NULL THEN
    INSERT INTO public.mess_menu_entries (
      menu_id, day_of_week, day_name, meal_category, schedule_variant, items, notes, updated_by
    )
    SELECT
      v_menu.id, day_of_week, day_name, meal_category, schedule_variant, items, notes, v_admin_id
    FROM public.mess_menu_entries
    WHERE menu_id = p_copy_from_menu_id;
  ELSE
    FOR v_dow IN 1..7 LOOP
      INSERT INTO public.mess_menu_entries (menu_id, day_of_week, day_name, meal_category, schedule_variant, items, updated_by)
      VALUES
        (v_menu.id, v_dow, v_day_names[v_dow], 'breakfast', 'week_1_3', '{}'::TEXT[], v_admin_id),
        (v_menu.id, v_dow, v_day_names[v_dow], 'breakfast', 'week_2_4', '{}'::TEXT[], v_admin_id),
        (v_menu.id, v_dow, v_day_names[v_dow], 'lunch', 'common', '{}'::TEXT[], v_admin_id),
        (v_menu.id, v_dow, v_day_names[v_dow], 'evening_snacks', 'common', '{}'::TEXT[], v_admin_id),
        (v_menu.id, v_dow, v_day_names[v_dow], 'dinner', 'common', '{}'::TEXT[], v_admin_id);
    END LOOP;
  END IF;

  INSERT INTO public.mess_menu_audit_logs (
    menu_id, acting_admin_id, action, summary, metadata
  )
  VALUES (
    v_menu.id,
    v_admin_id,
    'create_menu',
    'Created draft menu "' || v_menu.title || '" (v' || v_menu.version_number || ')',
    jsonb_build_object('effective_from', v_menu.effective_from)
  );

  RETURN v_menu;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_mess_menu_entry(
  p_entry_id UUID,
  p_items TEXT[],
  p_notes TEXT DEFAULT NULL,
  p_change_note TEXT DEFAULT NULL
)
RETURNS public.mess_menu_entries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_entry public.mess_menu_entries;
  v_menu public.mess_menus;
  v_updated public.mess_menu_entries;
  v_clean_items TEXT[];
  v_clean_notes TEXT := NULLIF(trim(COALESCE(p_notes, '')), '');
  v_clean_change_note TEXT := NULLIF(trim(COALESCE(p_change_note, '')), '');
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_entry FROM public.mess_menu_entries WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Menu entry not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_menu FROM public.mess_menus WHERE id = v_entry.menu_id FOR UPDATE;

  SELECT COALESCE(array_agg(trim(item)), '{}'::TEXT[])
  INTO v_clean_items
  FROM unnest(COALESCE(p_items, '{}'::TEXT[])) AS item
  WHERE char_length(trim(item)) > 0;

  UPDATE public.mess_menu_entries
  SET items = v_clean_items,
      notes = v_clean_notes,
      is_changed_after_publish = CASE
        WHEN v_menu.status = 'published' THEN TRUE
        ELSE is_changed_after_publish
      END,
      change_note = CASE
        WHEN v_menu.status = 'published' THEN COALESCE(v_clean_change_note, change_note)
        ELSE v_clean_change_note
      END,
      last_changed_at = CASE
        WHEN v_menu.status = 'published' THEN now()
        ELSE last_changed_at
      END,
      updated_by = v_admin_id
  WHERE id = p_entry_id
  RETURNING * INTO v_updated;

  UPDATE public.mess_menus
  SET updated_by = v_admin_id
  WHERE id = v_menu.id;

  INSERT INTO public.mess_menu_audit_logs (
    menu_id, acting_admin_id, action, summary, metadata
  )
  VALUES (
    v_menu.id,
    v_admin_id,
    CASE WHEN v_menu.status = 'published' THEN 'update_published_meal' ELSE 'update_draft_meal' END,
    'Updated ' || v_entry.day_name || ' ' || replace(v_entry.meal_category, '_', ' ') || ' (' || v_entry.schedule_variant || ')',
    jsonb_build_object(
      'day_of_week', v_entry.day_of_week,
      'meal_category', v_entry.meal_category,
      'schedule_variant', v_entry.schedule_variant,
      'change_note', v_clean_change_note
    )
  );

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_mess_menu_status(
  p_menu_id UUID,
  p_status TEXT,
  p_effective_from DATE DEFAULT NULL
)
RETURNS public.mess_menus
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_menu public.mess_menus;
  v_updated public.mess_menus;
  v_nonempty INTEGER := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.' USING ERRCODE = '42501';
  END IF;

  IF p_status NOT IN ('draft', 'published', 'archived') THEN
    RAISE EXCEPTION 'Invalid menu status: %', p_status USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_menu FROM public.mess_menus WHERE id = p_menu_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Menu record not found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_status = 'published' THEN
    SELECT COUNT(*) INTO v_nonempty
    FROM public.mess_menu_entries
    WHERE menu_id = p_menu_id
      AND cardinality(items) > 0;

    IF v_nonempty = 0 THEN
      RAISE EXCEPTION 'Cannot publish an empty menu. Add meal items first.' USING ERRCODE = '22023';
    END IF;

    -- Preserve previous published menus as archived reference versions
    UPDATE public.mess_menus
    SET status = 'archived',
        effective_to = COALESCE(p_effective_from, v_menu.effective_from) - 1,
        updated_by = v_admin_id
    WHERE id <> p_menu_id
      AND status = 'published';
  END IF;

  UPDATE public.mess_menus
  SET status = p_status,
      effective_from = COALESCE(
        CASE WHEN p_effective_from IS NOT NULL THEN date_trunc('week', p_effective_from)::date ELSE NULL END,
        effective_from
      ),
      published_at = CASE WHEN p_status = 'published' AND published_at IS NULL THEN now() ELSE published_at END,
      published_by = CASE WHEN p_status = 'published' THEN v_admin_id ELSE published_by END,
      updated_by = v_admin_id
  WHERE id = p_menu_id
  RETURNING * INTO v_updated;

  INSERT INTO public.mess_menu_audit_logs (
    menu_id, acting_admin_id, action, summary, metadata
  )
  VALUES (
    v_updated.id,
    v_admin_id,
    'set_status_' || p_status,
    'Changed menu "' || v_updated.title || '" (v' || v_updated.version_number || ') status to ' || p_status,
    jsonb_build_object('status', p_status, 'effective_from', v_updated.effective_from)
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_create_mess_menu(TEXT, DATE, TEXT, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_update_mess_menu_entry(UUID, TEXT[], TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_set_mess_menu_status(UUID, TEXT, DATE) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.admin_create_mess_menu(TEXT, DATE, TEXT, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_mess_menu_entry(UUID, TEXT[], TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_mess_menu_status(UUID, TEXT, DATE) TO authenticated;
