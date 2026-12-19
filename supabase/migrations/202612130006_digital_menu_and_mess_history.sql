-- ============================================================================
-- BASE University Student Mess Portal
-- Migration 0006: Digital Mess Menu & Server-Side Personal Mess History
-- ============================================================================
-- Preserves all Phase 2, Phase 3, and Onboarding schemas, triggers, and RLS.
-- Adds:
--   1. Configurable fee structure reference fields on portal_settings
--   2. menu_weeks, menu_days, menu_meals, menu_items, menu_audit_logs tables
--   3. Strict RLS policies (published menus visible to active students;
--      drafts & mutations restricted to active admins)
--   4. Atomic Admin RPCs for creating, editing, deleting, and publishing menus
--   5. Server-side SECURITY DEFINER RPC `get_my_mess_history` returning
--      single-source-of-truth monthly summaries, unified transactions,
--      payments, and reduction credit schedules for the signed-in student
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Configurable Financial Structure Reference Columns on portal_settings
-- ----------------------------------------------------------------------------
ALTER TABLE public.portal_settings
  ADD COLUMN IF NOT EXISTS monthly_fixed_charge_paise INTEGER NOT NULL DEFAULT 170000,
  ADD COLUMN IF NOT EXISTS base_food_wallet_paise INTEGER NOT NULL DEFAULT 300000,
  ADD COLUMN IF NOT EXISTS reduction_credit_per_day_paise INTEGER NOT NULL DEFAULT 10000;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_portal_settings_fixed_charge'
  ) THEN
    ALTER TABLE public.portal_settings
      ADD CONSTRAINT chk_portal_settings_fixed_charge
      CHECK (monthly_fixed_charge_paise = 170000);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_portal_settings_base_wallet'
  ) THEN
    ALTER TABLE public.portal_settings
      ADD CONSTRAINT chk_portal_settings_base_wallet
      CHECK (base_food_wallet_paise = 300000);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_portal_settings_reduction_credit'
  ) THEN
    ALTER TABLE public.portal_settings
      ADD CONSTRAINT chk_portal_settings_reduction_credit
      CHECK (reduction_credit_per_day_paise = 10000);
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Digital Mess Menu Tables
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.menu_weeks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  week_start_date DATE NOT NULL UNIQUE
    CHECK (EXTRACT(ISODOW FROM week_start_date) = 1),
  week_end_date DATE NOT NULL
    CHECK (week_end_date = week_start_date + 6),
  title TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published')),
  published_at TIMESTAMPTZ,
  published_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  is_modified_after_publish BOOLEAN NOT NULL DEFAULT FALSE,
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_menu_weeks_status_start
  ON public.menu_weeks (status, week_start_date DESC);

