-- ============================================================================
-- BASE University Student Mess Portal — Phase 2 Database Schema
-- Dr. B. R. Ambedkar School of Economics University, Bengaluru
-- ============================================================================
-- Design notes:
--   1. All monetary amounts are stored as integer paise (1 INR = 100 paise).
--   2. Foreign keys reference profiles(id) (UUID matching auth.users.id), while
--      the university roll number lives in profiles.student_roll_no (UNIQUE).
--   3. wallet_transactions and admin_audit_logs are append-only ledgers.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Centralized Portal Settings (Email Domain & Credit Allocation Config)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.portal_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  approved_email_domains TEXT[] NOT NULL DEFAULT ARRAY['base.ac.in']::TEXT[],
  credit_destination_mode TEXT NOT NULL DEFAULT 'next_month_from_requested_date'
    CHECK (credit_destination_mode IN ('next_month_from_requested_date')),
  active_rules_version TEXT NOT NULL DEFAULT '2026.1',
  rules_summary TEXT NOT NULL DEFAULT
    'Requests must be submitted before 11:59 PM IST on the day preceding the requested absence. Each approved one-day reduction credits ₹100 to the following month''s food wallet. Compulsory ₹1,700 fixed charges are never reduced.',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.portal_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 2. Profiles (Linked 1:1 with auth.users)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  student_roll_no TEXT UNIQUE,
  university_email TEXT NOT NULL UNIQUE,
  hostel_block TEXT,
  program TEXT,
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'admin')),
  account_status TEXT NOT NULL DEFAULT 'active'
    CHECK (account_status IN ('active', 'suspended', 'invited')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_student_requires_roll_no CHECK (
    role <> 'student' OR (student_roll_no IS NOT NULL AND char_length(trim(student_roll_no)) >= 3)
  ),
  CONSTRAINT chk_email_lowercase CHECK (university_email = lower(university_email))
);

CREATE INDEX IF NOT EXISTS idx_profiles_role_status
  ON public.profiles (role, account_status);

-- ----------------------------------------------------------------------------
-- 3. Monthly Accounts (Integer Paise Ledger per Student per Billing Month)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.monthly_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  billing_month DATE NOT NULL CHECK (billing_month = date_trunc('month', billing_month)::date),
  fixed_charge_paise INTEGER NOT NULL DEFAULT 170000 CHECK (fixed_charge_paise = 170000),
  base_food_wallet_paise INTEGER NOT NULL DEFAULT 300000 CHECK (base_food_wallet_paise = 300000),
  reduction_credit_paise INTEGER NOT NULL DEFAULT 0
    CHECK (reduction_credit_paise >= 0 AND reduction_credit_paise % 10000 = 0),
  total_food_wallet_paise INTEGER GENERATED ALWAYS AS (base_food_wallet_paise + reduction_credit_paise) STORED,
  total_monthly_fee_paise INTEGER GENERATED ALWAYS AS (fixed_charge_paise + base_food_wallet_paise) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_monthly_accounts_student_month UNIQUE (student_id, billing_month)
);

CREATE INDEX IF NOT EXISTS idx_monthly_accounts_month
  ON public.monthly_accounts (billing_month DESC);

-- ----------------------------------------------------------------------------
-- 4. Reduction Requests (One-day Mess Reduction Applications)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.reduction_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  requested_date DATE NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) >= 3 AND char_length(reason) <= 400),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT,
  rules_version TEXT NOT NULL,
  rules_accepted_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_reduction_requests_student_date UNIQUE (student_id, requested_date),
  CONSTRAINT chk_rejection_requires_reason CHECK (
    status <> 'rejected' OR (rejection_reason IS NOT NULL AND char_length(trim(rejection_reason)) >= 3)
  ),
  CONSTRAINT chk_reviewed_fields_consistency CHECK (
    (status = 'pending' AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR (status IN ('approved', 'rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_reduction_requests_status_submitted
  ON public.reduction_requests (status, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_reduction_requests_student_date
  ON public.reduction_requests (student_id, requested_date DESC);

-- ----------------------------------------------------------------------------
-- 5. Wallet Transactions (Append-Only Traceable Financial Ledger)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.wallet_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  monthly_account_id UUID NOT NULL REFERENCES public.monthly_accounts(id) ON DELETE RESTRICT,
  transaction_type TEXT NOT NULL
    CHECK (transaction_type IN ('fixed_charge', 'base_wallet', 'reduction_credit', 'adjustment')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise <> 0),
  description TEXT NOT NULL,
  reference_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wallet_transactions_student_created
  ON public.wallet_transactions (student_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_wallet_transactions_account
  ON public.wallet_transactions (monthly_account_id);

-- Critical idempotency guard: each approved reduction_request can generate at most ONE ₹100 credit.
CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_tx_reduction_credit
  ON public.wallet_transactions (reference_id)
  WHERE transaction_type = 'reduction_credit' AND reference_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 6. Payments (Prepared for Future Phase Payment Verification Integration)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  monthly_account_id UUID NOT NULL REFERENCES public.monthly_accounts(id) ON DELETE RESTRICT,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('upi', 'bank_transfer', 'campus_desk', 'pending_setup')),
  payment_reference TEXT UNIQUE,
  payment_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (payment_status IN ('pending', 'verified', 'failed', 'refunded')),
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payments_student_created
  ON public.payments (student_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 7. Admin Audit Logs (Append-Only Accountability Trail)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  acting_admin_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  target_table TEXT NOT NULL,
  target_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created
  ON public.admin_audit_logs (created_at DESC);
