import { requireSupabase } from '../lib/supabase';
import { getCurrentIstBillingMonth } from '../domain/finance';
import type {
  AccountStatus,
  AdminAuditLogRecord,
  AdminPaymentView,
  AdminReductionBatchView,
  AdminReductionRequestView,
  BillingCycleRecord,
  KitchenPlanningSummary,
  MonthlyAccountAdjustmentRecord,
  MonthlyAccountRecord,
  MonthlyStatementPayload,
  NotificationLogRecord,
  PaymentComponent,
  PaymentCorrectionRecord,
  PaymentGatewayMode,
  PaymentReceiptRecord,
  PaymentRecord,
  PaymentRefundRecord,
  PortalSettingsRecord,
  ProfileRecord,
  ReductionAnalyticsPayload,
  ReductionAttendanceConflictRecord,
  ReductionBlockedDateRecord,
  ReductionModificationHistoryRecord,
  ReductionRequestBatchRecord,
  ReductionRequestRecord,
  ReductionSettlementRunRecord,
  RefundStatus,
  ScheduledJobRunRecord,
} from '../types/portal';

export interface AdminDashboardPayload {
  students: ProfileRecord[];
  requests: AdminReductionRequestView[];
  reductionBatches: AdminReductionBatchView[];
  blockedDates: ReductionBlockedDateRecord[];
  currentMonthAccounts: MonthlyAccountRecord[];
  allMonthlyAccounts: MonthlyAccountRecord[];
  billingCycles: BillingCycleRecord[];
  payments: AdminPaymentView[];
  receipts: PaymentReceiptRecord[];
  paymentCorrections: PaymentCorrectionRecord[];
  paymentRefunds: PaymentRefundRecord[];
  notificationLogs: NotificationLogRecord[];
  portalSettings: PortalSettingsRecord | null;
  verifiedPaymentsTotalPaise: number;
  auditLogs: AdminAuditLogRecord[];
  attendanceConflicts: ReductionAttendanceConflictRecord[];
  modificationHistory: ReductionModificationHistoryRecord[];
  settlementRuns: ReductionSettlementRunRecord[];
  scheduledJobRuns: ScheduledJobRunRecord[];
  accountAdjustments: MonthlyAccountAdjustmentRecord[];
}

export function normalizeAdminError(err: unknown): string {
  const msg =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object'
      ? [
          (err as { code?: unknown }).code,
          (err as { message?: unknown }).message,
          (err as { details?: unknown }).details,
        ]
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .join(' — ')
      : typeof err === 'string'
      ? err
      : '';
  const lower = msg.toLowerCase();

  if (lower.includes('unauthorized') || lower.includes('42501')) {
    return 'Unauthorized: active administrator permissions are required.';
  }
  if (lower.includes('already been') || lower.includes('23505')) {
    return 'This request was already processed and cannot be modified again.';
  }
  if (lower.includes('rejection reason')) {
    return 'Please provide a clear rejection reason (at least 3 characters).';
  }
  if (lower.includes('failed to fetch') || lower.includes('network')) {
    return 'Network error while syncing with the mess operations database.';
  }
  return msg || 'Administrative action failed. No partial changes were saved.';
}

