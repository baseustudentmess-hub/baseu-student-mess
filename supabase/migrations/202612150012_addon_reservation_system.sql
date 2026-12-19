-- ============================================================================
-- Student-Run Mess Committee, BASEU — Migration 0012
-- Complete Add-On Reservation, Pre-Booking, Cart, 5-Min Hold, QR Ticket,
-- Partial/Full Transfers, Collection, Offline Sync & Analytics System
-- ============================================================================
-- Preserves all existing Mess Fee, Reduction, Onboarding, Menu, Representative,
-- Dynamic Fee, and Payment Management schemas cleanly.
-- ============================================================================

CREATE SEQUENCE IF NOT EXISTS public.addon_res_code_seq START 1001;
CREATE SEQUENCE IF NOT EXISTS public.addon_tkt_code_seq START 1001;

-- ----------------------------------------------------------------------------
-- 1. Extend Roles (student, teacher, staff, admin) & Portal Settings
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_role_check,
  DROP CONSTRAINT IF EXISTS chk_student_requires_roll_no;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_role_check
    CHECK (role IN ('student', 'teacher', 'staff', 'admin')),
  ADD CONSTRAINT chk_student_requires_roll_no CHECK (
    role NOT IN ('student', 'teacher')
    OR (student_roll_no IS NOT NULL AND char_length(trim(student_roll_no)) >= 3)
  );

-- Update profile email domain validation trigger so students & teachers use institutional email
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

  IF NEW.role IN ('student', 'teacher') AND NOT (v_domain = ANY(COALESCE(v_domains, ARRAY['base.ac.in']::TEXT[]))) THEN
    RAISE EXCEPTION 'Invalid university email domain (%). Approved domains: %', v_domain, v_domains
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

-- Helper predicates preserving is_active_student() / is_active_admin() while adding Add-on roles
CREATE OR REPLACE FUNCTION public.is_eligible_addon_booker()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND role IN ('student', 'teacher')
      AND account_status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_addon_collection_operator()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND role IN ('admin', 'staff')
      AND account_status = 'active'
  );
$$;

ALTER TABLE public.portal_settings
  ADD COLUMN IF NOT EXISTS addon_visibility_days INTEGER NOT NULL DEFAULT 14,
  ADD COLUMN IF NOT EXISTS addon_cart_expiry_minutes INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS addon_limited_stock_threshold INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS addon_booking_reminder_minutes INTEGER NOT NULL DEFAULT 120,
  ADD COLUMN IF NOT EXISTS addon_collection_reminder_minutes INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS addon_notifications_in_app BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS addon_notifications_email BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.portal_settings
  DROP CONSTRAINT IF EXISTS chk_portal_settings_addon_vis,
  DROP CONSTRAINT IF EXISTS chk_portal_settings_addon_cart_exp,
  DROP CONSTRAINT IF EXISTS chk_portal_settings_addon_lim;

ALTER TABLE public.portal_settings
  ADD CONSTRAINT chk_portal_settings_addon_vis
    CHECK (addon_visibility_days >= 1 AND addon_visibility_days <= 90),
  ADD CONSTRAINT chk_portal_settings_addon_cart_exp
    CHECK (addon_cart_expiry_minutes >= 5 AND addon_cart_expiry_minutes <= 180),
  ADD CONSTRAINT chk_portal_settings_addon_lim
    CHECK (addon_limited_stock_threshold >= 1);

-- Extend student_notifications types to include Add-on events
ALTER TABLE public.student_notifications
  DROP CONSTRAINT IF EXISTS student_notifications_notification_type_check;

ALTER TABLE public.student_notifications
  ADD CONSTRAINT student_notifications_notification_type_check
    CHECK (notification_type IN (
      'reduction_submitted',
      'reduction_approved',
      'reduction_rejected',
      'cancellation_requested',
      'cancellation_approved',
      'cancellation_denied',
      'attendance_adjustment',
      'payment_verified',
      'payment_rejected',
      'payment_corrected',
      'refund_initiated',
      'refund_completed',
      'fee_configuration_changed',
      'addon_booking_confirmed',
      'addon_payment_verified',
      'addon_booking_deadline',
      'addon_collection_approaching',
      'addon_collected',
      'addon_transfer_requested',
      'addon_transfer_accepted',
      'addon_transfer_rejected',
      'addon_transfer_withdrawn',
      'addon_transfer_expired',
      'addon_date_change_proposed',
      'addon_cancelled',
      'addon_refund_updated'
    ));

-- ----------------------------------------------------------------------------
-- 2. Private/Admin-Write Storage Bucket for Add-on Food Images
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'storage' AND table_name = 'buckets') THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'addon-images',
      'addon-images',
      true,
      5242880,
      ARRAY['image/png', 'image/jpeg', 'image/webp']::TEXT[]
    )
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'storage' AND table_name = 'objects') THEN
    DROP POLICY IF EXISTS addon_images_admin_upload ON storage.objects;
    CREATE POLICY addon_images_admin_upload
      ON storage.objects
      FOR INSERT
      TO authenticated
      WITH CHECK (bucket_id = 'addon-images' AND public.is_active_admin());

    DROP POLICY IF EXISTS addon_images_admin_update ON storage.objects;
    CREATE POLICY addon_images_admin_update
      ON storage.objects
      FOR UPDATE
      TO authenticated
      USING (bucket_id = 'addon-images' AND public.is_active_admin());

    DROP POLICY IF EXISTS addon_images_admin_delete ON storage.objects;
    CREATE POLICY addon_images_admin_delete
      ON storage.objects
      FOR DELETE
      TO authenticated
      USING (bucket_id = 'addon-images' AND public.is_active_admin());
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Add-on Listings & Immutable Version Snapshots
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.addon_listings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dish_name TEXT NOT NULL CHECK (char_length(trim(dish_name)) >= 2),
  description TEXT NOT NULL DEFAULT '',
  ingredients TEXT NOT NULL DEFAULT '',
  allergens TEXT NOT NULL DEFAULT 'None declared',
  portion_size TEXT NOT NULL DEFAULT '1 Plate',
  dietary_category TEXT NOT NULL CHECK (dietary_category IN ('veg', 'non_veg', 'egg')),
  meal_category TEXT NOT NULL CHECK (meal_category IN ('breakfast', 'lunch', 'snacks', 'dinner')),
  serving_date DATE NOT NULL,
  image_url TEXT,
  price_paise INTEGER NOT NULL CHECK (price_paise >= 0),
  total_stock INTEGER NOT NULL CHECK (total_stock >= 0),
  confirmed_qty INTEGER NOT NULL DEFAULT 0 CHECK (confirmed_qty >= 0),
  held_qty INTEGER NOT NULL DEFAULT 0 CHECK (held_qty >= 0),
  limited_threshold INTEGER,
  booking_opens_at TIMESTAMPTZ NOT NULL,
  booking_closes_at TIMESTAMPTZ NOT NULL,
  collection_starts_at TIMESTAMPTZ NOT NULL,
  collection_ends_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'unpublished', 'cancelled')),
  version INTEGER NOT NULL DEFAULT 1,
  cancellation_reason TEXT,
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_addon_stock_never_oversold CHECK (confirmed_qty + held_qty <= total_stock),
  CONSTRAINT chk_addon_booking_window CHECK (booking_closes_at > booking_opens_at),
  CONSTRAINT chk_addon_collection_window CHECK (collection_ends_at > collection_starts_at)
);

CREATE INDEX IF NOT EXISTS idx_addon_listings_serving_status
  ON public.addon_listings (serving_date ASC, status);

DROP TRIGGER IF EXISTS trg_addon_listings_updated_at ON public.addon_listings;
CREATE TRIGGER trg_addon_listings_updated_at
  BEFORE UPDATE ON public.addon_listings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.addon_listing_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES public.addon_listings(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  dish_name TEXT NOT NULL,
  price_paise INTEGER NOT NULL,
  total_stock INTEGER NOT NULL,
  serving_date DATE NOT NULL,
  booking_opens_at TIMESTAMPTZ NOT NULL,
  booking_closes_at TIMESTAMPTZ NOT NULL,
  collection_starts_at TIMESTAMPTZ NOT NULL,
  collection_ends_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL,
  changed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  change_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (listing_id, version)
);

-- ----------------------------------------------------------------------------
-- 4. Student/Teacher Shopping Carts (Configurable Unpaid Expiry, Unlimited Stock-Capped Qty)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.addon_carts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '30 minutes'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_addon_carts_updated_at ON public.addon_carts;
CREATE TRIGGER trg_addon_carts_updated_at
  BEFORE UPDATE ON public.addon_carts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.addon_cart_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id UUID NOT NULL REFERENCES public.addon_carts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES public.addon_listings(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  snapshot_version INTEGER NOT NULL,
  snapshot_price_paise INTEGER NOT NULL CHECK (snapshot_price_paise >= 0),
  snapshot_dish_name TEXT NOT NULL,
  snapshot_serving_date DATE NOT NULL,
  snapshot_meal_category TEXT NOT NULL,
  snapshot_collection_starts_at TIMESTAMPTZ NOT NULL,
  snapshot_collection_ends_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (cart_id, listing_id)
);

