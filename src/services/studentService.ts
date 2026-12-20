import { requireSupabase } from '../lib/supabase';
import {
  getCurrentIstBillingMonth,
  normalizeUpiUtr,
  validatePaymentProofFile,
} from '../domain/finance';
import { preparePaymentImageUpload } from '../utils/imageCompression';
import type {
  BillingCycleRecord,
  MessFeeConfigurationRecord,
  MessRepresentativeRecord,
  MonthlyAccountAdjustmentRecord,
  MonthlyAccountRecord,
  MonthlyStatementPayload,
  MyRepresentativeCollectionsPayload,
  NotificationLogRecord,
  PaymentAttemptRecord,
  PaymentComponent,
  PaymentReceiptRecord,
  PaymentRecord,
  PaymentRefundRecord,
  PortalSettingsRecord,
  PublicReceiptVerificationResult,
  ReductionAttendanceAdjustmentRecord,
  ReductionAttendanceConflictRecord,
  ReductionBlockedDateRecord,
  ReductionCreditLifecycleSummary,
  ReductionModificationHistoryRecord,
  ReductionRequestBatchRecord,
  ReductionRequestRecord,
  RepresentativeBenefitTransactionRecord,
  StudentNotificationRecord,
  WalletTransactionRecord,
} from '../types/portal';

export interface StudentDashboardPayload {
  currentMonthAccount: MonthlyAccountRecord | null;
  allMonthlyAccounts: MonthlyAccountRecord[];
  billingCycles: BillingCycleRecord[];
  reductionRequests: ReductionRequestRecord[];
  reductionBatches: ReductionRequestBatchRecord[];
  blockedDates: ReductionBlockedDateRecord[];
  notifications: StudentNotificationRecord[];
  walletTransactions: WalletTransactionRecord[];
  payments: PaymentRecord[];
  receipts: PaymentReceiptRecord[];
  paymentAttempts: PaymentAttemptRecord[];
  paymentRefunds: PaymentRefundRecord[];
  notificationLogs: NotificationLogRecord[];
  settings: PortalSettingsRecord | null;
  feeConfigurations: MessFeeConfigurationRecord[];
  representativeDesignations: MessRepresentativeRecord[];
  representativeBenefits: RepresentativeBenefitTransactionRecord[];
  attendanceAdjustments: ReductionAttendanceAdjustmentRecord[];
  attendanceConflicts: ReductionAttendanceConflictRecord[];
  reductionModificationHistory: ReductionModificationHistoryRecord[];
  accountAdjustments: MonthlyAccountAdjustmentRecord[];
  creditLifecycleSummary: ReductionCreditLifecycleSummary | null;
}

export interface GatewayOrderInitResponse {
  channel?: 'checkout' | 'dynamic_qr';
  paymentId: string;
  attemptReference?: string;
  orderId?: string;
  qrId?: string;
  qrImageUrl?: string | null;
  qrPayload?: string | null;
  expiresAt?: string | null;
  amountPaise: number;
  currency?: string;
  keyId?: string;
  paymentSessionId?: string;
  provider: string;
  mode: string;
  prefill?: {
    name: string;
    email: string;
  };
}

export function normalizeStudentRpcError(err: unknown): string {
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

  if (lower.includes('deadline passed')) {
    return 'Submission deadline passed: requests must be submitted before 11:59 PM IST on the day preceding your absence.';
  }
  if (lower.includes('already been submitted') || lower.includes('23505')) {
    if (lower.includes('utr') || lower.includes('transaction reference')) {
      return 'This UPI transaction reference (UTR) has already been submitted.';
    }
    return 'You have already submitted a request for this date or cycle.';
  }
  if (lower.includes('accept the mess reduction rules')) {
    return 'You must accept the current mess reduction rules before submitting.';
  }
  if (lower.includes('official upi payment details have not been configured')) {
    return 'Official UPI QR details have not been configured by the Mess Office yet.';
  }
  if (lower.includes('jwt') || lower.includes('not authenticated') || lower.includes('401')) {
    return 'Your session has expired. Please sign in again.';
  }
  if (lower.includes('failed to fetch') || lower.includes('network')) {
    return 'Network error while communicating with the mess portal server.';
  }
  return msg || 'Could not process your request. Please try again.';
}