export async function fetchAdminDashboardData(): Promise<AdminDashboardPayload> {
  const supabase = requireSupabase();
  const currentMonth = getCurrentIstBillingMonth();

  const [
    studentsRes,
    requestsRes,
    batchesRes,
    blockedRes,
    accountsRes,
    cyclesRes,
    paymentsRes,
    receiptsRes,
    settingsRes,
    logsRes,
    correctionsRes,
    refundsRes,
    notifLogsRes,
    conflictsRes,
    modHistRes,
    settlementRunsRes,
    jobRunsRes,
    acctAdjRes,
  ] = await Promise.all([
    supabase
      .from('profiles')
      .select('*')
      .eq('role', 'student')
      .order('full_name', { ascending: true }),
    supabase
      .from('reduction_requests')
      .select(
        `
          *,
          student:profiles!reduction_requests_student_id_fkey(
            id,
            full_name,
            student_roll_no,
            university_email,
            hostel_block
          )
        `
      )
      .order('submitted_at', { ascending: false }),
    supabase
      .from('reduction_request_batches')
      .select(
        `
          *,
          student:profiles!reduction_request_batches_student_id_fkey(
            id,
            full_name,
            student_roll_no,
            university_email,
            hostel_block,
            program,
            academic_year
          )
        `
      )
      .order('submitted_at', { ascending: false }),
    supabase
      .from('reduction_blocked_dates')
      .select('*')
      .order('blocked_date', { ascending: true }),
    supabase
      .from('monthly_accounts')
      .select('*')
      .order('billing_month', { ascending: false }),
    supabase
      .from('billing_cycles')
      .select('*')
      .order('billing_month', { ascending: false }),
    supabase
      .from('payments')
      .select(
        `
          *,
          student:profiles!payments_student_id_fkey(
            id,
            full_name,
            student_roll_no,
            university_email,
            hostel_block
          ),
          monthly_account:monthly_accounts!payments_monthly_account_id_fkey(
            id,
            billing_month,
            payment_status
          )
        `
      )
      .order('created_at', { ascending: false }),
    supabase
      .from('payment_receipts')
      .select('*')
      .order('issued_at', { ascending: false }),
    supabase.from('portal_settings').select('*').eq('id', 1).maybeSingle(),
    supabase
      .from('admin_audit_logs')
      .select(
        `
          *,
          actor:profiles!admin_audit_logs_acting_admin_id_fkey(
            full_name,
            university_email
          )
        `
      )
      .order('created_at', { ascending: false })
      .limit(150),
    supabase
      .from('payment_corrections')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200),
    supabase
      .from('payment_refunds')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200),
    supabase
      .from('notification_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(250),
    supabase
      .from('reduction_attendance_conflicts')
      .select(
        `
          *,
          student:profiles!reduction_attendance_conflicts_student_id_fkey(
            id,
            full_name,
            student_roll_no,
            batch_id
          )
        `
      )
      .order('attendance_date', { ascending: false }),
    supabase
      .from('reduction_modification_history')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(250),
    supabase
      .from('reduction_settlement_runs')
      .select('*')
      .order('settlement_month', { ascending: false }),
    supabase
      .from('scheduled_job_runs')
      .select('*')
      .order('started_at', { ascending: false })
      .limit(60),
    supabase
      .from('monthly_account_adjustments')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200),
  ]);

  if (studentsRes.error) throw new Error('Failed to load resident directory.');
  if (requestsRes.error) throw new Error('Failed to load reduction request queue.');
  if (accountsRes.error) throw new Error('Failed to load monthly account totals.');
  if (cyclesRes.error) throw new Error('Failed to load billing cycles.');
  if (paymentsRes.error) throw new Error('Failed to load payment records.');
  if (receiptsRes.error) throw new Error('Failed to load payment receipts.');
  if (logsRes.error) throw new Error('Failed to load administrative audit logs.');

  const allMonthlyAccounts = (accountsRes.data ?? []) as MonthlyAccountRecord[];
  const currentMonthAccounts = allMonthlyAccounts.filter(
    (a) => a.billing_month === currentMonth
  );
  const payments = (paymentsRes.data ?? []) as AdminPaymentView[];
  const requests = (requestsRes.data ?? []) as AdminReductionRequestView[];

  const childDatesByBatch = new Map<string, ReductionRequestRecord[]>();
  for (const r of requests) {
    if (r.batch_id) {
      const arr = childDatesByBatch.get(r.batch_id) ?? [];
      arr.push(r);
      childDatesByBatch.set(r.batch_id, arr);
    }
  }

  const rawBatches = (
    batchesRes.error ? [] : batchesRes.data ?? []
  ) as AdminReductionBatchView[];
  const reductionBatches = rawBatches.map((b) => ({
    ...b,
    dates: (childDatesByBatch.get(b.id) ?? []).sort((a, c) =>
      a.requested_date.localeCompare(c.requested_date)
    ),
  }));

  const verifiedPaymentsTotalPaise = payments
    .filter((p) => ['verified', 'partially_refunded'].includes(p.payment_status))
    .reduce(
      (sum, p) =>
        sum +
        Math.max(0, (p.effective_amount_paise ?? p.amount_paise ?? 0) - (p.refunded_paise ?? 0)),
      0
    );

  return {
    students: (studentsRes.data ?? []) as ProfileRecord[],
    requests,
    reductionBatches,
    blockedDates: (
      blockedRes.error ? [] : blockedRes.data ?? []
    ) as ReductionBlockedDateRecord[],
    currentMonthAccounts,
    allMonthlyAccounts,
    billingCycles: (cyclesRes.data ?? []) as BillingCycleRecord[],
    payments,
    receipts: (receiptsRes.data ?? []) as PaymentReceiptRecord[],
    paymentCorrections: (
      correctionsRes.error ? [] : correctionsRes.data ?? []
    ) as PaymentCorrectionRecord[],
    paymentRefunds: (
      refundsRes.error ? [] : refundsRes.data ?? []
    ) as PaymentRefundRecord[],
    notificationLogs: (
      notifLogsRes.error ? [] : notifLogsRes.data ?? []
    ) as NotificationLogRecord[],
    portalSettings: (settingsRes.data as PortalSettingsRecord | null) ?? null,
    verifiedPaymentsTotalPaise,
    auditLogs: (logsRes.data ?? []) as AdminAuditLogRecord[],
    attendanceConflicts: (
      conflictsRes.error ? [] : conflictsRes.data ?? []
    ) as ReductionAttendanceConflictRecord[],
    modificationHistory: (
      modHistRes.error ? [] : modHistRes.data ?? []
    ) as ReductionModificationHistoryRecord[],
    settlementRuns: (
      settlementRunsRes.error ? [] : settlementRunsRes.data ?? []
    ) as ReductionSettlementRunRecord[],
    scheduledJobRuns: (
      jobRunsRes.error ? [] : jobRunsRes.data ?? []
    ) as ScheduledJobRunRecord[],
    accountAdjustments: (
      acctAdjRes.error ? [] : acctAdjRes.data ?? []
    ) as MonthlyAccountAdjustmentRecord[],
  };
}