DROP TRIGGER IF EXISTS trg_addon_cart_items_updated_at ON public.addon_cart_items;
CREATE TRIGGER trg_addon_cart_items_updated_at
  BEFORE UPDATE ON public.addon_cart_items
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. Daily Resetting Receipt Counter, Add-on Payments, Receipts & Webhooks
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.addon_receipt_daily_counters (
  receipt_date DATE PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.addon_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  amount_paise INTEGER NOT NULL CHECK (amount_paise >= 0),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  gateway_provider TEXT NOT NULL DEFAULT 'razorpay' CHECK (gateway_provider IN ('razorpay', 'cashfree', 'payu', 'complimentary')),
  gateway_order_id TEXT UNIQUE,
  gateway_payment_id TEXT UNIQUE,
  gateway_signature TEXT,
  gateway_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  payment_status TEXT NOT NULL DEFAULT 'initiated' CHECK (payment_status IN (
    'initiated',
    'pending',
    'verified',
    'failed',
    'late_conflict',
    'refunded',
    'partially_refunded'
  )),
  is_complimentary BOOLEAN NOT NULL DEFAULT FALSE,
  override_reason TEXT,
  override_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  last_reconciled_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_addon_payments_user_created
  ON public.addon_payments (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_addon_payments_status
  ON public.addon_payments (payment_status, created_at DESC);

DROP TRIGGER IF EXISTS trg_addon_payments_updated_at ON public.addon_payments;
CREATE TRIGGER trg_addon_payments_updated_at
  BEFORE UPDATE ON public.addon_payments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.addon_payment_webhook_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  order_id TEXT,
  payment_id TEXT,
  signature_verified BOOLEAN NOT NULL DEFAULT FALSE,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);

CREATE TABLE IF NOT EXISTS public.addon_payment_reconciliation_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  addon_payment_id UUID NOT NULL REFERENCES public.addon_payments(id) ON DELETE CASCADE,
  checked_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  source TEXT NOT NULL CHECK (source IN ('auto_cron', 'checkout_callback', 'admin_manual_check', 'admin_override')),
  gateway_status TEXT,
  amount_matched BOOLEAN,
  outcome TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 6. Reservations, Reservation Items, 5-Min Stock Holds & Immutable Receipts
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.addon_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_code TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  payment_id UUID UNIQUE REFERENCES public.addon_payments(id) ON DELETE RESTRICT,
  serving_date DATE NOT NULL,
  collection_starts_at TIMESTAMPTZ NOT NULL,
  collection_ends_at TIMESTAMPTZ NOT NULL,
  total_amount_paise INTEGER NOT NULL CHECK (total_amount_paise >= 0),
  status TEXT NOT NULL DEFAULT 'pending_payment' CHECK (status IN (
    'pending_payment',
    'confirmed',
    'collected',
    'expired',
    'cancelled',
    'payment_conflict'
  )),
  booking_type TEXT NOT NULL DEFAULT 'standard' CHECK (booking_type IN ('standard', 'late_admin', 'complimentary')),
  admin_reason TEXT,
  created_by_admin UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  proposed_serving_date DATE,
  date_change_status TEXT NOT NULL DEFAULT 'none' CHECK (date_change_status IN ('none', 'proposed', 'accepted', 'rejected')),
  date_change_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_addon_reservations_user_date
  ON public.addon_reservations (user_id, serving_date DESC);
CREATE INDEX IF NOT EXISTS idx_addon_reservations_status_date
  ON public.addon_reservations (status, serving_date DESC);

DROP TRIGGER IF EXISTS trg_addon_reservations_updated_at ON public.addon_reservations;
CREATE TRIGGER trg_addon_reservations_updated_at
  BEFORE UPDATE ON public.addon_reservations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.addon_reservation_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL REFERENCES public.addon_reservations(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES public.addon_listings(id) ON DELETE RESTRICT,
  dish_name TEXT NOT NULL,
  meal_category TEXT NOT NULL,
  portion_size TEXT NOT NULL,
  dietary_category TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_paise INTEGER NOT NULL CHECK (unit_price_paise >= 0),
  subtotal_paise INTEGER NOT NULL CHECK (subtotal_paise >= 0),
  transferred_qty INTEGER NOT NULL DEFAULT 0 CHECK (transferred_qty >= 0 AND transferred_qty <= quantity),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.addon_stock_holds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL REFERENCES public.addon_reservations(id) ON DELETE CASCADE,
  payment_id UUID NOT NULL REFERENCES public.addon_payments(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES public.addon_listings(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  hold_status TEXT NOT NULL DEFAULT 'active' CHECK (hold_status IN ('active', 'consumed', 'released', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '5 minutes'),
  consumed_at TIMESTAMPTZ,
  released_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_addon_holds_active_expiry
  ON public.addon_stock_holds (hold_status, expires_at);

CREATE TABLE IF NOT EXISTS public.addon_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_number TEXT NOT NULL UNIQUE, -- ADD-YYYYMMDD-001 (resets daily)
  committee_name TEXT NOT NULL DEFAULT 'Student-Run Mess Committee, BASEU',
  reservation_id UUID NOT NULL UNIQUE REFERENCES public.addon_reservations(id) ON DELETE RESTRICT,
  payment_id UUID NOT NULL UNIQUE REFERENCES public.addon_payments(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  holder_name TEXT NOT NULL,
  holder_roll_no TEXT NOT NULL,
  total_amount_paise INTEGER NOT NULL CHECK (total_amount_paise >= 0),
  payment_reference TEXT NOT NULL,
  serving_date DATE NOT NULL,
  collection_window TEXT NOT NULL,
  items_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_addon_receipts_append_only ON public.addon_receipts;
CREATE TRIGGER trg_addon_receipts_append_only
  BEFORE UPDATE OR DELETE ON public.addon_receipts
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- ----------------------------------------------------------------------------
-- 7. QR Tickets (Opaque Random Token, Zero PII), Transfers & Collection Logs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.addon_qr_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_code TEXT NOT NULL UNIQUE,
  qr_token TEXT NOT NULL UNIQUE DEFAULT substr(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 1, 48),
  reservation_id UUID NOT NULL REFERENCES public.addon_reservations(id) ON DELETE CASCADE,
  original_reservation_id UUID NOT NULL REFERENCES public.addon_reservations(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  is_transferred_portion BOOLEAN NOT NULL DEFAULT FALSE,
  items_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
  serving_date DATE NOT NULL,
  collection_starts_at TIMESTAMPTZ NOT NULL,
  collection_ends_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'collected', 'invalidated', 'expired', 'cancelled')),
  collected_at TIMESTAMPTZ,
  collected_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  collection_mode TEXT CHECK (collection_mode IN ('qr_scan', 'manual_search', 'offline_sync')),
  collection_device_id TEXT,
  reversed_at TIMESTAMPTZ,
  reversed_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reversal_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_addon_qr_tickets_owner
  ON public.addon_qr_tickets (owner_id, serving_date DESC);
CREATE INDEX IF NOT EXISTS idx_addon_qr_tickets_token
  ON public.addon_qr_tickets (qr_token);

CREATE TABLE IF NOT EXISTS public.addon_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  original_reservation_id UUID NOT NULL REFERENCES public.addon_reservations(id) ON DELETE CASCADE,
  source_ticket_id UUID NOT NULL REFERENCES public.addon_qr_tickets(id) ON DELETE RESTRICT,
  sender_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  recipient_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  recipient_reg_no TEXT NOT NULL,
  quantity_transferred INTEGER NOT NULL CHECK (quantity_transferred > 0),
  sender_remaining_qty INTEGER NOT NULL CHECK (sender_remaining_qty >= 0),
  listing_id UUID NOT NULL REFERENCES public.addon_listings(id) ON DELETE RESTRICT,
  dish_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'withdrawn', 'expired')),
  new_sender_ticket_id UUID REFERENCES public.addon_qr_tickets(id) ON DELETE SET NULL,
  new_recipient_ticket_id UUID REFERENCES public.addon_qr_tickets(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  responded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_transfer_not_self CHECK (sender_id <> recipient_id)
);

-- Enforce strict single-transfer limit per original reservation
CREATE UNIQUE INDEX IF NOT EXISTS uq_addon_transfers_one_per_res
  ON public.addon_transfers (original_reservation_id)
  WHERE status IN ('pending', 'accepted');

CREATE TABLE IF NOT EXISTS public.addon_collection_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES public.addon_qr_tickets(id) ON DELETE RESTRICT,
  reservation_id UUID NOT NULL REFERENCES public.addon_reservations(id) ON DELETE RESTRICT,
  action_type TEXT NOT NULL CHECK (action_type IN ('collected', 'offline_conflict', 'admin_reversed', 'duplicate_scan_blocked')),
  mode TEXT NOT NULL CHECK (mode IN ('qr_scan', 'manual_search', 'offline_sync', 'admin_reversal')),
  actor_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  device_id TEXT,
  client_recorded_at TIMESTAMPTZ,
  reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_addon_collection_logs_append_only ON public.addon_collection_logs;
CREATE TRIGGER trg_addon_collection_logs_append_only
  BEFORE UPDATE OR DELETE ON public.addon_collection_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- ----------------------------------------------------------------------------
-- 8. Add-on Refunds / Resolution & Permanent Audit Logs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.addon_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES public.addon_payments(id) ON DELETE RESTRICT,
  reservation_id UUID NOT NULL REFERENCES public.addon_reservations(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  resolution_type TEXT NOT NULL CHECK (resolution_type IN ('automatic_refund', 'manual_refund', 'alternative_item')),
  refund_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (refund_amount_paise >= 0),
  alternative_description TEXT,
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) >= 3),
  status TEXT NOT NULL DEFAULT 'initiated' CHECK (status IN ('initiated', 'processing', 'completed', 'failed', 'cancelled')),
  reference_no TEXT,
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_addon_refunds_updated_at ON public.addon_refunds;
CREATE TRIGGER trg_addon_refunds_updated_at
  BEFORE UPDATE ON public.addon_refunds
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.addon_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  target_table TEXT NOT NULL,
  related_id UUID,
  reason TEXT,
  previous_value JSONB NOT NULL DEFAULT '{}'::jsonb,
  new_value JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_addon_audit_created
  ON public.addon_audit_logs (created_at DESC);

DROP TRIGGER IF EXISTS trg_addon_audit_logs_append_only ON public.addon_audit_logs;
CREATE TRIGGER trg_addon_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.addon_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- ----------------------------------------------------------------------------
-- 9. Strict Row Level Security on All Add-on Tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.addon_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_listing_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_receipt_daily_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_payment_webhook_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_payment_reconciliation_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_reservation_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_stock_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_qr_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_collection_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.addon_listings, public.addon_listing_versions, public.addon_carts, public.addon_cart_items,
  public.addon_receipt_daily_counters, public.addon_payments, public.addon_payment_webhook_logs,
  public.addon_payment_reconciliation_logs, public.addon_reservations, public.addon_reservation_items,
  public.addon_stock_holds, public.addon_receipts, public.addon_qr_tickets, public.addon_transfers,
  public.addon_collection_logs, public.addon_refunds, public.addon_audit_logs
  FROM anon, authenticated;

GRANT SELECT ON public.addon_listings, public.addon_listing_versions, public.addon_carts, public.addon_cart_items,
  public.addon_payments, public.addon_payment_reconciliation_logs, public.addon_reservations,
  public.addon_reservation_items, public.addon_stock_holds, public.addon_receipts,
  public.addon_qr_tickets, public.addon_transfers, public.addon_collection_logs,
  public.addon_refunds, public.addon_audit_logs, public.addon_payment_webhook_logs
  TO authenticated;

-- Listings: registered residents see published within visibility window; staff/admins see all
DROP POLICY IF EXISTS addon_listings_select ON public.addon_listings;
CREATE POLICY addon_listings_select
  ON public.addon_listings FOR SELECT TO authenticated
  USING (
    public.is_addon_collection_operator()
    OR (
      public.is_eligible_addon_booker()
      AND status = 'published'
      AND serving_date <= ((now() AT TIME ZONE 'Asia/Kolkata')::date + COALESCE((SELECT addon_visibility_days FROM public.portal_settings WHERE id = 1), 14))
    )
  );

DROP POLICY IF EXISTS addon_listing_versions_select ON public.addon_listing_versions;
CREATE POLICY addon_listing_versions_select
  ON public.addon_listing_versions FOR SELECT TO authenticated
  USING (public.is_eligible_addon_booker() OR public.is_addon_collection_operator());

DROP POLICY IF EXISTS addon_carts_own ON public.addon_carts;
CREATE POLICY addon_carts_own
  ON public.addon_carts FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_active_admin());

DROP POLICY IF EXISTS addon_cart_items_own ON public.addon_cart_items;
CREATE POLICY addon_cart_items_own
  ON public.addon_cart_items FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_active_admin());

DROP POLICY IF EXISTS addon_payments_own_or_admin ON public.addon_payments;
CREATE POLICY addon_payments_own_or_admin
  ON public.addon_payments FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_active_admin());

DROP POLICY IF EXISTS addon_webhook_logs_admin ON public.addon_payment_webhook_logs;
CREATE POLICY addon_webhook_logs_admin
  ON public.addon_payment_webhook_logs FOR SELECT TO authenticated
  USING (public.is_active_admin());

DROP POLICY IF EXISTS addon_reconcile_logs_admin ON public.addon_payment_reconciliation_logs;
CREATE POLICY addon_reconcile_logs_admin
  ON public.addon_payment_reconciliation_logs FOR SELECT TO authenticated
  USING (public.is_active_admin());

DROP POLICY IF EXISTS addon_reservations_own_or_staff ON public.addon_reservations;
CREATE POLICY addon_reservations_own_or_staff
  ON public.addon_reservations FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_addon_collection_operator()
    OR EXISTS (
      SELECT 1 FROM public.addon_transfers t
      WHERE t.original_reservation_id = id AND (t.sender_id = auth.uid() OR t.recipient_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS addon_reservation_items_select ON public.addon_reservation_items;
CREATE POLICY addon_reservation_items_select
  ON public.addon_reservation_items FOR SELECT TO authenticated
  USING (
    public.is_addon_collection_operator()
    OR EXISTS (
      SELECT 1 FROM public.addon_reservations r
      WHERE r.id = reservation_id
        AND (
          r.user_id = auth.uid()
          OR EXISTS (
            SELECT 1 FROM public.addon_transfers t
            WHERE t.original_reservation_id = r.id AND (t.sender_id = auth.uid() OR t.recipient_id = auth.uid())
          )
        )
    )
  );

DROP POLICY IF EXISTS addon_holds_own_or_admin ON public.addon_stock_holds;
CREATE POLICY addon_holds_own_or_admin
  ON public.addon_stock_holds FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_active_admin());

DROP POLICY IF EXISTS addon_receipts_own_or_admin ON public.addon_receipts;
CREATE POLICY addon_receipts_own_or_admin
  ON public.addon_receipts FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_active_admin());