export async function fetchStudentDashboardData(
  studentId: string
): Promise<StudentDashboardPayload> {
  const supabase = requireSupabase();
  const currentMonth = getCurrentIstBillingMonth();

  const { error: ensureErr } = await supabase.rpc(
    'ensure_my_current_monthly_account'
  );
  if (ensureErr) {
    throw new Error(normalizeStudentRpcError(ensureErr));
  }

  const [
    accountsRes,
    requestsRes,
    batchesRes,
    blockedRes,
    notifRes,
    txRes,
    paymentsRes,
    receiptsRes,
    settingsRes,
    feeConfigsRes,
    repDesignationsRes,
    repBenefitsRes,
    attAdjRes,
    attemptsRes,
    refundsRes,
    notifLogsRes,
    conflictsRes,
    modHistRes,
    acctAdjRes,
    cyclesRes,
    lifecycleRes,
  ] = await Promise.all([
    supabase
      .from('monthly_accounts')
      .select('*')
      .eq('student_id', studentId)
      .order('billing_month', { ascending: false }),
    supabase
      .from('reduction_requests')
      .select('*')
      .eq('student_id', studentId)
      .order('requested_date', { ascending: false }),
    supabase
      .from('reduction_request_batches')
      .select('*')
      .eq('student_id', studentId)
      .order('submitted_at', { ascending: false }),
    supabase
      .from('reduction_blocked_dates')
      .select('*')
      .order('blocked_date', { ascending: true }),
    supabase
      .from('student_notifications')
      .select('*')
      .eq('student_id', studentId)
      .order('created_at', { ascending: false })
      .limit(30),
    supabase
      .from('wallet_transactions')
      .select('*')
      .eq('student_id', studentId)
      .order('created_at', { ascending: false })
      .limit(50),
    supabase
      .from('payments')
      .select('*')
      .eq('student_id', studentId)
      .order('created_at', { ascending: false }),
    supabase
      .from('payment_receipts')
      .select('*')
      .eq('student_id', studentId)
      .order('issued_at', { ascending: false }),
    supabase.from('portal_settings').select('*').eq('id', 1).maybeSingle(),
    supabase
      .from('mess_fee_configurations')
      .select('*')
      .order('effective_from', { ascending: false }),
    supabase
      .from('mess_representatives')
      .select('*')
      .eq('student_id', studentId)
      .order('assigned_at', { ascending: false }),
    supabase
      .from('representative_benefit_transactions')
      .select('*')
      .eq('student_id', studentId)
      .order('created_at', { ascending: false }),
    supabase
      .from('reduction_attendance_adjustments')
      .select('*')
      .eq('student_id', studentId)
      .order('created_at', { ascending: false }),
    supabase
      .from('payment_attempts')
      .select('*')
      .eq('student_id', studentId)
      .order('created_at', { ascending: false })
      .limit(30),
    supabase
      .from('payment_refunds')
      .select('*')
      .eq('student_id', studentId)
      .order('created_at', { ascending: false }),
    supabase
      .from('notification_logs')
      .select('*')
      .eq('student_id', studentId)
      .order('created_at', { ascending: false })
      .limit(40),
    supabase
      .from('reduction_attendance_conflicts')
      .select('*')
      .eq('student_id', studentId)
      .order('attendance_date', { ascending: false }),
    supabase
      .from('reduction_modification_history')
      .select('*')
      .eq('student_id', studentId)
      .order('created_at', { ascending: false })
      .limit(60),
    supabase
      .from('monthly_account_adjustments')
      .select('*')
      .eq('student_id', studentId)
      .order('created_at', { ascending: false }),
    supabase
      .from('billing_cycles')
      .select('*')
      .order('billing_month', { ascending: false }),
    supabase.rpc('get_my_reduction_credit_summary'),
  ]);

  if (accountsRes.error) throw new Error('Failed to load monthly account records.');
  if (requestsRes.error) throw new Error('Failed to load reduction requests.');
  if (txRes.error) throw new Error('Failed to load wallet transaction ledger.');
  if (paymentsRes.error) throw new Error('Failed to load payment records.');
  if (receiptsRes.error) throw new Error('Failed to load digital receipts.');

  const allMonthlyAccounts = (accountsRes.data ?? []) as MonthlyAccountRecord[];
  const currentMonthAccount =
    allMonthlyAccounts.find((a) => a.billing_month === currentMonth) ??
    allMonthlyAccounts[0] ??
    null;

  const allRequests = (requestsRes.data ?? []) as ReductionRequestRecord[];
  const rawBatches = (batchesRes.error ? [] : batchesRes.data ?? []) as ReductionRequestBatchRecord[];
  const requestsByBatch = new Map<string, ReductionRequestRecord[]>();
  for (const r of allRequests) {
    if (r.batch_id) {
      const list = requestsByBatch.get(r.batch_id) ?? [];
      list.push(r);
      requestsByBatch.set(r.batch_id, list);
    }
  }
  const reductionBatches = rawBatches.map((b) => ({
    ...b,
    dates: (requestsByBatch.get(b.id) ?? []).sort((a, c) =>
      a.requested_date.localeCompare(c.requested_date)
    ),
  }));

  return {
    currentMonthAccount,
    allMonthlyAccounts,
    billingCycles: (cyclesRes.error ? [] : cyclesRes.data ?? []) as BillingCycleRecord[],
    reductionRequests: allRequests,
    reductionBatches,
    blockedDates: (blockedRes.error ? [] : blockedRes.data ?? []) as ReductionBlockedDateRecord[],
    notifications: (notifRes.error ? [] : notifRes.data ?? []) as StudentNotificationRecord[],
    walletTransactions: (txRes.data ?? []) as WalletTransactionRecord[],
    payments: (paymentsRes.data ?? []) as PaymentRecord[],
    receipts: (receiptsRes.data ?? []) as PaymentReceiptRecord[],
    paymentAttempts: (attemptsRes.error ? [] : attemptsRes.data ?? []) as PaymentAttemptRecord[],
    paymentRefunds: (refundsRes.error ? [] : refundsRes.data ?? []) as PaymentRefundRecord[],
    notificationLogs: (notifLogsRes.error ? [] : notifLogsRes.data ?? []) as NotificationLogRecord[],
    settings: (settingsRes.data as PortalSettingsRecord | null) ?? null,
    feeConfigurations: (
      feeConfigsRes.error ? [] : feeConfigsRes.data ?? []
    ) as MessFeeConfigurationRecord[],
    representativeDesignations: (
      repDesignationsRes.error ? [] : repDesignationsRes.data ?? []
    ) as MessRepresentativeRecord[],
    representativeBenefits: (
      repBenefitsRes.error ? [] : repBenefitsRes.data ?? []
    ) as RepresentativeBenefitTransactionRecord[],
    attendanceAdjustments: (
      attAdjRes.error ? [] : attAdjRes.data ?? []
    ) as ReductionAttendanceAdjustmentRecord[],
    attendanceConflicts: (
      conflictsRes.error ? [] : conflictsRes.data ?? []
    ) as ReductionAttendanceConflictRecord[],
    reductionModificationHistory: (
      modHistRes.error ? [] : modHistRes.data ?? []
    ) as ReductionModificationHistoryRecord[],
    accountAdjustments: (
      acctAdjRes.error ? [] : acctAdjRes.data ?? []
    ) as MonthlyAccountAdjustmentRecord[],
    creditLifecycleSummary:
      lifecycleRes.error || !lifecycleRes.data
        ? null
        : (lifecycleRes.data as ReductionCreditLifecycleSummary),
  };
}