export async function reviewReductionRequestAdmin(params: {
  requestId: string;
  decision: 'approved' | 'rejected';
  rejectionReason?: string;
  adminNote?: string;
}): Promise<ReductionRequestRecord> {
  const supabase = requireSupabase();

  const { data, error } = await supabase.rpc('review_reduction_request', {
    p_request_id: params.requestId,
    p_decision: params.decision,
    p_rejection_reason:
      params.decision === 'rejected'
        ? (params.rejectionReason ?? '').trim()
        : null,
    p_admin_note: params.adminNote?.trim() || null,
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }

  return data as ReductionRequestRecord;
}

export async function reviewReductionBatchAdmin(params: {
  batchId: string;
  decision: 'approved' | 'rejected';
  rejectionReason?: string;
  adminNote?: string;
}): Promise<ReductionRequestBatchRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_review_reduction_batch', {
    p_batch_id: params.batchId,
    p_decision: params.decision,
    p_rejection_reason:
      params.decision === 'rejected'
        ? (params.rejectionReason ?? '').trim()
        : null,
    p_admin_note: params.adminNote?.trim() || null,
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }

  return data as ReductionRequestBatchRecord;
}

export async function reviewReductionCancellationAdmin(params: {
  batchId: string;
  approveCancellation: boolean;
  adminNote?: string;
}): Promise<ReductionRequestBatchRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc(
    'admin_review_cancellation_request',
    {
      p_batch_id: params.batchId,
      p_approve_cancellation: params.approveCancellation,
      p_admin_note: params.adminNote?.trim() || null,
    }
  );

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }

  return data as ReductionRequestBatchRecord;
}

export async function updateBatchAdminNote(params: {
  batchId: string;
  adminNote: string;
}): Promise<ReductionRequestBatchRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_update_batch_note', {
    p_batch_id: params.batchId,
    p_admin_note: params.adminNote.trim(),
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }

  return data as ReductionRequestBatchRecord;
}

export async function addBlockedReductionDateAdmin(params: {
  blockedDate: string;
  reason: string;
}): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.from('reduction_blocked_dates').insert({
    blocked_date: params.blockedDate,
    reason: params.reason.trim(),
  });
  if (error) {
    throw new Error(normalizeAdminError(error));
  }
}