DROP POLICY IF EXISTS addon_qr_tickets_select ON public.addon_qr_tickets;
CREATE POLICY addon_qr_tickets_select
  ON public.addon_qr_tickets FOR SELECT TO authenticated
  USING (owner_id = auth.uid() OR public.is_addon_collection_operator());

DROP POLICY IF EXISTS addon_transfers_select ON public.addon_transfers;
CREATE POLICY addon_transfers_select
  ON public.addon_transfers FOR SELECT TO authenticated
  USING (sender_id = auth.uid() OR recipient_id = auth.uid() OR public.is_active_admin());

DROP POLICY IF EXISTS addon_collection_logs_staff_or_admin ON public.addon_collection_logs;
CREATE POLICY addon_collection_logs_staff_or_admin
  ON public.addon_collection_logs FOR SELECT TO authenticated
  USING (public.is_addon_collection_operator());

DROP POLICY IF EXISTS addon_refunds_own_or_admin ON public.addon_refunds;
CREATE POLICY addon_refunds_own_or_admin
  ON public.addon_refunds FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_active_admin());

DROP POLICY IF EXISTS addon_audit_logs_admin ON public.addon_audit_logs;
CREATE POLICY addon_audit_logs_admin
  ON public.addon_audit_logs FOR SELECT TO authenticated
  USING (public.is_active_admin());

-- ----------------------------------------------------------------------------
-- 10. Atomic Hold Expiration & Daily Receipt Helper
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.addon_release_expired_holds()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hold RECORD;
  v_released INTEGER := 0;
BEGIN
  FOR v_hold IN
    SELECT h.*
    FROM public.addon_stock_holds h
    JOIN public.addon_payments p ON p.id = h.payment_id
    WHERE h.hold_status = 'active'
      AND h.expires_at <= now()
      AND p.payment_status IN ('initiated', 'pending')
    ORDER BY h.listing_id ASC, h.id ASC
    FOR UPDATE OF h
  LOOP
    UPDATE public.addon_listings
    SET held_qty = GREATEST(0, held_qty - v_hold.quantity)
    WHERE id = v_hold.listing_id;

    UPDATE public.addon_stock_holds
    SET hold_status = 'expired',
        released_at = now()
    WHERE id = v_hold.id;

    UPDATE public.addon_payments
    SET payment_status = 'failed',
        gateway_payload = gateway_payload || jsonb_build_object('hold_expired_at', now())
    WHERE id = v_hold.payment_id
      AND payment_status IN ('initiated', 'pending');

    UPDATE public.addon_reservations
    SET status = 'cancelled',
        admin_reason = COALESCE(admin_reason, '5-minute payment stock hold expired without confirmation')
    WHERE id = v_hold.reservation_id
      AND status = 'pending_payment';

    v_released := v_released + 1;
  END LOOP;

  RETURN v_released;
END;
$$;

