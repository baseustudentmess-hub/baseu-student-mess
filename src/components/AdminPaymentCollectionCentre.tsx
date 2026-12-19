import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  IndianRupee,
  RefreshCw,
  Search,
  ShieldAlert,
  Upload,
  Users,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  AnimatedMoneyCounter,
  Button,
  EmptyState,
  Input,
  Modal,
  Select,
  StatusBadge,
  Textarea,
  useToast,
} from '../design-system';
import {
  formatBillingMonth,
  formatINR,
  formatPaymentStatusLabel,
  formatShortDate,
  getEffectivePaymentSnapshot,
  paymentStatusToBadgeTone,
  resolveEffectiveReceipt,
  sanitizeCsvCell,
} from '../domain/finance';
import {
  REQUIRED_EXPORT_HEADERS,
  buildPaymentReportCsv,
  buildPaymentReportRows,
  buildTabularCsv,
  computeBatchCollectionsSummary,
  computeCollectionCentreMetrics,
  computeRepresentativeCollectionsTable,
  computeRepresentativeSettlementSummary,
  detectDuplicateUtrs,
  formatChannelLabel,
  isVerifiedSettledPayment,
  mapReceiptsToRegisterRows,
  resolvePaymentChannelKind,
  type PaymentReportType,
} from '../domain/paymentCollection';
import {
  requestPaymentCorrectionAdmin,
  verifyUpiPaymentAdmin,
} from '../services/adminService';
import {
  fetchRepresentativeSettlementsAdmin,
  recordRepresentativeSettlementAdmin,
  verifyRepresentativeSettlementAdmin,
} from '../services/paymentCollectionService';
import { getSignedPaymentProofUrl } from '../services/studentService';
import type {
  AdminPaymentView,
  BatchRecord,
  CentralCollectionAccountRecord,
  MonthlyAccountRecord,
  PaymentReceiptRecord,
  PaymentRepresentativeRecord,
  PaymentStorageUsageSummary,
  PortalSettingsRecord,
  ProfileRecord,
  RepresentativeSettlementRecord,
} from '../types/portal';
import { downloadXlsxWorkbook } from '../utils/excelExport';
import { downloadZipArchive, type ZipFileEntry } from '../utils/zipExport';
import {
  AdminBatchesAndRepsSection,
  AdminCentralCollectionSection,
  AdminPaymentSettingsSection,
} from './AdminPaymentSettingsAndReps';

export type CollectionCentreSection =
  | 'management'
  | 'settings'
  | 'representatives'
  | 'central_collection'
  | 'approval_queue'
  | 'rep_collections'
  | 'reports';

interface AdminPaymentCollectionCentreProps {
  section: CollectionCentreSection;
  selectedMonth: string;
  students: ProfileRecord[];
  allMonthlyAccounts: MonthlyAccountRecord[];
  payments: AdminPaymentView[];
  receipts: PaymentReceiptRecord[];
  portalSettings: PortalSettingsRecord | null;
  batches: BatchRecord[];
  representatives: PaymentRepresentativeRecord[];
  centralAccounts: CentralCollectionAccountRecord[];
  storageUsage: PaymentStorageUsageSummary | null;
  onRefresh: () => Promise<void>;
  onOpenReceipt: (receipt: PaymentReceiptRecord) => void;
}

type ManagementSubTab =
  | 'all'
  | 'gateway'
  | 'bank_qr'
  | 'rep_qr'
  | 'cc_qr'
  | 'pending_verification'
  | 'approved'
  | 'rejected'
  | 'batch_wise';

export const AdminPaymentCollectionCentre: React.FC<
  AdminPaymentCollectionCentreProps