export async function removeBlockedReductionDateAdmin(
  blockedDate: string
): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase
    .from('reduction_blocked_dates')
    .delete()
    .eq('blocked_date', blockedDate);
  if (error) {
    throw new Error(normalizeAdminError(error));
  }
}

export async function updateStudentAccountStatusAdmin(params: {
  studentId: string;
  newStatus: Extract<AccountStatus, 'active' | 'suspended' | 'deactivated'>;
}): Promise<ProfileRecord> {
  const supabase = requireSupabase();

  const { data, error } = await supabase.rpc('admin_update_student_status', {
    p_student_id: params.studentId,
    p_new_status: params.newStatus,
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }

  return data as ProfileRecord;
}

export async function updateStudentProfileAdmin(params: {
  studentId: string;
  fullName: string;
  studentRollNo: string;
  program?: string | null;
  academicYear?: string | null;
  hostelBlock?: string | null;
  mobileNumber?: string | null;
  batchId?: string | null;
}): Promise<ProfileRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_update_student_profile', {
    p_student_id: params.studentId,
    p_full_name: params.fullName.trim(),
    p_student_roll_no: params.studentRollNo.trim().toUpperCase(),
    p_program: params.program?.trim() || null,
    p_academic_year: params.academicYear?.trim() || null,
    p_hostel_block: params.hostelBlock?.trim() || null,
    p_mobile_number: params.mobileNumber?.trim() || null,
    p_batch_id: params.batchId || null,
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }
  return data as ProfileRecord;
}

export async function generateMonthlyBillingAdmin(params: {
  billingMonth: string;
  dueDate?: string | null;
}): Promise<{
  billing_month: string;
  due_date: string | null;
  active_students: number;
  new_accounts_created: number;
}> {
  const supabase = requireSupabase();

  const { data, error } = await supabase.rpc('admin_generate_monthly_billing', {
    p_billing_month: params.billingMonth,
    p_due_date: params.dueDate ? params.dueDate : null,
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }

  return data as {
    billing_month: string;
    due_date: string | null;
    active_students: number;
    new_accounts_created: number;
  };
}

export async function verifyUpiPaymentAdmin(params: {
  paymentId: string;
  decision: 'verified' | 'rejected';
  rejectionReason?: string;
  adminRemarks?: string;
}): Promise<PaymentRecord> {
  const supabase = requireSupabase();

  const { data, error } = await supabase.rpc('admin_verify_upi_payment', {
    p_payment_id: params.paymentId,
    p_decision: params.decision,
    p_rejection_reason:
      params.decision === 'rejected'
        ? (params.rejectionReason ?? '').trim()
        : null,
    p_admin_remarks: params.adminRemarks?.trim() || null,
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }

  return data as PaymentRecord;
}

export async function requestPaymentCorrectionAdmin(params: {
  paymentId: string;
  correctionNote: string;
}): Promise<PaymentRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_request_payment_correction', {
    p_payment_id: params.paymentId,
    p_correction_note: params.correctionNote.trim(),
  });
  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }
  return data as PaymentRecord;
}

export async function updatePaymentSettingsAdmin(params: {
  officialUpiId: string | null;
  officialUpiPayeeName: string;
  officialUpiQrUrl: string | null;
  paymentInstructions: string;
  defaultDueDay: number | null;
  paymentGatewayMode: Extract<PaymentGatewayMode, 'unconfigured' | 'sandbox'>;
  paymentGatewayProvider?: 'razorpay' | 'cashfree' | 'payu';
  upiQrMode?: 'provider_dynamic' | 'unconfigured';
}): Promise<PortalSettingsRecord> {
  const supabase = requireSupabase();

  const { data, error } = await supabase.rpc('admin_update_payment_settings', {
    p_official_upi_id: params.officialUpiId,
    p_official_upi_payee_name: params.officialUpiPayeeName,
    p_official_upi_qr_url: params.officialUpiQrUrl,
    p_payment_instructions: params.paymentInstructions,
    p_default_due_day: params.defaultDueDay,
    p_payment_gateway_mode: params.paymentGatewayMode,
    p_payment_gateway_provider: params.paymentGatewayProvider ?? 'razorpay',
    p_upi_qr_mode: params.upiQrMode ?? 'provider_dynamic',
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }

  return data as PortalSettingsRecord;
}

export async function recordManualPaymentAdmin(params: {
  studentId: string;
  billingMonth: string;
  paymentComponent: PaymentComponent;
  paymentMethod: 'cash' | 'bank_transfer' | 'other';
  referenceNumber?: string;
  paidAt?: string;
  remarks?: string;
}): Promise<{ payment: PaymentRecord; receipt: PaymentReceiptRecord }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_record_manual_payment', {
    p_student_id: params.studentId,
    p_billing_month: params.billingMonth,
    p_payment_component: params.paymentComponent,
    p_payment_method: params.paymentMethod,
    p_reference_number: params.referenceNumber?.trim() || null,
    p_paid_at: params.paidAt || new Date().toISOString(),
    p_remarks: params.remarks?.trim() || null,
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }
  return data as { payment: PaymentRecord; receipt: PaymentReceiptRecord };
}

