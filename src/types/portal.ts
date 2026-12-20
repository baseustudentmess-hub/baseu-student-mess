export * from './addon';

export type UserRole = 'student' | 'teacher' | 'staff' | 'admin';

export type AccountStatus =
  | 'pending'
  | 'active'
  | 'suspended'
  | 'deactivated'
  | 'invited';

export type StudentNavTab =
  | 'overview'
  | 'menu'
  | 'addons'
  | 'reduction'
  | 'applications'
  | 'payments'
  | 'history';

export type AdminNavTab =
  | 'operations'
  | 'addons'
  | 'registrations'
  | 'menus'
  | 'finance'
  | 'queue'
  | 'attendance'
  | 'residents'
  | 'cycles'
  | 'settings';

export type ReductionStatus = 'approved' | 'pending' | 'rejected' | 'cancelled';

export type ReductionSettlementStatus =
  | 'pending_approval'
  | 'provisional'
  | 'under_attendance_review'
  | 'held_conflict'
  | 'applied'
  | 'disqualified'
  | 'cancelled'
  | 'rejected';

export type ReductionBatchStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'cancellation_requested'
  | 'cancelled'
  | 'partially_cancelled';

export type TransactionType =
  | 'fixed_charge'
  | 'base_wallet'
  | 'reduction_credit'
  | 'representative_benefit'
  | 'benefit_cap_forfeiture'
  | 'opt_out_wallet_reversal'
  | 'fixed_charge_credit_adjustment'
  | 'excess_credit_carry_forward'
  | 'attendance_reversal'
  | 'account_adjustment_fixed'
  | 'account_adjustment_wallet'
  | 'account_reversal'
  | 'fee_revision_fixed'
  | 'fee_revision_wallet'
  | 'fee_payment_fixed'
  | 'fee_payment_wallet'
  | 'payment_refund'
  | 'adjustment';

export type PaymentComponent = 'fixed_only' | 'wallet_only' | 'both';

export type PaymentChannelMethod =
  | 'gateway'
  | 'bank_qr'
  | 'rep_qr'
  | 'cc_qr'
  | 'manual';

export interface ComponentMethodAvailability {
  gateway: boolean;
  bank_qr: boolean;
  rep_qr: boolean;
}

export type ComponentMethodRules = Record<PaymentComponent, ComponentMethodAvailability>;