DROP TRIGGER IF EXISTS trg_menu_weeks_updated_at ON public.menu_weeks;
CREATE TRIGGER trg_menu_weeks_updated_at
  BEFORE UPDATE ON public.menu_weeks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.menu_days (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_week_id UUID NOT NULL REFERENCES public.menu_weeks(id) ON DELETE CASCADE,
  day_date DATE NOT NULL,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
  day_name TEXT NOT NULL CHECK (
    day_name IN ('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_menu_days_week_date UNIQUE (menu_week_id, day_date),
  CONSTRAINT uq_menu_days_week_dow UNIQUE (menu_week_id, day_of_week)
);

CREATE INDEX IF NOT EXISTS idx_menu_days_date
  ON public.menu_days (day_date);

DROP TRIGGER IF EXISTS trg_menu_days_updated_at ON public.menu_days;
CREATE TRIGGER trg_menu_days_updated_at
  BEFORE UPDATE ON public.menu_days
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.menu_meals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_day_id UUID NOT NULL REFERENCES public.menu_days(id) ON DELETE CASCADE,
  meal_category TEXT NOT NULL CHECK (
    meal_category IN ('breakfast', 'lunch', 'evening_snacks', 'dinner')
  ),
  notes TEXT CHECK (notes IS NULL OR char_length(notes) <= 500),
  updated_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_menu_meals_day_category UNIQUE (menu_day_id, meal_category)
);

DROP TRIGGER IF EXISTS trg_menu_meals_updated_at ON public.menu_meals;
CREATE TRIGGER trg_menu_meals_updated_at
  BEFORE UPDATE ON public.menu_meals
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.menu_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_meal_id UUID NOT NULL REFERENCES public.menu_meals(id) ON DELETE CASCADE,
  item_name TEXT NOT NULL CHECK (char_length(trim(item_name)) >= 1 AND char_length(item_name) <= 120),
  display_order INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_menu_items_meal_order
  ON public.menu_items (menu_meal_id, display_order ASC, created_at ASC);

DROP TRIGGER IF EXISTS trg_menu_items_updated_at ON public.menu_items;
CREATE TRIGGER trg_menu_items_updated_at
  BEFORE UPDATE ON public.menu_items
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.menu_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_week_id UUID REFERENCES public.menu_weeks(id) ON DELETE SET NULL,
  acting_admin_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_menu_audit_logs_created
  ON public.menu_audit_logs (created_at DESC);

DROP TRIGGER IF EXISTS trg_menu_audit_logs_append_only ON public.menu_audit_logs;
CREATE TRIGGER trg_menu_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.menu_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- ----------------------------------------------------------------------------
-- 3. Strict Row Level Security for Menu Tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.menu_weeks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_meals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.menu_weeks FROM anon, authenticated;
REVOKE ALL ON public.menu_days FROM anon, authenticated;
REVOKE ALL ON public.menu_meals FROM anon, authenticated;
REVOKE ALL ON public.menu_items FROM anon, authenticated;
REVOKE ALL ON public.menu_audit_logs FROM anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.menu_weeks TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.menu_days TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.menu_meals TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.menu_items TO authenticated;
GRANT SELECT, INSERT ON public.menu_audit_logs TO authenticated;

-- Admin full policies
DROP POLICY IF EXISTS menu_weeks_admin_all ON public.menu_weeks;
CREATE POLICY menu_weeks_admin_all
  ON public.menu_weeks
  FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS menu_days_admin_all ON public.menu_days;
CREATE POLICY menu_days_admin_all
  ON public.menu_days
  FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS menu_meals_admin_all ON public.menu_meals;
CREATE POLICY menu_meals_admin_all
  ON public.menu_meals
  FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS menu_items_admin_all ON public.menu_items;
CREATE POLICY menu_items_admin_all
  ON public.menu_items
  FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS menu_audit_logs_admin_select ON public.menu_audit_logs;
CREATE POLICY menu_audit_logs_admin_select
  ON public.menu_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

DROP POLICY IF EXISTS menu_audit_logs_admin_insert ON public.menu_audit_logs;
CREATE POLICY menu_audit_logs_admin_insert
  ON public.menu_audit_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_active_admin() AND acting_admin_id = auth.uid());

-- Active student read-only policies (STRICTLY published menus only; never drafts)
DROP POLICY IF EXISTS menu_weeks_student_select_published ON public.menu_weeks;
CREATE POLICY menu_weeks_student_select_published
  ON public.menu_weeks
  FOR SELECT
  TO authenticated
  USING (public.is_active_student() AND status = 'published');

DROP POLICY IF EXISTS menu_days_student_select_published ON public.menu_days;
CREATE POLICY menu_days_student_select_published
  ON public.menu_days
  FOR SELECT
  TO authenticated
  USING (
    public.is_active_student()
    AND EXISTS (
      SELECT 1 FROM public.menu_weeks mw
      WHERE mw.id = menu_days.menu_week_id
        AND mw.status = 'published'
    )
  );

DROP POLICY IF EXISTS menu_meals_student_select_published ON public.menu_meals;
CREATE POLICY menu_meals_student_select_published
  ON public.menu_meals
  FOR SELECT
  TO authenticated
  USING (
    public.is_active_student()
    AND EXISTS (
      SELECT 1
      FROM public.menu_days md
      JOIN public.menu_weeks mw ON mw.id = md.menu_week_id
      WHERE md.id = menu_meals.menu_day_id
        AND mw.status = 'published'
    )
  );

DROP POLICY IF EXISTS menu_items_student_select_published ON public.menu_items;
CREATE POLICY menu_items_student_select_published
  ON public.menu_items
  FOR SELECT
  TO authenticated
  USING (
    public.is_active_student()
    AND EXISTS (
      SELECT 1
      FROM public.menu_meals mm
      JOIN public.menu_days md ON md.id = mm.menu_day_id
      JOIN public.menu_weeks mw ON mw.id = md.menu_week_id
      WHERE mm.id = menu_items.menu_meal_id
        AND mw.status = 'published'
    )
  );