export async function correctPaymentAdmin(params: {
  paymentId: string;
  correctedComponent: PaymentComponent;
  correctedAmountPaise: number;
  correctedFixedPaise: number;
  correctedWalletPaise: number;
  correctedMethod: string;
  correctedReference?: string;
  correctedPaidAt?: string;
  reason: string;
}): Promise<{ payment: PaymentRecord; correction: PaymentCorrectionRecord }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_correct_payment', {
    p_payment_id: params.paymentId,
    p_corrected_component: params.correctedComponent,
    p_corrected_amount_paise: params.correctedAmountPaise,
    p_corrected_fixed_paise: params.correctedFixedPaise,
    p_corrected_wallet_paise: params.correctedWalletPaise,
    p_corrected_method: params.correctedMethod,
    p_corrected_reference: params.correctedReference?.trim() || null,
    p_corrected_paid_at: params.correctedPaidAt || null,
    p_reason: params.reason.trim(),
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }
  return data as { payment: PaymentRecord; correction: PaymentCorrectionRecord };
}

export async function initiateRefundAdmin(params: {
  paymentId: string;
  refundAmountPaise: number;
  refundReason: string;
  refundDate?: string;
  refundMethod: 'gateway_refund' | 'upi_transfer' | 'bank_transfer' | 'cash' | 'other';
  refundReference?: string;
}): Promise<{ refund: PaymentRefundRecord }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_manage_refund', {
    p_action: 'initiate',
    p_payment_id: params.paymentId,
    p_refund_amount_paise: params.refundAmountPaise,
    p_refund_reason: params.refundReason.trim(),
    p_refund_date: params.refundDate || null,
    p_refund_method: params.refundMethod,
    p_refund_reference: params.refundReference?.trim() || null,
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }
  return data as { refund: PaymentRefundRecord };
}

export async function updateRefundStatusAdmin(params: {
  refundId: string;
  nextStatus: Exclude<RefundStatus, 'requested_by_admin'>;
  refundReference?: string;
}): Promise<{ refund: PaymentRefundRecord }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_manage_refund', {
    p_action: 'update_status',
    p_refund_id: params.refundId,
    p_next_status: params.nextStatus,
    p_refund_reference: params.refundReference?.trim() || null,
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }
  return data as { refund: PaymentRefundRecord };
}

export async function updateNotificationSettingsAdmin(params: {
  whatsappMode: 'disabled' | 'simulation' | 'cloud_api';
  reminderSchedule: string;
  reminderFrequency: 'once' | 'every_3_days' | 'weekly';
  reminderTime: string;
  excludedStudentIds: string[];
  emailEnabled: boolean;
}): Promise<PortalSettingsRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_update_notification_settings', {
    p_whatsapp_mode: params.whatsappMode,
    p_reminder_schedule: params.reminderSchedule,
    p_reminder_frequency: params.reminderFrequency,
    p_reminder_time: params.reminderTime,
    p_excluded_student_ids: params.excludedStudentIds,
    p_email_enabled: params.emailEnabled,
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }
  return data as PortalSettingsRecord;
}

