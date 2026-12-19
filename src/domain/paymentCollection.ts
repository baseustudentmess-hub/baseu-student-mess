import type {
  AdminPaymentView,
  BatchRecord,
  CentralCollectionAccountRecord,
  ComponentMethodRules,
  MonthlyAccountRecord,
  PaymentChannelMethod,
  PaymentComponent,
  PaymentReceiptRecord,
  PaymentRecord,
  PaymentRepresentativeRecord,
  PortalSettingsRecord,
  ProfileRecord,
  RepresentativeSettlementRecord,
} from '../types/portal';
import {
  formatINR,
  formatPaymentMethodLabel,
  formatPaymentStatusLabel,
  formatShortDate,
  getEffectivePaymentSnapshot,
  sanitizeCsvCell,
} from './finance';

export const DEFAULT_COMPONENT_METHOD_RULES: ComponentMethodRules = {
  fixed_only: { gateway: true, bank_qr: true, rep_qr: true },
  wallet_only: { gateway: true, bank_qr: true, rep_qr: true },
  both: { gateway: true, bank_qr: true, rep_qr: true },
};

export function resolveStudentPaymentVisibility(params: {
  settings: PortalSettingsRecord | null;
  component: PaymentComponent;
  studentBatchId: string | null;
  representatives: PaymentRepresentativeRecord[];
  centralAccounts: CentralCollectionAccountRecord[];
}): {
  gatewayVisible: boolean;
  bankQrVisible: boolean;
  repQrSectionVisible: boolean;
  batchRepresentatives: PaymentRepresentativeRecord[];
  centralAccounts: CentralCollectionAccountRecord[];
} {
  const { settings, component, studentBatchId, representatives, centralAccounts } = params;
  const rules = settings?.component_method_rules ?? DEFAULT_COMPONENT_METHOD_RULES;
  const compRule = rules[component] ?? { gateway: true, bank_qr: true, rep_qr: true };

  const gatewayEnabled =
    settings?.gateway_enabled ??
    (settings?.payment_gateway_mode !== undefined &&
      settings.payment_gateway_mode !== 'unconfigured');
  const bankQrEnabled =
    settings?.bank_qr_enabled ??
    Boolean(
      settings?.official_upi_id ||
        settings?.official_upi_qr_url ||
        settings?.bank_qr_storage_path
    );
  const repQrEnabled = settings?.rep_qr_enabled ?? true;

  const gatewayVisible = Boolean(gatewayEnabled && compRule.gateway !== false);
  const bankQrVisible = Boolean(bankQrEnabled && compRule.bank_qr !== false);
  const repQrMasterVisible = Boolean(repQrEnabled && compRule.rep_qr !== false);

  const batchRepresentatives = repQrMasterVisible && studentBatchId
    ? representatives
        .filter((r) => r.is_active && r.batch_id === studentBatchId)
        .sort((a, b) => a.slot_number - b.slot_number)
    : [];

  const activeCentralAccounts = repQrMasterVisible
    ? centralAccounts
        .filter((c) => c.is_active)
        .sort((a, b) =>
          a.display_order !== b.display_order
            ? a.display_order - b.display_order
            : a.slot_number - b.slot_number
        )
    : [];

  return {
    gatewayVisible,
    bankQrVisible,
    repQrSectionVisible:
      repQrMasterVisible &&
      (batchRepresentatives.length > 0 || activeCentralAccounts.length > 0),
    batchRepresentatives,
    centralAccounts: activeCentralAccounts,
  };
}

export function resolvePaymentChannelKind(p: PaymentRecord): PaymentChannelMethod {
  if (p.payment_channel_method) return p.payment_channel_method;
  if (p.central_account_id || p.payment_method === 'cc_qr') return 'cc_qr';
  if (p.representative_id || p.payment_method === 'rep_qr') return 'rep_qr';
  if (
    p.payment_method === 'razorpay_online' ||
    p.payment_method === 'cashfree_online' ||
    p.payment_method === 'payu_online' ||
    p.payment_method === 'dynamic_upi_qr'
  ) {
    return 'gateway';
  }
  if (p.payment_method === 'upi_qr' || p.payment_method === 'bank_qr' || p.payment_method === 'upi') {
    return 'bank_qr';
  }
  return 'manual';
}

export function formatFeeCategoryLabel(comp?: PaymentComponent | null): string {
  switch (comp) {
    case 'fixed_only':
      return 'Fixed Charges';
    case 'wallet_only':
      return 'Meal Wallet';
    case 'both':
    default:
      return 'Both (Fixed + Meal Wallet)';
  }
}