-- ----------------------------------------------------------------------------
-- 4. Atomic Admin RPCs for Weekly Menu Authoring & Publishing
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_create_or_get_menu_week(
  p_week_start_date DATE,
  p_title TEXT DEFAULT NULL
)
RETURNS public.menu_weeks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_monday DATE := date_trunc('week', p_week_start_date)::date;
  v_sunday DATE := v_monday + 6;
  v_week public.menu_weeks;
  v_day_date DATE;
  v_dow SMALLINT;
  v_day_names TEXT[] := ARRAY['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  v_day_row public.menu_days;
  v_categories TEXT[] := ARRAY['breakfast', 'lunch', 'evening_snacks', 'dinner'];
  v_cat TEXT;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_week
  FROM public.menu_weeks
  WHERE week_start_date = v_monday;

  IF NOT FOUND THEN
    INSERT INTO public.menu_weeks (
      week_start_date,
      week_end_date,
      title,
      status,
      created_by,
      updated_by
    )
    VALUES (
      v_monday,
      v_sunday,
      COALESCE(
        NULLIF(trim(COALESCE(p_title, '')), ''),
        to_char(v_monday, 'DD Mon') || ' – ' || to_char(v_sunday, 'DD Mon YYYY')
      ),
      'draft',
      v_admin_id,
      v_admin_id
    )
    RETURNING * INTO v_week;

    FOR v_dow IN 1..7 LOOP
      v_day_date := v_monday + (v_dow - 1);
      INSERT INTO public.menu_days (
        menu_week_id,
        day_date,
        day_of_week,
        day_name
      )
      VALUES (
        v_week.id,
        v_day_date,
        v_dow,
        v_day_names[v_dow]
      )
      RETURNING * INTO v_day_row;

      FOREACH v_cat IN ARRAY v_categories LOOP
        INSERT INTO public.menu_meals (menu_day_id, meal_category, updated_by)
        VALUES (v_day_row.id, v_cat, v_admin_id);
      END LOOP;
    END LOOP;

    INSERT INTO public.menu_audit_logs (
      menu_week_id, acting_admin_id, action, summary, metadata
    )
    VALUES (
      v_week.id,
      v_admin_id,
      'create_week',
      'Created draft weekly menu for ' || v_week.title,
      jsonb_build_object('week_start_date', v_monday, 'week_end_date', v_sunday)
    );
  END IF;

  RETURN v_week;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_upsert_menu_item(
  p_menu_meal_id UUID,
  p_item_name TEXT,
  p_item_id UUID DEFAULT NULL
)
RETURNS public.menu_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_clean_name TEXT := trim(COALESCE(p_item_name, ''));
  v_week public.menu_weeks;
  v_meal public.menu_meals;
  v_day public.menu_days;
  v_item public.menu_items;
  v_next_order INTEGER;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.'
      USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_name) < 1 OR char_length(v_clean_name) > 120 THEN
    RAISE EXCEPTION 'Food item name must be between 1 and 120 characters.'
      USING ERRCODE = '22023';
  END IF;

  SELECT mm.* INTO v_meal
  FROM public.menu_meals mm
  WHERE mm.id = p_menu_meal_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target meal record not found.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_day FROM public.menu_days WHERE id = v_meal.menu_day_id;
  SELECT * INTO v_week FROM public.menu_weeks WHERE id = v_day.menu_week_id FOR UPDATE;

  IF p_item_id IS NULL THEN
    SELECT COALESCE(MAX(display_order), -1) + 1 INTO v_next_order
    FROM public.menu_items
    WHERE menu_meal_id = p_menu_meal_id;

    INSERT INTO public.menu_items (
      menu_meal_id, item_name, display_order, created_by, updated_by
    )
    VALUES (
      p_menu_meal_id, v_clean_name, v_next_order, v_admin_id, v_admin_id
    )
    RETURNING * INTO v_item;

    INSERT INTO public.menu_audit_logs (
      menu_week_id, acting_admin_id, action, summary, metadata
    )
    VALUES (
      v_week.id,
      v_admin_id,
      'add_item',
      'Added "' || v_clean_name || '" to ' || v_day.day_name || ' ' || replace(v_meal.meal_category, '_', ' '),
      jsonb_build_object('day_date', v_day.day_date, 'meal_category', v_meal.meal_category, 'item_id', v_item.id)
    );
  ELSE
    UPDATE public.menu_items
    SET item_name = v_clean_name,
        updated_by = v_admin_id
    WHERE id = p_item_id
      AND menu_meal_id = p_menu_meal_id
    RETURNING * INTO v_item;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Menu item not found under specified meal.'
        USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO public.menu_audit_logs (
      menu_week_id, acting_admin_id, action, summary, metadata
    )
    VALUES (
      v_week.id,
      v_admin_id,
      'update_item',
      'Updated item to "' || v_clean_name || '" on ' || v_day.day_name || ' ' || replace(v_meal.meal_category, '_', ' '),
      jsonb_build_object('day_date', v_day.day_date, 'meal_category', v_meal.meal_category, 'item_id', v_item.id)
    );
  END IF;

  UPDATE public.menu_meals SET updated_by = v_admin_id WHERE id = v_meal.id;
  UPDATE public.menu_weeks
  SET updated_by = v_admin_id,
      is_modified_after_publish = CASE
        WHEN status = 'published' THEN TRUE
        ELSE is_modified_after_publish
      END
  WHERE id = v_week.id;

  RETURN v_item;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_delete_menu_item(
  p_item_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_item public.menu_items;
  v_meal public.menu_meals;
  v_day public.menu_days;
  v_week public.menu_weeks;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_item FROM public.menu_items WHERE id = p_item_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Menu item not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_meal FROM public.menu_meals WHERE id = v_item.menu_meal_id;
  SELECT * INTO v_day FROM public.menu_days WHERE id = v_meal.menu_day_id;
  SELECT * INTO v_week FROM public.menu_weeks WHERE id = v_day.menu_week_id FOR UPDATE;

  DELETE FROM public.menu_items WHERE id = p_item_id;

  UPDATE public.menu_meals SET updated_by = v_admin_id WHERE id = v_meal.id;
  UPDATE public.menu_weeks
  SET updated_by = v_admin_id,
      is_modified_after_publish = CASE
        WHEN status = 'published' THEN TRUE
        ELSE is_modified_after_publish
      END
  WHERE id = v_week.id;

  INSERT INTO public.menu_audit_logs (
    menu_week_id, acting_admin_id, action, summary, metadata
  )
  VALUES (
    v_week.id,
    v_admin_id,
    'delete_item',
    'Removed "' || v_item.item_name || '" from ' || v_day.day_name || ' ' || replace(v_meal.meal_category, '_', ' '),
    jsonb_build_object('day_date', v_day.day_date, 'meal_category', v_meal.meal_category, 'deleted_item_name', v_item.item_name)
  );

  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_meal_notes(
  p_menu_meal_id UUID,
  p_notes TEXT DEFAULT NULL
)
RETURNS public.menu_meals
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_clean_notes TEXT := NULLIF(trim(COALESCE(p_notes, '')), '');
  v_meal public.menu_meals;
  v_day public.menu_days;
  v_week public.menu_weeks;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.'
      USING ERRCODE = '42501';
  END IF;

  IF v_clean_notes IS NOT NULL AND char_length(v_clean_notes) > 500 THEN
    RAISE EXCEPTION 'Meal notes must not exceed 500 characters.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_meal FROM public.menu_meals WHERE id = p_menu_meal_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meal record not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_day FROM public.menu_days WHERE id = v_meal.menu_day_id;
  SELECT * INTO v_week FROM public.menu_weeks WHERE id = v_day.menu_week_id FOR UPDATE;

  UPDATE public.menu_meals
  SET notes = v_clean_notes,
      updated_by = v_admin_id
  WHERE id = p_menu_meal_id
  RETURNING * INTO v_meal;

  UPDATE public.menu_weeks
  SET updated_by = v_admin_id,
      is_modified_after_publish = CASE
        WHEN status = 'published' THEN TRUE
        ELSE is_modified_after_publish
      END
  WHERE id = v_week.id;

  INSERT INTO public.menu_audit_logs (
    menu_week_id, acting_admin_id, action, summary, metadata
  )
  VALUES (
    v_week.id,
    v_admin_id,
    'update_meal_notes',
    'Updated notes for ' || v_day.day_name || ' ' || replace(v_meal.meal_category, '_', ' '),
    jsonb_build_object('day_date', v_day.day_date, 'meal_category', v_meal.meal_category)
  );

  RETURN v_meal;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_menu_week_status(
  p_menu_week_id UUID,
  p_status TEXT
)
RETURNS public.menu_weeks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_week public.menu_weeks;
  v_item_count INTEGER := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: active administrator role required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_status NOT IN ('draft', 'published') THEN
    RAISE EXCEPTION 'Invalid menu status: %', p_status USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_week
  FROM public.menu_weeks
  WHERE id = p_menu_week_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Weekly menu not found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_status = 'published' THEN
    SELECT COUNT(*) INTO v_item_count
    FROM public.menu_items mi
    JOIN public.menu_meals mm ON mm.id = mi.menu_meal_id
    JOIN public.menu_days md ON md.id = mm.menu_day_id
    WHERE md.menu_week_id = p_menu_week_id;

    IF v_item_count = 0 THEN
      RAISE EXCEPTION 'Add at least one food item before publishing this weekly menu.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.menu_weeks
  SET status = p_status,
      published_at = CASE
        WHEN p_status = 'published' AND published_at IS NULL THEN now()
        ELSE published_at
      END,
      published_by = CASE
        WHEN p_status = 'published' THEN v_admin_id
        ELSE published_by
      END,
      updated_by = v_admin_id
  WHERE id = p_menu_week_id
  RETURNING * INTO v_week;

  INSERT INTO public.menu_audit_logs (
    menu_week_id, acting_admin_id, action, summary, metadata
  )
  VALUES (
    v_week.id,
    v_admin_id,
    CASE WHEN p_status = 'published' THEN 'publish_week' ELSE 'unpublish_week' END,
    CASE
      WHEN p_status = 'published' THEN 'Published weekly menu (' || COALESCE(v_week.title, '') || ')'
      ELSE 'Moved weekly menu back to draft (' || COALESCE(v_week.title, '') || ')'
    END,
    jsonb_build_object('status', p_status)
  );

  RETURN v_week;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_create_or_get_menu_week(DATE, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_upsert_menu_item(UUID, TEXT, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_delete_menu_item(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_update_meal_notes(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_set_menu_week_status(UUID, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.admin_create_or_get_menu_week(DATE, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_menu_item(UUID, TEXT, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_menu_item(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_meal_notes(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_menu_week_status(UUID, TEXT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Server-Side Personal Mess History RPC (Single Source of Truth)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_mess_history(
  p_billing_month DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_current_ist_month DATE := date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date)::date;
  v_selected_month DATE;
  v_settings RECORD;
  v_months_json JSONB;
  v_tx_json JSONB;
  v_payments_json JSONB;
  v_credit_schedule_json JSONB;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_student() THEN
    RAISE EXCEPTION 'Unauthorized: active student session required.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public.ensure_student_monthly_account(v_uid, v_current_ist_month);

  SELECT
    monthly_fixed_charge_paise,
    base_food_wallet_paise,
    reduction_credit_per_day_paise
  INTO v_settings
  FROM public.portal_settings
  WHERE id = 1;

  v_selected_month := COALESCE(
    date_trunc('month', p_billing_month)::date,
    v_current_ist_month
  );

  -- Authoritative server-calculated monthly summaries
  WITH approved_earned AS (
    SELECT
      date_trunc('month', requested_date)::date AS reduction_month,
      public.resolve_credit_billing_month(requested_date, reviewed_at) AS applied_month,
      COUNT(*)::INTEGER AS approved_days,
      (COUNT(*) * COALESCE(v_settings.reduction_credit_per_day_paise, 10000))::INTEGER AS earned_paise
    FROM public.reduction_requests
    WHERE student_id = v_uid
      AND status = 'approved'
    GROUP BY 1, 2
  ),
  wallet_adjustments AS (
    SELECT
      monthly_account_id,
      COALESCE(SUM(CASE WHEN transaction_type = 'adjustment' AND amount_paise < 0 THEN ABS(amount_paise) ELSE 0 END), 0)::INTEGER AS spent_paise,
      COALESCE(SUM(CASE WHEN transaction_type = 'adjustment' THEN amount_paise ELSE 0 END), 0)::INTEGER AS adjustment_net_paise
    FROM public.wallet_transactions
    WHERE student_id = v_uid
    GROUP BY monthly_account_id
  ),
  payment_agg AS (
    SELECT
      monthly_account_id,
      COALESCE(SUM(CASE WHEN payment_status = 'verified' THEN amount_paise ELSE 0 END), 0)::INTEGER AS verified_paid_paise,
      COALESCE(SUM(CASE WHEN payment_status = 'refunded' THEN amount_paise ELSE 0 END), 0)::INTEGER AS refunded_paise,
      BOOL_OR(payment_status = 'pending_verification') AS has_pending_verification,
      BOOL_OR(payment_status = 'failed') AS has_failed_payment
    FROM public.payments
    WHERE student_id = v_uid
    GROUP BY monthly_account_id
  ),
  account_rows AS (
    SELECT
      ma.id AS monthly_account_id,
      ma.billing_month,
      ma.fixed_charge_paise,
      ma.base_food_wallet_paise,
      ma.reduction_credit_paise AS credits_applied_paise,
      ma.total_monthly_fee_paise,
      ma.amount_payable_paise,
      ma.due_date,
      ma.paid_at,
      COALESCE(ae_curr.approved_days, 0) AS approved_reduction_days_in_month,
      COALESCE(ae_curr.earned_paise, 0) AS reduction_credits_earned_paise,
      ae_curr.applied_month AS earned_credits_destination_month,
      COALESCE(ae_applied.approved_days, 0) AS applied_credit_source_days,
      ae_applied.reduction_month AS applied_credit_source_month,
      COALESCE(wa.spent_paise, 0) AS amount_spent_paise,
      GREATEST(0, ma.total_food_wallet_paise + COALESCE(wa.adjustment_net_paise, 0))::INTEGER AS remaining_wallet_paise,
      GREATEST(0, COALESCE(pa.verified_paid_paise, 0) - COALESCE(pa.refunded_paise, 0))::INTEGER AS amount_paid_paise,
      GREATEST(0, ma.amount_payable_paise - GREATEST(0, COALESCE(pa.verified_paid_paise, 0) - COALESCE(pa.refunded_paise, 0)))::INTEGER AS outstanding_paise,
      CASE
        WHEN GREATEST(0, COALESCE(pa.verified_paid_paise, 0) - COALESCE(pa.refunded_paise, 0)) >= ma.amount_payable_paise THEN 'Paid'
        WHEN GREATEST(0, COALESCE(pa.verified_paid_paise, 0) - COALESCE(pa.refunded_paise, 0)) > 0 THEN 'Partially Paid'
        WHEN (ma.payment_status = 'failed' OR COALESCE(pa.has_failed_payment, FALSE)) AND NOT COALESCE(pa.has_pending_verification, FALSE) THEN 'Failed'
        ELSE 'Pending'
      END AS computed_payment_status,
      ma.payment_status AS account_payment_status
    FROM public.monthly_accounts ma
    LEFT JOIN approved_earned ae_curr
      ON ae_curr.reduction_month = ma.billing_month
    LEFT JOIN approved_earned ae_applied
      ON ae_applied.applied_month = ma.billing_month
    LEFT JOIN wallet_adjustments wa
      ON wa.monthly_account_id = ma.id
    LEFT JOIN payment_agg pa
      ON pa.monthly_account_id = ma.id
    WHERE ma.student_id = v_uid
    ORDER BY ma.billing_month DESC
  )
  SELECT COALESCE(jsonb_agg(row_to_json(account_rows)), '[]'::jsonb)
  INTO v_months_json
  FROM account_rows;

  -- Authoritative unified chronological transactions feed (wallet_transactions + payments)
  WITH combined_tx AS (
    SELECT
      'wt-' || wt.id::text AS id,
      wt.created_at AS transaction_date,
      ma.billing_month,
      wt.description,
      CASE
        WHEN wt.transaction_type = 'base_wallet' THEN 'wallet_allocation'
        WHEN wt.transaction_type = 'reduction_credit' THEN 'reduction_credit'
        WHEN wt.transaction_type = 'fixed_charge' THEN 'fixed_charge'
        ELSE 'adjustment'
      END AS category,
      CASE
        WHEN wt.amount_paise >= 0 THEN 'credit'
        ELSE 'debit'
      END AS direction,
      ABS(wt.amount_paise)::INTEGER AS amount_paise,
      wt.reference_id::text AS reference_number,
      'posted'::TEXT AS status,
      'wallet_transactions'::TEXT AS source_table
    FROM public.wallet_transactions wt
    JOIN public.monthly_accounts ma ON ma.id = wt.monthly_account_id
    WHERE wt.student_id = v_uid

    UNION ALL

    SELECT
      'pay-' || p.id::text AS id,
      COALESCE(p.paid_at, p.verified_at, p.created_at) AS transaction_date,
      ma.billing_month,
      CASE
        WHEN p.payment_status = 'refunded'
          THEN 'Mess fee refund (' || replace(p.payment_method, '_', ' ') || ')'
        ELSE 'Monthly mess payment (' || replace(p.payment_method, '_', ' ') || ')'
      END AS description,
      CASE
        WHEN p.payment_status = 'refunded' THEN 'payment_refund'
        ELSE 'payment_received'
      END AS category,
      CASE
        WHEN p.payment_status = 'refunded' THEN 'debit'
        ELSE 'credit'
      END AS direction,
      p.amount_paise,
      COALESCE(p.gateway_payment_id, p.upi_utr, p.payment_reference, p.receipt_number) AS reference_number,
      p.payment_status AS status,
      'payments'::TEXT AS source_table
    FROM public.payments p
    JOIN public.monthly_accounts ma ON ma.id = p.monthly_account_id
    WHERE p.student_id = v_uid
  )
  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.transaction_date DESC), '[]'::jsonb)
  INTO v_tx_json
  FROM combined_tx t;

  -- Payment history with verified-only receipt linkage
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'monthly_account_id', p.monthly_account_id,
        'billing_month', ma.billing_month,
        'payment_date', COALESCE(p.paid_at, p.verified_at, p.created_at),
        'amount_paise', p.amount_paise,
        'payment_method', p.payment_method,
        'transaction_reference', COALESCE(p.gateway_payment_id, p.upi_utr, p.payment_reference),
        'payment_status', p.payment_status,
        'receipt_number', CASE WHEN p.payment_status = 'verified' THEN pr.receipt_number ELSE NULL END,
        'receipt_id', CASE WHEN p.payment_status = 'verified' THEN pr.id ELSE NULL END
      )
      ORDER BY p.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_payments_json
  FROM public.payments p
  JOIN public.monthly_accounts ma ON ma.id = p.monthly_account_id
  LEFT JOIN public.payment_receipts pr ON pr.payment_id = p.id
  WHERE p.student_id = v_uid;

  -- Reduction Credit Schedule strictly from approved reductions
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'reduction_month', sched.reduction_month,
        'approved_days', sched.approved_days,
        'credit_earned_paise', sched.credit_earned_paise,
        'applied_month', sched.applied_month,
        'applied_in_wallet_paise', sched.applied_in_wallet_paise
      )
      ORDER BY sched.reduction_month DESC
    ),
    '[]'::jsonb
  )
  INTO v_credit_schedule_json
  FROM (
    SELECT
      date_trunc('month', rr.requested_date)::date AS reduction_month,
      public.resolve_credit_billing_month(rr.requested_date, rr.reviewed_at) AS applied_month,
      COUNT(*)::INTEGER AS approved_days,
      (COUNT(*) * COALESCE(v_settings.reduction_credit_per_day_paise, 10000))::INTEGER AS credit_earned_paise,
      COALESCE(MAX(ma.reduction_credit_paise), 0)::INTEGER AS applied_in_wallet_paise
    FROM public.reduction_requests rr
    LEFT JOIN public.monthly_accounts ma
      ON ma.student_id = rr.student_id
     AND ma.billing_month = public.resolve_credit_billing_month(rr.requested_date, rr.reviewed_at)
    WHERE rr.student_id = v_uid
      AND rr.status = 'approved'
    GROUP BY 1, 2
  ) sched;

  RETURN jsonb_build_object(
    'selected_month', v_selected_month,
    'fee_structure', jsonb_build_object(
      'fixed_charge_paise', COALESCE(v_settings.monthly_fixed_charge_paise, 170000),
      'base_food_wallet_paise', COALESCE(v_settings.base_food_wallet_paise, 300000),
      'reduction_credit_per_day_paise', COALESCE(v_settings.reduction_credit_per_day_paise, 10000),
      'total_monthly_fee_paise', COALESCE(v_settings.monthly_fixed_charge_paise, 170000) + COALESCE(v_settings.base_food_wallet_paise, 300000)
    ),
    'months', v_months_json,
    'transactions', v_tx_json,
    'payments', v_payments_json,
    'reduction_credits', v_credit_schedule_json
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_mess_history(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_mess_history(DATE) TO authenticated;