export async function submitDateRangeReductionRequest(params: {
  fromDate: string;
  toDate: string;
  reason?: string;
  rulesVersion: string;
  rulesAccepted: boolean;
}): Promise<{
  batch: ReductionRequestBatchRecord;
  dates: ReductionRequestRecord[];
}> {
  const supabase = requireSupabase();

  const { data, error } = await supabase.rpc(
    'submit_date_range_reduction_request',
    {
      p_from_date: params.fromDate,
      p_to_date: params.toDate,
      p_reason: params.reason?.trim() || null,
      p_rules_version: params.rulesVersion,
      p_rules_accepted: params.rulesAccepted,
    }
  );

  if (error || !data) {
    throw new Error(normalizeStudentRpcError(error));
  }

  return data as {
    batch: ReductionRequestBatchRecord;
    dates: ReductionRequestRecord[];
  };
}

export async function requestReductionCancellation(params: {
  batchId: string;
  reason?: string;
}): Promise<ReductionRequestBatchRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc(
    'student_request_reduction_cancellation',
    {
      p_batch_id: params.batchId,
      p_reason: params.reason?.trim() || null,
    }
  );

  if (error || !data) {
    throw new Error(normalizeStudentRpcError(error));
  }

  return data as ReductionRequestBatchRecord;
}

export async function cancelFutureReductionDatesStudent(params: {
  requestIds: string[];
  reason?: string;
}): Promise<{
  cancelled_count: number;
  cancelled_dates: string[];
  cancelled_credit_paise: number;
}> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('student_cancel_reduction_dates', {
    p_request_ids: params.requestIds,
    p_reason: params.reason?.trim() || null,
  });

  if (error || !data) {
    throw new Error(normalizeStudentRpcError(error));
  }

  return data as {
    cancelled_count: number;
    cancelled_dates: string[];
    cancelled_credit_paise: number;
  };
}