CREATE OR REPLACE FUNCTION public._next_addon_receipt_number(
  p_tx_date DATE DEFAULT (now() AT TIME ZONE 'Asia/Kolkata')::date
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seq INTEGER;
BEGIN
  INSERT INTO public.addon_receipt_daily_counters (receipt_date, last_seq)
  VALUES (p_tx_date, 1)
  ON CONFLICT (receipt_date)
  DO UPDATE SET last_seq = public.addon_receipt_daily_counters.last_seq + 1
  RETURNING last_seq INTO v_seq;

  RETURN 'ADD-' || to_char(p_tx_date, 'YYYYMMDD') || '-' || lpad(v_seq::text, 3, '0');
END;
$$;

-- ----------------------------------------------------------------------------
-- 11. Admin Operations RPCs (Listings, Bulk Publish, Stock, Settings, Bookings)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.addon_admin_update_settings(
  p_visibility_days INTEGER,
  p_cart_expiry_minutes INTEGER,
  p_limited_threshold INTEGER,
  p_booking_reminder_minutes INTEGER,
  p_collection_reminder_minutes INTEGER,
  p_notifications_in_app BOOLEAN,
  p_notifications_email BOOLEAN
)
RETURNS public.portal_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_updated public.portal_settings;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: admin access required.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.portal_settings
  SET
    addon_visibility_days = p_visibility_days,
    addon_cart_expiry_minutes = p_cart_expiry_minutes,
    addon_limited_stock_threshold = p_limited_threshold,
    addon_booking_reminder_minutes = p_booking_reminder_minutes,
    addon_collection_reminder_minutes = p_collection_reminder_minutes,
    addon_notifications_in_app = COALESCE(p_notifications_in_app, TRUE),
    addon_notifications_email = COALESCE(p_notifications_email, FALSE)
  WHERE id = 1
  RETURNING * INTO v_updated;

  INSERT INTO public.addon_audit_logs (actor_id, action, target_table, related_id, reason, new_value)
  VALUES (
    v_admin_id,
    'update_addon_settings',
    'portal_settings',
    NULL,
    'Updated Add-on portal configuration',
    jsonb_build_object(
      'visibility_days', p_visibility_days,
      'cart_expiry_minutes', p_cart_expiry_minutes,
      'limited_threshold', p_limited_threshold
    )
  );

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.addon_admin_upsert_listings_bulk(
  p_listings JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_item JSONB;
  v_existing public.addon_listings;
  v_saved public.addon_listings;
  v_results JSONB := '[]'::jsonb;
  v_id UUID;
  v_total_stock INTEGER;
  v_price INTEGER;
  v_status TEXT;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: admin privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_listings IS NULL OR jsonb_typeof(p_listings) <> 'array' OR jsonb_array_length(p_listings) = 0 THEN
    RAISE EXCEPTION 'At least one add-on dish entry is required.' USING ERRCODE = '22023';
  END IF;

  PERFORM public.addon_release_expired_holds();

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_listings)
  LOOP
    v_id := NULLIF(v_item->>'id', '')::uuid;
    v_total_stock := (v_item->>'total_stock')::integer;
    v_price := (v_item->>'price_paise')::integer;
    v_status := COALESCE(NULLIF(v_item->>'status', ''), 'published');

    IF v_total_stock < 0 OR v_price < 0 THEN
      RAISE EXCEPTION 'Price and stock cannot be negative.' USING ERRCODE = '22023';
    END IF;

    IF v_id IS NOT NULL THEN
      SELECT * INTO v_existing FROM public.addon_listings WHERE id = v_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Add-on listing % not found.', v_id USING ERRCODE = 'P0002';
      END IF;

      IF v_total_stock < (v_existing.confirmed_qty + v_existing.held_qty) THEN
        RAISE EXCEPTION 'Cannot reduce total stock (%) below already confirmed + held plates (%).',
          v_total_stock, (v_existing.confirmed_qty + v_existing.held_qty) USING ERRCODE = '22023';
      END IF;

      UPDATE public.addon_listings
      SET
        dish_name = trim(COALESCE(v_item->>'dish_name', dish_name)),
        description = COALESCE(v_item->>'description', description),
        ingredients = COALESCE(v_item->>'ingredients', ingredients),
        allergens = COALESCE(NULLIF(v_item->>'allergens', ''), allergens),
        portion_size = COALESCE(NULLIF(v_item->>'portion_size', ''), portion_size),
        dietary_category = COALESCE(v_item->>'dietary_category', dietary_category),
        meal_category = COALESCE(v_item->>'meal_category', meal_category),
        serving_date = COALESCE((v_item->>'serving_date')::date, serving_date),
        image_url = CASE WHEN v_item ? 'image_url' THEN NULLIF(trim(COALESCE(v_item->>'image_url', '')), '') ELSE image_url END,
        price_paise = v_price,
        total_stock = v_total_stock,
        limited_threshold = NULLIF(v_item->>'limited_threshold', '')::integer,
        booking_opens_at = (v_item->>'booking_opens_at')::timestamptz,
        booking_closes_at = (v_item->>'booking_closes_at')::timestamptz,
        collection_starts_at = (v_item->>'collection_starts_at')::timestamptz,
        collection_ends_at = (v_item->>'collection_ends_at')::timestamptz,
        status = v_status,
        version = version + 1,
        updated_by = v_admin_id
      WHERE id = v_id
      RETURNING * INTO v_saved;

      INSERT INTO public.addon_listing_versions (
        listing_id, version, dish_name, price_paise, total_stock, serving_date,
        booking_opens_at, booking_closes_at, collection_starts_at, collection_ends_at,
        status, changed_by, change_note
      )
      VALUES (
        v_saved.id, v_saved.version, v_saved.dish_name, v_saved.price_paise, v_saved.total_stock,
        v_saved.serving_date, v_saved.booking_opens_at, v_saved.booking_closes_at,
        v_saved.collection_starts_at, v_saved.collection_ends_at, v_saved.status, v_admin_id,
        NULLIF(v_item->>'change_note', '')
      );

      INSERT INTO public.addon_audit_logs (
        actor_id, action, target_table, related_id, reason, previous_value, new_value
      )
      VALUES (
        v_admin_id,
        'update_addon_listing',
        'addon_listings',
        v_saved.id,
        NULLIF(v_item->>'change_note', ''),
        jsonb_build_object('price_paise', v_existing.price_paise, 'total_stock', v_existing.total_stock, 'status', v_existing.status),
        jsonb_build_object('price_paise', v_saved.price_paise, 'total_stock', v_saved.total_stock, 'status', v_saved.status)
      );
    ELSE
      INSERT INTO public.addon_listings (
        dish_name, description, ingredients, allergens, portion_size,
        dietary_category, meal_category, serving_date, image_url,
        price_paise, total_stock, limited_threshold,
        booking_opens_at, booking_closes_at, collection_starts_at, collection_ends_at,
        status, created_by
      )
      VALUES (
        trim(v_item->>'dish_name'),
        COALESCE(v_item->>'description', ''),
        COALESCE(v_item->>'ingredients', ''),
        COALESCE(NULLIF(v_item->>'allergens', ''), 'None declared'),
        COALESCE(NULLIF(v_item->>'portion_size', ''), '1 Plate'),
        v_item->>'dietary_category',
        v_item->>'meal_category',
        (v_item->>'serving_date')::date,
        NULLIF(trim(COALESCE(v_item->>'image_url', '')), ''),
        v_price,
        v_total_stock,
        NULLIF(v_item->>'limited_threshold', '')::integer,
        (v_item->>'booking_opens_at')::timestamptz,
        (v_item->>'booking_closes_at')::timestamptz,
        (v_item->>'collection_starts_at')::timestamptz,
        (v_item->>'collection_ends_at')::timestamptz,
        v_status,
        v_admin_id
      )
      RETURNING * INTO v_saved;

      INSERT INTO public.addon_listing_versions (
        listing_id, version, dish_name, price_paise, total_stock, serving_date,
        booking_opens_at, booking_closes_at, collection_starts_at, collection_ends_at,
        status, changed_by, change_note
      )
      VALUES (
        v_saved.id, 1, v_saved.dish_name, v_saved.price_paise, v_saved.total_stock,
        v_saved.serving_date, v_saved.booking_opens_at, v_saved.booking_closes_at,
        v_saved.collection_starts_at, v_saved.collection_ends_at, v_saved.status, v_admin_id,
        'Initial listing created'
      );

      INSERT INTO public.addon_audit_logs (
        actor_id, action, target_table, related_id, reason, previous_value, new_value
      )
      VALUES (
        v_admin_id,
        'create_addon_listing',
        'addon_listings',
        v_saved.id,
        'Created add-on dish offering',
        '{}'::jsonb,
        jsonb_build_object('dish_name', v_saved.dish_name, 'serving_date', v_saved.serving_date, 'price_paise', v_saved.price_paise, 'total_stock', v_saved.total_stock)
      );
    END IF;

    v_results := v_results || jsonb_build_array(row_to_json(v_saved));
  END LOOP;

  RETURN jsonb_build_object('listings', v_results);
END;
$$;

CREATE OR REPLACE FUNCTION public.addon_admin_adjust_stock(
  p_listing_id UUID,
  p_new_total_stock INTEGER,
  p_reason TEXT
)
RETURNS public.addon_listings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_existing public.addon_listings;
  v_updated public.addon_listings;
  v_clean_reason TEXT := trim(COALESCE(p_reason, ''));
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'A reason is required for stock changes.' USING ERRCODE = '22023';
  END IF;

  PERFORM public.addon_release_expired_holds();

  SELECT * INTO v_existing FROM public.addon_listings WHERE id = p_listing_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Add-on listing not found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_new_total_stock < (v_existing.confirmed_qty + v_existing.held_qty) THEN
    RAISE EXCEPTION 'Blocked: cannot lower stock (%) below committed bookings + active holds (%).',
      p_new_total_stock, (v_existing.confirmed_qty + v_existing.held_qty)
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.addon_listings
  SET total_stock = p_new_total_stock,
      updated_by = v_admin_id
  WHERE id = p_listing_id
  RETURNING * INTO v_updated;

  INSERT INTO public.addon_audit_logs (
    actor_id, action, target_table, related_id, reason, previous_value, new_value
  )
  VALUES (
    v_admin_id,
    'adjust_addon_stock',
    'addon_listings',
    v_updated.id,
    v_clean_reason,
    jsonb_build_object('total_stock', v_existing.total_stock),
    jsonb_build_object('total_stock', v_updated.total_stock)
  );

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.addon_admin_cancel_listing(
  p_listing_id UUID,
  p_reason TEXT,
  p_resolution_type TEXT DEFAULT 'automatic_refund', -- 'automatic_refund' | 'manual_refund' | 'alternative_item'
  p_alternative_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_listing public.addon_listings;
  v_res RECORD;
  v_affected INTEGER := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  IF p_resolution_type NOT IN ('automatic_refund', 'manual_refund', 'alternative_item') THEN
    RAISE EXCEPTION 'Invalid resolution type.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_listing FROM public.addon_listings WHERE id = p_listing_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Listing not found.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.addon_listings
  SET status = 'cancelled',
      cancellation_reason = trim(COALESCE(p_reason, 'Cancelled by committee')),
      updated_by = v_admin_id
  WHERE id = p_listing_id;

  FOR v_res IN
    SELECT DISTINCT r.*, ri.subtotal_paise
    FROM public.addon_reservations r
    JOIN public.addon_reservation_items ri ON ri.reservation_id = r.id
    WHERE ri.listing_id = p_listing_id
      AND r.status IN ('confirmed', 'pending_payment')
    FOR UPDATE OF r
  LOOP
    IF v_res.payment_id IS NOT NULL THEN
      INSERT INTO public.addon_refunds (
        payment_id, reservation_id, user_id, resolution_type, refund_amount_paise,
        alternative_description, reason, status, created_by
      )
      VALUES (
        v_res.payment_id,
        v_res.id,
        v_res.user_id,
        p_resolution_type,
        CASE WHEN p_resolution_type = 'alternative_item' THEN 0 ELSE v_res.total_amount_paise END,
        p_alternative_note,
        trim(COALESCE(p_reason, 'Committee cancelled add-on')),
        'initiated',
        v_admin_id
      );
    END IF;

    UPDATE public.addon_reservations
    SET status = 'cancelled',
        admin_reason = trim(COALESCE(p_reason, 'Committee cancelled add-on'))
    WHERE id = v_res.id;

    UPDATE public.addon_qr_tickets
    SET status = 'cancelled'
    WHERE reservation_id = v_res.id AND status = 'active';

    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_res.user_id,
      'addon_cancelled',
      'Add-on Cancelled: ' || v_listing.dish_name,
      v_listing.dish_name || ' (' || to_char(v_listing.serving_date, 'DD Mon') || ') was cancelled by Student-Run Mess Committee, BASEU. Resolution: '
        || replace(p_resolution_type, '_', ' ')
        || CASE WHEN p_alternative_note IS NOT NULL THEN ' (' || p_alternative_note || ')' ELSE '' END
    );

    v_affected := v_affected + 1;
  END LOOP;

  INSERT INTO public.addon_audit_logs (
    actor_id, action, target_table, related_id, reason, previous_value, new_value
  )
  VALUES (
    v_admin_id,
    'cancel_addon_listing',
    'addon_listings',
    p_listing_id,
    p_reason,
    jsonb_build_object('status', v_listing.status),
    jsonb_build_object('status', 'cancelled', 'resolution_type', p_resolution_type, 'affected_reservations', v_affected)
  );

  RETURN jsonb_build_object('listing_id', p_listing_id, 'affected_reservations', v_affected);
END;
$$;

-- ----------------------------------------------------------------------------
-- 12. Student / Teacher Cart RPCs (Zero Per-Person Cap, Version-Diff Safety)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.addon_upsert_cart_item(
  p_listing_id UUID,
  p_quantity INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_listing public.addon_listings;
  v_cart public.addon_carts;
  v_exp_mins INTEGER := 30;
  v_available INTEGER;
  v_item public.addon_cart_items;
BEGIN
  IF v_uid IS NULL OR NOT public.is_eligible_addon_booker() THEN
    RAISE EXCEPTION 'Only registered BASEU students and teachers can manage an add-on cart.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public.addon_release_expired_holds();

  SELECT COALESCE(addon_cart_expiry_minutes, 30) INTO v_exp_mins
  FROM public.portal_settings WHERE id = 1;

  INSERT INTO public.addon_carts (user_id, expires_at)
  VALUES (v_uid, now() + make_interval(mins => v_exp_mins))
  ON CONFLICT (user_id)
  DO UPDATE SET expires_at = now() + make_interval(mins => v_exp_mins)
  RETURNING * INTO v_cart;

  -- Clear expired cart items silently before adding
  IF p_quantity <= 0 THEN
    DELETE FROM public.addon_cart_items
    WHERE cart_id = v_cart.id AND listing_id = p_listing_id;
    RETURN jsonb_build_object('cart_id', v_cart.id, 'removed', TRUE);
  END IF;

  SELECT * INTO v_listing FROM public.addon_listings WHERE id = p_listing_id;
  IF NOT FOUND OR v_listing.status <> 'published' THEN
    RAISE EXCEPTION 'This add-on dish is no longer available.' USING ERRCODE = '22023';
  END IF;

  IF now() < v_listing.booking_opens_at OR now() > v_listing.booking_closes_at THEN
    RAISE EXCEPTION 'Booking window is closed for %.', v_listing.dish_name USING ERRCODE = '22023';
  END IF;

  v_available := v_listing.total_stock - v_listing.confirmed_qty - v_listing.held_qty;
  IF v_available <= 0 THEN
    RAISE EXCEPTION '% is SOLD OUT (0 plates remaining).', v_listing.dish_name USING ERRCODE = '22023';
  END IF;

  -- Unlimited per person: ONLY capped by remaining stock
  IF p_quantity > v_available THEN
    RAISE EXCEPTION 'Only % plate(s) remaining for %.', v_available, v_listing.dish_name USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.addon_cart_items (
    cart_id, user_id, listing_id, quantity, snapshot_version, snapshot_price_paise,
    snapshot_dish_name, snapshot_serving_date, snapshot_meal_category,
    snapshot_collection_starts_at, snapshot_collection_ends_at
  )
  VALUES (
    v_cart.id, v_uid, v_listing.id, p_quantity, v_listing.version, v_listing.price_paise,
    v_listing.dish_name, v_listing.serving_date, v_listing.meal_category,
    v_listing.collection_starts_at, v_listing.collection_ends_at
  )
  ON CONFLICT (cart_id, listing_id)
  DO UPDATE SET
    quantity = EXCLUDED.quantity,
    snapshot_version = EXCLUDED.snapshot_version,
    snapshot_price_paise = EXCLUDED.snapshot_price_paise,
    snapshot_dish_name = EXCLUDED.snapshot_dish_name,
    snapshot_serving_date = EXCLUDED.snapshot_serving_date,
    snapshot_meal_category = EXCLUDED.snapshot_meal_category,
    snapshot_collection_starts_at = EXCLUDED.snapshot_collection_starts_at,
    snapshot_collection_ends_at = EXCLUDED.snapshot_collection_ends_at
  RETURNING * INTO v_item;

  RETURN jsonb_build_object('cart', row_to_json(v_cart), 'item', row_to_json(v_item));
END;
$$;

CREATE OR REPLACE FUNCTION public.addon_accept_cart_changes()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_updated INTEGER := 0;
BEGIN
  IF v_uid IS NULL OR NOT public.is_eligible_addon_booker() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.addon_cart_items ci
  SET
    snapshot_version = l.version,
    snapshot_price_paise = l.price_paise,
    snapshot_dish_name = l.dish_name,
    snapshot_serving_date = l.serving_date,
    snapshot_meal_category = l.meal_category,
    snapshot_collection_starts_at = l.collection_starts_at,
    snapshot_collection_ends_at = l.collection_ends_at
  FROM public.addon_listings l
  WHERE ci.listing_id = l.id
    AND ci.user_id = v_uid;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 13. Server-Only Checkout Hold, Atomic Payment Confirmation & Conflict Guard
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.addon_create_checkout_hold(
  p_user_id UUID,
  p_provider TEXT,
  p_order_id TEXT,
  p_booking_type TEXT DEFAULT 'standard',
  p_admin_id UUID DEFAULT NULL,
  p_admin_reason TEXT DEFAULT NULL,
  p_items_override JSONB DEFAULT NULL -- [{listing_id, quantity}] used for late_admin
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
  v_item RECORD;
  v_listing public.addon_listings;
  v_total_paise INTEGER := 0;
  v_pay public.addon_payments;
  v_res public.addon_reservations;
  v_seq BIGINT;
  v_code TEXT;
  v_serving_date DATE;
  v_col_start TIMESTAMPTZ;
  v_col_end TIMESTAMPTZ;
  v_hold_exp TIMESTAMPTZ := now() + INTERVAL '5 minutes';
BEGIN
  IF v_jwt_role <> 'service_role' AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Restricted to trusted server functions.' USING ERRCODE = '42501';
  END IF;

  PERFORM public.addon_release_expired_holds();

  CREATE TEMP TABLE IF NOT EXISTS _tmp_checkout_lines (
    listing_id UUID,
    quantity INTEGER
  ) ON COMMIT DROP;
  TRUNCATE _tmp_checkout_lines;

  IF p_items_override IS NOT NULL THEN
    INSERT INTO _tmp_checkout_lines (listing_id, quantity)
    SELECT (el->>'listing_id')::uuid, (el->>'quantity')::integer
    FROM jsonb_array_elements(p_items_override) el;
  ELSE
    -- Verify cart isn't expired
    IF NOT EXISTS (
      SELECT 1 FROM public.addon_carts WHERE user_id = p_user_id AND expires_at > now()
    ) THEN
      RAISE EXCEPTION 'Your cart has expired. Please re-add your items cleanly.' USING ERRCODE = '22023';
    END IF;

    -- Require review if admin updated price/schedule after cart addition
    IF EXISTS (
      SELECT 1
      FROM public.addon_cart_items ci
      JOIN public.addon_listings l ON l.id = ci.listing_id
      WHERE ci.user_id = p_user_id
        AND (ci.snapshot_version <> l.version OR ci.snapshot_price_paise <> l.price_paise)
    ) THEN
      RAISE EXCEPTION 'Listing details changed since added to cart. Review and accept changes before checkout.'
        USING ERRCODE = '22023';
    END IF;

    INSERT INTO _tmp_checkout_lines (listing_id, quantity)
    SELECT listing_id, quantity FROM public.addon_cart_items WHERE user_id = p_user_id;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM _tmp_checkout_lines) THEN
    RAISE EXCEPTION 'No items in cart for checkout.' USING ERRCODE = '22023';
  END IF;

  -- Lock listings deterministically in UUID order to guarantee zero deadlocks & zero overselling
  FOR v_item IN
    SELECT cl.listing_id, cl.quantity, l.*
    FROM _tmp_checkout_lines cl
    JOIN public.addon_listings l ON l.id = cl.listing_id
    ORDER BY cl.listing_id ASC
    FOR UPDATE OF l
  LOOP
    IF v_item.status <> 'published' THEN
      RAISE EXCEPTION '% is no longer published or available.', v_item.dish_name USING ERRCODE = '22023';
    END IF;
    IF p_booking_type = 'standard' AND (now() < v_item.booking_opens_at OR now() > v_item.booking_closes_at) THEN
      RAISE EXCEPTION 'Booking window has closed for %.', v_item.dish_name USING ERRCODE = '22023';
    END IF;
    IF (v_item.total_stock - v_item.confirmed_qty - v_item.held_qty) < v_item.quantity THEN
      RAISE EXCEPTION 'Insufficient stock for %: % plate(s) remaining.',
        v_item.dish_name, (v_item.total_stock - v_item.confirmed_qty - v_item.held_qty)
        USING ERRCODE = '22023';
    END IF;

    v_total_paise := v_total_paise + (v_item.price_paise * v_item.quantity);
    v_serving_date := COALESCE(v_serving_date, v_item.serving_date);
    v_col_start := COALESCE(LEAST(v_col_start, v_item.collection_starts_at), v_item.collection_starts_at);
    v_col_end := COALESCE(GREATEST(v_col_end, v_item.collection_ends_at), v_item.collection_ends_at);
  END LOOP;

  IF v_total_paise <= 0 THEN
    RAISE EXCEPTION 'Online payment total must exceed ₹0.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.addon_payments (
    user_id, amount_paise, currency, gateway_provider, gateway_order_id, payment_status
  )
  VALUES (
    p_user_id, v_total_paise, 'INR', p_provider, p_order_id, 'initiated'
  )
  RETURNING * INTO v_pay;

  v_seq := nextval('public.addon_res_code_seq');
  v_code := 'ADD-RES-' || to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYYMMDD') || '-' || lpad(v_seq::text, 5, '0');

  INSERT INTO public.addon_reservations (
    reservation_code, user_id, payment_id, serving_date, collection_starts_at,
    collection_ends_at, total_amount_paise, status, booking_type, admin_reason, created_by_admin
  )
  VALUES (
    v_code, p_user_id, v_pay.id, v_serving_date, v_col_start, v_col_end,
    v_total_paise, 'pending_payment', COALESCE(p_booking_type, 'standard'), p_admin_reason, p_admin_id
  )
  RETURNING * INTO v_res;

  FOR v_item IN
    SELECT cl.listing_id, cl.quantity, l.dish_name, l.meal_category, l.portion_size, l.dietary_category, l.price_paise
    FROM _tmp_checkout_lines cl
    JOIN public.addon_listings l ON l.id = cl.listing_id
  LOOP
    INSERT INTO public.addon_reservation_items (
      reservation_id, listing_id, dish_name, meal_category, portion_size,
      dietary_category, quantity, unit_price_paise, subtotal_paise
    )
    VALUES (
      v_res.id, v_item.listing_id, v_item.dish_name, v_item.meal_category,
      v_item.portion_size, v_item.dietary_category, v_item.quantity,
      v_item.price_paise, v_item.price_paise * v_item.quantity
    );

    INSERT INTO public.addon_stock_holds (
      reservation_id, payment_id, listing_id, user_id, quantity, hold_status, expires_at
    )
    VALUES (
      v_res.id, v_pay.id, v_item.listing_id, p_user_id, v_item.quantity, 'active', v_hold_exp
    );

    UPDATE public.addon_listings
    SET held_qty = held_qty + v_item.quantity
    WHERE id = v_item.listing_id;
  END LOOP;

  RETURN jsonb_build_object(
    'payment_id', v_pay.id,
    'reservation_id', v_res.id,
    'reservation_code', v_res.reservation_code,
    'amount_paise', v_total_paise,
    'hold_expires_at', v_hold_exp
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.addon_confirm_paid_reservation(
  p_gateway_order_id TEXT,
  p_gateway_payment_id TEXT,
  p_gateway_signature TEXT DEFAULT NULL,
  p_gateway_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
  v_pay public.addon_payments;
  v_res public.addon_reservations;
  v_holder public.profiles;
  v_existing_receipt public.addon_receipts;
  v_hold RECORD;
  v_listing public.addon_listings;
  v_conflict BOOLEAN := FALSE;
  v_receipt_no TEXT;
  v_receipt public.addon_receipts;
  v_ticket public.addon_qr_tickets;
  v_items_json JSONB;
  v_tkt_seq BIGINT;
BEGIN
  IF v_jwt_role <> 'service_role' AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Restricted to server functions.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_pay FROM public.addon_payments WHERE gateway_order_id = p_gateway_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Add-on payment order % not found.', p_gateway_order_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_res FROM public.addon_reservations WHERE payment_id = v_pay.id FOR UPDATE;

  IF v_pay.payment_status = 'verified' THEN
    SELECT * INTO v_existing_receipt FROM public.addon_receipts WHERE payment_id = v_pay.id;
    SELECT * INTO v_ticket FROM public.addon_qr_tickets WHERE reservation_id = v_res.id LIMIT 1;
    RETURN jsonb_build_object(
      'status', 'verified',
      'receipt', row_to_json(v_existing_receipt),
      'ticket', row_to_json(v_ticket),
      'reservation', row_to_json(v_res)
    );
  END IF;

  SELECT * INTO v_holder FROM public.profiles WHERE id = v_pay.user_id;

  -- Lock & inspect each hold item: check if active hold OR available capacity if late
  FOR v_hold IN
    SELECT * FROM public.addon_stock_holds
    WHERE reservation_id = v_res.id
    ORDER BY listing_id ASC
    FOR UPDATE
  LOOP
    SELECT * INTO v_listing FROM public.addon_listings WHERE id = v_hold.listing_id FOR UPDATE;
    IF v_hold.hold_status = 'active' THEN
      NULL; -- Hold still active: held_qty already includes v_hold.quantity
    ELSE
      -- Hold was released earlier! Check remaining capacity without overselling
      IF (v_listing.total_stock - v_listing.confirmed_qty - v_listing.held_qty) < v_hold.quantity THEN
        v_conflict := TRUE;
      END IF;
    END IF;
  END LOOP;

  IF v_conflict THEN
    UPDATE public.addon_payments
    SET payment_status = 'late_conflict',
        gateway_payment_id = p_gateway_payment_id,
        gateway_signature = COALESCE(p_gateway_signature, gateway_signature),
        gateway_payload = COALESCE(p_gateway_payload, gateway_payload),
        paid_at = COALESCE(paid_at, now())
    WHERE id = v_pay.id;

    UPDATE public.addon_reservations
    SET status = 'payment_conflict',
        admin_reason = 'Payment captured after 5-minute hold expired with insufficient remaining stock; queued for admin refund/resolution.'
    WHERE id = v_res.id;

    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_res.user_id,
      'addon_refund_updated',
      'Payment Received After Stock Expiry (' || v_res.reservation_code || ')',
      'Your payment for ' || v_res.reservation_code || ' succeeded after the 5-minute stock hold expired and remaining stock sold out. Student-Run Mess Committee, BASEU has flagged it for immediate resolution/refund.'
    );

    RETURN jsonb_build_object('status', 'late_conflict', 'reservation', row_to_json(v_res));
  END IF;

  -- Atomically convert holds -> confirmed_qty
  FOR v_hold IN
    SELECT * FROM public.addon_stock_holds
    WHERE reservation_id = v_res.id
    ORDER BY listing_id ASC
    FOR UPDATE
  LOOP
    IF v_hold.hold_status = 'active' THEN
      UPDATE public.addon_listings
      SET held_qty = GREATEST(0, held_qty - v_hold.quantity),
          confirmed_qty = confirmed_qty + v_hold.quantity
      WHERE id = v_hold.listing_id;
    ELSE
      UPDATE public.addon_listings
      SET confirmed_qty = confirmed_qty + v_hold.quantity
      WHERE id = v_hold.listing_id;
    END IF;

    UPDATE public.addon_stock_holds
    SET hold_status = 'consumed',
        consumed_at = now()
    WHERE id = v_hold.id;
  END LOOP;

  UPDATE public.addon_payments
  SET payment_status = 'verified',
      gateway_payment_id = p_gateway_payment_id,
      gateway_signature = COALESCE(p_gateway_signature, gateway_signature),
      gateway_payload = COALESCE(p_gateway_payload, gateway_payload),
      paid_at = COALESCE(paid_at, now())
  WHERE id = v_pay.id;

  UPDATE public.addon_reservations
  SET status = 'confirmed'
  WHERE id = v_res.id
  RETURNING * INTO v_res;

  -- Clear user's cart if standard checkout
  IF v_res.booking_type = 'standard' THEN
    DELETE FROM public.addon_cart_items WHERE user_id = v_res.user_id;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'listing_id', ri.listing_id,
    'dish_name', ri.dish_name,
    'meal_category', ri.meal_category,
    'portion_size', ri.portion_size,
    'quantity', ri.quantity,
    'unit_price_paise', ri.unit_price_paise,
    'subtotal_paise', ri.subtotal_paise
  )), '[]'::jsonb)
  INTO v_items_json
  FROM public.addon_reservation_items ri
  WHERE ri.reservation_id = v_res.id;

  v_receipt_no := public._next_addon_receipt_number((now() AT TIME ZONE 'Asia/Kolkata')::date);

  INSERT INTO public.addon_receipts (
    receipt_number, committee_name, reservation_id, payment_id, user_id,
    holder_name, holder_roll_no, total_amount_paise, payment_reference,
    serving_date, collection_window, items_snapshot
  )
  VALUES (
    v_receipt_no,
    'Student-Run Mess Committee, BASEU',
    v_res.id,
    v_pay.id,
    v_res.user_id,
    v_holder.full_name,
    COALESCE(v_holder.student_roll_no, 'FACULTY/MEMBER'),
    v_pay.amount_paise,
    p_gateway_payment_id,
    v_res.serving_date,
    to_char(v_res.collection_starts_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM')
      || ' – ' || to_char(v_res.collection_ends_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM IST'),
    v_items_json
  )
  RETURNING * INTO v_receipt;

  v_tkt_seq := nextval('public.addon_tkt_code_seq');
  INSERT INTO public.addon_qr_tickets (
    ticket_code, reservation_id, original_reservation_id, owner_id,
    is_transferred_portion, items_summary, serving_date, collection_starts_at, collection_ends_at
  )
  VALUES (
    'TKT-' || to_char(v_res.serving_date, 'YYYYMMDD') || '-' || lpad(v_tkt_seq::text, 5, '0'),
    v_res.id,
    v_res.id,
    v_res.user_id,
    FALSE,
    v_items_json,
    v_res.serving_date,
    v_res.collection_starts_at,
    v_res.collection_ends_at
  )
  RETURNING * INTO v_ticket;

  INSERT INTO public.student_notifications (student_id, notification_type, title, message)
  VALUES (
    v_res.user_id,
    'addon_booking_confirmed',
    'Add-on Confirmed · Receipt ' || v_receipt_no,
    'Reservation ' || v_res.reservation_code || ' (' || format('₹%s', (v_pay.amount_paise / 100)::text)
      || ') is confirmed for ' || to_char(v_res.serving_date, 'DD Mon YYYY') || '. Your QR ticket is ready.'
  );

  RETURN jsonb_build_object(
    'status', 'verified',
    'receipt', row_to_json(v_receipt),
    'ticket', row_to_json(v_ticket),
    'reservation', row_to_json(v_res)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.addon_release_hold_for_payment(
  p_gateway_order_id TEXT,
  p_reason TEXT DEFAULT 'Payment failed or cancelled'
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
  v_pay public.addon_payments;
  v_hold RECORD;
BEGIN
  IF v_jwt_role <> 'service_role' AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Restricted to trusted server functions.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_pay FROM public.addon_payments WHERE gateway_order_id = p_gateway_order_id FOR UPDATE;
  IF NOT FOUND OR v_pay.payment_status = 'verified' THEN RETURN; END IF;

  FOR v_hold IN
    SELECT * FROM public.addon_stock_holds
    WHERE payment_id = v_pay.id AND hold_status = 'active'
    FOR UPDATE
  LOOP
    UPDATE public.addon_listings
    SET held_qty = GREATEST(0, held_qty - v_hold.quantity)
    WHERE id = v_hold.listing_id;

    UPDATE public.addon_stock_holds
    SET hold_status = 'released', released_at = now()
    WHERE id = v_hold.id;
  END LOOP;

  UPDATE public.addon_payments
  SET payment_status = 'failed',
      gateway_payload = gateway_payload || jsonb_build_object('failure_reason', p_reason)
  WHERE id = v_pay.id AND payment_status IN ('initiated', 'pending');

  UPDATE public.addon_reservations
  SET status = 'cancelled', admin_reason = p_reason
  WHERE payment_id = v_pay.id AND status = 'pending_payment';
END;
$$;

-- Admin Complimentary Booking (₹0, consumes stock, issues QR ticket & audit log immediately)
CREATE OR REPLACE FUNCTION public.addon_admin_create_complimentary_booking(
  p_recipient_reg_no TEXT,
  p_listing_id UUID,
  p_quantity INTEGER,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_recipient public.profiles;
  v_listing public.addon_listings;
  v_pay public.addon_payments;
  v_res public.addon_reservations;
  v_receipt public.addon_receipts;
  v_ticket public.addon_qr_tickets;
  v_receipt_no TEXT;
  v_seq BIGINT;
  v_tkt_seq BIGINT;
  v_items_json JSONB;
  v_clean_reason TEXT := trim(COALESCE(p_reason, ''));
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: admin access required.' USING ERRCODE = '42501';
  END IF;
  IF p_quantity <= 0 OR char_length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'Positive quantity and mandatory reason are required.' USING ERRCODE = '22023';
  END IF;

  PERFORM public.addon_release_expired_holds();

  SELECT * INTO v_recipient
  FROM public.profiles
  WHERE upper(COALESCE(student_roll_no, '')) = upper(trim(p_recipient_reg_no))
    AND role IN ('student', 'teacher')
    AND account_status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active registered student or teacher with ID % not found.', p_recipient_reg_no USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_listing FROM public.addon_listings WHERE id = p_listing_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Add-on listing not found.' USING ERRCODE = 'P0002';
  END IF;

  IF (v_listing.total_stock - v_listing.confirmed_qty - v_listing.held_qty) < p_quantity THEN
    RAISE EXCEPTION 'Insufficient stock (% remaining).', (v_listing.total_stock - v_listing.confirmed_qty - v_listing.held_qty)
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.addon_listings
  SET confirmed_qty = confirmed_qty + p_quantity
  WHERE id = v_listing.id;

  INSERT INTO public.addon_payments (
    user_id, amount_paise, currency, gateway_provider, gateway_payment_id,
    payment_status, is_complimentary, paid_at
  )
  VALUES (
    v_recipient.id, 0, 'INR', 'complimentary',
    'COMP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
    'verified', TRUE, now()
  )
  RETURNING * INTO v_pay;

  v_seq := nextval('public.addon_res_code_seq');
  INSERT INTO public.addon_reservations (
    reservation_code, user_id, payment_id, serving_date, collection_starts_at,
    collection_ends_at, total_amount_paise, status, booking_type, admin_reason, created_by_admin
  )
  VALUES (
    'ADD-RES-' || to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYYMMDD') || '-' || lpad(v_seq::text, 5, '0'),
    v_recipient.id, v_pay.id, v_listing.serving_date, v_listing.collection_starts_at,
    v_listing.collection_ends_at, 0, 'confirmed', 'complimentary', v_clean_reason, v_admin_id
  )
  RETURNING * INTO v_res;

  INSERT INTO public.addon_reservation_items (
    reservation_id, listing_id, dish_name, meal_category, portion_size,
    dietary_category, quantity, unit_price_paise, subtotal_paise
  )
  VALUES (
    v_res.id, v_listing.id, v_listing.dish_name, v_listing.meal_category,
    v_listing.portion_size, v_listing.dietary_category, p_quantity, 0, 0
  );

  v_items_json := jsonb_build_array(jsonb_build_object(
    'listing_id', v_listing.id,
    'dish_name', v_listing.dish_name,
    'meal_category', v_listing.meal_category,
    'portion_size', v_listing.portion_size,
    'quantity', p_quantity,
    'unit_price_paise', 0,
    'subtotal_paise', 0
  ));

  v_receipt_no := public._next_addon_receipt_number((now() AT TIME ZONE 'Asia/Kolkata')::date);
  INSERT INTO public.addon_receipts (
    receipt_number, committee_name, reservation_id, payment_id, user_id,
    holder_name, holder_roll_no, total_amount_paise, payment_reference,
    serving_date, collection_window, items_snapshot
  )
  VALUES (
    v_receipt_no, 'Student-Run Mess Committee, BASEU', v_res.id, v_pay.id, v_recipient.id,
    v_recipient.full_name, COALESCE(v_recipient.student_roll_no, 'MEMBER'), 0, 'COMPLIMENTARY',
    v_listing.serving_date,
    to_char(v_listing.collection_starts_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM')
      || ' – ' || to_char(v_listing.collection_ends_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM IST'),
    v_items_json
  )
  RETURNING * INTO v_receipt;

  v_tkt_seq := nextval('public.addon_tkt_code_seq');
  INSERT INTO public.addon_qr_tickets (
    ticket_code, reservation_id, original_reservation_id, owner_id,
    is_transferred_portion, items_summary, serving_date, collection_starts_at, collection_ends_at
  )
  VALUES (
    'TKT-' || to_char(v_listing.serving_date, 'YYYYMMDD') || '-' || lpad(v_tkt_seq::text, 5, '0'),
    v_res.id, v_res.id, v_recipient.id, FALSE, v_items_json,
    v_listing.serving_date, v_listing.collection_starts_at, v_listing.collection_ends_at
  )
  RETURNING * INTO v_ticket;

  INSERT INTO public.addon_audit_logs (
    actor_id, action, target_table, related_id, reason, new_value
  )
  VALUES (
    v_admin_id, 'complimentary_addon_booking', 'addon_reservations', v_res.id, v_clean_reason,
    jsonb_build_object('recipient_id', v_recipient.id, 'dish_name', v_listing.dish_name, 'quantity', p_quantity, 'receipt_number', v_receipt_no)
  );

  INSERT INTO public.student_notifications (student_id, notification_type, title, message)
  VALUES (
    v_recipient.id, 'addon_booking_confirmed',
    'Complimentary Add-on Issued (' || v_res.reservation_code || ')',
    p_quantity || 'x ' || v_listing.dish_name || ' for ' || to_char(v_listing.serving_date, 'DD Mon YYYY') || ' issued by Student-Run Mess Committee, BASEU.'
  );

  RETURN jsonb_build_object(
    'reservation', row_to_json(v_res),
    'receipt', row_to_json(v_receipt),
    'ticket', row_to_json(v_ticket)
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 14. Reservation Transfer System (Full/Partial, Single Transfer, Recipient Approval)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.addon_initiate_transfer(
  p_ticket_id UUID,
  p_recipient_reg_no TEXT,
  p_quantity INTEGER
)
RETURNS public.addon_transfers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_ticket public.addon_qr_tickets;
  v_recipient public.profiles;
  v_item JSONB;
  v_total_qty INTEGER;
  v_transfer public.addon_transfers;
BEGIN
  IF v_uid IS NULL OR NOT public.is_eligible_addon_booker() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_ticket FROM public.addon_qr_tickets WHERE id = p_ticket_id FOR UPDATE;
  IF NOT FOUND OR v_ticket.owner_id <> v_uid THEN
    RAISE EXCEPTION 'Ticket not found or not owned by you.' USING ERRCODE = 'P0002';
  END IF;
  IF v_ticket.status <> 'active' THEN
    RAISE EXCEPTION 'Only active uncollected tickets can be transferred.' USING ERRCODE = '22023';
  END IF;
  IF v_ticket.is_transferred_portion THEN
    RAISE EXCEPTION 'Transferred portions cannot be transferred again.' USING ERRCODE = '22023';
  END IF;
  IF now() >= v_ticket.collection_starts_at THEN
    RAISE EXCEPTION 'Transfer blocked: collection window has already started.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(v_ticket.items_summary) <> 1 THEN
    RAISE EXCEPTION 'Select a single-dish ticket item quantity to transfer.' USING ERRCODE = '22023';
  END IF;

  v_item := v_ticket.items_summary->0;
  v_total_qty := (v_item->>'quantity')::integer;
  IF p_quantity <= 0 OR p_quantity > v_total_qty THEN
    RAISE EXCEPTION 'Transfer quantity must be between 1 and %.', v_total_qty USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_recipient
  FROM public.profiles
  WHERE upper(COALESCE(student_roll_no, '')) = upper(trim(p_recipient_reg_no))
    AND role IN ('student', 'teacher')
    AND account_status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recipient (%) is not an active registered BASEU student or teacher.', p_recipient_reg_no
      USING ERRCODE = 'P0002';
  END IF;
  IF v_recipient.id = v_uid THEN
    RAISE EXCEPTION 'You cannot transfer a reservation to yourself.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.addon_transfers (
    original_reservation_id, source_ticket_id, sender_id, recipient_id,
    recipient_reg_no, quantity_transferred, sender_remaining_qty,
    listing_id, dish_name, status, expires_at
  )
  VALUES (
    v_ticket.original_reservation_id,
    v_ticket.id,
    v_uid,
    v_recipient.id,
    COALESCE(v_recipient.student_roll_no, p_recipient_reg_no),
    p_quantity,
    v_total_qty - p_quantity,
    (v_item->>'listing_id')::uuid,
    v_item->>'dish_name',
    'pending',
    v_ticket.collection_starts_at
  )
  RETURNING * INTO v_transfer;

  INSERT INTO public.student_notifications (student_id, notification_type, title, message)
  VALUES (
    v_recipient.id,
    'addon_transfer_requested',
    'Add-on Transfer Received (' || (v_item->>'dish_name') || ')',
    p_quantity || 'x ' || (v_item->>'dish_name') || ' offered for ' || to_char(v_ticket.serving_date, 'DD Mon YYYY') || '. Accept or reject before collection opens.'
  );

  RETURN v_transfer;
END;
$$;

CREATE OR REPLACE FUNCTION public.addon_respond_transfer(
  p_transfer_id UUID,
  p_action TEXT -- 'accept' | 'reject' | 'withdraw'
)
RETURNS public.addon_transfers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_tr public.addon_transfers;
  v_ticket public.addon_qr_tickets;
  v_item JSONB;
  v_rec_ticket public.addon_qr_tickets;
  v_sender_ticket public.addon_qr_tickets;
  v_tkt_seq BIGINT;
BEGIN
  IF v_uid IS NULL OR NOT public.is_eligible_addon_booker() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_tr FROM public.addon_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transfer request not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_tr.status <> 'pending' THEN
    RAISE EXCEPTION 'Transfer request is already %.', v_tr.status USING ERRCODE = '23505';
  END IF;

  IF now() >= v_tr.expires_at THEN
    UPDATE public.addon_transfers SET status = 'expired', responded_at = now() WHERE id = v_tr.id RETURNING * INTO v_tr;
    RETURN v_tr;
  END IF;

  IF p_action = 'withdraw' THEN
    IF v_tr.sender_id <> v_uid THEN RAISE EXCEPTION 'Only sender can withdraw.' USING ERRCODE = '42501'; END IF;
    UPDATE public.addon_transfers SET status = 'withdrawn', responded_at = now() WHERE id = v_tr.id RETURNING * INTO v_tr;
    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (v_tr.recipient_id, 'addon_transfer_withdrawn', 'Add-on Transfer Withdrawn', 'Sender withdrew the transfer of ' || v_tr.quantity_transferred || 'x ' || v_tr.dish_name || '.');
    RETURN v_tr;
  END IF;

  IF v_tr.recipient_id <> v_uid THEN
    RAISE EXCEPTION 'Only recipient can accept or reject this transfer.' USING ERRCODE = '42501';
  END IF;

  IF p_action = 'reject' THEN
    UPDATE public.addon_transfers SET status = 'rejected', responded_at = now() WHERE id = v_tr.id RETURNING * INTO v_tr;
    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (v_tr.sender_id, 'addon_transfer_rejected', 'Transfer Declined', 'Recipient declined your transfer of ' || v_tr.quantity_transferred || 'x ' || v_tr.dish_name || '. Your QR remains active.');
    RETURN v_tr;
  END IF;

  IF p_action <> 'accept' THEN
    RAISE EXCEPTION 'Invalid action %.', p_action USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_ticket FROM public.addon_qr_tickets WHERE id = v_tr.source_ticket_id FOR UPDATE;
  IF v_ticket.status <> 'active' THEN
    RAISE EXCEPTION 'Source ticket is no longer active.' USING ERRCODE = '22023';
  END IF;
  v_item := v_ticket.items_summary->0;

  -- Invalidate sender's original QR ticket immediately
  UPDATE public.addon_qr_tickets SET status = 'invalidated' WHERE id = v_ticket.id;

  -- Mint new recipient ticket (marked is_transferred_portion = TRUE so it cannot be re-transferred)
  v_tkt_seq := nextval('public.addon_tkt_code_seq');
  INSERT INTO public.addon_qr_tickets (
    ticket_code, reservation_id, original_reservation_id, owner_id,
    is_transferred_portion, items_summary, serving_date, collection_starts_at, collection_ends_at
  )
  VALUES (
    'TKT-' || to_char(v_ticket.serving_date, 'YYYYMMDD') || '-' || lpad(v_tkt_seq::text, 5, '0'),
    v_ticket.reservation_id,
    v_ticket.original_reservation_id,
    v_tr.recipient_id,
    TRUE,
    jsonb_build_array(v_item || jsonb_build_object('quantity', v_tr.quantity_transferred)),
    v_ticket.serving_date,
    v_ticket.collection_starts_at,
    v_ticket.collection_ends_at
  )
  RETURNING * INTO v_rec_ticket;

  -- Partial transfer: mint remainder ticket for sender
  IF v_tr.sender_remaining_qty > 0 THEN
    v_tkt_seq := nextval('public.addon_tkt_code_seq');
    INSERT INTO public.addon_qr_tickets (
      ticket_code, reservation_id, original_reservation_id, owner_id,
      is_transferred_portion, items_summary, serving_date, collection_starts_at, collection_ends_at
    )
    VALUES (
      'TKT-' || to_char(v_ticket.serving_date, 'YYYYMMDD') || '-' || lpad(v_tkt_seq::text, 5, '0'),
      v_ticket.reservation_id,
      v_ticket.original_reservation_id,
      v_tr.sender_id,
      TRUE, -- Remainder also tied to completed single transfer
      jsonb_build_array(v_item || jsonb_build_object('quantity', v_tr.sender_remaining_qty)),
      v_ticket.serving_date,
      v_ticket.collection_starts_at,
      v_ticket.collection_ends_at
    )
    RETURNING * INTO v_sender_ticket;
  END IF;

  UPDATE public.addon_transfers
  SET status = 'accepted',
      responded_at = now(),
      new_recipient_ticket_id = v_rec_ticket.id,
      new_sender_ticket_id = v_sender_ticket.id
  WHERE id = v_tr.id
  RETURNING * INTO v_tr;

  INSERT INTO public.student_notifications (student_id, notification_type, title, message)
  VALUES
    (v_tr.sender_id, 'addon_transfer_accepted', 'Transfer Accepted',
     v_tr.quantity_transferred || 'x ' || v_tr.dish_name || ' accepted by ' || v_tr.recipient_reg_no || '. Old QR invalidated.'),
    (v_tr.recipient_id, 'addon_transfer_accepted', 'New Add-on QR Ticket Ready',
     'You received ' || v_tr.quantity_transferred || 'x ' || v_tr.dish_name || ' for ' || to_char(v_ticket.serving_date, 'DD Mon YYYY') || '.');

  RETURN v_tr;
END;
$$;

-- ----------------------------------------------------------------------------
-- 15. Serving Date Change Proposals & Student Responses
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.addon_admin_propose_date_change(
  p_listing_id UUID,
  p_new_serving_date DATE,
  p_reason TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_listing public.addon_listings;
  v_res RECORD;
  v_count INTEGER := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_listing FROM public.addon_listings WHERE id = p_listing_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Listing not found.' USING ERRCODE = 'P0002';
  END IF;

  FOR v_res IN
    SELECT DISTINCT r.*
    FROM public.addon_reservations r
    JOIN public.addon_reservation_items ri ON ri.reservation_id = r.id
    WHERE ri.listing_id = p_listing_id AND r.status = 'confirmed'
  LOOP
    UPDATE public.addon_reservations
    SET proposed_serving_date = p_new_serving_date,
        date_change_status = 'proposed',
        date_change_reason = trim(COALESCE(p_reason, 'Committee schedule adjustment'))
    WHERE id = v_res.id;

    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_res.user_id,
      'addon_date_change_proposed',
      'Serving Date Change Proposed (' || v_res.reservation_code || ')',
      v_listing.dish_name || ' is proposed to move from ' || to_char(v_res.serving_date, 'DD Mon')
        || ' to ' || to_char(p_new_serving_date, 'DD Mon YYYY') || '. Please accept or reject in your Add-on Reservations.'
    );
    v_count := v_count + 1;
  END LOOP;

  INSERT INTO public.addon_audit_logs (
    actor_id, action, target_table, related_id, reason, previous_value, new_value
  )
  VALUES (
    v_admin_id, 'propose_serving_date_change', 'addon_listings', p_listing_id, p_reason,
    jsonb_build_object('serving_date', v_listing.serving_date),
    jsonb_build_object('proposed_serving_date', p_new_serving_date, 'affected_reservations', v_count)
  );

  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.addon_student_respond_date_change(
  p_reservation_id UUID,
  p_accept BOOLEAN
)
RETURNS public.addon_reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_res public.addon_reservations;
  v_diff INTERVAL;
BEGIN
  IF v_uid IS NULL OR NOT public.is_eligible_addon_booker() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_res FROM public.addon_reservations WHERE id = p_reservation_id AND user_id = v_uid FOR UPDATE;
  IF NOT FOUND OR v_res.date_change_status <> 'proposed' OR v_res.proposed_serving_date IS NULL THEN
    RAISE EXCEPTION 'No pending serving date change found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_accept THEN
    v_diff := (v_res.proposed_serving_date - v_res.serving_date) * INTERVAL '1 day';
    UPDATE public.addon_reservations
    SET serving_date = v_res.proposed_serving_date,
        collection_starts_at = collection_starts_at + v_diff,
        collection_ends_at = collection_ends_at + v_diff,
        date_change_status = 'accepted'
    WHERE id = v_res.id
    RETURNING * INTO v_res;

    UPDATE public.addon_qr_tickets
    SET serving_date = v_res.serving_date,
        collection_starts_at = v_res.collection_starts_at,
        collection_ends_at = v_res.collection_ends_at
    WHERE reservation_id = v_res.id AND status = 'active';
  ELSE
    UPDATE public.addon_reservations
    SET date_change_status = 'rejected'
    WHERE id = v_res.id
    RETURNING * INTO v_res;
  END IF;

  RETURN v_res;
END;
$$;

-- ----------------------------------------------------------------------------
-- 16. Staff & Admin Collection, Offline Sync Conflict Guard & Admin Reversal
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.addon_collect_ticket(
  p_ticket_lookup TEXT, -- matches ticket_code OR qr_token OR reservation_code
  p_mode TEXT DEFAULT 'qr_scan',
  p_device_id TEXT DEFAULT NULL,
  p_client_recorded_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_tkt public.addon_qr_tickets;
  v_res public.addon_reservations;
  v_holder public.profiles;
  v_clean TEXT := trim(COALESCE(p_ticket_lookup, ''));
  v_check_time TIMESTAMPTZ := COALESCE(p_client_recorded_at, now());
BEGIN
  IF v_actor IS NULL OR NOT public.is_addon_collection_operator() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required.' USING ERRCODE = '42501';
  END IF;

  SELECT t.* INTO v_tkt
  FROM public.addon_qr_tickets t
  JOIN public.addon_reservations r ON r.id = t.reservation_id
  WHERE t.qr_token = v_clean
     OR upper(t.ticket_code) = upper(v_clean)
     OR upper(r.reservation_code) = upper(v_clean)
  ORDER BY (t.status = 'active') DESC, t.created_at DESC
  LIMIT 1
  FOR UPDATE OF t;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ticket / reservation % not found.', v_clean USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_res FROM public.addon_reservations WHERE id = v_tkt.reservation_id FOR UPDATE;
  SELECT * INTO v_holder FROM public.profiles WHERE id = v_tkt.owner_id;

  IF v_tkt.status = 'collected' THEN
    INSERT INTO public.addon_collection_logs (
      ticket_id, reservation_id, action_type, mode, actor_id, device_id, client_recorded_at, reason
    )
    VALUES (
      v_tkt.id, v_res.id,
      CASE WHEN p_mode = 'offline_sync' THEN 'offline_conflict' ELSE 'duplicate_scan_blocked' END,
      p_mode, v_actor, p_device_id, p_client_recorded_at,
      'Ticket already collected at ' || COALESCE(to_char(v_tkt.collected_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH12:MI AM'), 'earlier')
    );

    RAISE EXCEPTION 'ALREADY COLLECTED at %. Repeated scan rejected.',
      COALESCE(to_char(v_tkt.collected_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY HH12:MI AM'), 'previous time')
      USING ERRCODE = '23505';
  END IF;

  IF v_tkt.status IN ('invalidated', 'cancelled', 'expired') THEN
    RAISE EXCEPTION 'Ticket cannot be collected (status: %).', v_tkt.status USING ERRCODE = '22023';
  END IF;

  IF v_check_time < v_tkt.collection_starts_at OR v_check_time > v_tkt.collection_ends_at THEN
    RAISE EXCEPTION 'Outside configured collection window (% – %).',
      to_char(v_tkt.collection_starts_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH12:MI AM'),
      to_char(v_tkt.collection_ends_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH12:MI AM IST')
      USING ERRCODE = '22023';
  END IF;

  -- Full-order collection atomically updates ticket, reservation, log, and sends in-portal notification (no email required)
  UPDATE public.addon_qr_tickets
  SET status = 'collected',
      collected_at = v_check_time,
      collected_by = v_actor,
      collection_mode = p_mode,
      collection_device_id = p_device_id
  WHERE id = v_tkt.id
  RETURNING * INTO v_tkt;

  -- Mark reservation collected if no remaining active tickets
  IF NOT EXISTS (
    SELECT 1 FROM public.addon_qr_tickets WHERE reservation_id = v_res.id AND status = 'active'
  ) THEN
    UPDATE public.addon_reservations SET status = 'collected' WHERE id = v_res.id;
  END IF;

  INSERT INTO public.addon_collection_logs (
    ticket_id, reservation_id, action_type, mode, actor_id, device_id, client_recorded_at, metadata
  )
  VALUES (
    v_tkt.id, v_res.id, 'collected', p_mode, v_actor, p_device_id, p_client_recorded_at,
    jsonb_build_object('ticket_code', v_tkt.ticket_code, 'items', v_tkt.items_summary)
  );

  INSERT INTO public.student_notifications (student_id, notification_type, title, message)
  VALUES (
    v_tkt.owner_id,
    'addon_collected',
    'Add-on Order Collected (' || v_tkt.ticket_code || ')',
    'Your add-on order ' || v_tkt.ticket_code || ' was marked collected at the mess counter.'
  );

  RETURN jsonb_build_object(
    'ticket', row_to_json(v_tkt),
    'holder', jsonb_build_object(
      'full_name', v_holder.full_name,
      'student_roll_no', v_holder.student_roll_no,
      'role', v_holder.role
    )
  );
END;
$$;

-- Admin-only Collection Reversal (Staff rejected strictly)
CREATE OR REPLACE FUNCTION public.addon_admin_reverse_collection(
  p_ticket_id UUID,
  p_reason TEXT
)
RETURNS public.addon_qr_tickets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_tkt public.addon_qr_tickets;
  v_clean_reason TEXT := trim(COALESCE(p_reason, ''));
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only administrators can reverse a collection record.' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_clean_reason) < 5 THEN
    RAISE EXCEPTION 'A detailed reason (min 5 characters) is required to reverse a collection.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_tkt FROM public.addon_qr_tickets WHERE id = p_ticket_id FOR UPDATE;
  IF NOT FOUND OR v_tkt.status <> 'collected' THEN
    RAISE EXCEPTION 'Only collected tickets can be reversed.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.addon_collection_logs (
    ticket_id, reservation_id, action_type, mode, actor_id, reason, metadata
  )
  VALUES (
    v_tkt.id, v_tkt.reservation_id, 'admin_reversed', 'admin_reversal', v_admin_id, v_clean_reason,
    jsonb_build_object('previous_collected_at', v_tkt.collected_at, 'previous_collected_by', v_tkt.collected_by)
  );

  UPDATE public.addon_qr_tickets
  SET status = 'active',
      reversed_at = now(),
      reversed_by = v_admin_id,
      reversal_reason = v_clean_reason
  WHERE id = v_tkt.id
  RETURNING * INTO v_tkt;

  UPDATE public.addon_reservations
  SET status = 'confirmed'
  WHERE id = v_tkt.reservation_id AND status = 'collected';

  INSERT INTO public.addon_audit_logs (
    actor_id, action, target_table, related_id, reason, previous_value, new_value
  )
  VALUES (
    v_admin_id, 'reverse_collection', 'addon_qr_tickets', v_tkt.id, v_clean_reason,
    jsonb_build_object('status', 'collected'), jsonb_build_object('status', 'active')
  );

  RETURN v_tkt;
END;
$$;

-- Expire uncollected reservations once collection deadline passes (no stock restore / no auto-refund)
CREATE OR REPLACE FUNCTION public.addon_expire_uncollected_tickets()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER := 0;
BEGIN
  IF NOT public.is_addon_collection_operator() AND COALESCE(current_setting('request.jwt.claim.role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.addon_qr_tickets
  SET status = 'expired'
  WHERE status = 'active'
    AND collection_ends_at < now();

  UPDATE public.addon_reservations
  SET status = 'expired'
  WHERE status = 'confirmed'
    AND collection_ends_at < now();

  GET DIAGNOSTICS v_count = ROW_COUNT;

  UPDATE public.addon_transfers
  SET status = 'expired', responded_at = now()
  WHERE status = 'pending'
    AND expires_at <= now();

  RETURN v_count;
END;
$$;

-- Grant Execute to Authenticated (internal RPCs enforce role checks strictly; service_role handles hold/confirm)
GRANT EXECUTE ON FUNCTION public.is_eligible_addon_booker() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_addon_collection_operator() TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_release_expired_holds() TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_admin_update_settings(INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, BOOLEAN, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_admin_upsert_listings_bulk(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_admin_adjust_stock(UUID, INTEGER, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_admin_cancel_listing(UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_upsert_cart_item(UUID, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_accept_cart_changes() TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_admin_create_complimentary_booking(TEXT, UUID, INTEGER, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_initiate_transfer(UUID, TEXT, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_respond_transfer(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_admin_propose_date_change(UUID, DATE, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_student_respond_date_change(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_collect_ticket(TEXT, TEXT, TEXT, TIMESTAMPTZ) TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_admin_reverse_collection(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_expire_uncollected_tickets() TO authenticated;

REVOKE ALL ON FUNCTION public.addon_create_checkout_hold(UUID, TEXT, TEXT, TEXT, UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.addon_create_checkout_hold(UUID, TEXT, TEXT, TEXT, UUID, TEXT, JSONB) TO service_role;
REVOKE ALL ON FUNCTION public.addon_confirm_paid_reservation(TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.addon_confirm_paid_reservation(TEXT, TEXT, TEXT, JSONB) TO service_role;
REVOKE ALL ON FUNCTION public.addon_release_hold_for_payment(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.addon_release_hold_for_payment(TEXT, TEXT) TO service_role;

-- Admin payment override / resolution for flagged conflicts or pending verifications
CREATE OR REPLACE FUNCTION public.addon_admin_resolve_payment_override(
  p_payment_id UUID,
  p_action TEXT, -- 'confirm_override' | 'issue_refund'
  p_reason TEXT,
  p_reference TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_pay public.addon_payments;
  v_res public.addon_reservations;
  v_clean_reason TEXT := trim(COALESCE(p_reason, ''));
  v_res_json JSONB;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized: admin access required.' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_clean_reason) < 5 THEN
    RAISE EXCEPTION 'Mandatory reason (min 5 characters) required for payment override.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_pay FROM public.addon_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Add-on payment % not found.', p_payment_id USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_res FROM public.addon_reservations WHERE payment_id = v_pay.id FOR UPDATE;

  IF p_action = 'confirm_override' THEN
    IF v_pay.gateway_order_id IS NULL THEN
      UPDATE public.addon_payments
      SET gateway_order_id = 'OVR-' || v_pay.id::text
      WHERE id = v_pay.id
      RETURNING * INTO v_pay;
    END IF;

    v_res_json := public.addon_confirm_paid_reservation(
      v_pay.gateway_order_id,
      COALESCE(NULLIF(trim(COALESCE(p_reference, '')), ''), v_pay.gateway_payment_id, 'ADMIN-OVR-' || to_char(now(), 'YYYYMMDDHH24MISS')),
      NULL,
      jsonb_build_object('admin_override', TRUE, 'reason', v_clean_reason)
    );

    UPDATE public.addon_payments
    SET override_reason = v_clean_reason,
        override_by = v_admin_id
    WHERE id = v_pay.id;

    INSERT INTO public.addon_payment_reconciliation_logs (
      addon_payment_id, checked_by, source, gateway_status, amount_matched, outcome, note
    )
    VALUES (
      v_pay.id, v_admin_id, 'admin_override', v_res_json->>'status', TRUE, 'override_applied', v_clean_reason
    );

    INSERT INTO public.addon_audit_logs (
      actor_id, action, target_table, related_id, reason, previous_value, new_value
    )
    VALUES (
      v_admin_id, 'addon_payment_override', 'addon_payments', v_pay.id, v_clean_reason,
      jsonb_build_object('payment_status', v_pay.payment_status),
      jsonb_build_object('outcome', v_res_json->>'status')
    );

    RETURN v_res_json;
  ELSIF p_action = 'issue_refund' THEN
    INSERT INTO public.addon_refunds (
      payment_id, reservation_id, user_id, resolution_type, refund_amount_paise,
      reason, status, reference_no, created_by
    )
    VALUES (
      v_pay.id, v_res.id, v_pay.user_id, 'manual_refund', v_pay.amount_paise,
      v_clean_reason, 'completed', p_reference, v_admin_id
    );

    UPDATE public.addon_payments
    SET payment_status = 'refunded', override_reason = v_clean_reason, override_by = v_admin_id
    WHERE id = v_pay.id;

    UPDATE public.addon_reservations
    SET status = 'cancelled', admin_reason = v_clean_reason
    WHERE id = v_res.id;

    UPDATE public.addon_qr_tickets
    SET status = 'cancelled'
    WHERE reservation_id = v_res.id AND status = 'active';

    INSERT INTO public.addon_audit_logs (
      actor_id, action, target_table, related_id, reason, previous_value, new_value
    )
    VALUES (
      v_admin_id, 'addon_conflict_refund', 'addon_payments', v_pay.id, v_clean_reason,
      jsonb_build_object('payment_status', v_pay.payment_status),
      jsonb_build_object('payment_status', 'refunded', 'reference_no', p_reference)
    );

    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_pay.user_id, 'addon_refund_updated',
      'Refund Processed (' || v_res.reservation_code || ')',
      'Your payment of ₹' || (v_pay.amount_paise / 100) || ' for ' || v_res.reservation_code || ' has been refunded (' || v_clean_reason || ').'
    );

    RETURN jsonb_build_object('status', 'refunded', 'payment_id', v_pay.id);
  ELSE
    RAISE EXCEPTION 'Invalid override action %.', p_action USING ERRCODE = '22023';
  END IF;
END;
$$;

-- Trigger due booking-deadline & collection-window notifications without duplicates
CREATE OR REPLACE FUNCTION public.addon_dispatch_due_reminders()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.portal_settings;
  v_item RECORD;
  v_res RECORD;
  v_sent INTEGER := 0;
BEGIN
  IF NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_settings FROM public.portal_settings WHERE id = 1;
  IF NOT COALESCE(v_settings.addon_notifications_in_app, TRUE) THEN
    RETURN 0;
  END IF;

  -- Booking deadline approaching reminders (to active cart holders)
  FOR v_item IN
    SELECT DISTINCT ci.user_id, l.id AS listing_id, l.dish_name, l.serving_date, l.booking_closes_at
    FROM public.addon_cart_items ci
    JOIN public.addon_listings l ON l.id = ci.listing_id
    WHERE l.status = 'published'
      AND l.booking_closes_at > now()
      AND l.booking_closes_at <= now() + make_interval(mins => COALESCE(v_settings.addon_booking_reminder_minutes, 120))
      AND NOT EXISTS (
        SELECT 1 FROM public.student_notifications sn
        WHERE sn.student_id = ci.user_id
          AND sn.notification_type = 'addon_booking_deadline'
          AND sn.message LIKE '%' || l.dish_name || '%' || to_char(l.serving_date, 'DD Mon') || '%'
      )
  LOOP
    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_item.user_id,
      'addon_booking_deadline',
      'Booking Closing Soon: ' || v_item.dish_name,
      v_item.dish_name || ' (' || to_char(v_item.serving_date, 'DD Mon YYYY') || ') closes at '
        || to_char(v_item.booking_closes_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM IST') || '.'
    );
    v_sent := v_sent + 1;
  END LOOP;

  -- Collection approaching reminders (to active ticket holders)
  FOR v_res IN
    SELECT t.owner_id, t.ticket_code, t.serving_date, t.collection_starts_at
    FROM public.addon_qr_tickets t
    WHERE t.status = 'active'
      AND t.collection_starts_at > now()
      AND t.collection_starts_at <= now() + make_interval(mins => COALESCE(v_settings.addon_collection_reminder_minutes, 30))
      AND NOT EXISTS (
        SELECT 1 FROM public.student_notifications sn
        WHERE sn.student_id = t.owner_id
          AND sn.notification_type = 'addon_collection_approaching'
          AND sn.message LIKE '%' || t.ticket_code || '%'
      )
  LOOP
    INSERT INTO public.student_notifications (student_id, notification_type, title, message)
    VALUES (
      v_res.owner_id,
      'addon_collection_approaching',
      'Collection Starting Soon (' || v_res.ticket_code || ')',
      'Your add-on collection for ticket ' || v_res.ticket_code || ' opens at '
        || to_char(v_res.collection_starts_at AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM IST') || '.'
    );
    v_sent := v_sent + 1;
  END LOOP;

  RETURN v_sent;
END;
$$;

GRANT EXECUTE ON FUNCTION public.addon_admin_resolve_payment_override(UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.addon_dispatch_due_reminders() TO authenticated;