export async function sendWhatsappRemindersAdmin(params: {
  billingMonth: string;
  targetStudentId?: string | null;
}): Promise<{
  billing_month: string;
  sent_count: number;
  skipped_pending_verification: number;
  mode: string;
}> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_send_whatsapp_reminders', {
    p_billing_month: params.billingMonth,
    p_target_student_id: params.targetStudentId ?? null,
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }
  return data as {
    billing_month: string;
    sent_count: number;
    skipped_pending_verification: number;
    mode: string;
  };
}

export async function fetchMonthlyStatementAdmin(params: {
  studentId: string;
  billingMonth: string;
}): Promise<MonthlyStatementPayload> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('get_monthly_statement_data', {
    p_student_id: params.studentId,
    p_billing_month: params.billingMonth,
  });

  if (error || !data) {
    throw new Error(normalizeAdminError(error));
  }
  return data as MonthlyStatementPayload;
}

export async function onboardStudentAdmin(params: {
  fullName: string;
  studentRollNo: string;
  universityEmail: string;
  hostelBlock?: string;
  program?: string;
}): Promise<{ studentId: string; universityEmail: string; studentRollNo: string }> {
  const supabase = requireSupabase();

  const { data, error } = await supabase.functions.invoke(
    'admin-onboard-student',
    {
      body: params,
    }
  );

  if (error) {
    throw new Error(
      error.message ||
        'Could not reach the student onboarding Edge Function. Ensure it is deployed.'
    );
  }

  if (data?.error) {
    throw new Error(String(data.error));
  }

  return data as {
    studentId: string;
    universityEmail: string;
    studentRollNo: string;
  };
}

export async function bulkReviewReductionBatchesAdmin(params: {
  batchIds: string[];
  decision: 'approved' | 'rejected';
  rejectionReason?: string;
  adminNote?: string;
}): Promise<{
  decision: string;
  succeeded_count: number;
  failed_count: number;
  succeeded_ids: string[];
  failed: Array<{ batch_id: string; error: string }>;
  total_days: number;
  estimated_credit_paise: number;
}> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc(
    'admin_bulk_review_reduction_batches',
    {
      p_batch_ids: params.batchIds,
      p_decision: params.decision,
      p_rejection_reason:
        params.decision === 'rejected'
          ? (params.rejectionReason ?? '').trim()
          : null,
      p_admin_note: params.adminNote?.trim() || null,
    }
  );
  if (error || !data) throw new Error(normalizeAdminError(error));
  return data as {
    decision: string;
    succeeded_count: number;
    failed_count: number;
    succeeded_ids: string[];
    failed: Array<{ batch_id: string; error: string }>;
    total_days: number;
    estimated_credit_paise: number;
  };
}

export async function cancelReductionDatesAdmin(params: {
  requestIds: string[];
  reason: string;
}): Promise<{ cancelled_count: number; cancelled_dates: string[] }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_cancel_reduction_dates', {
    p_request_ids: params.requestIds,
    p_reason: params.reason.trim(),
  });
  if (error || !data) throw new Error(normalizeAdminError(error));
  return data as { cancelled_count: number; cancelled_dates: string[] };
}

export async function resolveAttendanceConflictAdmin(params: {
  conflictId: string;
  action: 'confirm_disqualify' | 'dismiss' | 'request_verification';
  note?: string;
}): Promise<{ disqualified: boolean }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc(
    'admin_resolve_attendance_conflict',
    {
      p_conflict_id: params.conflictId,
      p_action: params.action,
      p_note: params.note?.trim() || null,
    }
  );
  if (error || !data) throw new Error(normalizeAdminError(error));
  return data as { disqualified: boolean };
}

export async function settleMonthReductionsAdmin(params: {
  settlementMonth?: string;
  triggerSource?: 'admin_manual' | 'recovery_retry';
  settleResolvedHolds?: boolean;
}): Promise<{
  already_settled: boolean;
  settlement_month: string;
  credit_destination_month: string;
  eligible_students_count?: number;
  finalized_dates_count?: number;
  held_conflict_dates_count?: number;
  gross_credits_paise?: number;
  capped_applied_credits_paise?: number;
  forfeited_excess_paise?: number;
}> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_settle_month_reductions', {
    p_settlement_month: params.settlementMonth ?? null,
    p_trigger_source: params.triggerSource ?? 'admin_manual',
    p_settle_resolved_holds: params.settleResolvedHolds ?? false,
  });
  if (error || !data) throw new Error(normalizeAdminError(error));
  return data as {
    already_settled: boolean;
    settlement_month: string;
    credit_destination_month: string;
    eligible_students_count?: number;
    finalized_dates_count?: number;
    held_conflict_dates_count?: number;
    gross_credits_paise?: number;
    capped_applied_credits_paise?: number;
    forfeited_excess_paise?: number;
  };
}