export async function markStudentNotificationsRead(
  notificationIds: string[]
): Promise<void> {
  if (notificationIds.length === 0) return;
  const supabase = requireSupabase();
  const { error } = await supabase
    .from('student_notifications')
    .update({ is_read: true })
    .in('id', notificationIds);
  if (error) {
    throw new Error(normalizeStudentRpcError(error));
  }
}

export async function submitStudentReductionRequest(params: {
  requestedDate: string;
  reason: string;
  rulesVersion: string;
  rulesAccepted: boolean;
}): Promise<ReductionRequestRecord> {
  const supabase = requireSupabase();

  const { data, error } = await supabase.rpc('submit_reduction_request', {
    p_requested_date: params.requestedDate,
    p_reason: params.reason.trim(),
    p_rules_version: params.rulesVersion,
    p_rules_accepted: params.rulesAccepted,
  });

  if (error || !data) {
    throw new Error(normalizeStudentRpcError(error));
  }

  return data as ReductionRequestRecord;
}

export async function initiateDynamicUpiQrAttempt(params: {
  monthlyAccountId: string;
  paymentComponent: PaymentComponent;
}): Promise<{
  payment: PaymentRecord;
  attempt_reference: string;
  qr_payload: string | null;
  qr_image_url: string | null;
  reused: boolean;
}> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('student_initiate_upi_qr_attempt', {
    p_monthly_account_id: params.monthlyAccountId,
    p_payment_component: params.paymentComponent,
  });

  if (error || !data) {
    throw new Error(normalizeStudentRpcError(error));
  }

  return data as {
    payment: PaymentRecord;
    attempt_reference: string;
    qr_payload: string | null;
    qr_image_url: string | null;
    reused: boolean;
  };
}

export async function cancelInitiatedPaymentAttempt(
  paymentId: string
): Promise<PaymentRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('student_cancel_initiated_payment', {
    p_payment_id: paymentId,
  });

  if (error || !data) {
    throw new Error(normalizeStudentRpcError(error));
  }
  return data as PaymentRecord;
}

export async function submitUpiQrPayment(params: {
  studentId: string;
  monthlyAccountId: string;
  upiUtr: string;
  proofFile?: File | null;
  paymentComponent?: PaymentComponent;
  paymentId?: string;
  channelMethod?: 'bank_qr' | 'rep_qr' | 'cc_qr';
  submittedAmountPaise?: number;
  paidAt?: string;
  representativeId?: string;
  centralAccountId?: string;
  idempotencyKey?: string;
  studentRemarks?: string;
}): Promise<PaymentRecord> {
  const supabase = requireSupabase();
  let proofStoragePath: string | null = null;

  if (params.proofFile) {
    const fileErr = validatePaymentProofFile(params.proofFile);
    if (fileErr) {
      throw new Error(fileErr);
    }
    const preparedFile = await preparePaymentImageUpload(params.proofFile);
    const ext = preparedFile.name.split('.').pop()?.toLowerCase() ?? 'jpg';
    const safeExt = ['png', 'jpg', 'jpeg', 'webp'].includes(ext) ? ext : 'jpg';
    const objectPath = `${params.studentId}/${params.monthlyAccountId}-${Date.now()}.${safeExt}`;

    const { error: uploadErr } = await supabase.storage
      .from('payment-proofs')
      .upload(objectPath, preparedFile, {
        cacheControl: '3600',
        upsert: false,
      });

    if (uploadErr) {
      throw new Error(
        `Could not upload payment proof: ${uploadErr.message}`
      );
    }
    proofStoragePath = objectPath;
  }

  const { data, error } = await supabase.rpc('submit_upi_qr_payment', {
    p_monthly_account_id: params.monthlyAccountId,
    p_upi_utr: normalizeUpiUtr(params.upiUtr),
    p_proof_storage_path: proofStoragePath,
    p_payment_component: params.paymentComponent ?? 'both',
    p_payment_id: params.paymentId ?? null,
    p_channel_method: params.channelMethod ?? 'bank_qr',
    p_submitted_amount_paise: params.submittedAmountPaise ?? null,
    p_paid_at: params.paidAt ?? new Date().toISOString(),
    p_representative_id: params.representativeId ?? null,
    p_central_account_id: params.centralAccountId ?? null,
    p_idempotency_key: params.idempotencyKey ?? null,
    p_student_remarks: params.studentRemarks?.trim() || null,
  });

  if (error || !data) {
    throw new Error(normalizeStudentRpcError(error));
  }

  return data as PaymentRecord;
}