export interface BatchRecord {
  id: string;
  code: string;
  name: string;
  roll_prefix: string | null;
  academic_year: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PaymentRepresentativeRecord {
  id: string;
  batch_id: string;
  slot_number: 1 | 2;
  student_profile_id?: string | null;
  full_name: string;
  reg_no: string;
  upi_id: string;
  qr_storage_path: string | null;
  effective_from?: string | null;
  effective_to?: string | null;
  destination_verified_by_admin?: boolean;
  destination_verified_at?: string | null;
  destination_verified_by?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PaymentRepresentativeHistoryRecord {
  id: string;
  representative_id: string | null;
  batch_id: string;
  slot_number: 1 | 2;
  student_profile_id: string | null;
  full_name: string;
  reg_no: string;
  upi_id: string;
  qr_storage_path: string | null;
  qr_decoded_upi: string | null;
  change_action: 'assigned' | 'updated' | 'deactivated' | 'replaced';
  effective_from: string | null;
  effective_to: string | null;
  destination_verified_by_admin: boolean;
  is_active: boolean;
  changed_by: string | null;
  change_reason: string | null;
  changed_at: string;
}

export type RepresentativeSettlementStatus =
  | 'recorded'
  | 'verified'
  | 'disputed';

export interface RepresentativeSettlementRecord {
  id: string;
  representative_id: string;
  batch_id: string | null;
  rep_name_snapshot?: string;
  rep_reg_no_snapshot?: string;
  rep_upi_snapshot?: string;
  collection_period_start: string;
  collection_period_end: string;
  amount_paise: number;
  transfer_method: 'upi_transfer' | 'bank_transfer' | 'cash' | 'other';
  transfer_reference: string;
  destination_account: string;
  transfer_date: string;
  proof_storage_path: string | null;
  remarks: string | null;
  reconciliation_status: RepresentativeSettlementStatus;
  recorded_by: string;
  verified_by: string | null;
  verified_at: string | null;
  verification_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublicReceiptVerificationResult {
  found: boolean;
  message?: string;
  receipt_number?: string;
  committee_name?: string;
  masked_student_name?: string;
  masked_reg_no?: string;
  batch_name?: string | null;
  billing_month?: string;
  amount_paise?: number;
  payment_component?: PaymentComponent | string;
  fixed_component_paise?: number;
  wallet_component_paise?: number;
  payment_method?: string;
  recipient_label?: string | null;
  masked_reference?: string | null;
  paid_at?: string | null;
  verified_at?: string | null;
  issued_at?: string;
  verification_status?: string;
  is_corrected?: boolean;
}

export interface MyRepresentativeCollectionsPayload {
  is_representative: boolean;
  representatives: Array<{
    id: string;
    batch_id: string;
    batch_name: string | null;
    slot_number: 1 | 2;
    full_name: string;
    reg_no: string;
    upi_id: string;
    effective_from: string | null;
    effective_to: string | null;
    verified_collected_paise: number;
    pending_paise: number;
    settled_paise: number;
    remaining_paise: number;
  }>;
  payments: Array<{
    id: string;
    payment_reference: string | null;
    representative_id: string;
    amount_paise: number;
    payment_component: PaymentComponent;
    payment_status: PaymentStatus;
    masked_student_name: string;
    masked_reg_no: string;
    batch_name: string | null;
    masked_utr: string | null;
    paid_at: string | null;
    created_at: string;
  }>;
  settlements: Array<{
    id: string;
    representative_id: string;
    collection_period_start: string;
    collection_period_end: string;
    amount_paise: number;
    transfer_method: string;
    transfer_reference: string;
    transfer_date: string;
    reconciliation_status: RepresentativeSettlementStatus;
    created_at: string;
  }>;
}

export interface CentralCollectionAccountRecord {
  id: string;
  slot_number: 1 | 2;
  display_name: string;
  upi_id: string | null;
  qr_storage_path: string | null;
  description: string;
  is_active: boolean;
  display_order: number;
  created_at: string;
  updated_at: string;
}

export interface PaymentStorageUsageSummary {
  proof_bytes: number;
  proof_count: number;
  qr_bytes: number;
  qr_count: number;
  total_bytes: number;
  soft_limit_bytes: number;
  usage_pct: number;
  approaching_limit: boolean;
}

export type ComponentPaymentStatus =
  | 'unpaid'
  | 'pending_verification'
  | 'paid'
  | 'failed';

export type PaymentGatewayMode = 'unconfigured' | 'sandbox' | 'live';

export type PaymentMethod =
  | 'razorpay_online'
  | 'cashfree_online'
  | 'payu_online'
  | 'dynamic_upi_qr'
  | 'upi_qr'
  | 'bank_qr'
  | 'rep_qr'
  | 'cc_qr'
  | 'upi'
  | 'bank_transfer'
  | 'cash'
  | 'campus_desk'
  | 'other'
  | 'pending_setup';

export type PaymentStatus =
  | 'initiated'
  | 'pending'
  | 'pending_verification'
  | 'correction_required'
  | 'verified'
  | 'failed'
  | 'cancelled'
  | 'rejected'
  | 'refunded'
  | 'partially_refunded';

export type MonthlyAccountPaymentStatus =
  | 'pending'
  | 'partially_paid'
  | 'pending_verification'
  | 'paid'
  | 'failed';

export interface PortalSettingsRecord {
  id: number;
  approved_email_domains: string[];
  credit_destination_mode: 'next_month_from_requested_date';
  active_rules_version: string;
  rules_summary: string;
  payment_gateway_mode: PaymentGatewayMode;
  payment_gateway_provider: string;
  official_upi_id: string | null;
  official_upi_payee_name: string;
  official_upi_qr_url: string | null;
  payment_instructions: string;
  default_due_day_of_month: number | null;
  activation_expiry_hours?: number;
  invitation_expiry_days?: number;
  monthly_fixed_charge_paise?: number;
  base_food_wallet_paise?: number;
  reduction_credit_per_day_paise?: number;
  committee_name?: string;
  upi_qr_mode?: 'provider_dynamic' | 'unconfigured';
  email_notifications_enabled?: boolean;
  whatsapp_mode?: 'disabled' | 'simulation' | 'cloud_api';
  whatsapp_reminder_schedule?: string;
  whatsapp_reminder_frequency?: 'once' | 'every_3_days' | 'weekly';
  whatsapp_reminder_time?: string;
  whatsapp_excluded_student_ids?: string[];
  addon_visibility_days?: number;
  addon_cart_expiry_minutes?: number;
  addon_limited_stock_threshold?: number;
  addon_booking_reminder_minutes?: number;
  addon_collection_reminder_minutes?: number;
  addon_notifications_in_app?: boolean;
  addon_notifications_email?: boolean;
  addon_public_ordering_enabled?: boolean;
  gateway_enabled?: boolean;
  bank_qr_enabled?: boolean;
  rep_qr_enabled?: boolean;
  gateway_supported_methods?: string[];
  bank_account_name?: string | null;
  bank_account_number_masked?: string | null;
  bank_ifsc_code?: string | null;
  bank_name_branch?: string | null;
  bank_qr_storage_path?: string | null;
  bank_reconciliation_provider?: 'manual_only';
  component_method_rules?: ComponentMethodRules;
  updated_at: string;
}

export interface ProfileRecord {
  id: string;
  full_name: string;
  student_roll_no: string | null;
  university_email: string;
  hostel_block: string | null;
  program: string | null;
  academic_year: string | null;
  batch_id?: string | null;
  mobile_number: string | null;
  role: UserRole;
  account_status: AccountStatus;
  must_change_password?: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface BillingCycleRecord {
  billing_month: string; // YYYY-MM-01
  due_date: string | null;
  generated_by: string | null;
  generated_at: string;
  updated_at: string;
  is_closed?: boolean;
  closed_at?: string | null;
  closed_by?: string | null;
  closing_note?: string | null;
  closing_snapshot?: Record<string, unknown> | null;
  reopened_at?: string | null;
  reopened_by?: string | null;
}

export interface MonthlyAccountRecord {
  id: string;
  student_id: string;
  billing_month: string; // YYYY-MM-01
  fee_configuration_id?: string | null;
  fixed_charge_paise: number;
  base_food_wallet_paise: number;
  reduction_credit_paise: number;
  gross_reduction_credit_paise?: number;
  representative_benefit_paise?: number;
  gross_representative_benefit_paise?: number;
  applied_combined_benefit_paise?: number;
  excess_benefit_forfeited_paise?: number;
  net_food_wallet_charge_paise?: number;
  admin_fixed_adjustment_paise?: number;
  admin_wallet_adjustment_paise?: number;
  is_full_month_opt_out?: boolean;
  reduction_credit_adjusted_paise?: number;
  carried_in_excess_credit_paise?: number;
  carried_out_excess_credit_paise?: number;
  fixed_payable_paise?: number;
  wallet_payable_paise?: number;
  fixed_paid_paise?: number;
  wallet_paid_paise?: number;
  signed_fixed_balance_paise?: number;
  fixed_payment_status?: ComponentPaymentStatus;
  wallet_payment_status?: ComponentPaymentStatus;
  fixed_paid_at?: string | null;
  wallet_paid_at?: string | null;
  attendance_deduction_days?: number;
  total_food_wallet_paise: number;
  total_monthly_fee_paise: number;
  amount_payable_paise: number;
  payment_status: MonthlyAccountPaymentStatus;
  due_date: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReductionRequestRecord {
  id: string;
  batch_id?: string | null;
  student_id: string;
  requested_date: string; // YYYY-MM-DD
  submitted_at: string;
  reason: string | null;
  status: ReductionStatus;
  settlement_status?: ReductionSettlementStatus;
  settlement_run_id?: string | null;
  settled_at?: string | null;
  cancelled_at?: string | null;
  cancelled_by?: string | null;
  cancellation_reason?: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
  admin_note?: string | null;
  applied_to_fixed_charge_month?: string | null;
  daily_rate_snapshot_paise?: number;
  meal_consumed_disqualified?: boolean;
  disqualified_at?: string | null;
  disqualification_note?: string | null;
  rules_version: string;
  rules_accepted_at: string;
  created_at: string;
}

export interface ReductionRequestBatchRecord {
  id: string;
  request_code: string;
  student_id: string;
  from_date: string; // YYYY-MM-DD
  to_date: string; // YYYY-MM-DD
  total_days: number;
  cancelled_days_count?: number;
  last_modified_at?: string | null;
  credit_breakdown?: Record<string, { days: number; gross_paise: number; wallet_cap_paise?: number }>;
  potential_credit_paise: number;
  daily_rate_snapshot_paise?: number;
  is_full_month_opt_out?: boolean;
  target_opt_out_month?: string | null;
  reason: string | null;
  status: ReductionBatchStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
  admin_note: string | null;
  cancellation_reason: string | null;
  cancellation_requested_at: string | null;
  cancellation_reviewed_by: string | null;
  cancellation_reviewed_at: string | null;
  rules_version: string;
  rules_accepted_at: string;
  submitted_at: string;
  created_at: string;
  updated_at: string;
  dates?: ReductionRequestRecord[];
}

export interface AdminReductionBatchView extends ReductionRequestBatchRecord {
  student: {
    id: string;
    full_name: string;
    student_roll_no: string | null;
    university_email: string;
    hostel_block: string | null;
    program?: string | null;
    academic_year?: string | null;
  } | null;
}

export interface ReductionBlockedDateRecord {
  blocked_date: string; // YYYY-MM-DD
  reason: string;
  created_by: string | null;
  created_at: string;
}

export interface StudentNotificationRecord {
  id: string;
  student_id: string;
  batch_id: string | null;
  reduction_request_id: string | null;
  notification_type:
    | 'reduction_submitted'
    | 'reduction_approved'
    | 'reduction_rejected'
    | 'reduction_cancelled'
    | 'reduction_conflict_detected'
    | 'reduction_conflict_resolved'
    | 'reduction_credit_finalized'
    | 'reduction_credit_applied'
    | 'cancellation_requested'
    | 'cancellation_approved'
    | 'cancellation_rejected'
    | 'cancellation_denied'
    | 'attendance_adjustment'
    | 'monthly_bill_generated'
    | 'monthly_statement_ready'
    | 'representative_benefit_applied'
    | 'settlement_failed'
    | 'payment_submitted'
    | 'payment_pending_verification'
    | 'payment_verified'
    | 'payment_rejected'
    | 'payment_correction_required'
    | 'payment_corrected'
    | 'refund_initiated'
    | 'refund_completed'
    | 'fee_configuration_changed'
    | 'addon_booking_confirmed'
    | 'addon_payment_verified'
    | 'addon_booking_deadline'
    | 'addon_collection_approaching'
    | 'addon_collected'
    | 'addon_transfer_requested'
    | 'addon_transfer_accepted'
    | 'addon_transfer_rejected'
    | 'addon_transfer_withdrawn'
    | 'addon_transfer_expired'
    | 'addon_date_change_proposed'
    | 'addon_cancelled'
    | 'addon_refund_updated';
  title: string;
  message: string;
  is_read: boolean;
  created_at: string;
}

export interface AdminReductionRequestView extends ReductionRequestRecord {
  student: {
    id: string;
    full_name: string;
    student_roll_no: string | null;
    university_email: string;
    hostel_block: string | null;
  } | null;
}

export interface WalletTransactionRecord {
  id: string;
  student_id: string;
  monthly_account_id: string;
  transaction_type: TransactionType;
  amount_paise: number;
  description: string;
  reference_id: string | null;
  created_at: string;
}

export interface PaymentRecord {
  id: string;
  student_id: string;
  monthly_account_id: string;
  amount_paise: number;
  payment_component?: PaymentComponent;
  fixed_component_paise?: number;
  wallet_component_paise?: number;
  payment_method: PaymentMethod;
  payment_channel_method?: PaymentChannelMethod | null;
  payment_source_label?: string | null;
  representative_id?: string | null;
  central_account_id?: string | null;
  recipient_label_snapshot?: string | null;
  recipient_upi_snapshot?: string | null;
  batch_id_snapshot?: string | null;
  batch_name_snapshot?: string | null;
  submitted_amount_paise?: number | null;
  user_submitted_paid_at?: string | null;
  admin_remarks?: string | null;
  duplicate_utr_flag?: boolean;
  payment_reference: string | null;
  payment_status: PaymentStatus;
  gateway_provider: string | null;
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  upi_utr: string | null;
  proof_storage_path: string | null;
  verified_by: string | null;
  verified_at: string | null;
  rejection_reason: string | null;
  receipt_number: string | null;
  paid_at: string | null;
  attempt_reference?: string | null;
  dynamic_qr_id?: string | null;
  dynamic_qr_payload?: string | null;
  dynamic_qr_url?: string | null;
  dynamic_qr_expires_at?: string | null;
  is_manual_entry?: boolean;
  manual_remarks?: string | null;
  entered_by?: string | null;
  refunded_paise?: number;
  is_corrected?: boolean;
  effective_amount_paise?: number | null;
  effective_component?: PaymentComponent | null;
  effective_fixed_component_paise?: number | null;
  effective_wallet_component_paise?: number | null;
  effective_method?: string | null;
  effective_reference?: string | null;
  effective_paid_at?: string | null;
  last_corrected_at?: string | null;
  last_corrected_by?: string | null;
  idempotency_key?: string | null;
  student_remarks?: string | null;
  correction_request_note?: string | null;
  correction_requested_at?: string | null;
  correction_requested_by?: string | null;
  superseded_by_correction?: boolean;
  created_at: string;
  updated_at?: string;
}

export interface PaymentReceiptRecord {
  id: string;
  payment_id: string;
  student_id: string;
  monthly_account_id: string;
  receipt_number: string;
  university_name: string;
  committee_name?: string;
  verification_status?: string;
  verification_token?: string | null;
  student_name: string;
  student_roll_no: string;
  batch_name_snapshot?: string | null;
  recipient_label_snapshot?: string | null;
  billing_month: string;
  amount_paise: number;
  payment_component?: PaymentComponent;
  fixed_component_paise?: number;
  wallet_component_paise?: number;
  payment_method: string;
  transaction_reference: string;
  paid_at: string;
  verified_at?: string | null;
  issued_at: string;
  is_corrected?: boolean;
}

export interface AdminPaymentView extends PaymentRecord {
  student: {
    id: string;
    full_name: string;
    student_roll_no: string | null;
    university_email: string;
    hostel_block: string | null;
  } | null;
  monthly_account: {
    id: string;
    billing_month: string;
    payment_status: MonthlyAccountPaymentStatus;
  } | null;
}

export interface MonthlyReconciliationSummary {
  billingMonth: string;
  accountCount: number;
  expectedCollectionPaise: number;
  actualVerifiedCollectionPaise: number;
  outstandingCollectionPaise: number;
  fixedChargeAllocationPaise: number;
  baseFoodWalletAllocationPaise: number;
  reductionCreditsAllocatedPaise: number;
  pendingVerificationCount: number;
  failedOrCancelledCount: number;
}

export interface AdminAuditLogRecord {
  id: string;
  acting_admin_id: string;
  action: string;
  target_table: string;
  target_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  actor?: {
    full_name: string;
    university_email: string;
  } | null;
}

export interface AuthSession {
  userId: string;
  role: UserRole;
  email: string;
  name: string;
  identifier: string;
  hostelBlock: string | null;
  program: string | null;
  accountStatus: AccountStatus;
  mustChangePassword: boolean;
}

export interface StudentFinancialInput {
  monthlyFixedChargesPaise: number;
  baseFoodWalletPaise: number;
  carriedForwardCreditsPaise: number;
  representativeBenefitsPaise?: number;
  approvedReductionDays: number;
  pendingReductionDays: number;
  dailyCreditPerDayPaise?: number;
  spentFromWalletPaise: number;
}

export interface StudentFinancialSummary {
  fixedChargesPaise: number;
  baseFoodWalletPaise: number;
  totalMonthlyFeePaise: number;
  carriedForwardCreditsPaise: number;
  representativeBenefitsPaise: number;
  appliedCombinedBenefitPaise?: number;
  forfeitedExcessPaise?: number;
  netFoodWalletChargePaise?: number;
  totalAvailableWalletPaise: number;
  remainingWalletBalancePaise: number;
  spentFromWalletPaise: number;
  approvedReductionDays: number;
  pendingReductionDays: number;
  potentialNextCycleCreditPaise: number;
}

export type RegistrationMethod = 'self_registration' | 'admin_invitation';

export type RegistrationRequestStatus =
  | 'pending_email_verification'
  | 'pending_admin_approval'
  | 'correction_requested'
  | 'approved_pending_activation'
  | 'active'
  | 'rejected';

export type InvitationStatus =
  | 'pending'
  | 'accepted'
  | 'expired'
  | 'cancelled';

export interface StudentInvitationRecord {
  id: string;
  student_name: string;
  registration_number: string;
  university_email: string;
  programme: string | null;
  academic_year: string | null;
  batch_id?: string | null;
  batch_name?: string | null;
  status: InvitationStatus;
  invited_by: string | null;
  expires_at: string;
  accepted_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface StudentRegistrationRequestRecord {
  id: string;
  full_name: string;
  registration_number: string;
  university_email: string;
  programme: string;
  academic_year: string;
  batch_id?: string | null;
  batch_name?: string | null;
  has_password_set?: boolean;
  mobile_number: string | null;
  registration_method: RegistrationMethod;
  invitation_id: string | null;
  status: RegistrationRequestStatus;
  email_verified_at: string | null;
  verification_expires_at: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  verification_confirmed: boolean;
  rejection_reason: string | null;
  correction_message: string | null;
  correction_expires_at: string | null;
  activation_expires_at: string | null;
  activated_at: string | null;
  activated_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublicBatchOption {
  id: string;
  batch_code: string;
  batch_name: string;
}

export interface PublicLoginMetadata {
  approved_email_domains: string[];
  active_rules_version: string;
  rules_summary: string | null;
  fixed_charge_paise: number;
  monthly_meal_allocation_paise: number;
  daily_meal_price_paise: number;
  total_monthly_fee_paise: number;
  effective_from: string;
  public_batches: PublicBatchOption[];
}

export interface RegistrationStatusHistoryRecord {
  id: string;
  request_id: string;
  from_status: string | null;
  to_status: string;
  actor_id: string | null;
  actor_role: 'student' | 'admin' | 'system';
  note: string | null;
  created_at: string;
}

export interface EmailDeliveryResult {
  delivered: boolean;
  configured: boolean;
  provider: string;
  reason?: string;
}

export interface EmailDispatchLogRecord {
  id: string;
  recipient_email: string;
  template_key: string;
  subject: string;
  delivery_status: 'sent' | 'not_configured' | 'failed';
  provider: string;
  provider_message_id: string | null;
  error_message: string | null;
  related_entity_type: string | null;
  related_entity_id: string | null;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Module 1: Digital Mess Menu
// ---------------------------------------------------------------------------

export type MenuWeekStatus = 'draft' | 'published';

export type MealCategory =
  | 'breakfast'
  | 'lunch'
  | 'evening_snacks'
  | 'dinner';

export interface MenuItemRecord {
  id: string;
  menu_meal_id: string;
  item_name: string;
  display_order: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface MenuMealRecord {
  id: string;
  menu_day_id: string;
  meal_category: MealCategory;
  notes: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  items: MenuItemRecord[];
}

export interface MenuDayRecord {
  id: string;
  menu_week_id: string;
  day_date: string; // YYYY-MM-DD
  day_of_week: number; // 1 = Monday ... 7 = Sunday
  day_name: string;
  meals: MenuMealRecord[];
}

export interface MenuWeekRecord {
  id: string;
  week_start_date: string; // YYYY-MM-DD (Monday)
  week_end_date: string; // YYYY-MM-DD (Sunday)
  title: string | null;
  status: MenuWeekStatus;
  published_at: string | null;
  published_by: string | null;
  is_modified_after_publish: boolean;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  days: MenuDayRecord[];
}

export interface MenuAuditLogRecord {
  id: string;
  menu_week_id: string | null;
  acting_admin_id: string;
  action: string;
  summary: string;
  metadata: Record<string, unknown>;
  created_at: string;
  actor?: {
    full_name: string;
    university_email: string;
  } | null;
}

// ---------------------------------------------------------------------------
// Module 2: Personal Mess History (Server-Computed RPC Response)
// ---------------------------------------------------------------------------

export type DerivedPaymentStatusLabel =
  | 'Paid'
  | 'Partially Paid'
  | 'Pending'
  | 'Failed';

export type HistoryTransactionCategory =
  | 'wallet_allocation'
  | 'reduction_credit'
  | 'representative_benefit'
  | 'payment_received'
  | 'payment_refund'
  | 'fixed_charge'
  | 'adjustment';

export interface MessHistoryMonthSummary {
  monthly_account_id: string;
  billing_month: string; // YYYY-MM-01
  fixed_charge_paise: number;
  base_food_wallet_paise: number;
  credits_applied_paise: number;
  gross_reduction_credit_paise?: number;
  representative_benefit_paise?: number;
  gross_representative_benefit_paise?: number;
  applied_combined_benefit_paise?: number;
  excess_benefit_forfeited_paise?: number;
  net_food_wallet_charge_paise?: number;
  admin_fixed_adjustment_paise?: number;
  admin_wallet_adjustment_paise?: number;
  is_full_month_opt_out?: boolean;
  reduction_credit_adjusted_paise?: number;
  carried_in_excess_credit_paise?: number;
  carried_out_excess_credit_paise?: number;
  fixed_payable_paise?: number;
  wallet_payable_paise?: number;
  fixed_paid_paise?: number;
  wallet_paid_paise?: number;
  signed_fixed_balance_paise?: number;
  fixed_payment_status?: ComponentPaymentStatus;
  wallet_payment_status?: ComponentPaymentStatus;
  attendance_deduction_days?: number;
  daily_meal_price_paise?: number;
  total_monthly_fee_paise: number;
  amount_payable_paise: number;
  due_date: string | null;
  paid_at: string | null;
  approved_reduction_days_in_month: number;
  reduction_credits_earned_paise: number;
  provisional_reduction_credits_paise?: number;
  held_conflict_credits_paise?: number;
  earned_credits_destination_month: string | null;
  applied_credit_source_days: number;
  applied_credit_source_month: string | null;
  amount_spent_paise: number;
  remaining_wallet_paise: number;
  amount_paid_paise: number;
  outstanding_paise: number;
  computed_payment_status: DerivedPaymentStatusLabel;
  account_payment_status: MonthlyAccountPaymentStatus;
}

export interface MessHistoryTransactionItem {
  id: string;
  transaction_date: string;
  billing_month: string;
  description: string;
  category: HistoryTransactionCategory;
  direction: 'credit' | 'debit';
  amount_paise: number;
  reference_number: string | null;
  status: string;
  source_table: 'wallet_transactions' | 'payments';
}

export interface MessHistoryPaymentItem {
  id: string;
  monthly_account_id: string;
  billing_month: string;
  payment_date: string;
  amount_paise: number;
  payment_component?: PaymentComponent;
  payment_method: PaymentMethod;
  transaction_reference: string | null;
  payment_status: PaymentStatus;
  receipt_number: string | null;
  receipt_id: string | null;
}

export interface MessHistoryCreditRow {
  reduction_month: string;
  approved_days: number;
  credit_earned_paise: number;
  provisional_paise?: number;
  held_conflict_paise?: number;
  applied_month: string;
  applied_in_wallet_paise: number;
  forfeited_excess_paise?: number;
}

export interface ReductionCreditLifecycleSummary {
  requested_total_paise: number;
  pending_approval_paise: number;
  approved_provisional_paise: number;
  under_attendance_review_paise: number;
  finalized_applied_paise: number;
  forfeited_excess_paise: number;
  cancelled_or_disqualified_paise: number;
  rejected_paise: number;
}

export interface ReductionModificationHistoryRecord {
  id: string;
  batch_id: string | null;
  reduction_request_id: string | null;
  student_id: string;
  action_type: string;
  affected_dates: string[];
  previous_credit_paise: number;
  new_credit_paise: number;
  actor_id: string | null;
  actor_role: string;
  reason: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export type AttendanceConflictStatus =
  | 'pending_review'
  | 'needs_verification'
  | 'confirmed_disqualified'
  | 'dismissed';

export interface ReductionAttendanceConflictRecord {
  id: string;
  student_id: string;
  reduction_request_id: string;
  attendance_log_id: string;
  attendance_date: string;
  affected_billing_month: string;
  credit_destination_month: string;
  provisional_credit_paise: number;
  meal_punch_count: number;
  latest_punch_at: string;
  status: AttendanceConflictStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  resolution_adjustment_id: string | null;
  created_at: string;
  updated_at: string;
  student?: {
    id: string;
    full_name: string;
    student_roll_no: string | null;
    batch_id?: string | null;
  } | null;
}

export interface ReductionSettlementRunRecord {
  id: string;
  settlement_month: string;
  credit_destination_month: string;
  trigger_source: 'pg_cron' | 'admin_manual' | 'recovery_retry';
  status: 'running' | 'completed' | 'completed_with_holds' | 'failed';
  eligible_students_count: number;
  finalized_dates_count: number;
  held_conflict_dates_count: number;
  gross_credits_paise: number;
  capped_applied_credits_paise: number;
  forfeited_excess_paise: number;
  error_message: string | null;
  triggered_by: string | null;
  started_at: string;
  completed_at: string | null;
}

export interface ScheduledJobRunRecord {
  id: string;
  job_name: 'month_end_settlement' | 'monthly_billing_generation' | 'monthly_pipeline';
  target_month: string;
  trigger_source: 'pg_cron' | 'admin_manual' | 'recovery_retry';
  status: 'running' | 'succeeded' | 'succeeded_with_warnings' | 'failed';
  attempt_number: number;
  summary: Record<string, unknown>;
  error_message: string | null;
  triggered_by: string | null;
  started_at: string;
  completed_at: string | null;
}

export interface MonthlyAccountAdjustmentRecord {
  id: string;
  monthly_account_id: string;
  student_id: string;
  billing_month: string;
  component: 'fixed_charge' | 'food_wallet';
  adjustment_type: 'credit' | 'debit' | 'reversal' | 'post_close_correction' | 'conflict_resolution';
  amount_paise: number;
  original_component_charge_paise: number;
  new_component_charge_paise: number;
  reason: string;
  evidence_note: string | null;
  wallet_transaction_id: string | null;
  created_by: string;
  created_at: string;
}

export interface FeeImpactPreviewPayload {
  effective_month: string;
  apply_mode: 'current_month' | 'future_month';
  existing: {
    fixed_charge_paise: number;
    monthly_meal_allocation_paise: number;
    daily_meal_price_paise: number;
    total_monthly_fee_paise: number;
    rep_benefit_paise: number;
  };
  proposed: {
    fixed_charge_paise: number;
    monthly_meal_allocation_paise: number;
    daily_meal_price_paise: number;
    total_monthly_fee_paise: number;
    rep_benefit_paise: number;
  };
  impacted_accounts: {
    fully_paid_students: number;
    partially_paid_students: number;
    unpaid_students: number;
    pending_verification_students: number;
    active_representatives: number;
    students_with_reductions: number;
    potential_overpayment_cases: number;
  };
}

export interface KitchenPlanningSummary {
  target_date: string;
  active_eligible_students: number;
  approved_absences: number;
  pending_absences: number;
  expected_attendance: number;
  is_estimate: boolean;
  batch_breakdown: Array<{
    batch_id: string;
    batch_name: string;
    active_students: number;
    approved_absences: number;
    pending_absences: number;
    expected_attendance: number;
  }>;
  upcoming_trend: Array<{
    plan_date: string;
    active_students: number;
    approved_absences: number;
    pending_absences: number;
    expected_attendance: number;
  }>;
}

export interface ReductionAnalyticsPayload {
  from_date: string;
  to_date: string;
  kpis: {
    pending_applications: number;
    approved_applications: number;
    approved_absence_days: number;
    provisional_credits_paise: number;
    finalized_credits_paise: number;
    cancelled_credits_paise: number;
    open_attendance_conflicts: number;
    total_active_students: number;
  };
  daily_heatmap: Array<{
    day: string;
    approved_absences: number;
    pending_absences: number;
    conflict_count: number;
    credit_paise: number;
  }>;
  batch_stats: Array<{
    batch_name: string;
    active_students: number;
    approved_days: number;
    pending_days: number;
    cancelled_days: number;
    credit_paise: number;
  }>;
  monthly_trends: Array<{
    absence_month: string;
    approved_days: number;
    finalized_paise: number;
    provisional_paise: number;
    cancelled_days: number;
  }>;
}

export interface PersonalMessHistoryPayload {
  selected_month: string;
  fee_structure: {
    fixed_charge_paise: number;
    base_food_wallet_paise: number;
    daily_meal_price_paise?: number;
    reduction_credit_per_day_paise: number;
    total_monthly_fee_paise: number;
  };
  upcoming_fee_changes?: MessFeeConfigurationRecord[];
  representative_benefits?: RepresentativeBenefitTransactionRecord[];
  attendance_adjustments?: ReductionAttendanceAdjustmentRecord[];
  attendance_conflicts?: ReductionAttendanceConflictRecord[];
  credit_lifecycle?: ReductionCreditLifecycleSummary;
  months: MessHistoryMonthSummary[];
  transactions: MessHistoryTransactionItem[];
  payments: MessHistoryPaymentItem[];
  reduction_credits: MessHistoryCreditRow[];
}

// ---------------------------------------------------------------------------
// Mess Representative Benefits & Dynamic Fee Configuration Types
// ---------------------------------------------------------------------------

export type RepresentativeStatus = 'active' | 'revoked';
export type RepresentativeBenefitFrequency = 'one_time' | 'monthly';

export interface MessFeeConfigurationRecord {
  id: string;
  fixed_charge_paise: number;
  monthly_meal_allocation_paise: number;
  daily_meal_price_paise: number;
  total_monthly_fee_paise: number;
  effective_from: string; // YYYY-MM-01
  effective_to: string | null;
  application_scope?: 'current_month' | 'future_month';
  is_active_version?: boolean;
  previous_fixed_charge_paise: number | null;
  previous_monthly_meal_allocation_paise: number | null;
  previous_daily_meal_price_paise: number | null;
  previous_total_monthly_fee_paise: number | null;
  fixed_diff_paise?: number;
  meal_diff_paise?: number;
  daily_diff_paise?: number;
  total_diff_paise?: number;
  change_reason: string | null;
  created_by: string | null;
  created_at: string;
  creator?: {
    full_name: string;
    university_email: string;
  } | null;
}

export interface MessRepresentativeRecord {
  id: string;
  student_id: string;
  status: RepresentativeStatus;
  benefit_frequency: RepresentativeBenefitFrequency;
  assigned_by: string;
  assigned_at: string;
  revoked_by: string | null;
  revoked_at: string | null;
  revocation_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface RepresentativeBenefitTransactionRecord {
  id: string;
  representative_id: string;
  student_id: string;
  monthly_account_id: string;
  billing_month: string; // YYYY-MM-01
  benefit_period: string;
  benefit_days: number;
  daily_meal_price_snapshot_paise: number;
  amount_paise: number;
  description: string;
  created_by: string;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Module 1 v2: Official 4-Week Schedule Menu (`mess_menus` + `mess_menu_entries`)
// ---------------------------------------------------------------------------

export type MessMenuStatus = 'draft' | 'published' | 'archived';

export type MenuScheduleVariant = 'common' | 'week_1_3' | 'week_2_4';

export interface MessMenuEntryRecord {
  id: string;
  menu_id: string;
  day_of_week: number; // 1 = Monday ... 7 = Sunday
  day_name: string;
  meal_category: MealCategory;
  schedule_variant: MenuScheduleVariant;
  items: string[];
  notes: string | null;
  is_changed_after_publish: boolean;
  change_note: string | null;
  last_changed_at: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface MessMenuRecord {
  id: string;
  title: string;
  effective_from: string; // YYYY-MM-DD
  effective_to: string | null;
  status: MessMenuStatus;
  version_number: number;
  footer_note: string | null;
  published_at: string | null;
  published_by: string | null;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  entries: MessMenuEntryRecord[];
}

export interface MessMenuAuditLogRecord {
  id: string;
  menu_id: string | null;
  acting_admin_id: string;
  action: string;
  summary: string;
  metadata: Record<string, unknown>;
  created_at: string;
  actor?: {
    full_name: string;
    university_email: string;
  } | null;
}

// ---------------------------------------------------------------------------
// eSSL K21 Pro Hardware Attendance Integration & Adjustment Types
// ---------------------------------------------------------------------------

export type AttendanceIntegrationMode =
  | 'adms_push'
  | 'lan_pull_bridge'
  | 'usb_csv_import';

export type AttendanceSyncStatus =
  | 'never'
  | 'success'
  | 'offline'
  | 'failed'
  | 'partial';

export interface AttendanceDeviceRecord {
  id: string;
  device_name: string;
  device_model: string;
  serial_number: string;
  location: string;
  integration_mode: AttendanceIntegrationMode;
  is_active: boolean;
  last_sync_at: string | null;
  last_sync_status: AttendanceSyncStatus;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface StudentDeviceMappingRecord {
  id: string;
  student_id: string;
  device_user_id: string;
  device_sn: string | null;
  created_at: string;
}

export interface AttendanceSyncRunRecord {
  id: string;
  device_id: string | null;
  device_sn: string | null;
  sync_source: 'adms_push' | 'csv_import' | 'lan_pull_bridge';
  status: 'success' | 'partial' | 'offline' | 'failed';
  total_records: number;
  new_records: number;
  duplicate_records: number;
  reduction_conflicts_found: number;
  error_message: string | null;
  created_at: string;
}

export interface MessAttendanceLogRecord {
  id: string;
  device_id: string | null;
  device_sn: string;
  device_user_id: string;
  student_id: string | null;
  punch_timestamp: string;
  attendance_date: string;
  verification_mode: string | null;
  punch_state: string | null;
  created_at: string;
  student?: {
    id: string;
    full_name: string;
    student_roll_no: string | null;
  } | null;
}

export interface ReductionAttendanceAdjustmentRecord {
  id: string;
  reduction_request_id: string;
  student_id: string;
  attendance_log_id: string;
  attendance_date: string;
  adjustment_type: 'wallet_credit_reversal' | 'fixed_credit_disqualification';
  amount_paise: number;
  wallet_transaction_id: string | null;
  note: string;
  created_at: string;
  student?: {
    id: string;
    full_name: string;
    student_roll_no: string | null;
  } | null;
}

export interface FlexiblePaymentOptionView {
  component: PaymentComponent;
  label: string;
  description: string;
  amountPaise: number;
  fixedPartPaise: number;
  walletPartPaise: number;
  eligible: boolean;
  statusLabel: string;
  disabledReason: string | null;
}

export interface PaymentAttemptRecord {
  id: string;
  payment_id: string | null;
  student_id: string;
  monthly_account_id: string;
  payment_component: PaymentComponent;
  attempt_reference: string;
  method: string;
  provider: string;
  amount_paise: number;
  provider_attempt_id: string | null;
  qr_payload: string | null;
  qr_image_url: string | null;
  status: string;
  expires_at: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface PaymentCorrectionRecord {
  id: string;
  payment_id: string;
  student_id: string;
  monthly_account_id: string;
  original_amount_paise: number;
  corrected_amount_paise: number;
  original_component: string;
  corrected_component: PaymentComponent;
  original_fixed_component_paise: number;
  corrected_fixed_component_paise: number;
  original_wallet_component_paise: number;
  corrected_wallet_component_paise: number;
  original_method: string;
  corrected_method: string;
  original_reference: string | null;
  corrected_reference: string | null;
  original_paid_at: string | null;
  corrected_paid_at: string | null;
  reason: string;
  corrected_by: string;
  created_at: string;
}

export type RefundStatus =
  | 'requested_by_admin'
  | 'processing'
  | 'successful'
  | 'failed'
  | 'cancelled';

export interface PaymentRefundRecord {
  id: string;
  refund_number: string;
  payment_id: string;
  student_id: string;
  monthly_account_id: string;
  refund_amount_paise: number;
  fixed_refund_paise: number;
  wallet_refund_paise: number;
  refund_reason: string;
  refund_date: string;
  refund_method: 'gateway_refund' | 'upi_transfer' | 'bank_transfer' | 'cash' | 'other';
  refund_reference: string | null;
  provider_refund_id: string | null;
  refund_status: RefundStatus;
  initiated_by: string;
  updated_by: string | null;
  processed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface NotificationLogRecord {
  id: string;
  student_id: string;
  channel: 'whatsapp' | 'email';
  event_type:
    | 'payment_successful'
    | 'payment_pending_verification'
    | 'payment_rejected'
    | 'payment_corrected'
    | 'refund_initiated'
    | 'refund_completed'
    | 'fee_configuration_changed'
    | 'outstanding_reminder';
  delivery_mode: 'simulation' | 'resend' | 'cloud_api' | 'unconfigured';
  delivery_status: 'simulated' | 'sent' | 'skipped_unconfigured' | 'failed';
  recipient: string | null;
  subject: string | null;
  message_body: string;
  reference_id: string | null;
  dedup_key: string | null;
  created_at: string;
}

export interface MonthlyStatementPayload {
  committee_name: string;
  billing_month: string;
  is_closed?: boolean;
  closed_at?: string | null;
  student: {
    id: string;
    full_name: string;
    student_roll_no: string;
    university_email: string;
    program: string | null;
    academic_year: string | null;
    batch_name?: string | null;
  };
  account: MonthlyAccountRecord | null;
  payments: PaymentRecord[];
  refunds: PaymentRefundRecord[];
  corrections: Array<{
    id: string;
    payment_id: string;
    original_amount_paise: number;
    corrected_amount_paise: number;
    original_component: string;
    corrected_component: string;
    reason: string;
    created_at: string;
  }>;
  adjustments?: MonthlyAccountAdjustmentRecord[];
  wallet_transactions: WalletTransactionRecord[];
  representative_benefits: RepresentativeBenefitTransactionRecord[];
  month_approved_absences?: ReductionRequestRecord[];
}

export interface BillingReadinessStudentRow {
  student_id: string;
  full_name: string;
  roll_no: string;
  batch_id: string | null;
  batch_name: string;
  is_monthly_rep: boolean;
  account_exists: boolean;
  pending_days: number;
  approved_eligible_days: number;
  held_conflict_days: number;
  gross_rep_benefit_paise: number;
  gross_reduction_paise: number;
  applied_rep_benefit_paise: number;
  applied_reduction_paise: number;
  excess_forfeited_paise: number;
  expected_fixed_paise: number;
  base_wallet_paise: number;
  expected_net_wallet_paise: number;
  expected_net_total_paise: number;
}

export interface BillingReadinessBatchRow {
  batch_id: string | null;
  batch_name: string;
  student_count: number;
  rep_count: number;
  pending_days: number;
  approved_eligible_days: number;
  held_conflict_days: number;
  expected_fixed_paise: number;
  base_wallet_paise: number;
  applied_rep_benefit_paise: number;
  applied_reduction_paise: number;
  excess_forfeited_paise: number;
  expected_net_wallet_paise: number;
  expected_net_total_paise: number;
}

export interface BillingReadinessPreviewPayload {
  is_read_only_simulation: boolean;
  simulated_at: string;
  billing_month: string;
  settlement_month: string;
  first_automated_billing_month: string;
  is_before_first_automated_month: boolean;
  pg_cron_installed: boolean;
  pg_cron_active: boolean;
  fee_config: {
    fixed_charge_paise: number;
    monthly_meal_allocation_paise: number;
    daily_meal_price_paise: number;
    total_monthly_fee_paise: number;
    effective_from: string | null;
  };
  summary: {
    total_active_students: number;
    eligible_students: number;
    inactive_students: number;
    registered_mess_reps: number;
    active_monthly_reps: number;
    existing_accounts_count: number;
    pending_reduction_apps: number;
    approved_provisional_days: number;
    approved_provisional_paise: number;
    unresolved_attendance_conflicts: number;
    expected_fixed_paise: number;
    expected_wallet_paise: number;
    expected_rep_benefit_paise: number;
    expected_reduction_credit_paise: number;
    expected_excess_forfeited_paise: number;
    expected_net_wallet_paise: number;
    expected_net_billing_paise: number;
  };
  batches: BillingReadinessBatchRow[];
  students: BillingReadinessStudentRow[];
}