export function formatChannelLabel(p: PaymentRecord): string {
  if (p.payment_source_label) return p.payment_source_label;
  switch (resolvePaymentChannelKind(p)) {
    case 'gateway':
      return 'Payment Gateway';
    case 'bank_qr':
      return 'Direct Bank QR';
    case 'rep_qr':
      return 'Batch Representative QR';
    case 'cc_qr':
      return 'CC — Central Collection';
    case 'manual':
    default:
      return formatPaymentMethodLabel(p.payment_method);
  }
}

export function detectDuplicateUtrs(payments: PaymentRecord[]): Set<string> {
  const counts = new Map<string, number>();
  for (const p of payments) {
    if (!p.upi_utr) continue;
    if (p.payment_status === 'failed' || p.payment_status === 'cancelled' || p.payment_status === 'rejected') {
      continue;
    }
    const key = p.upi_utr.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const dupes = new Set<string>();
  for (const [utr, count] of counts.entries()) {
    if (count > 1) dupes.add(utr);
  }
  // Also include any DB-flagged payments
  for (const p of payments) {
    if (p.duplicate_utr_flag && p.upi_utr) {
      dupes.add(p.upi_utr.trim().toLowerCase());
    }
  }
  return dupes;
}

export function isVerifiedSettledPayment(p: PaymentRecord): boolean {
  return p.payment_status === 'verified' || p.payment_status === 'partially_refunded';
}

export interface CollectionCentreMetrics {
  totalExpectedPaise: number;
  totalReceivedPaise: number;
  gatewayCollectionsPaise: number;
  bankQrCollectionsPaise: number;
  repCollectionsPaise: number;
  ccCollectionsPaise: number;
  ccAccount1Paise: number;
  ccAccount2Paise: number;
  ccTotalSubmissions: number;
  ccApprovedCount: number;
  ccPendingCount: number;
  ccRejectedCount: number;
  pendingVerificationPaise: number;
  pendingVerificationCount: number;
  approvedSubmissionsCount: number;
  rejectedSubmissionsCount: number;
  outstandingFeesPaise: number;
}

export function computeCollectionCentreMetrics(params: {
  payments: AdminPaymentView[];
  monthlyAccounts: MonthlyAccountRecord[];
  centralAccounts: CentralCollectionAccountRecord[];
  selectedMonth?: string;
}): CollectionCentreMetrics {
  const { payments, monthlyAccounts, centralAccounts, selectedMonth } = params;
  const scopedAccounts = selectedMonth
    ? monthlyAccounts.filter((a) => a.billing_month === selectedMonth)
    : monthlyAccounts;

  const totalExpectedPaise = scopedAccounts.reduce(
    (sum, a) => sum + Math.max(0, a.amount_payable_paise),
    0
  );

  const scopedPayments = selectedMonth
    ? payments.filter(
        (p) => !p.monthly_account?.billing_month || p.monthly_account.billing_month === selectedMonth
      )
    : payments;

  const ccSlot1Id = centralAccounts.find((c) => c.slot_number === 1)?.id;
  const ccSlot2Id = centralAccounts.find((c) => c.slot_number === 2)?.id;

  let totalReceivedPaise = 0;
  let gatewayCollectionsPaise = 0;
  let bankQrCollectionsPaise = 0;
  let repCollectionsPaise = 0;
  let ccCollectionsPaise = 0;
  let ccAccount1Paise = 0;
  let ccAccount2Paise = 0;
  let ccTotalSubmissions = 0;
  let ccApprovedCount = 0;
  let ccPendingCount = 0;
  let ccRejectedCount = 0;
  let pendingVerificationPaise = 0;
  let pendingVerificationCount = 0;
  let approvedSubmissionsCount = 0;
  let rejectedSubmissionsCount = 0;

  for (const p of scopedPayments) {
    const snap = getEffectivePaymentSnapshot(p);
    const kind = resolvePaymentChannelKind(p);
    const netPaid = Math.max(0, snap.amountPaise - (p.refunded_paise ?? 0));

    if (kind === 'cc_qr') {
      ccTotalSubmissions += 1;
      if (isVerifiedSettledPayment(p)) ccApprovedCount += 1;
      else if (p.payment_status === 'pending_verification') ccPendingCount += 1;
      else if (p.payment_status === 'rejected') ccRejectedCount += 1;
    }

    if (p.payment_status === 'pending_verification') {
      pendingVerificationPaise += p.amount_paise;
      pendingVerificationCount += 1;
    } else if (p.payment_status === 'rejected') {
      rejectedSubmissionsCount += 1;
    } else if (isVerifiedSettledPayment(p)) {
      approvedSubmissionsCount += 1;
      totalReceivedPaise += netPaid;
      if (kind === 'gateway') gatewayCollectionsPaise += netPaid;
      else if (kind === 'bank_qr') bankQrCollectionsPaise += netPaid;
      else if (kind === 'rep_qr') repCollectionsPaise += netPaid;
      else if (kind === 'cc_qr') {
        ccCollectionsPaise += netPaid;
        if (ccSlot1Id && p.central_account_id === ccSlot1Id) ccAccount1Paise += netPaid;
        else if (ccSlot2Id && p.central_account_id === ccSlot2Id) ccAccount2Paise += netPaid;
      }
    }
  }

  const outstandingFeesPaise = scopedAccounts.reduce((sum, a) => {
    const paid = (a.fixed_paid_paise ?? 0) + (a.wallet_paid_paise ?? 0);
    return sum + Math.max(0, a.amount_payable_paise - paid);
  }, 0);

  return {
    totalExpectedPaise,
    totalReceivedPaise,
    gatewayCollectionsPaise,
    bankQrCollectionsPaise,
    repCollectionsPaise,
    ccCollectionsPaise,
    ccAccount1Paise,
    ccAccount2Paise,
    ccTotalSubmissions,
    ccApprovedCount,
    ccPendingCount,
    ccRejectedCount,
    pendingVerificationPaise,
    pendingVerificationCount,
    approvedSubmissionsCount,
    rejectedSubmissionsCount,
    outstandingFeesPaise,
  };
}

export interface RepresentativeCollectionRow {
  representative: PaymentRepresentativeRecord;
  batchName: string;
  totalSubmittedPaise: number;
  approvedPaise: number;
  pendingPaise: number;
  submittedCount: number;
  approvedCount: number;
  pendingCount: number;
}

export function computeRepresentativeCollectionsTable(params: {
  representatives: PaymentRepresentativeRecord[];
  batches: BatchRecord[];
  payments: AdminPaymentView[];
}): RepresentativeCollectionRow[] {
  const { representatives, batches, payments } = params;
  const batchById = new Map(batches.map((b) => [b.id, b]));

  return representatives
    .map((rep) => {
      const repPayments = payments.filter((p) => p.representative_id === rep.id);
      let totalSubmittedPaise = 0;
      let approvedPaise = 0;
      let pendingPaise = 0;
      let approvedCount = 0;
      let pendingCount = 0;

      for (const p of repPayments) {
        if (p.payment_status === 'initiated' || p.payment_status === 'cancelled') continue;
        totalSubmittedPaise += p.amount_paise;
        if (isVerifiedSettledPayment(p)) {
          const snap = getEffectivePaymentSnapshot(p);
          approvedPaise += Math.max(0, snap.amountPaise - (p.refunded_paise ?? 0));
          approvedCount += 1;
        } else if (p.payment_status === 'pending_verification') {
          pendingPaise += p.amount_paise;
          pendingCount += 1;
        }
      }

      return {
        representative: rep,
        batchName: batchById.get(rep.batch_id)?.name ?? 'Batch',
        totalSubmittedPaise,
        approvedPaise,
        pendingPaise,
        submittedCount: repPayments.length,
        approvedCount,
        pendingCount,
      };
    })
    .sort((a, b) =>
      a.batchName !== b.batchName
        ? a.batchName.localeCompare(b.batchName)
        : a.representative.slot_number - b.representative.slot_number
    );
}

export interface BatchCollectionRow {
  batchId: string;
  batchName: string;
  studentCount: number;
  expectedPaise: number;
  approvedCollectedPaise: number;
  pendingPaise: number;
  outstandingPaise: number;
}

export function computeBatchCollectionsSummary(params: {
  batches: BatchRecord[];
  students: ProfileRecord[];
  monthlyAccounts: MonthlyAccountRecord[];
  payments: AdminPaymentView[];
  selectedMonth?: string;
}): BatchCollectionRow[] {
  const { batches, students, monthlyAccounts, payments, selectedMonth } = params;
  const studentMap = new Map(students.map((s) => [s.id, s]));
  const batchById = new Map(batches.map((b) => [b.id, b]));
  const rowsMap = new Map<string, BatchCollectionRow>();

  const ensureRow = (id: string, name: string) => {
    let row = rowsMap.get(id);
    if (!row) {
      row = {
        batchId: id,
        batchName: name,
        studentCount: 0,
        expectedPaise: 0,
        approvedCollectedPaise: 0,
        pendingPaise: 0,
        outstandingPaise: 0,
      };
      rowsMap.set(id, row);
    }
    return row;
  };

  for (const s of students) {
    if (s.role !== 'student') continue;
    const bId = s.batch_id ?? 'unassigned';
    const bName = (s.batch_id && batchById.get(s.batch_id)?.name) || 'Unassigned';
    ensureRow(bId, bName).studentCount += 1;
  }

  for (const a of monthlyAccounts) {
    if (selectedMonth && a.billing_month !== selectedMonth) continue;
    const s = studentMap.get(a.student_id);
    const bId = s?.batch_id ?? 'unassigned';
    const bName = (s?.batch_id && batchById.get(s.batch_id)?.name) || 'Unassigned';
    const row = ensureRow(bId, bName);
    row.expectedPaise += a.amount_payable_paise;
    const paid = (a.fixed_paid_paise ?? 0) + (a.wallet_paid_paise ?? 0);
    row.outstandingPaise += Math.max(0, a.amount_payable_paise - paid);
  }

  for (const p of payments) {
    if (selectedMonth && p.monthly_account?.billing_month !== selectedMonth) continue;
    const s = studentMap.get(p.student_id);
    const bId = p.batch_id_snapshot ?? s?.batch_id ?? 'unassigned';
    const bName =
      p.batch_name_snapshot ??
      ((s?.batch_id && batchById.get(s.batch_id)?.name) || 'Unassigned');
    const row = ensureRow(bId, bName);
    if (isVerifiedSettledPayment(p)) {
      const snap = getEffectivePaymentSnapshot(p);
      row.approvedCollectedPaise += Math.max(0, snap.amountPaise - (p.refunded_paise ?? 0));
    } else if (p.payment_status === 'pending_verification') {
      row.pendingPaise += p.amount_paise;
    }
  }

  return Array.from(rowsMap.values()).sort((a, b) =>
    a.batchName.localeCompare(b.batchName)
  );
}

export type PaymentReportType =
  | 'all_payments'
  | 'gateway_payments'
  | 'bank_qr_payments'
  | 'representative_payments'
  | 'cc_payments'
  | 'batch_wise'
  | 'individual_representative'
  | 'pending_verification'
  | 'approved_payments'
  | 'rejected_payments'
  | 'outstanding_fees'
  | 'corrections_reversals'
  | 'rep_settlements'
  | 'receipt_register';

export interface PaymentReportRow {
  paymentId: string;
  studentId: string;
  studentName: string;
  registrationNumber: string;
  batch: string;
  batchId: string;
  feeCategory: string;
  componentKey: PaymentComponent;
  amountPaise: number;
  amountInr: number;
  paymentMethod: string;
  channelKind: PaymentChannelMethod;
  representativeName: string;
  representativeId: string;
  centralAccountId: string;
  representativeUpiId: string;
  utrNumber: string;
  gatewayTransactionId: string;
  paymentDate: string;
  paymentDateIso: string;
  verificationStatus: string;
  rawStatus: string;
  verifiedBy: string;
  verificationDate: string;
  proofStoragePath: string | null;
}

export function buildPaymentReportRows(params: {
  payments: AdminPaymentView[];
  students: ProfileRecord[];
  batches: BatchRecord[];
  representatives: PaymentRepresentativeRecord[];
  centralAccounts: CentralCollectionAccountRecord[];
}): PaymentReportRow[] {
  const { payments, students, batches, representatives, centralAccounts } = params;
  const studentMap = new Map(students.map((s) => [s.id, s]));
  const batchById = new Map(batches.map((b) => [b.id, b]));
  const repById = new Map(representatives.map((r) => [r.id, r]));
  const ccById = new Map(centralAccounts.map((c) => [c.id, c]));

  return payments.map((p) => {
    const snap = getEffectivePaymentSnapshot(p);
    const st = studentMap.get(p.student_id);
    const batchId = p.batch_id_snapshot ?? st?.batch_id ?? '';
    const batchName =
      p.batch_name_snapshot ??
      ((batchId && batchById.get(batchId)?.name) || st?.academic_year || 'Unassigned');
    const rep = p.representative_id ? repById.get(p.representative_id) : undefined;
    const cc = p.central_account_id ? ccById.get(p.central_account_id) : undefined;
    const adminVerifier = p.verified_by ? studentMap.get(p.verified_by) : undefined;
    const effectivePaidAt = p.effective_paid_at ?? p.paid_at ?? p.user_submitted_paid_at ?? p.created_at;

    return {
      paymentId: p.id,
      studentId: p.student_id,
      studentName: p.student?.full_name ?? st?.full_name ?? 'Student',
      registrationNumber:
        p.student?.student_roll_no ?? st?.student_roll_no ?? '—',
      batch: batchName,
      batchId,
      feeCategory: formatFeeCategoryLabel(snap.component),
      componentKey: snap.component,
      amountPaise: snap.amountPaise,
      amountInr: Number((snap.amountPaise / 100).toFixed(2)),
      paymentMethod: formatChannelLabel(p),
      channelKind: resolvePaymentChannelKind(p),
      representativeName:
        rep?.full_name ??
        (cc ? `${cc.display_name} (CC ${cc.slot_number})` : p.recipient_label_snapshot ?? '—'),
      representativeId: p.representative_id ?? '',
      centralAccountId: p.central_account_id ?? '',
      representativeUpiId:
        rep?.upi_id ?? cc?.upi_id ?? p.recipient_upi_snapshot ?? '—',
      utrNumber: p.upi_utr ?? p.effective_reference ?? '—',
      gatewayTransactionId: p.gateway_payment_id ?? p.gateway_order_id ?? '—',
      paymentDate: effectivePaidAt ? formatShortDate(effectivePaidAt) : '—',
      paymentDateIso: effectivePaidAt ? String(effectivePaidAt).slice(0, 10) : '',
      verificationStatus: formatPaymentStatusLabel(p.payment_status),
      rawStatus: p.payment_status,
      verifiedBy:
        adminVerifier?.full_name ??
        (p.verified_by ? p.verified_by.slice(0, 8) : p.payment_status === 'verified' ? 'Gateway Webhook' : '—'),
      verificationDate: p.verified_at ? formatShortDate(p.verified_at) : '—',
      proofStoragePath: p.proof_storage_path ?? null,
    };
  });
}

export const REQUIRED_EXPORT_HEADERS = [
  'Student Name',
  'Registration Number',
  'Batch',
  'Fee Category',
  'Amount',
  'Payment Method',
  'Representative Name',
  'Representative UPI ID',
  'UTR Number',
  'Gateway Transaction ID',
  'Payment Date',
  'Verification Status',
  'Verified By',
  'Verification Date',
];

export function buildPaymentReportCsv(params: {
  title: string;
  rows: PaymentReportRow[];
  generatedAt?: Date;
}): string {
  const { title, rows, generatedAt = new Date() } = params;
  const totalPaise = rows.reduce((s, r) => s + r.amountPaise, 0);
  const approvedPaise = rows
    .filter((r) => r.rawStatus === 'verified' || r.rawStatus === 'partially_refunded')
    .reduce((s, r) => s + r.amountPaise, 0);

  const lines: string[] = [
    [sanitizeCsvCell(`BASE University — Student-Run Mess Committee: ${title}`)].join(','),
    [
      sanitizeCsvCell('Generated Date'),
      sanitizeCsvCell(formatShortDate(generatedAt.toISOString())),
      sanitizeCsvCell('Total Records'),
      sanitizeCsvCell(rows.length),
      sanitizeCsvCell('Total Amount'),
      sanitizeCsvCell(formatINR(totalPaise)),
      sanitizeCsvCell('Approved Amount'),
      sanitizeCsvCell(formatINR(approvedPaise)),
    ].join(','),
    '',
    REQUIRED_EXPORT_HEADERS.map(sanitizeCsvCell).join(','),
  ];

  for (const r of rows) {
    lines.push(
      [
        r.studentName,
        r.registrationNumber,
        r.batch,
        r.feeCategory,
        r.amountInr.toFixed(2),
        r.paymentMethod,
        r.representativeName,
        r.representativeUpiId,
        r.utrNumber,
        r.gatewayTransactionId,
        r.paymentDate,
        r.verificationStatus,
        r.verifiedBy,
        r.verificationDate,
      ]
        .map(sanitizeCsvCell)
        .join(',')
    );
  }

  return lines.join('\r\n');
}

export interface RepresentativeSettlementSummaryRow {
  representativeId: string;
  fullName: string;
  regNo: string;
  upiId: string;
  batchId: string;
  batchName: string;
  verifiedCollectedPaise: number;
  pendingCollectedPaise: number;
  settledVerifiedPaise: number;
  settledPendingVerificationPaise: number;
  remainingBalancePaise: number;
  disputedCount: number;
}

export function computeRepresentativeSettlementSummary(params: {
  representatives: PaymentRepresentativeRecord[];
  batches: BatchRecord[];
  payments: AdminPaymentView[];
  settlements: RepresentativeSettlementRecord[];
}): RepresentativeSettlementSummaryRow[] {
  const { representatives, batches, payments, settlements } = params;
  const batchById = new Map(batches.map((b) => [b.id, b]));
  return representatives
    .map((rep) => {
      const repPayments = payments.filter((p) => p.representative_id === rep.id);
      const verifiedCollectedPaise = repPayments
        .filter((p) => isVerifiedSettledPayment(p))
        .reduce(
          (sum, p) => sum + Math.max(0, getEffectivePaymentSnapshot(p).amountPaise - (p.refunded_paise ?? 0)),
          0
        );
      const pendingCollectedPaise = repPayments
        .filter((p) => p.payment_status === 'pending_verification')
        .reduce((sum, p) => sum + p.amount_paise, 0);

      const repSettlements = settlements.filter((s) => s.representative_id === rep.id);
      const settledVerifiedPaise = repSettlements
        .filter((s) => s.reconciliation_status === 'verified')
        .reduce((sum, s) => sum + s.amount_paise, 0);
      const settledPendingVerificationPaise = repSettlements
        .filter((s) => s.reconciliation_status === 'recorded')
        .reduce((sum, s) => sum + s.amount_paise, 0);
      const disputedCount = repSettlements.filter(
        (s) => s.reconciliation_status === 'disputed'
      ).length;

      return {
        representativeId: rep.id,
        fullName: rep.full_name,
        regNo: rep.reg_no,
        upiId: rep.upi_id,
        batchId: rep.batch_id,
        batchName: batchById.get(rep.batch_id)?.name ?? 'Batch',
        verifiedCollectedPaise,
        pendingCollectedPaise,
        settledVerifiedPaise,
        settledPendingVerificationPaise,
        remainingBalancePaise: Math.max(0, verifiedCollectedPaise - settledVerifiedPaise),
        disputedCount,
      };
    })
    .sort((a, b) => a.batchName.localeCompare(b.batchName) || a.fullName.localeCompare(b.fullName));
}

export function buildTabularCsv(params: {
  title: string;
  headers: string[];
  rows: Array<Array<unknown>>;
  generatedAt?: Date;
}): string {
  const { title, headers, rows, generatedAt = new Date() } = params;
  const lines: string[] = [
    sanitizeCsvCell(`BASE University — Student-Run Mess Committee: ${title}`),
    [
      sanitizeCsvCell('Generated Date'),
      sanitizeCsvCell(formatShortDate(generatedAt.toISOString())),
      sanitizeCsvCell('Total Records'),
      sanitizeCsvCell(rows.length),
    ].join(','),
    '',
    headers.map(sanitizeCsvCell).join(','),
  ];
  for (const row of rows) {
    lines.push(row.map(sanitizeCsvCell).join(','));
  }
  return lines.join('\r\n');
}

export function mapReceiptsToRegisterRows(
  receipts: PaymentReceiptRecord[],
  batches: BatchRecord[],
  students: ProfileRecord[]
): Array<Array<unknown>> {
  const batchById = new Map(batches.map((b) => [b.id, b]));
  const studentById = new Map(students.map((s) => [s.id, s]));
  return receipts.map((r) => {
    const st = studentById.get(r.student_id);
    const batchName =
      r.batch_name_snapshot ?? (st?.batch_id ? batchById.get(st.batch_id)?.name : null) ?? '—';
    return [
      r.receipt_number,
      r.student_name,
      r.student_roll_no,
      batchName,
      r.billing_month,
      (r.amount_paise / 100).toFixed(2),
      formatPaymentMethodLabel(r.payment_method),
      r.recipient_label_snapshot ?? '—',
      r.transaction_reference,
      r.verified_at ? formatShortDate(r.verified_at) : formatShortDate(r.issued_at),
      r.is_corrected ? 'Corrected' : 'Original',
    ];
  });
}