export async function studentResubmitCorrectedPayment(params: {
  studentId: string;
  monthlyAccountId: string;
  paymentId: string;
  upiUtr: string;
  proofFile?: File | null;
  submittedAmountPaise?: number;
  paidAt?: string;
  studentRemarks?: string;
}): Promise<PaymentRecord> {
  const supabase = requireSupabase();
  let proofStoragePath: string | null = null;

  if (params.proofFile) {
    const fileErr = validatePaymentProofFile(params.proofFile);
    if (fileErr) {
      throw new Error(fileErr);
    }
    const preparedFile = await preparePaymentImageUpload(params.proofFile);
    const ext = preparedFile.name.split('.').pop()?.toLowerCase() ?? 'jpg';
    const safeExt = ['png', 'jpg', 'jpeg', 'webp'].includes(ext) ? ext : 'jpg';
    const objectPath = `${params.studentId}/${params.monthlyAccountId}-corr-${Date.now()}.${safeExt}`;

    const { error: uploadErr } = await supabase.storage
      .from('payment-proofs')
      .upload(objectPath, preparedFile, {
        cacheControl: '3600',
        upsert: false,
      });

    if (uploadErr) {
      throw new Error(`Could not upload updated payment proof: ${uploadErr.message}`);
    }
    proofStoragePath = objectPath;
  }

  const { data, error } = await supabase.rpc('student_resubmit_corrected_payment', {
    p_payment_id: params.paymentId,
    p_upi_utr: normalizeUpiUtr(params.upiUtr),
    p_proof_storage_path: proofStoragePath,
    p_paid_at: params.paidAt ?? new Date().toISOString(),
    p_student_remarks: params.studentRemarks?.trim() || null,
  });

  if (error || !data) {
    throw new Error(normalizeStudentRpcError(error));
  }
  return data as PaymentRecord;
}

export async function publicVerifyMessReceipt(
  token: string
): Promise<PublicReceiptVerificationResult> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('public_verify_mess_receipt', {
    p_verification_token: token.trim(),
  });
  if (error || !data) {
    const rawMsg = normalizeStudentRpcError(error);
    if (/schema cache|PGRST202|Could not find the function/i.test(rawMsg)) {
      throw new Error(
        'Public receipt verification is awaiting database activation (Migration 0018). Please contact the Mess Office or verify again shortly.'
      );
    }
    throw new Error(rawMsg);
  }
  return data as PublicReceiptVerificationResult;
}

export async function fetchMyRepresentativeCollections(): Promise<MyRepresentativeCollectionsPayload> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('get_my_representative_collections');
  if (error || !data) {
    return {
      is_representative: false,
      representatives: [],
      payments: [],
      settlements: [],
    };
  }
  return data as MyRepresentativeCollectionsPayload;
}

export async function createOnlinePaymentOrder(
  monthlyAccountId: string,
  paymentComponent: PaymentComponent = 'both',
  channel: 'checkout' | 'dynamic_qr' = 'checkout'
): Promise<GatewayOrderInitResponse> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.functions.invoke(
    'create-payment-order',
    {
      body: { monthlyAccountId, paymentComponent, channel },
    }
  );

  if (error) {
    throw new Error(
      error.message || 'Could not create online payment order on server.'
    );
  }
  if (data?.error) {
    throw new Error(String(data.error));
  }
  return data as GatewayOrderInitResponse;
}

export async function verifyOnlinePaymentCallback(params: {
  orderId: string;
  paymentId?: string;
  signature?: string;
  outcome?: 'verify' | 'failed' | 'cancelled' | 'reconcile';
  failureReason?: string;
}): Promise<{ status: string; gatewayStatus?: string; receipt?: PaymentReceiptRecord | null }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.functions.invoke('verify-payment', {
    body: params,
  });

  if (error) {
    throw new Error(error.message || 'Payment verification failed.');
  }
  if (data?.error) {
    throw new Error(String(data.error));
  }
  return data as { status: string; gatewayStatus?: string; receipt?: PaymentReceiptRecord | null };
}

export async function fetchMonthlyStatementData(params: {
  studentId: string;
  billingMonth: string;
}): Promise<MonthlyStatementPayload> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('get_monthly_statement_data', {
    p_student_id: params.studentId,
    p_billing_month: params.billingMonth,
  });

  if (error || !data) {
    throw new Error(normalizeStudentRpcError(error));
  }
  return data as MonthlyStatementPayload;
}

export async function getSignedPaymentProofUrl(
  storagePath: string
): Promise<string> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.storage
    .from('payment-proofs')
    .createSignedUrl(storagePath, 300);

  if (error || !data?.signedUrl) {
    throw new Error('Could not generate secure URL for payment proof.');
  }
  return data.signedUrl;
}