export async function runMonthlyCronPipelineAdmin(params?: {
  referenceTs?: string;
  enforceFirstDay?: boolean;
}): Promise<{ status: string; skipped?: boolean; reason?: string; error?: string }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('run_monthly_cron_pipeline', {
    p_reference_ts: params?.referenceTs ?? new Date().toISOString(),
    p_trigger_source: 'recovery_retry',
    p_enforce_first_day: params?.enforceFirstDay ?? false,
  });
  if (error || !data) throw new Error(normalizeAdminError(error));
  return data as { status: string; skipped?: boolean; reason?: string; error?: string };
}

export async function adjustMonthlyAccountAdmin(params: {
  monthlyAccountId: string;
  component: 'fixed_charge' | 'food_wallet';
  adjustmentType: 'credit' | 'debit' | 'reversal' | 'post_close_correction' | 'conflict_resolution';
  amountPaise: number;
  reason: string;
  evidenceNote?: string;
}): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('admin_adjust_monthly_account', {
    p_monthly_account_id: params.monthlyAccountId,
    p_component: params.component,
    p_adjustment_type: params.adjustmentType,
    p_amount_paise: Math.round(params.amountPaise),
    p_reason: params.reason.trim(),
    p_evidence_note: params.evidenceNote?.trim() || null,
  });
  if (error) throw new Error(normalizeAdminError(error));
}

export async function closeBillingMonthAdmin(params: {
  billingMonth: string;
  closingNote?: string;
}): Promise<BillingCycleRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_close_billing_month', {
    p_billing_month: params.billingMonth,
    p_closing_note: params.closingNote?.trim() || null,
  });
  if (error || !data) throw new Error(normalizeAdminError(error));
  return data as BillingCycleRecord;
}

export async function reopenBillingMonthAdmin(params: {
  billingMonth: string;
  reason: string;
}): Promise<BillingCycleRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_reopen_billing_month', {
    p_billing_month: params.billingMonth,
    p_reason: params.reason.trim(),
  });
  if (error || !data) throw new Error(normalizeAdminError(error));
  return data as BillingCycleRecord;
}

export async function fetchBillingReadinessPreviewAdmin(
  billingMonth?: string
): Promise<import('../types/portal').BillingReadinessPreviewPayload> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_preview_monthly_billing_readiness', {
    p_billing_month: billingMonth || null,
  });
  if (error || !data) throw new Error(normalizeAdminError(error));
  return data as import('../types/portal').BillingReadinessPreviewPayload;
}

export async function setFirstAutomatedBillingMonthAdmin(
  billingMonth: string
): Promise<string> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_set_first_automated_billing_month', {
    p_billing_month: billingMonth,
  });
  if (error || !data) throw new Error(normalizeAdminError(error));
  return String(data);
}

export async function fetchKitchenPlanningAdmin(params?: {
  targetDate?: string;
  daysAhead?: number;
}): Promise<KitchenPlanningSummary> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('get_kitchen_planning_summary', {
    p_target_date: params?.targetDate ?? null,
    p_days_ahead: params?.daysAhead ?? 14,
  });
  if (error || !data) throw new Error(normalizeAdminError(error));
  return data as KitchenPlanningSummary;
}

export async function fetchReductionAnalyticsAdmin(params?: {
  fromDate?: string;
  toDate?: string;
}): Promise<ReductionAnalyticsPayload> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('get_reduction_analytics', {
    p_from_date: params?.fromDate ?? null,
    p_to_date: params?.toDate ?? null,
  });
  if (error || !data) throw new Error(normalizeAdminError(error));
  return data as ReductionAnalyticsPayload;
}