> = ({
  section,
  selectedMonth,
  students,
  allMonthlyAccounts,
  payments,
  receipts,
  portalSettings,
  batches,
  representatives,
  centralAccounts,
  storageUsage,
  onRefresh,
  onOpenReceipt,
}) => {
  const { showToast } = useToast();
  const [mgmtTab, setMgmtTab] = useState<ManagementSubTab>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Approval Queue & Proof Inspection modal
  const [inspectRow, setInspectRow] = useState<AdminPaymentView | null>(null);
  const [proofUrl, setProofUrl] = useState<string | null>(null);
  const [proofLoading, setProofLoading] = useState(false);
  const [proofZoom, setProofZoom] = useState<1 | 1.5 | 2>(1);
  const [adminRemarks, setAdminRemarks] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [correctionNote, setCorrectionNote] = useState('');
  const [decisionMode, setDecisionMode] = useState<
    'verified' | 'rejected' | 'correction_required' | null
  >(null);
  const [verifyBusy, setVerifyBusy] = useState(false);

  // Representative Settlements (admin-to-committee reconciliation)
  const [settlements, setSettlements] = useState<RepresentativeSettlementRecord[]>([]);
  const [settlementModalRep, setSettlementModalRep] = useState<PaymentRepresentativeRecord | null>(null);
  const [settlePeriodStart, setSettlePeriodStart] = useState('');
  const [settlePeriodEnd, setSettlePeriodEnd] = useState('');
  const [settleAmountInr, setSettleAmountInr] = useState('');
  const [settleMethod, setSettleMethod] = useState<'upi_transfer' | 'bank_transfer' | 'cash' | 'other'>('bank_transfer');
  const [settleDestAccount, setSettleDestAccount] = useState('BASEU Mess Committee Account');
  const [settleRef, setSettleRef] = useState('');
  const [settleDate, setSettleDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [settleProofFile, setSettleProofFile] = useState<File | null>(null);
  const [settleNotes, setSettleNotes] = useState('');
  const [savingSettlement, setSavingSettlement] = useState(false);

  // Representative profile drilldown modal
  const [profileRep, setProfileRep] = useState<PaymentRepresentativeRecord | null>(
    null
  );

  // Reports & Export Centre state
  const [reportType, setReportType] = useState<PaymentReportType>('all_payments');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [repFilterBatch, setRepFilterBatch] = useState('all');
  const [repFilterStudent, setRepFilterStudent] = useState('');
  const [repFilterRep, setRepFilterRep] = useState('all');
  const [repFilterMethod, setRepFilterMethod] = useState('all');
  const [repFilterComp, setRepFilterComp] = useState('all');
  const [repFilterStatus, setRepFilterStatus] = useState('all');
  const [zipExporting, setZipExporting] = useState(false);

  const duplicateUtrs = useMemo(() => detectDuplicateUtrs(payments), [payments]);

  useEffect(() => {
    let active = true;
    fetchRepresentativeSettlementsAdmin().then((rows) => {
      if (active) setSettlements(rows);
    });
    return () => {
      active = false;
    };
  }, [payments.length, representatives.length]);

  const repSettlementSummaries = useMemo(
    () =>
      computeRepresentativeSettlementSummary({
        representatives,
        batches,
        payments,
        settlements,
      }),
    [representatives, batches, payments, settlements]
  );

  const correctionAndReversalRows = useMemo(
    () =>
      payments.filter(
        (p) =>
          p.is_corrected ||
          (p.refunded_paise ?? 0) > 0 ||
          p.payment_status === 'correction_required' ||
          p.payment_status === 'refunded' ||
          p.payment_status === 'partially_refunded'
      ),
    [payments]
  );

  const receiptRegisterRows = useMemo(
    () => mapReceiptsToRegisterRows(receipts, batches, students),
    [receipts, batches, students]
  );

  const metrics = useMemo(
    () =>
      computeCollectionCentreMetrics({
        payments,
        monthlyAccounts: allMonthlyAccounts,
        centralAccounts,
        selectedMonth,
      }),
    [payments, allMonthlyAccounts, centralAccounts, selectedMonth]
  );

  const batchSummaryRows = useMemo(
    () =>
      computeBatchCollectionsSummary({
        batches,
        students,
        monthlyAccounts: allMonthlyAccounts,
        payments,
        selectedMonth,
      }),
    [batches, students, allMonthlyAccounts, payments, selectedMonth]
  );

  const repCollectionsRows = useMemo(
    () =>
      computeRepresentativeCollectionsTable({
        representatives,
        batches,
        payments,
      }),
    [representatives, batches, payments]
  );

  const allReportRows = useMemo(
    () =>
      buildPaymentReportRows({
        payments,
        students,
        batches,
        representatives,
        centralAccounts,
      }),
    [payments, students, batches, representatives, centralAccounts]
  );

  const reportByPaymentId = useMemo(
    () => new Map(allReportRows.map((r) => [r.paymentId, r])),
    [allReportRows]
  );

  const pendingQueue = useMemo(
    () => payments.filter((p) => p.payment_status === 'pending_verification'),
    [payments]
  );

  const filteredManagementPayments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return payments.filter((p) => {
      const kind = resolvePaymentChannelKind(p);
      if (mgmtTab === 'gateway' && kind !== 'gateway') return false;
      if (mgmtTab === 'bank_qr' && kind !== 'bank_qr') return false;
      if (mgmtTab === 'rep_qr' && kind !== 'rep_qr') return false;
      if (mgmtTab === 'cc_qr' && kind !== 'cc_qr') return false;
      if (mgmtTab === 'pending_verification' && p.payment_status !== 'pending_verification') {
        return false;
      }
      if (mgmtTab === 'approved' && !isVerifiedSettledPayment(p)) return false;
      if (mgmtTab === 'rejected' && p.payment_status !== 'rejected') return false;

      if (q) {
        const repRow = reportByPaymentId.get(p.id);
        const hay = `${repRow?.studentName ?? ''} ${repRow?.registrationNumber ?? ''} ${p.upi_utr ?? ''} ${p.gateway_payment_id ?? ''} ${repRow?.representativeName ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [payments, mgmtTab, searchQuery, reportByPaymentId]);

  const filteredReportRows = useMemo(() => {
    const q = repFilterStudent.trim().toLowerCase();
    return allReportRows.filter((row) => {
      const raw = payments.find((p) => p.id === row.paymentId);
      if (reportType === 'gateway_payments' && row.channelKind !== 'gateway') return false;
      if (reportType === 'bank_qr_payments' && row.channelKind !== 'bank_qr') return false;
      if (reportType === 'representative_payments' && row.channelKind !== 'rep_qr') {
        return false;
      }
      if (reportType === 'cc_payments' && row.channelKind !== 'cc_qr') return false;
      if (
        reportType === 'pending_verification' &&
        row.rawStatus !== 'pending_verification'
      ) {
        return false;
      }
      if (
        reportType === 'approved_payments' &&
        row.rawStatus !== 'verified' &&
        row.rawStatus !== 'partially_refunded'
      ) {
        return false;
      }
      if (reportType === 'rejected_payments' && row.rawStatus !== 'rejected') {
        return false;
      }
      if (
        reportType === 'individual_representative' &&
        repFilterRep !== 'all' &&
        row.representativeId !== repFilterRep
      ) {
        return false;
      }

      if (fromDate && raw) {
        const isoDate = (raw.user_submitted_paid_at ?? raw.paid_at ?? raw.created_at).slice(0, 10);
        if (isoDate < fromDate) return false;
      }
      if (toDate && raw) {
        const isoDate = (raw.user_submitted_paid_at ?? raw.paid_at ?? raw.created_at).slice(0, 10);
        if (isoDate > toDate) return false;
      }
      if (repFilterBatch !== 'all' && row.batchId !== repFilterBatch) return false;
      if (
        q &&
        !row.studentName.toLowerCase().includes(q) &&
        !row.registrationNumber.toLowerCase().includes(q)
      ) {
        return false;
      }
      if (
        repFilterRep !== 'all' &&
        row.representativeId !== repFilterRep &&
        row.centralAccountId !== repFilterRep
      ) {
        return false;
      }
      if (repFilterMethod !== 'all' && row.channelKind !== repFilterMethod) {
        return false;
      }
      if (repFilterComp !== 'all' && row.componentKey !== repFilterComp) return false;
      if (repFilterStatus !== 'all' && row.rawStatus !== repFilterStatus) return false;
      return true;
    });
  }, [
    allReportRows,
    payments,
    reportType,
    fromDate,
    toDate,
    repFilterBatch,
    repFilterStudent,
    repFilterRep,
    repFilterMethod,
    repFilterComp,
    repFilterStatus,
  ]);

  const outstandingAccountRows = useMemo(() => {
    const stMap = new Map(students.map((s) => [s.id, s]));
    const bMap = new Map(batches.map((b) => [b.id, b]));
    return allMonthlyAccounts
      .filter((a) => {
        if (selectedMonth && a.billing_month !== selectedMonth) return false;
        const paid = (a.fixed_paid_paise ?? 0) + (a.wallet_paid_paise ?? 0);
        return a.amount_payable_paise - paid > 0;
      })
      .map((a) => {
        const st = stMap.get(a.student_id);
        const paid = (a.fixed_paid_paise ?? 0) + (a.wallet_paid_paise ?? 0);
        const outstanding = Math.max(0, a.amount_payable_paise - paid);
        return {
          accountId: a.id,
          studentName: st?.full_name ?? 'Student',
          regNo: st?.student_roll_no ?? '—',
          batch: (st?.batch_id && bMap.get(st.batch_id)?.name) || 'Unassigned',
          billingMonth: formatBillingMonth(a.billing_month),
          totalPayablePaise: a.amount_payable_paise,
          paidPaise: paid,
          outstandingPaise: outstanding,
        };
      });
  }, [allMonthlyAccounts, students, batches, selectedMonth]);

  const openApprovalInspect = async (pay: AdminPaymentView) => {
    setInspectRow(pay);
    setProofUrl(null);
    setProofZoom(1);
    setAdminRemarks(pay.admin_remarks ?? '');
    setRejectionReason('');
    setCorrectionNote('');
    setDecisionMode(null);
    if (pay.proof_storage_path) {
      setProofLoading(true);
      try {
        const url = await getSignedPaymentProofUrl(pay.proof_storage_path);
        setProofUrl(url);
      } catch {
        setProofUrl(null);
      } finally {
        setProofLoading(false);
      }
    }
  };

  const handleConfirmQueueDecision = async () => {
    if (!inspectRow || !decisionMode) return;
    if (decisionMode === 'rejected' && rejectionReason.trim().length < 3) {
      showToast({
        tone: 'warning',
        title: 'Rejection reason required',
        description: 'Enter at least 3 characters explaining why this submission was rejected.',
      });
      return;
    }
    if (decisionMode === 'correction_required' && correctionNote.trim().length < 5) {
      showToast({
        tone: 'warning',
        title: 'Correction instructions required',
        description: 'Enter at least 5 characters specifying what the student must correct (e.g., UTR or clearer screenshot).',
      });
      return;
    }
    setVerifyBusy(true);
    try {
      if (decisionMode === 'correction_required') {
        await requestPaymentCorrectionAdmin({
          paymentId: inspectRow.id,
          correctionNote: correctionNote.trim(),
        });
        await onRefresh();
        setInspectRow(null);
        showToast({
          tone: 'info',
          title: 'Correction requested from student',
          description: 'Student notified to resubmit corrected UTR or payment proof.',
        });
      } else {
        await verifyUpiPaymentAdmin({
          paymentId: inspectRow.id,
          decision: decisionMode,
          rejectionReason: decisionMode === 'rejected' ? rejectionReason : undefined,
          adminRemarks: adminRemarks.trim() || undefined,
        });
        await onRefresh();
        setInspectRow(null);
        showToast({
          tone: decisionMode === 'verified' ? 'success' : 'warning',
          title:
            decisionMode === 'verified'
              ? 'Payment approved & ledger posted'
              : 'Payment submission rejected',
          description:
            decisionMode === 'verified'
              ? 'Separate fixed fee / meal wallet ledger allocations and digital receipt issued.'
              : 'Rejection reason recorded and visible to student.',
        });
      }
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Verification blocked',
        description: err instanceof Error ? err.message : 'Unable to process verification.',
      });
    } finally {
      setVerifyBusy(false);
    }
  };

  const openRecordSettlement = (rep: PaymentRepresentativeRecord) => {
    const today = new Date().toISOString().slice(0, 10);
    setSettlementModalRep(rep);
    setSettlePeriodStart(selectedMonth || `${today.slice(0, 7)}-01`);
    setSettlePeriodEnd(today);
    const summary = repSettlementSummaries.find((s) => s.representativeId === rep.id);
    setSettleAmountInr(
      summary && summary.remainingBalancePaise > 0
        ? (summary.remainingBalancePaise / 100).toFixed(2)
        : ''
    );
    setSettleMethod('bank_transfer');
    setSettleDestAccount('BASEU Mess Committee Account');
    setSettleRef('');
    setSettleDate(today);
    setSettleProofFile(null);
    setSettleNotes('');
  };

  const handleSaveSettlement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settlementModalRep) return;
    const paise = Math.round(Number(settleAmountInr) * 100);
    if (!Number.isFinite(paise) || paise <= 0) {
      showToast({ tone: 'warning', title: 'Invalid settlement amount' });
      return;
    }
    setSavingSettlement(true);
    try {
      await recordRepresentativeSettlementAdmin({
        representativeId: settlementModalRep.id,
        periodStart: settlePeriodStart,
        periodEnd: settlePeriodEnd,
        amountPaise: paise,
        transferMethod: settleMethod,
        transferReference: settleRef.trim(),
        destinationAccount: settleDestAccount.trim(),
        transferDate: settleDate,
        proofFile: settleProofFile,
        remarks: settleNotes.trim() || null,
      });
      const updated = await fetchRepresentativeSettlementsAdmin();
      setSettlements(updated);
      setSettlementModalRep(null);
      await onRefresh();
      showToast({
        tone: 'success',
        title: 'Settlement recorded',
        description: 'Reconciled without duplicating student fee revenue.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Settlement blocked',
        description: err instanceof Error ? err.message : 'Unable to record settlement.',
      });
    } finally {
      setSavingSettlement(false);
    }
  };

  const handleVerifySettlement = async (
    settlementId: string,
    status: 'verified' | 'disputed'
  ) => {
    try {
      await verifyRepresentativeSettlementAdmin({
        settlementId,
        status,
        remarks:
          status === 'verified' ? 'Verified against committee bank credit.' : 'Marked disputed by committee admin.',
      });
      const updated = await fetchRepresentativeSettlementsAdmin();
      setSettlements(updated);
      showToast({
        tone: status === 'verified' ? 'success' : 'warning',
        title: status === 'verified' ? 'Settlement verified' : 'Settlement marked disputed',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Action failed',
        description: err instanceof Error ? err.message : 'Unable to update settlement.',
      });
    }
  };

  const handleExportReportCsv = () => {
    if (reportType === 'outstanding_fees') {
      const lines = [
        ['Student Name', 'Registration Number', 'Batch', 'Billing Month', 'Total Payable (INR)', 'Paid (INR)', 'Outstanding (INR)'].map(sanitizeCsvCell).join(','),
        ...outstandingAccountRows.map((o) =>
          [
            o.studentName,
            o.regNo,
            o.batch,
            o.billingMonth,
            (o.totalPayablePaise / 100).toFixed(2),
            (o.paidPaise / 100).toFixed(2),
            (o.outstandingPaise / 100).toFixed(2),
          ]
            .map(sanitizeCsvCell)
            .join(',')
        ),
      ];
      const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `BASEU-Outstanding-Fees-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    if (reportType === 'rep_settlements') {
      const csv = buildTabularCsv({
        title: 'REPRESENTATIVE SETTLEMENT RECONCILIATION',
        headers: [
          'Representative',
          'Reg No',
          'Batch',
          'Period',
          'Transfer Method',
          'Reference',
          'Amount (INR)',
          'Status',
          'Transferred Date',
        ],
        rows: settlements.map((s) => {
          const rep = representatives.find((r) => r.id === s.representative_id);
          const bName = batches.find((b) => b.id === (s.batch_id ?? rep?.batch_id))?.name ?? '—';
          return [
            rep?.full_name ?? 'Representative',
            rep?.reg_no ?? '—',
            bName,
            `${s.collection_period_start} to ${s.collection_period_end}`,
            s.transfer_method,
            s.transfer_reference,
            (s.amount_paise / 100).toFixed(2),
            s.reconciliation_status,
            formatShortDate(s.transfer_date),
          ];
        }),
      });
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `BASEU-Rep-Settlements-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    if (reportType === 'receipt_register') {
      const csv = buildTabularCsv({
        title: 'DIGITAL RECEIPT REGISTER',
        headers: [
          'Receipt No',
          'Student Name',
          'Reg No',
          'Batch',
          'Billing Month',
          'Amount (INR)',
          'Method',
          'Recipient',
          'Reference',
          'Verified Date',
          'Type',
        ],
        rows: receiptRegisterRows,
      });
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `BASEU-Receipt-Register-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    if (reportType === 'corrections_reversals') {
      const csv = buildTabularCsv({
        title: 'CORRECTIONS, REVERSALS & REFUNDS REGISTER',
        headers: [
          'Payment ID',
          'Student Name',
          'Reg No',
          'Original INR',
          'Effective INR',
          'Refunded INR',
          'Status',
          'Note / Reason',
          'Updated At',
        ],
        rows: correctionAndReversalRows.map((p) => {
          const row = reportByPaymentId.get(p.id);
          return [
            p.id.slice(0, 10),
            row?.studentName ?? 'Student',
            row?.registrationNumber ?? '—',
            (p.amount_paise / 100).toFixed(2),
            ((p.effective_amount_paise ?? p.amount_paise) / 100).toFixed(2),
            ((p.refunded_paise ?? 0) / 100).toFixed(2),
            formatPaymentStatusLabel(p.payment_status),
            p.correction_request_note ?? p.rejection_reason ?? p.admin_remarks ?? '—',
            formatShortDate(p.last_corrected_at ?? p.updated_at ?? p.created_at),
          ];
        }),
      });
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `BASEU-Corrections-Reversals-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    const csv = buildPaymentReportCsv({
      title: reportType.replace(/_/g, ' ').toUpperCase(),
      rows: filteredReportRows,
    });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `BASEU-Payments-${reportType}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportReportExcel = () => {
    if (reportType === 'outstanding_fees') {
      downloadXlsxWorkbook(
        `BASEU-Outstanding-Fees-${new Date().toISOString().slice(0, 10)}.xlsx`,
        [
          {
            name: 'Outstanding Fees',
            headers: [
              'Student Name',
              'Registration Number',
              'Batch',
              'Billing Month',
              'Total Payable (INR)',
              'Paid (INR)',
              'Outstanding (INR)',
            ],
            rows: outstandingAccountRows.map((o) => [
              o.studentName,
              o.regNo,
              o.batch,
              o.billingMonth,
              Number((o.totalPayablePaise / 100).toFixed(2)),
              Number((o.paidPaise / 100).toFixed(2)),
              Number((o.outstandingPaise / 100).toFixed(2)),
            ]),
          },
        ]
      );
      return;
    }

    if (reportType === 'rep_settlements') {
      downloadXlsxWorkbook(
        `BASEU-Rep-Settlements-${new Date().toISOString().slice(0, 10)}.xlsx`,
        [
          {
            name: 'Rep Settlements',
            headers: [
              'Representative',
              'Reg No',
              'Batch',
              'Period',
              'Transfer Method',
              'Reference',
              'Amount (INR)',
              'Status',
              'Transferred Date',
            ],
            rows: settlements.map((s) => {
              const rep = representatives.find((r) => r.id === s.representative_id);
              const bName = batches.find((b) => b.id === (s.batch_id ?? rep?.batch_id))?.name ?? '—';
              return [
                rep?.full_name ?? 'Representative',
                rep?.reg_no ?? '—',
                bName,
                `${s.collection_period_start} to ${s.collection_period_end}`,
                s.transfer_method,
                s.transfer_reference,
                Number((s.amount_paise / 100).toFixed(2)),
                s.reconciliation_status,
                formatShortDate(s.transfer_date),
              ];
            }),
          },
        ]
      );
      return;
    }

    if (reportType === 'receipt_register') {
      downloadXlsxWorkbook(
        `BASEU-Receipt-Register-${new Date().toISOString().slice(0, 10)}.xlsx`,
        [
          {
            name: 'Receipt Register',
            headers: [
              'Receipt No',
              'Student Name',
              'Reg No',
              'Batch',
              'Billing Month',
              'Amount (INR)',
              'Method',
              'Recipient',
              'Reference',
              'Verified Date',
              'Type',
            ],
            rows: receiptRegisterRows.map((row) => row.map((v) => String(v ?? ''))),
          },
        ]
      );
      return;
    }

    if (reportType === 'corrections_reversals') {
      downloadXlsxWorkbook(
        `BASEU-Corrections-Reversals-${new Date().toISOString().slice(0, 10)}.xlsx`,
        [
          {
            name: 'Corrections & Refunds',
            headers: [
              'Payment ID',
              'Student Name',
              'Reg No',
              'Original INR',
              'Effective INR',
              'Refunded INR',
              'Status',
              'Note / Reason',
              'Updated At',
            ],
            rows: correctionAndReversalRows.map((p) => {
              const row = reportByPaymentId.get(p.id);
              return [
                p.id.slice(0, 10),
                row?.studentName ?? 'Student',
                row?.registrationNumber ?? '—',
                Number((p.amount_paise / 100).toFixed(2)),
                Number(((p.effective_amount_paise ?? p.amount_paise) / 100).toFixed(2)),
                Number(((p.refunded_paise ?? 0) / 100).toFixed(2)),
                formatPaymentStatusLabel(p.payment_status),
                p.correction_request_note ?? p.rejection_reason ?? p.admin_remarks ?? '—',
                formatShortDate(p.last_corrected_at ?? p.updated_at ?? p.created_at),
              ];
            }),
          },
        ]
      );
      return;
    }

    const totalPaise = filteredReportRows.reduce((s, r) => s + r.amountPaise, 0);
    const approvedPaise = filteredReportRows
      .filter((r) => r.rawStatus === 'verified' || r.rawStatus === 'partially_refunded')
      .reduce((s, r) => s + r.amountPaise, 0);

    downloadXlsxWorkbook(
      `BASEU-Payments-${reportType}-${new Date().toISOString().slice(0, 10)}.xlsx`,
      [
        {
          name: 'Summary Totals',
          headers: ['Report', 'Records', 'Total Amount', 'Approved Amount', 'Generated'],
          rows: [
            [
              reportType.replace(/_/g, ' ').toUpperCase(),
              filteredReportRows.length,
              formatINR(totalPaise),
              formatINR(approvedPaise),
              formatShortDate(new Date().toISOString()),
            ],
          ],
        },
        {
          name: 'Payment Records',
          headers: REQUIRED_EXPORT_HEADERS,
          rows: filteredReportRows.map((r) => [
            r.studentName,
            r.registrationNumber,
            r.batch,
            r.feeCategory,
            r.amountInr,
            r.paymentMethod,
            r.representativeName,
            r.representativeUpiId,
            r.utrNumber,
            r.gatewayTransactionId,
            r.paymentDate,
            r.verificationStatus,
            r.verifiedBy,
            r.verificationDate,
          ]),
        },
      ]
    );
  };

  const handleExportScreenshotsZip = async () => {
    const withProofs = filteredReportRows.filter((r) => Boolean(r.proofStoragePath));
    if (withProofs.length === 0) {
      showToast({
        tone: 'info',
        title: 'No screenshots available',
        description: 'None of the filtered payment rows include an uploaded screenshot.',
      });
      return;
    }
    setZipExporting(true);
    try {
      const entries: ZipFileEntry[] = [];
      for (const row of withProofs) {
        if (!row.proofStoragePath) continue;
        try {
          const signedUrl = await getSignedPaymentProofUrl(row.proofStoragePath);
          const resp = await fetch(signedUrl);
          if (!resp.ok) continue;
          const bytes = new Uint8Array(await resp.arrayBuffer());
          const ext = row.proofStoragePath.split('.').pop()?.toLowerCase() ?? 'jpg';
          const safeReg = row.registrationNumber.replace(/[^A-Za-z0-9_-]/g, '');
          const safeUtr = row.utrNumber.replace(/[^A-Za-z0-9_-]/g, '');
          entries.push({
            name: `${row.paymentId}_${safeReg || 'STUDENT'}_${safeUtr || 'UTR'}.${ext}`,
            data: bytes,
          });
        } catch {
          // Skip inaccessible entry
        }
      }

      if (entries.length === 0) {
        throw new Error('Could not fetch any proof screenshots from private storage.');
      }

      downloadZipArchive(
        `BASEU-Payment-Proofs-${new Date().toISOString().slice(0, 10)}.zip`,
        entries
      );
      showToast({
        tone: 'success',
        title: 'Screenshots ZIP downloaded',
        description: `Bundled ${entries.length} proof screenshot(s) named by Payment ID.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'ZIP export failed',
        description: err instanceof Error ? err.message : 'Unable to package proofs.',
      });
    } finally {
      setZipExporting(false);
    }
  };

  if (section === 'settings') {
    return (
      <AdminPaymentSettingsSection
        portalSettings={portalSettings}
        storageUsage={storageUsage}
        onRefresh={onRefresh}
      />
    );
  }

  if (section === 'representatives') {
    return (
      <AdminBatchesAndRepsSection
        batches={batches}
        representatives={representatives}
        students={students}
        payments={payments}
        onRefresh={onRefresh}
      />
    );
  }

  if (section === 'central_collection') {
    return (
      <AdminCentralCollectionSection
        centralAccounts={centralAccounts}
        payments={payments}
        students={students}
        batches={batches}
        representatives={representatives}
        monthlyAccounts={allMonthlyAccounts}
        onRefresh={onRefresh}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* SECTION: CENTRAL PAYMENT MANAGEMENT DASHBOARD */}
      {section === 'management' && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3.5 text-xs">
            <div className="rounded-2xl bg-white border border-[#142238]/10 p-4">
              <span className="text-[#5F6B78] block">Total Fees Expected</span>
              <p className="font-editorial text-xl text-[#142238] mt-1 tabular-nums">
                {formatINR(metrics.totalExpectedPaise)}
              </p>
            </div>
            <div className="rounded-2xl bg-[#142238] text-white p-4">
              <span className="text-white/75 block">Total Amount Received</span>
              <p className="font-editorial text-xl text-white mt-1 tabular-nums">
                <AnimatedMoneyCounter paise={metrics.totalReceivedPaise} />
              </p>
            </div>
            <div className="rounded-2xl bg-white border border-[#142238]/10 p-4">
              <span className="text-[#5F6B78] block">Gateway Collections</span>
              <p className="font-editorial text-xl text-[#142238] mt-1 tabular-nums">
                {formatINR(metrics.gatewayCollectionsPaise)}
              </p>
            </div>
            <div className="rounded-2xl bg-white border border-[#142238]/10 p-4">
              <span className="text-[#5F6B78] block">Bank QR Collections</span>
              <p className="font-editorial text-xl text-[#142238] mt-1 tabular-nums">
                {formatINR(metrics.bankQrCollectionsPaise)}
              </p>
            </div>
            <div className="rounded-2xl bg-white border border-[#142238]/10 p-4">
              <span className="text-[#5F6B78] block">Representative QR</span>
              <p className="font-editorial text-xl text-[#142238] mt-1 tabular-nums">
                {formatINR(metrics.repCollectionsPaise)}
              </p>
              <span className="text-[10px] text-[#5F6B78]">
                + CC: {formatINR(metrics.ccCollectionsPaise)}
              </span>
            </div>
            <div className="rounded-2xl bg-[#F9F3E6] border border-[#C8AD7F]/60 p-4">
              <span className="text-[#6F5524] block">Pending Verification</span>
              <p className="font-editorial text-xl text-[#6F5524] mt-1 tabular-nums">
                {formatINR(metrics.pendingVerificationPaise)}
              </p>
              <span className="text-[10px] text-[#6F5524]">
                {metrics.pendingVerificationCount} submission(s)
              </span>
            </div>
            <div className="rounded-2xl bg-[#EEF4EF] border border-[#9DBBA5]/60 p-4">
              <span className="text-[#245235] block">Approved Submissions</span>
              <p className="font-editorial text-xl text-[#245235] mt-1 tabular-nums">
                {metrics.approvedSubmissionsCount}
              </p>
            </div>
            <div className="rounded-2xl bg-[#FDF2F1] border border-[#9E342D]/25 p-4">
              <span className="text-[#9E342D] block">Rejected Submissions</span>
              <p className="font-editorial text-xl text-[#9E342D] mt-1 tabular-nums">
                {metrics.rejectedSubmissionsCount}
              </p>
            </div>
            <div className="rounded-2xl bg-white border border-[#142238]/10 p-4 col-span-2 md:col-span-1">
              <span className="text-[#5F6B78] block">Outstanding Fees</span>
              <p className="font-editorial text-xl text-[#9E342D] mt-1 tabular-nums">
                {formatINR(metrics.outstandingFeesPaise)}
              </p>
            </div>
          </div>

          <div className="bg-white border border-[#142238]/10 rounded-2xl p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'all', label: 'All Payments' },
                    { id: 'gateway', label: 'Gateway' },
                    { id: 'bank_qr', label: 'Bank QR' },
                    { id: 'rep_qr', label: 'Representative' },
                    { id: 'cc_qr', label: 'CC — Central' },
                    { id: 'pending_verification', label: 'Pending Verification' },
                    { id: 'approved', label: 'Approved' },
                    { id: 'rejected', label: 'Rejected' },
                    { id: 'batch_wise', label: 'Batch-wise Collections' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setMgmtTab(t.id)}
                    className={[
                      'px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors',
                      mgmtTab === t.id
                        ? 'bg-[#142238] text-white'
                        : 'bg-[#F7F7F3] text-[#5F6B78] hover:text-[#142238]',
                    ].join(' ')}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              {mgmtTab !== 'batch_wise' && (
                <div className="w-full lg:w-64">
                  <input
                    type="text"
                    aria-label="Search student, reg no, UTR"
                    placeholder="Search student, reg no, UTR..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg bg-white border border-[#142238]/14 text-xs text-[#202A36] placeholder:text-[#5F6B78]/70 focus:outline-none focus:ring-2 focus:ring-[#142238]/20"
                  />
                </div>
              )}
            </div>

            {mgmtTab === 'batch_wise' ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                      <th className="py-2.5 px-3">Batch</th>
                      <th className="py-2.5 px-3">Students</th>
                      <th className="py-2.5 px-3">Expected</th>
                      <th className="py-2.5 px-3">Approved Collected</th>
                      <th className="py-2.5 px-3">Pending</th>
                      <th className="py-2.5 px-3">Outstanding</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#142238]/8">
                    {batchSummaryRows.map((b) => (
                      <tr key={b.batchId}>
                        <td className="py-2.5 px-3 font-semibold text-[#142238]">
                          {b.batchName}
                        </td>
                        <td className="py-2.5 px-3 tabular-nums">{b.studentCount}</td>
                        <td className="py-2.5 px-3 tabular-nums">{formatINR(b.expectedPaise)}</td>
                        <td className="py-2.5 px-3 tabular-nums font-semibold text-[#245235]">
                          {formatINR(b.approvedCollectedPaise)}
                        </td>
                        <td className="py-2.5 px-3 tabular-nums text-[#6F5524]">
                          {formatINR(b.pendingPaise)}
                        </td>
                        <td className="py-2.5 px-3 tabular-nums text-[#9E342D]">
                          {formatINR(b.outstandingPaise)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : filteredManagementPayments.length === 0 ? (
              <EmptyState
                icon={<IndianRupee className="w-5 h-5" />}
                title="No payments in this category"
                description="Transactions matching the selected payment method or status appear here."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                      <th className="py-2.5 px-3">Student &amp; Reg No</th>
                      <th className="py-2.5 px-3">Batch</th>
                      <th className="py-2.5 px-3">Fee Category &amp; Amount</th>
                      <th className="py-2.5 px-3">Method &amp; Recipient</th>
                      <th className="py-2.5 px-3">UTR / Txn ID</th>
                      <th className="py-2.5 px-3">Dates</th>
                      <th className="py-2.5 px-3">Verification &amp; Admin</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#142238]/8">
                    {filteredManagementPayments.map((p) => {
                      const row = reportByPaymentId.get(p.id);
                      const receipt = receipts.find((r) => r.payment_id === p.id);
                      const isDup =
                        Boolean(p.upi_utr) &&
                        duplicateUtrs.has(p.upi_utr!.trim().toLowerCase());
                      return (
                        <tr key={p.id}>
                          <td className="py-2.5 px-3">
                            <div className="font-medium text-[#142238]">
                              {row?.studentName ?? 'Student'}
                            </div>
                            <div className="text-[11px] font-mono text-[#5F6B78]">
                              {row?.registrationNumber ?? '—'}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-[#5F6B78]">
                            {row?.batch ?? 'Unassigned'}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-semibold tabular-nums text-[#142238]">
                              {formatINR(getEffectivePaymentSnapshot(p).amountPaise)}
                            </div>
                            <div className="text-[11px] text-[#5F6B78]">
                              {row?.feeCategory}
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-medium text-[#142238]">
                              {formatChannelLabel(p)}
                            </div>
                            <div className="text-[11px] text-[#5F6B78]">
                              {row?.representativeName !== '—' ? row?.representativeName : 'Official Ledger'}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px]">
                            <div>{row?.utrNumber !== '—' ? row?.utrNumber : '—'}</div>
                            {row?.gatewayTransactionId !== '—' && (
                              <div className="text-[#5F6B78]">{row?.gatewayTransactionId}</div>
                            )}
                            {isDup && (
                              <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-[#FDF2F1] text-[#9E342D] font-sans text-[10px] font-semibold">
                                Duplicate UTR Flag
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 tabular-nums text-[#5F6B78]">
                            <div>Paid: {row?.paymentDate}</div>
                            <div className="text-[10px]">
                              Sub: {formatShortDate(p.created_at)}
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <StatusBadge
                              tone={paymentStatusToBadgeTone(p.payment_status)}
                              label={formatPaymentStatusLabel(p.payment_status)}
                            />
                            <div className="text-[10px] text-[#5F6B78] mt-0.5">
                              {row?.verifiedBy !== '—' ? `By: ${row?.verifiedBy}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right space-x-1 whitespace-nowrap">
                            {receipt && (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() =>
                                  onOpenReceipt(resolveEffectiveReceipt(receipt, payments))
                                }
                              >
                                Receipt
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant={p.payment_status === 'pending_verification' ? 'primary' : 'ghost'}
                              onClick={() => openApprovalInspect(p)}
                            >
                              {p.payment_status === 'pending_verification' ? 'Verify' : 'Inspect'}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* SECTION: DEDICATED PAYMENT APPROVAL QUEUE */}
      {section === 'approval_queue' && (
        <div className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="font-editorial text-xl text-[#142238]">
                Payment Proof Approval Queue ({pendingQueue.length})
              </h3>
              <p className="text-xs text-[#5F6B78] mt-0.5">
                Inspect zoomed screenshots, verify UTRs against bank/representative statements, catch duplicate UTRs, and approve or reject atomically.
              </p>
            </div>
            <ShieldAlert className="w-5 h-5 text-[#B38E4D] shrink-0" />
          </div>

          {pendingQueue.length === 0 ? (
            <EmptyState
              icon={<CheckCircle2 className="w-5 h-5" />}
              title="Approval queue is clear"
              description="No Bank QR, Batch Representative, or CC — Central Collection submissions await review."
            />
          ) : (
            <div className="space-y-3">
              {pendingQueue.map((p) => {
                const row = reportByPaymentId.get(p.id);
                const isDup =
                  Boolean(p.upi_utr) &&
                  duplicateUtrs.has(p.upi_utr!.trim().toLowerCase());
                return (
                  <div
                    key={p.id}
                    className="rounded-xl border border-[#142238]/12 p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-sm text-[#142238]">
                          {row?.studentName} ({row?.registrationNumber})
                        </strong>
                        <StatusBadge tone="demo" label={row?.batch ?? 'Batch'} />
                        <StatusBadge tone="pending" label={formatChannelLabel(p)} />
                        {isDup && (
                          <StatusBadge tone="rejected" label="DUPLICATE UTR ALERT" />
                        )}
                      </div>
                      <p className="text-[#5F6B78] tabular-nums">
                        Amount: <strong className="text-[#142238]">{formatINR(p.amount_paise)}</strong> ·{' '}
                        {row?.feeCategory} · UTR:{' '}
                        <span className="font-mono font-semibold text-[#142238]">
                          {p.upi_utr ?? '—'}
                        </span>
                      </p>
                      <p className="text-[#5F6B78]">
                        Recipient: <strong className="text-[#142238]">{row?.representativeName}</strong> · Paid:{' '}
                        {row?.paymentDate} · Submitted: {formatShortDate(p.created_at)}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2 shrink-0">
                      <Button size="sm" onClick={() => openApprovalInspect(p)}>
                        <Search className="w-3.5 h-3.5 mr-1.5" />
                        Review Proof &amp; Verify
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SECTION: REPRESENTATIVE COLLECTION TRACKING */}
      {section === 'rep_collections' && (
        <div className="space-y-6">
          <div className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-4">
            <div>
              <h3 className="font-editorial text-xl text-[#142238]">
                Representative-wise Collection Tracking
              </h3>
              <p className="text-xs text-[#5F6B78] mt-0.5">
                Track submitted, verified/approved, and pending collections for each batch representative. Select a representative to view all student payments received through their QR code.
              </p>
            </div>

            {repCollectionsRows.length === 0 ? (
              <EmptyState
                icon={<Users className="w-5 h-5" />}
                title="No batch representatives configured"
                description="Assign Representative A & B for your batches under Finance & Billing → Representatives."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                      <th className="py-2.5 px-3">Representative</th>
                      <th className="py-2.5 px-3">Batch</th>
                      <th className="py-2.5 px-3 text-right">Total Submitted</th>
                      <th className="py-2.5 px-3 text-right">Approved</th>
                      <th className="py-2.5 px-3 text-right">Pending</th>
                      <th className="py-2.5 px-3 text-right">Ledger</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#142238]/8">
                    {repCollectionsRows.map((row) => (
                      <tr key={row.representative.id}>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-[#142238]">
                            {row.representative.full_name}
                          </div>
                          <div className="text-[11px] text-[#5F6B78] font-mono">
                            {row.representative.reg_no} · {row.representative.upi_id}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">{row.batchName}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">
                          {formatINR(row.totalSubmittedPaise)} ({row.submittedCount})
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-[#245235]">
                          {formatINR(row.approvedPaise)} ({row.approvedCount})
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-[#6F5524]">
                          {formatINR(row.pendingPaise)} ({row.pendingCount})
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => setProfileRep(row.representative)}
                          >
                            View Payments
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Representative Settlement / Handover Reconciliation */}
          <div className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-4">
            <div>
              <h4 className="font-editorial text-lg text-[#142238]">
                Representative Settlement &amp; Committee Handover Reconciliation
              </h4>
              <p className="text-xs text-[#5F6B78] mt-0.5">
                Track transfers from Batch Representatives back to the Mess Committee account. Recording a settlement reconciles rep custody balances without duplicating student fee revenue.
              </p>
            </div>
            {repSettlementSummaries.length === 0 ? (
              <p className="text-xs text-[#5F6B78]">No active batch representatives to reconcile.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                      <th className="py-2 px-3">Representative &amp; Batch</th>
                      <th className="py-2 px-3 text-right">Verified Collected</th>
                      <th className="py-2 px-3 text-right">Settled (Verified)</th>
                      <th className="py-2 px-3 text-right">Pending Transfer</th>
                      <th className="py-2 px-3 text-right">Remaining Held</th>
                      <th className="py-2 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#142238]/8">
                    {repSettlementSummaries.map((rs) => {
                      const rawRep = representatives.find((r) => r.id === rs.representativeId);
                      return (
                        <tr key={rs.representativeId}>
                          <td className="py-2 px-3">
                            <div className="font-medium text-[#142238]">{rs.fullName}</div>
                            <div className="text-[11px] text-[#5F6B78]">{rs.batchName} · {rs.regNo}</div>
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums">{formatINR(rs.verifiedCollectedPaise)}</td>
                          <td className="py-2 px-3 text-right tabular-nums text-[#245235] font-medium">
                            {formatINR(rs.settledVerifiedPaise)}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums text-[#6F5524]">
                            {formatINR(rs.settledPendingVerificationPaise)}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums font-semibold text-[#142238]">
                            {formatINR(rs.remainingBalancePaise)}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {rawRep && (
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={rs.verifiedCollectedPaise <= 0}
                                onClick={() => openRecordSettlement(rawRep)}
                              >
                                Record Transfer
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {settlements.length > 0 && (
              <div className="pt-3 border-t border-[#142238]/10 space-y-2">
                <h5 className="text-xs font-semibold uppercase tracking-wider text-[#5F6B78]">
                  Recent Representative Settlement Transfers ({settlements.length})
                </h5>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                        <th className="py-2 px-2">Representative</th>
                        <th className="py-2 px-2">Period</th>
                        <th className="py-2 px-2">Reference &amp; Mode</th>
                        <th className="py-2 px-2 text-right">Amount</th>
                        <th className="py-2 px-2">Status</th>
                        <th className="py-2 px-2 text-right">Review</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#142238]/8">
                      {settlements.map((s) => {
                        const rep = representatives.find((r) => r.id === s.representative_id);
                        return (
                          <tr key={s.id}>
                            <td className="py-2 px-2 font-medium text-[#142238]">
                              {rep?.full_name ?? 'Representative'}
                            </td>
                            <td className="py-2 px-2 text-[#5F6B78] tabular-nums">
                              {s.collection_period_start} → {s.collection_period_end}
                            </td>
                            <td className="py-2 px-2 font-mono text-[11px]">
                              {s.transfer_reference} ({s.transfer_method.replace('_', ' ')})
                            </td>
                            <td className="py-2 px-2 text-right tabular-nums font-semibold">
                              {formatINR(s.amount_paise)}
                            </td>
                            <td className="py-2 px-2">
                              <StatusBadge
                                tone={
                                  s.reconciliation_status === 'verified'
                                    ? 'approved'
                                    : s.reconciliation_status === 'disputed'
                                    ? 'rejected'
                                    : 'pending'
                                }
                                label={s.reconciliation_status}
                              />
                            </td>
                            <td className="py-2 px-2 text-right">
                              {s.reconciliation_status === 'recorded' && (
                                <div className="inline-flex gap-1.5">
                                  <Button
                                    size="sm"
                                    variant="approve"
                                    onClick={() => handleVerifySettlement(s.id, 'verified')}
                                  >
                                    Verify
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="reject"
                                    onClick={() => handleVerifySettlement(s.id, 'disputed')}
                                  >
                                    Dispute
                                  </Button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Separate CC Comparison Strip */}
          <div className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-3 text-xs">
            <h4 className="text-sm font-semibold text-[#142238]">
              CC — Central Collection Summary (Kept Separate from Batch Representatives)
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10">
                <span className="text-[#5F6B78] block">Account 1 Approved</span>
                <strong className="font-editorial text-lg text-[#142238] tabular-nums">
                  {formatINR(metrics.ccAccount1Paise)}
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10">
                <span className="text-[#5F6B78] block">Account 2 Approved</span>
                <strong className="font-editorial text-lg text-[#142238] tabular-nums">
                  {formatINR(metrics.ccAccount2Paise)}
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/60">
                <span className="text-[#245235] block">Total CC Approved</span>
                <strong className="font-editorial text-lg text-[#245235] tabular-nums">
                  {formatINR(metrics.ccCollectionsPaise)}
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60">
                <span className="text-[#6F5524] block">CC Pending / Rejected</span>
                <strong className="font-editorial text-lg text-[#6F5524] tabular-nums">
                  {metrics.ccPendingCount} / {metrics.ccRejectedCount}
                </strong>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SECTION: PAYMENT REPORTS & EXPORT CENTRE */}
      {section === 'reports' && (
        <div className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h3 className="font-editorial text-xl text-[#142238]">
                Payment Reports &amp; Export Centre
              </h3>
              <p className="text-xs text-[#5F6B78] mt-0.5">
                Export Excel (.xlsx), CSV, or matching proof screenshots ZIP across all 14 institutional audit columns.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={handleExportReportCsv}>
                <Download className="w-3.5 h-3.5 mr-1.5" />
                Export CSV
              </Button>
              <Button size="sm" variant="secondary" onClick={handleExportReportExcel}>
                <FileSpreadsheet className="w-3.5 h-3.5 mr-1.5" />
                Export Excel (.xlsx)
              </Button>
              {reportType !== 'outstanding_fees' && (
                <Button
                  size="sm"
                  loading={zipExporting}
                  onClick={handleExportScreenshotsZip}
                >
                  <Archive className="w-3.5 h-3.5 mr-1.5" />
                  Export Proofs (.zip)
                </Button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <Select
              label="Report Type"
              value={reportType}
              onChange={(e) => setReportType(e.target.value as PaymentReportType)}
            >
              <option value="all_payments">1. All Payment Records</option>
              <option value="gateway_payments">2. Gateway Payment Records</option>
              <option value="bank_qr_payments">3. Bank QR Payment Records</option>
              <option value="representative_payments">4. Representative Payments</option>
              <option value="cc_payments">5. CC — Central Collection Records</option>
              <option value="batch_wise">6. Batch-wise Payment Records</option>
              <option value="individual_representative">7. Individual Representative Report</option>
              <option value="pending_verification">8. Pending Verification Records</option>
              <option value="approved_payments">9. Approved Payments</option>
              <option value="rejected_payments">10. Rejected Payments</option>
              <option value="outstanding_fees">11. Outstanding Fee Reports</option>
              <option value="corrections_reversals">12. Corrections, Reversals &amp; Refunds</option>
              <option value="rep_settlements">13. Representative Settlement Transfers</option>
              <option value="receipt_register">14. Digital Receipt Verification Register</option>
            </Select>

            <Input
              label="From Date"
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
            <Input
              label="To Date"
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
            />
            <Select
              label="Batch Filter"
              value={repFilterBatch}
              onChange={(e) => setRepFilterBatch(e.target.value)}
            >
              <option value="all">All Batches</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>

            <Input
              label="Student Name / Reg No"
              placeholder="Search student..."
              value={repFilterStudent}
              onChange={(e) => setRepFilterStudent(e.target.value)}
            />
            <Select
              label="Representative / CC Account"
              value={repFilterRep}
              onChange={(e) => setRepFilterRep(e.target.value)}
            >
              <option value="all">All Recipients</option>
              {representatives.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.full_name} ({r.reg_no})
                </option>
              ))}
              {centralAccounts.map((c) => (
                <option key={c.id} value={c.id}>
                  CC: {c.display_name}
                </option>
              ))}
            </Select>
            <Select
              label="Payment Method"
              value={repFilterMethod}
              onChange={(e) => setRepFilterMethod(e.target.value)}
            >
              <option value="all">All Methods</option>
              <option value="gateway">Payment Gateway</option>
              <option value="bank_qr">Direct Bank QR</option>
              <option value="rep_qr">Batch Representative QR</option>
              <option value="cc_qr">CC — Central Collection</option>
              <option value="manual">Admin Manual Entry</option>
            </Select>
            <div className="grid grid-cols-2 gap-2">
              <Select
                label="Fee Category"
                value={repFilterComp}
                onChange={(e) => setRepFilterComp(e.target.value)}
              >
                <option value="all">All Fees</option>
                <option value="fixed_only">Fixed</option>
                <option value="wallet_only">Wallet</option>
                <option value="both">Both</option>
              </Select>
              <Select
                label="Status"
                value={repFilterStatus}
                onChange={(e) => setRepFilterStatus(e.target.value)}
              >
                <option value="all">All</option>
                <option value="verified">Approved</option>
                <option value="pending_verification">Pending</option>
                <option value="rejected">Rejected</option>
                <option value="failed">Failed</option>
              </Select>
            </div>
          </div>

          {reportType === 'outstanding_fees' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                    <th className="py-2 px-3">Student Name</th>
                    <th className="py-2 px-3">Reg No</th>
                    <th className="py-2 px-3">Batch</th>
                    <th className="py-2 px-3">Billing Month</th>
                    <th className="py-2 px-3 text-right">Payable</th>
                    <th className="py-2 px-3 text-right">Paid</th>
                    <th className="py-2 px-3 text-right">Outstanding</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8">
                  {outstandingAccountRows.map((o) => (
                    <tr key={o.accountId}>
                      <td className="py-2 px-3 font-medium text-[#142238]">{o.studentName}</td>
                      <td className="py-2 px-3 font-mono text-[#5F6B78]">{o.regNo}</td>
                      <td className="py-2 px-3">{o.batch}</td>
                      <td className="py-2 px-3">{o.billingMonth}</td>
                      <td className="py-2 px-3 text-right tabular-nums">{formatINR(o.totalPayablePaise)}</td>
                      <td className="py-2 px-3 text-right tabular-nums text-[#245235]">{formatINR(o.paidPaise)}</td>
                      <td className="py-2 px-3 text-right tabular-nums font-semibold text-[#9E342D]">
                        {formatINR(o.outstandingPaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : reportType === 'rep_settlements' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                    <th className="py-2 px-3">Representative</th>
                    <th className="py-2 px-3">Period</th>
                    <th className="py-2 px-3">Reference</th>
                    <th className="py-2 px-3 text-right">Amount</th>
                    <th className="py-2 px-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8">
                  {settlements.map((s) => {
                    const rep = representatives.find((r) => r.id === s.representative_id);
                    return (
                      <tr key={s.id}>
                        <td className="py-2 px-3 font-medium text-[#142238]">
                          {rep?.full_name ?? 'Representative'} ({rep?.reg_no ?? '—'})
                        </td>
                        <td className="py-2 px-3 tabular-nums">{s.collection_period_start} → {s.collection_period_end}</td>
                        <td className="py-2 px-3 font-mono">{s.transfer_reference}</td>
                        <td className="py-2 px-3 text-right tabular-nums font-semibold">
                          {formatINR(s.amount_paise)}
                        </td>
                        <td className="py-2 px-3 capitalize">{s.reconciliation_status}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : reportType === 'receipt_register' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                    <th className="py-2 px-3">Receipt No</th>
                    <th className="py-2 px-3">Student</th>
                    <th className="py-2 px-3">Batch</th>
                    <th className="py-2 px-3 text-right">Amount</th>
                    <th className="py-2 px-3">Reference</th>
                    <th className="py-2 px-3">Issued / Type</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8">
                  {receipts.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2 px-3 font-mono text-[#142238]">{r.receipt_number}</td>
                      <td className="py-2 px-3">
                        <div className="font-medium text-[#142238]">{r.student_name}</div>
                        <div className="text-[11px] font-mono text-[#5F6B78]">{r.student_roll_no}</div>
                      </td>
                      <td className="py-2 px-3 text-[#5F6B78]">{r.batch_name_snapshot ?? '—'}</td>
                      <td className="py-2 px-3 text-right tabular-nums font-semibold">
                        {formatINR(r.amount_paise)}
                      </td>
                      <td className="py-2 px-3 font-mono">{r.transaction_reference}</td>
                      <td className="py-2 px-3">
                        <Button size="sm" variant="secondary" onClick={() => onOpenReceipt(r)}>
                          Open Receipt
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : reportType === 'corrections_reversals' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                    <th className="py-2 px-3">Student</th>
                    <th className="py-2 px-3 text-right">Original</th>
                    <th className="py-2 px-3 text-right">Effective</th>
                    <th className="py-2 px-3 text-right">Refunded</th>
                    <th className="py-2 px-3">Status &amp; Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8">
                  {correctionAndReversalRows.map((p) => {
                    const row = reportByPaymentId.get(p.id);
                    return (
                      <tr key={p.id}>
                        <td className="py-2 px-3">
                          <div className="font-medium text-[#142238]">{row?.studentName ?? 'Student'}</div>
                          <div className="text-[11px] font-mono text-[#5F6B78]">{row?.registrationNumber ?? '—'}</div>
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">{formatINR(p.amount_paise)}</td>
                        <td className="py-2 px-3 text-right tabular-nums font-semibold">
                          {formatINR(p.effective_amount_paise ?? p.amount_paise)}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums text-[#9E342D]">
                          {formatINR(p.refunded_paise ?? 0)}
                        </td>
                        <td className="py-2 px-3">
                          <StatusBadge
                            tone={paymentStatusToBadgeTone(p.payment_status)}
                            label={formatPaymentStatusLabel(p.payment_status)}
                          />
                          <div className="text-[11px] text-[#5F6B78] mt-0.5">
                            {p.correction_request_note ?? p.rejection_reason ?? p.admin_remarks ?? '—'}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <>
              <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 flex flex-wrap gap-4 text-xs">
                <span>
                  Records: <strong className="tabular-nums">{filteredReportRows.length}</strong>
                </span>
                <span>
                  Total Value:{' '}
                  <strong className="tabular-nums">
                    {formatINR(filteredReportRows.reduce((s, r) => s + r.amountPaise, 0))}
                  </strong>
                </span>
                <span>
                  Approved Value:{' '}
                  <strong className="tabular-nums text-[#245235]">
                    {formatINR(
                      filteredReportRows
                        .filter((r) => r.rawStatus === 'verified' || r.rawStatus === 'partially_refunded')
                        .reduce((s, r) => s + r.amountPaise, 0)
                    )}
                  </strong>
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                      <th className="py-2 px-3">Student &amp; Reg No</th>
                      <th className="py-2 px-3">Batch</th>
                      <th className="py-2 px-3">Fee Category</th>
                      <th className="py-2 px-3">Amount</th>
                      <th className="py-2 px-3">Method &amp; Recipient</th>
                      <th className="py-2 px-3">UTR / Txn ID</th>
                      <th className="py-2 px-3">Payment Date</th>
                      <th className="py-2 px-3">Status &amp; Verifier</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#142238]/8">
                    {filteredReportRows.map((r) => (
                      <tr key={r.paymentId}>
                        <td className="py-2 px-3">
                          <div className="font-medium text-[#142238]">{r.studentName}</div>
                          <div className="text-[11px] font-mono text-[#5F6B78]">{r.registrationNumber}</div>
                        </td>
                        <td className="py-2 px-3 text-[#5F6B78]">{r.batch}</td>
                        <td className="py-2 px-3">{r.feeCategory}</td>
                        <td className="py-2 px-3 font-semibold tabular-nums">{formatINR(r.amountPaise)}</td>
                        <td className="py-2 px-3">
                          <div>{r.paymentMethod}</div>
                          <div className="text-[11px] text-[#5F6B78]">
                            {r.representativeName}
                            {r.representativeUpiId !== '—' ? ` · ${r.representativeUpiId}` : ''}
                          </div>
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px]">
                          <div>{r.utrNumber}</div>
                          {r.gatewayTransactionId !== '—' && (
                            <div className="text-[#5F6B78]">{r.gatewayTransactionId}</div>
                          )}
                        </td>
                        <td className="py-2 px-3 tabular-nums">{r.paymentDate}</td>
                        <td className="py-2 px-3">
                          <StatusBadge
                            tone={
                              r.rawStatus === 'verified'
                                ? 'approved'
                                : r.rawStatus === 'rejected'
                                ? 'rejected'
                                : 'pending'
                            }
                            label={r.verificationStatus}
                          />
                          <div className="text-[10px] text-[#5F6B78] mt-0.5">
                            {r.verifiedBy} · {r.verificationDate}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* Proof Inspection + Zoom + Verification Modal */}
      <Modal
        open={Boolean(inspectRow)}
        onClose={() => !verifyBusy && setInspectRow(null)}
        title="Verify Manual / QR Payment Submission"
        subtitle="Check proof screenshot, verify UTR uniqueness, add internal remarks, and approve or reject."
        maxWidthClass="sm:max-w-2xl"
      >
        {inspectRow && (() => {
          const row = reportByPaymentId.get(inspectRow.id);
          const isDup =
            Boolean(inspectRow.upi_utr) &&
            duplicateUtrs.has(inspectRow.upi_utr!.trim().toLowerCase());
          return (
            <div className="space-y-4 text-xs">
              {isDup && (
                <div className="p-3 rounded-xl bg-[#FDF2F1] border border-[#9E342D]/30 text-[#9E342D] flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    <strong>Duplicate UTR Warning:</strong> UTR{' '}
                    <span className="font-mono">{inspectRow.upi_utr}</span> matches another active or verified submission. Verify carefully before deciding; duplicate approvals are blocked by the server.
                  </span>
                </div>
              )}

              <div className="p-4 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <span className="text-[#5F6B78]">Student:</span>{' '}
                  <strong className="text-[#142238]">
                    {row?.studentName} ({row?.registrationNumber})
                  </strong>
                </div>
                <div>
                  <span className="text-[#5F6B78]">Batch:</span>{' '}
                  <strong className="text-[#142238]">{row?.batch}</strong>
                </div>
                <div>
                  <span className="text-[#5F6B78]">Amount &amp; Fee:</span>{' '}
                  <strong className="text-[#142238] tabular-nums">
                    {formatINR(inspectRow.amount_paise)} ({row?.feeCategory})
                  </strong>
                </div>
                <div>
                  <span className="text-[#5F6B78]">Method &amp; Recipient:</span>{' '}
                  <strong className="text-[#142238]">
                    {formatChannelLabel(inspectRow)} · {row?.representativeName}
                  </strong>
                </div>
                <div>
                  <span className="text-[#5F6B78]">UTR / Ref:</span>{' '}
                  <strong className="font-mono text-[#142238]">
                    {inspectRow.upi_utr ?? inspectRow.payment_reference ?? '—'}
                  </strong>
                </div>
                <div>
                  <span className="text-[#5F6B78]">Payment Date:</span>{' '}
                  <strong className="text-[#142238] tabular-nums">
                    {row?.paymentDate}
                  </strong>
                </div>
              </div>

              {/* Screenshot Viewer with Zoom Controls */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#142238]">
                    Uploaded Payment Screenshot (Signed Private URL)
                  </span>
                  {proofUrl && (
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        type="button"
                        onClick={() =>
                          setProofZoom((z) => (z === 2 ? 1.5 : z === 1.5 ? 1 : 1))
                        }
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                      </Button>
                      <span className="tabular-nums text-[11px] font-medium px-1">
                        {Math.round(proofZoom * 100)}%
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        type="button"
                        onClick={() =>
                          setProofZoom((z) => (z === 1 ? 1.5 : z === 1.5 ? 2 : 2))
                        }
                      >
                        <ZoomIn className="w-3.5 h-3.5" />
                      </Button>
                      <a
                        href={proofUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#F7F7F3] border border-[#142238]/12 text-[#142238] font-medium"
                      >
                        Open <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  )}
                </div>

                {proofLoading ? (
                  <div className="p-8 text-center rounded-xl bg-[#F7F7F3] text-[#5F6B78]">
                    Generating short-lived signed URL…
                  </div>
                ) : proofUrl ? (
                  <div className="max-h-80 overflow-auto rounded-xl border border-[#142238]/15 bg-[#F7F7F3] p-2 text-center">
                    <img
                      src={proofUrl}
                      alt="Payment proof screenshot"
                      style={{
                        transform: `scale(${proofZoom})`,
                        transformOrigin: 'top center',
                      }}
                      className="inline-block max-w-full rounded-lg transition-transform duration-150"
                    />
                  </div>
                ) : (
                  <div className="p-5 text-center rounded-xl bg-[#F7F7F3] border border-dashed border-[#142238]/20 text-[#5F6B78]">
                    No payment screenshot attached for this submission.
                  </div>
                )}
              </div>

              {inspectRow.payment_status === 'pending_verification' && (
                <>
                  <Textarea
                    id="approval-internal-remarks"
                    label="Internal Admin Remarks (Optional)"
                    rows={2}
                    placeholder="Verified against bank statement / representative confirmation..."
                    value={adminRemarks}
                    onChange={(e) => setAdminRemarks(e.target.value)}
                  />

                  {decisionMode === 'rejected' && (
                    <Textarea
                      id="approval-rejection-reason"
                      label="Rejection Reason (Required & Visible to Student)"
                      rows={2}
                      placeholder="UTR mismatch / screenshot unclear / payment not received..."
                      value={rejectionReason}
                      onChange={(e) => setRejectionReason(e.target.value)}
                    />
                  )}
                  {decisionMode === 'correction_required' && (
                    <Textarea
                      id="payment-correction-note"
                      label="Required Correction Instructions (Visible to Student)"
                      rows={2}
                      placeholder="e.g., UTR entered has a typo or proof screenshot cropped the transaction ID. Please resubmit with full receipt screenshot."
                      value={correctionNote}
                      onChange={(e) => setCorrectionNote(e.target.value)}
                    />
                  )}

                  <div className="flex flex-wrap justify-end gap-2 pt-2">
                    <Button
                      variant="secondary"
                      disabled={verifyBusy}
                      onClick={() => setInspectRow(null)}
                    >
                      Cancel
                    </Button>
                    {decisionMode !== 'rejected' && decisionMode !== 'correction_required' ? (
                      <>
                        <Button
                          variant="secondary"
                          disabled={verifyBusy}
                          onClick={() => setDecisionMode('correction_required')}
                        >
                          <RefreshCw className="w-3.5 h-3.5 mr-1" />
                          Request Correction
                        </Button>
                        <Button
                          variant="reject"
                          disabled={verifyBusy}
                          onClick={() => setDecisionMode('rejected')}
                        >
                          <X className="w-3.5 h-3.5 mr-1" />
                          Reject
                        </Button>
                        <Button
                          variant="approve"
                          loading={verifyBusy && decisionMode === 'verified'}
                          disabled={verifyBusy || isDup}
                          onClick={async () => {
                            setDecisionMode('verified');
                            setVerifyBusy(true);
                            try {
                              await verifyUpiPaymentAdmin({
                                paymentId: inspectRow.id,
                                decision: 'verified',
                                adminRemarks: adminRemarks.trim() || undefined,
                              });
                              await onRefresh();
                              setInspectRow(null);
                              showToast({
                                tone: 'success',
                                title: 'Payment approved & credited',
                                description:
                                  'Fixed fee / meal wallet ledger updated and receipt generated.',
                              });
                            } catch (err) {
                              showToast({
                                tone: 'warning',
                                title: 'Approval blocked',
                                description:
                                  err instanceof Error
                                    ? err.message
                                    : 'Unable to verify payment.',
                              });
                            } finally {
                              setVerifyBusy(false);
                            }
                          }}
                        >
                          <Check className="w-3.5 h-3.5 mr-1" />
                          Approve Payment
                        </Button>
                      </>
                    ) : decisionMode === 'correction_required' ? (
                      <>
                        <Button
                          variant="secondary"
                          disabled={verifyBusy}
                          onClick={() => setDecisionMode(null)}
                        >
                          Back
                        </Button>
                        <Button
                          variant="primary"
                          loading={verifyBusy}
                          onClick={handleConfirmQueueDecision}
                        >
                          Send Correction Request
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="reject"
                        loading={verifyBusy}
                        onClick={handleConfirmQueueDecision}
                      >
                        Confirm Rejection
                      </Button>
                    )}
                  </div>
                </>
              )}
            </div>
          );
        })()}
      </Modal>

      {/* Individual Representative Collection Profile Modal */}
      <Modal
        open={Boolean(profileRep)}
        onClose={() => setProfileRep(null)}
        title={
          profileRep
            ? `${profileRep.full_name} (${profileRep.reg_no}) — QR Collections`
            : 'Representative Profile'
        }
        subtitle={profileRep ? `UPI ID: ${profileRep.upi_id}` : undefined}
        maxWidthClass="sm:max-w-2xl"
      >
        {profileRep && (
          <div className="space-y-3 text-xs">
            <div className="overflow-x-auto max-h-96">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                    <th className="py-2 px-2">Student</th>
                    <th className="py-2 px-2">Fee Category</th>
                    <th className="py-2 px-2">Amount</th>
                    <th className="py-2 px-2">UTR</th>
                    <th className="py-2 px-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8">
                  {payments
                    .filter((p) => p.representative_id === profileRep.id)
                    .map((p) => {
                      const row = reportByPaymentId.get(p.id);
                      return (
                        <tr key={p.id}>
                          <td className="py-2 px-2">
                            <div className="font-medium text-[#142238]">{row?.studentName}</div>
                            <div className="text-[11px] font-mono text-[#5F6B78]">
                              {row?.registrationNumber}
                            </div>
                          </td>
                          <td className="py-2 px-2">{row?.feeCategory}</td>
                          <td className="py-2 px-2 font-semibold tabular-nums">
                            {formatINR(p.amount_paise)}
                          </td>
                          <td className="py-2 px-2 font-mono">{p.upi_utr ?? '—'}</td>
                          <td className="py-2 px-2">
                            <StatusBadge
                              tone={paymentStatusToBadgeTone(p.payment_status)}
                              label={formatPaymentStatusLabel(p.payment_status)}
                            />
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>

      {/* Record Representative Settlement Modal */}
      <Modal
        open={Boolean(settlementModalRep)}
        onClose={() => !savingSettlement && setSettlementModalRep(null)}
        title={
          settlementModalRep
            ? `Record Settlement — ${settlementModalRep.full_name}`
            : 'Record Settlement'
        }
        subtitle="Reconcile funds transferred by the representative to the Mess Committee account. Student revenue is never duplicated."
      >
        {settlementModalRep && (
          <form onSubmit={handleSaveSettlement} className="space-y-3.5 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <Input
                label="Collection Period Start"
                type="date"
                value={settlePeriodStart}
                onChange={(e) => setSettlePeriodStart(e.target.value)}
                required
              />
              <Input
                label="Collection Period End"
                type="date"
                value={settlePeriodEnd}
                onChange={(e) => setSettlePeriodEnd(e.target.value)}
                required
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Input
                label="Amount Transferred (INR)"
                type="number"
                step="0.01"
                min="1"
                value={settleAmountInr}
                onChange={(e) => setSettleAmountInr(e.target.value)}
                required
              />
              <Select
                label="Transfer Method"
                value={settleMethod}
                onChange={(e) =>
                  setSettleMethod(e.target.value as 'upi_transfer' | 'bank_transfer' | 'cash' | 'other')
                }
              >
                <option value="bank_transfer">Bank Transfer (NEFT/IMPS)</option>
                <option value="upi_transfer">UPI Transfer</option>
                <option value="cash">Cash Handover</option>
                <option value="other">Other Official Mode</option>
              </Select>
            </div>
            <Input
              label="Destination Committee Account / Ledger Label"
              placeholder="BASEU Mess Committee Official Account"
              value={settleDestAccount}
              onChange={(e) => setSettleDestAccount(e.target.value)}
              required
            />
            <div className="grid grid-cols-2 gap-3">
              <Input
                label="Bank / UPI Transfer Reference"
                placeholder="UTR / IMPS Ref"
                value={settleRef}
                onChange={(e) => setSettleRef(e.target.value)}
                required
              />
              <Input
                label="Transfer Date"
                type="date"
                value={settleDate}
                onChange={(e) => setSettleDate(e.target.value)}
                required
              />
            </div>
            <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 space-y-1.5">
              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-[#142238]/15 font-medium text-[#142238] cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>{settleProofFile ? settleProofFile.name : 'Attach Transfer Proof Image (Optional)'}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => setSettleProofFile(e.target.files?.[0] ?? null)}
                  className="hidden"
                />
              </label>
            </div>
            <Textarea
              id="settlement-notes"
              label="Reconciliation Notes (Optional)"
              rows={2}
              value={settleNotes}
              onChange={(e) => setSettleNotes(e.target.value)}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="secondary"
                type="button"
                disabled={savingSettlement}
                onClick={() => setSettlementModalRep(null)}
              >
                Cancel
              </Button>
              <Button type="submit" loading={savingSettlement}>
                Save Settlement Record
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};
