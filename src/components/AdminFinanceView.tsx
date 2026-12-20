import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarPlus,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  IndianRupee,
  Plus,
  RefreshCcw,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import {
  AnimatedIntegerCounter,
  AnimatedMoneyCounter,
  Button,
  Input,
  Modal,
  ResponsiveTable,
  SearchInput,
  Select,
  StatusBadge,
  Textarea,
  useToast,
  type TableColumn,
} from '../design-system';
import {
  COMMITTEE_NAME,
  MONTHLY_FIXED_CHARGES_PAISE,
  canDownloadReceipt,
  computeExpandedFinancialOverview,
  computeMonthlyReconciliation,
  formatBillingMonth,
  formatComponentStatusLabel,
  formatINR,
  formatPaymentMethodLabel,
  formatPaymentStatusLabel,
  formatShortDate,
  getCurrentIstBillingMonth,
  getEffectivePaymentSnapshot,
  paymentStatusToBadgeTone,
  resolveEffectiveReceipt,
  resolveFeeConfigurationForMonth,
} from '../domain/finance';
import {
  adjustMonthlyAccountAdmin,
  fetchMonthlyStatementAdmin,
  generateMonthlyBillingAdmin,
  updatePaymentSettingsAdmin,
  verifyUpiPaymentAdmin,
} from '../services/adminService';
import {
  getSignedPaymentProofUrl,
  verifyOnlinePaymentCallback,
} from '../services/studentService';
import {
  fetchPaymentCollectionMetadata,
  fetchPaymentStorageUsageAdmin,
} from '../services/paymentCollectionService';
import type {
  AdminPaymentView,
  BatchRecord,
  CentralCollectionAccountRecord,
  MessFeeConfigurationRecord,
  MonthlyAccountRecord,
  MonthlyStatementPayload,
  NotificationLogRecord,
  PaymentCorrectionRecord,
  PaymentGatewayMode,
  PaymentReceiptRecord,
  PaymentRefundRecord,
  PaymentRepresentativeRecord,
  PaymentStatus,
  PaymentStorageUsageSummary,
  PortalSettingsRecord,
  ProfileRecord,
} from '../types/portal';
import { downloadXlsxWorkbook } from '../utils/excelExport';
import {
  AdminPaymentCollectionCentre,
  type CollectionCentreSection,
} from './AdminPaymentCollectionCentre';
import {
  AdminRefundModal,
  ManualPaymentModal,
  PaymentCorrectionModal,
} from './AdminPaymentOperationsModals';
import { AdminWhatsAppNotificationsSection } from './AdminWhatsAppNotificationsSection';
import { MonthlyStatementModal } from './MonthlyStatementModal';

interface AdminFinanceViewProps {
  students: ProfileRecord[];
  allMonthlyAccounts: MonthlyAccountRecord[];
  payments: AdminPaymentView[];
  receipts: PaymentReceiptRecord[];
  paymentCorrections?: PaymentCorrectionRecord[];
  paymentRefunds?: PaymentRefundRecord[];
  notificationLogs?: NotificationLogRecord[];
  portalSettings: PortalSettingsRecord | null;
  feeConfigurations?: MessFeeConfigurationRecord[];
  onRefresh: () => Promise<void>;
  onOpenReceipt: (receipt: PaymentReceiptRecord) => void;
}

export const AdminFinanceView: React.FC<AdminFinanceViewProps> = ({
  students,
  allMonthlyAccounts,
  payments,
  receipts,
  paymentCorrections = [],
  paymentRefunds = [],
  notificationLogs = [],
  portalSettings,
  feeConfigurations = [],
  onRefresh,
  onOpenReceipt,
}) => {
  const { showToast } = useToast();
  const currentMonth = getCurrentIstBillingMonth();

  const availableMonths = useMemo(() => {
    const set = new Set<string>([currentMonth]);
    allMonthlyAccounts.forEach((a) => set.add(a.billing_month));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [allMonthlyAccounts, currentMonth]);

  const [selectedMonth, setSelectedMonth] = useState(currentMonth);
  const selectedMonthFee = useMemo(
    () => resolveFeeConfigurationForMonth(feeConfigurations, selectedMonth),
    [feeConfigurations, selectedMonth]
  );
  const selectedMonthDefaultFixedPaise =
    selectedMonthFee?.fixed_charge_paise ?? MONTHLY_FIXED_CHARGES_PAISE;
  const [searchQuery, setSearchQuery] = useState('');
  const [methodFilter, setMethodFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | PaymentStatus>('all');
  const [monthFilter, setMonthFilter] = useState<string>('all');
  const [yearFilter, setYearFilter] = useState<string>('all');
  const [componentFilter, setComponentFilter] = useState<string>('all');
  const [financeSection, setFinanceSection] = useState<'overview' | CollectionCentreSection>('overview');

  // Collection Centre metadata (batches, payment reps, CC accounts, storage usage)
  const [batches, setBatches] = useState<BatchRecord[]>([]);
  const [paymentReps, setPaymentReps] = useState<PaymentRepresentativeRecord[]>([]);
  const [centralAccounts, setCentralAccounts] = useState<CentralCollectionAccountRecord[]>([]);
  const [storageUsage, setStorageUsage] = useState<PaymentStorageUsageSummary | null>(null);

  const loadCollectionCentreMetadata = useCallback(async () => {
    try {
      const [meta, storage] = await Promise.all([
        fetchPaymentCollectionMetadata(),
        fetchPaymentStorageUsageAdmin(),
      ]);
      setBatches(meta.batches);
      setPaymentReps(meta.representatives);
      setCentralAccounts(meta.centralAccounts);
      setStorageUsage(storage);
    } catch {
      // Non-blocking fallback when Migration 0015 has not been executed yet
    }
  }, []);

  useEffect(() => {
    loadCollectionCentreMetadata();
  }, [loadCollectionCentreMetadata, payments]);

  const handleRefreshAllFinance = useCallback(async () => {
    await Promise.all([onRefresh(), loadCollectionCentreMetadata()]);
  }, [onRefresh, loadCollectionCentreMetadata]);

  // Inspect / verify payment modal
  const [inspectedPayment, setInspectedPayment] =
    useState<AdminPaymentView | null>(null);
  const [selectedStudentLedger, setSelectedStudentLedger] =
    useState<ProfileRecord | null>(null);
  const [studentLedgerSearch, setStudentLedgerSearch] = useState('');
  const [proofUrl, setProofUrl] = useState<string | null>(null);
  const [proofLoading, setProofLoading] = useState(false);
  const [verifyDecision, setVerifyDecision] = useState<
    'verified' | 'rejected' | null
  >(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifySubmitting, setVerifySubmitting] = useState(false);
  const [reconcilingOrderId, setReconcilingOrderId] = useState<string | null>(
    null
  );

  // Manual entry, Corrections, Refunds & Monthly Statement modals
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [correctionTarget, setCorrectionTarget] =
    useState<AdminPaymentView | null>(null);
  const [refundTarget, setRefundTarget] = useState<AdminPaymentView | null>(
    null
  );
  const [activeStatement, setActiveStatement] =
    useState<MonthlyStatementPayload | null>(null);
  const [statementLoadingStudentId, setStatementLoadingStudentId] = useState<
    string | null
  >(null);
  const [showAllLedgerRows, setShowAllLedgerRows] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState<{
    student: ProfileRecord;
    account: MonthlyAccountRecord;
  } | null>(null);
  const [adjComponent, setAdjComponent] = useState<'fixed_charge' | 'food_wallet'>('food_wallet');
  const [adjType, setAdjType] = useState<'credit' | 'debit' | 'reversal' | 'post_close_correction' | 'conflict_resolution'>('credit');
  const [adjRupees, setAdjRupees] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const [adjEvidence, setAdjEvidence] = useState('');
  const [adjSubmitting, setAdjSubmitting] = useState(false);

  // Generate billing modal
  const [billingModalOpen, setBillingModalOpen] = useState(false);
  const [billingMonthInput, setBillingMonthInput] = useState(
    currentMonth.slice(0, 7)
  );
  const [billingDueDateInput, setBillingDueDateInput] = useState('');
  const [billingSubmitting, setBillingSubmitting] = useState(false);

  // Payment & UPI settings modal
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [upiIdInput, setUpiIdInput] = useState(
    portalSettings?.official_upi_id ?? ''
  );
  const [upiPayeeInput, setUpiPayeeInput] = useState(
    portalSettings?.official_upi_payee_name ?? 'BASE University Mess Account'
  );
  const [upiQrInput, setUpiQrInput] = useState(
    portalSettings?.official_upi_qr_url ?? ''
  );
  const [instructionsInput, setInstructionsInput] = useState(
    portalSettings?.payment_instructions ?? ''
  );
  const [dueDayInput, setDueDayInput] = useState(
    portalSettings?.default_due_day_of_month
      ? String(portalSettings.default_due_day_of_month)
      : ''
  );
  const [gatewayModeInput, setGatewayModeInput] = useState<
    Extract<PaymentGatewayMode, 'unconfigured' | 'sandbox'>
  >(
    portalSettings?.payment_gateway_mode === 'sandbox'
      ? 'sandbox'
      : 'unconfigured'
  );
  const [gatewayProviderInput, setGatewayProviderInput] = useState<
    'razorpay' | 'cashfree' | 'payu'
  >(
    (portalSettings?.payment_gateway_provider as
      | 'razorpay'
      | 'cashfree'
      | 'payu') ?? 'razorpay'
  );
  const [settingsSubmitting, setSettingsSubmitting] = useState(false);

  const receiptByPaymentId = useMemo(
    () => new Map(receipts.map((r) => [r.payment_id, r])),
    [receipts]
  );

  const overallMetrics = useMemo(() => {
    const settled = payments.filter(
      (p) =>
        p.payment_status === 'verified' ||
        p.payment_status === 'partially_refunded'
    );
    const totalCollectedPaise = settled.reduce((sum, p) => {
      const eff = getEffectivePaymentSnapshot(p);
      return sum + Math.max(0, eff.amountPaise - (p.refunded_paise ?? 0));
    }, 0);
    const monthAccts = allMonthlyAccounts.filter(
      (a) => a.billing_month === selectedMonth
    );
    const fullyPaidStudents = monthAccts.filter(
      (a) => a.payment_status === 'paid'
    ).length;
    const partiallyPaidStudents = monthAccts.filter(
      (a) => a.payment_status === 'partially_paid'
    ).length;
    const unpaidStudents = monthAccts.filter(
      (a) =>
        a.payment_status === 'pending' ||
        a.payment_status === 'failed' ||
        a.payment_status === 'pending_verification'
    ).length;
    const upiAwaitingCount = payments.filter(
      (p) =>
        ['upi_qr', 'dynamic_upi_qr', 'bank_qr', 'rep_qr', 'cc_qr'].includes(
          p.payment_method
        ) && p.payment_status === 'pending_verification'
    ).length;
    const failedCount = payments.filter(
      (p) => p.payment_status === 'failed'
    ).length;
    const refundsTotalPaise = paymentRefunds
      .filter((r) => r.refund_status === 'successful')
      .reduce((sum, r) => sum + r.refund_amount_paise, 0);
    const manualPaymentsCount = payments.filter(
      (p) => p.is_manual_entry
    ).length;

    return {
      totalCollectedPaise,
      verifiedCount: settled.length,
      pendingAccountsCount: unpaidStudents,
      fullyPaidStudents,
      partiallyPaidStudents,
      unpaidStudents,
      upiAwaitingCount,
      failedCount,
      refundsTotalPaise,
      refundsCount: paymentRefunds.length,
      manualPaymentsCount,
    };
  }, [payments, allMonthlyAccounts, selectedMonth, paymentRefunds]);

  const reconciliation = useMemo(
    () =>
      computeMonthlyReconciliation(
        selectedMonth,
        allMonthlyAccounts,
        payments
      ),
    [selectedMonth, allMonthlyAccounts, payments]
  );

  const expandedOverview = useMemo(
    () =>
      computeExpandedFinancialOverview({
        billingMonth: selectedMonth,
        accounts: allMonthlyAccounts,
        payments,
        refunds: paymentRefunds,
      }),
    [selectedMonth, allMonthlyAccounts, payments, paymentRefunds]
  );

  const componentMetrics = useMemo(() => {
    const monthAccounts = allMonthlyAccounts.filter(
      (a) => a.billing_month === selectedMonth
    );
    const monthAccountIds = new Set(monthAccounts.map((a) => a.id));
    const monthVerifiedPayments = payments.filter(
      (p) =>
        p.payment_status === 'verified' &&
        monthAccountIds.has(p.monthly_account_id)
    );

    let fixedCollectedPaise = 0;
    let walletCollectedPaise = 0;
    for (const p of monthVerifiedPayments) {
      if (p.payment_component === 'fixed_only') {
        fixedCollectedPaise += p.fixed_component_paise || p.amount_paise;
      } else if (p.payment_component === 'wallet_only') {
        walletCollectedPaise += p.wallet_component_paise || p.amount_paise;
      } else {
        const acct = monthAccounts.find((a) => a.id === p.monthly_account_id);
        const f =
          p.fixed_component_paise ||
          acct?.fixed_charge_paise ||
          selectedMonthDefaultFixedPaise;
        const w =
          p.wallet_component_paise ?? Math.max(0, p.amount_paise - f);
        fixedCollectedPaise += f;
        walletCollectedPaise += w;
      }
    }

    const unpaidFixedPaise = monthAccounts.reduce((sum, a) => {
      if (a.fixed_payment_status === 'paid') return sum;
      const fp =
        a.fixed_payable_paise ??
        Math.max(
          0,
          a.fixed_charge_paise -
            (a.carried_in_excess_credit_paise ?? 0) -
            (a.reduction_credit_adjusted_paise ?? 0)
        );
      return sum + fp;
    }, 0);

    const unpaidWalletPaise = monthAccounts.reduce((sum, a) => {
      if (a.wallet_payment_status === 'paid') {
        return sum;
      }
      return sum + (a.wallet_payable_paise ?? a.base_food_wallet_paise);
    }, 0);

    const fullMonthOptOutCount = monthAccounts.filter(
      (a) => a.is_full_month_opt_out
    ).length;
    const partialReductionCount = monthAccounts.filter(
      (a) => a.reduction_credit_paise > 0
    ).length;
    const creditsAdjustedFixedPaise = monthAccounts.reduce(
      (sum, a) => sum + (a.reduction_credit_adjusted_paise ?? 0),
      0
    );
    const excessNegativeAccounts = monthAccounts.filter(
      (a) => (a.carried_out_excess_credit_paise ?? 0) > 0
    );

    return {
      fixedCollectedPaise,
      walletCollectedPaise,
      unpaidFixedPaise,
      unpaidWalletPaise,
      fullMonthOptOutCount,
      partialReductionCount,
      creditsAdjustedFixedPaise,
      excessNegativeCount: excessNegativeAccounts.length,
      excessNegativeTotalPaise: excessNegativeAccounts.reduce(
        (sum, a) => sum + (a.carried_out_excess_credit_paise ?? 0),
        0
      ),
    };
  }, [allMonthlyAccounts, payments, selectedMonth, selectedMonthDefaultFixedPaise]);

  const studentLedgerRows = useMemo(() => {
    const q = studentLedgerSearch.trim().toLowerCase();
    return students
      .filter((s) => {
        if (!q) return true;
        return (
          s.full_name.toLowerCase().includes(q) ||
          (s.student_roll_no ?? '').toLowerCase().includes(q) ||
          s.university_email.toLowerCase().includes(q)
        );
      })
      .map((s) => {
        const acct = allMonthlyAccounts.find(
          (a) => a.student_id === s.id && a.billing_month === selectedMonth
        );
        const stPayments = payments.filter((p) => p.student_id === s.id);
        return { student: s, account: acct ?? null, payments: stPayments };
      });
  }, [students, allMonthlyAccounts, payments, selectedMonth, studentLedgerSearch]);

  const availableYears = useMemo(() => {
    const set = new Set<string>();
    availableMonths.forEach((m) => set.add(m.slice(0, 4)));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [availableMonths]);

  const filteredPayments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return payments.filter((p) => {
      const eff = getEffectivePaymentSnapshot(p);
      if (statusFilter !== 'all' && p.payment_status !== statusFilter) {
        return false;
      }
      if (methodFilter !== 'all' && eff.method !== methodFilter) {
        return false;
      }
      if (componentFilter !== 'all' && eff.component !== componentFilter) {
        return false;
      }
      if (
        monthFilter !== 'all' &&
        p.monthly_account?.billing_month !== monthFilter
      ) {
        return false;
      }
      if (
        yearFilter !== 'all' &&
        !(p.monthly_account?.billing_month ?? '').startsWith(yearFilter)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        (p.student?.full_name ?? '').toLowerCase().includes(q) ||
        (p.student?.student_roll_no ?? '').toLowerCase().includes(q) ||
        (p.upi_utr ?? '').toLowerCase().includes(q) ||
        (p.gateway_payment_id ?? '').toLowerCase().includes(q) ||
        (p.payment_reference ?? '').toLowerCase().includes(q) ||
        (eff.reference ?? '').toLowerCase().includes(q) ||
        (p.receipt_number ?? '').toLowerCase().includes(q)
      );
    });
  }, [
    payments,
    searchQuery,
    statusFilter,
    methodFilter,
    componentFilter,
    monthFilter,
    yearFilter,
  ]);

  const handleOpenInspect = (payment: AdminPaymentView) => {
    setInspectedPayment(payment);
    setProofUrl(null);
    setVerifyDecision(null);
    setRejectionReason('');
    setVerifyError(null);
  };

  const handleLoadProof = async (storagePath: string) => {
    setProofLoading(true);
    try {
      const signed = await getSignedPaymentProofUrl(storagePath);
      setProofUrl(signed);
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Proof unavailable',
        description:
          err instanceof Error ? err.message : 'Could not load uploaded proof.',
      });
    } finally {
      setProofLoading(false);
    }
  };

  const handleVerifyDecision = async () => {
    if (!inspectedPayment || !verifyDecision) return;
    if (verifyDecision === 'rejected' && rejectionReason.trim().length < 3) {
      setVerifyError('Please enter a clear rejection reason (min 3 characters).');
      return;
    }

    setVerifySubmitting(true);
    setVerifyError(null);
    try {
      const updated = await verifyUpiPaymentAdmin({
        paymentId: inspectedPayment.id,
        decision: verifyDecision,
        rejectionReason:
          verifyDecision === 'rejected' ? rejectionReason : undefined,
      });

      setInspectedPayment(null);
      await onRefresh();

      showToast({
        tone: verifyDecision === 'verified' ? 'success' : 'warning',
        title:
          verifyDecision === 'verified'
            ? 'UPI payment verified & receipt issued'
            : 'UPI submission rejected',
        description:
          verifyDecision === 'verified' && updated.receipt_number
            ? `Receipt ${updated.receipt_number} generated.`
            : 'Student monthly account returned to Pending status.',
      });
    } catch (err) {
      setVerifyError(
        err instanceof Error ? err.message : 'Verification failed.'
      );
    } finally {
      setVerifySubmitting(false);
    }
  };

  const handleGenerateBilling = async (e: React.FormEvent) => {
    e.preventDefault();
    setBillingSubmitting(true);
    try {
      const billingMonthDate = `${billingMonthInput}-01`;
      const result = await generateMonthlyBillingAdmin({
        billingMonth: billingMonthDate,
        dueDate: billingDueDateInput || null,
      });

      setBillingModalOpen(false);
      await onRefresh();

      showToast({
        tone: 'success',
        title: `Billing synced for ${formatBillingMonth(result.billing_month)}`,
        description: `Scanned ${result.active_students} active students (${result.new_accounts_created} new accounts created).`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Billing generation failed',
        description: err instanceof Error ? err.message : 'Database error.',
      });
    } finally {
      setBillingSubmitting(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsSubmitting(true);
    try {
      const parsedDueDay = dueDayInput.trim() ? Number(dueDayInput) : null;
      await updatePaymentSettingsAdmin({
        officialUpiId: upiIdInput.trim() || null,
        officialUpiPayeeName: upiPayeeInput.trim() || COMMITTEE_NAME,
        officialUpiQrUrl: upiQrInput.trim() || null,
        paymentInstructions: instructionsInput.trim(),
        defaultDueDay: parsedDueDay,
        paymentGatewayMode: gatewayModeInput,
        paymentGatewayProvider: gatewayProviderInput,
        upiQrMode: 'provider_dynamic',
      });

      setSettingsOpen(false);
      await onRefresh();

      showToast({
        tone: 'success',
        title: 'Payment settings updated',
        description: `Saved provider (${gatewayProviderInput}) & official UPI configuration for ${COMMITTEE_NAME}.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Could not save settings',
        description: err instanceof Error ? err.message : 'Server error.',
      });
    } finally {
      setSettingsSubmitting(false);
    }
  };

  const handleExportExcel = () => {
    const monthAccounts = allMonthlyAccounts.filter(
      (a) => a.billing_month === selectedMonth
    );
    const ledgerRows = students.map((student) => {
      const acct = monthAccounts.find((a) => a.student_id === student.id);
      const acctPayments = payments.filter(
        (p) => p.student_id === student.id && p.monthly_account_id === acct?.id
      );
      const acctRefunds = paymentRefunds.filter(
        (r) =>
          r.student_id === student.id &&
          r.monthly_account_id === acct?.id &&
          r.refund_status === 'successful'
      );
      const acctCorr = paymentCorrections.filter(
        (c) => c.student_id === student.id && c.monthly_account_id === acct?.id
      );

      const paidEntries = acctPayments.filter(
        (p) =>
          p.payment_status === 'verified' ||
          p.payment_status === 'partially_refunded' ||
          p.payment_status === 'refunded'
      );
      const paidDates = paidEntries
        .map((p) => formatShortDate(getEffectivePaymentSnapshot(p).paidAt))
        .join('; ');
      const paidMethods = paidEntries
        .map((p) => formatPaymentMethodLabel(getEffectivePaymentSnapshot(p).method))
        .join('; ');
      const txIds = paidEntries
        .map((p) => getEffectivePaymentSnapshot(p).reference ?? '—')
        .join('; ');

      const totalPaidInr =
        ((acct?.fixed_paid_paise ?? 0) + (acct?.wallet_paid_paise ?? 0)) / 100;
      const refundInr =
        acctRefunds.reduce((s, r) => s + r.refund_amount_paise, 0) / 100;
      const outstandingInr =
        ((acct?.fixed_payable_paise ?? 0) +
          (acct?.is_full_month_opt_out ? 0 : acct?.wallet_payable_paise ?? 0)) /
        100;
      const adjustmentsInr =
        ((acct?.reduction_credit_adjusted_paise ?? 0) +
          (acct?.carried_in_excess_credit_paise ?? 0)) /
        100;

      return [
        student.full_name,
        student.student_roll_no ?? '—',
        (acct?.fixed_charge_paise ?? 0) / 100,
        (acct?.is_full_month_opt_out ? 0 : acct?.base_food_wallet_paise ?? 0) / 100,
        paidDates || '—',
        totalPaidInr,
        paidMethods || '—',
        txIds || '—',
        formatPaymentStatusLabel(acct?.payment_status ?? 'pending'),
        refundInr,
        acctCorr.length,
        adjustmentsInr,
        totalPaidInr,
        outstandingInr,
      ];
    });

    const txRows = filteredPayments.map((p) => {
      const eff = getEffectivePaymentSnapshot(p);
      return [
        p.student?.full_name ?? 'Unknown',
        p.student?.student_roll_no ?? '—',
        p.monthly_account
          ? formatBillingMonth(p.monthly_account.billing_month)
          : '—',
        eff.component,
        formatPaymentMethodLabel(eff.method),
        eff.reference ?? '—',
        eff.amountPaise / 100,
        (p.refunded_paise ?? 0) / 100,
        formatPaymentStatusLabel(p.payment_status),
        p.receipt_number ?? '—',
        formatShortDate(eff.paidAt),
      ];
    });

    downloadXlsxWorkbook(`BASEU_Mess_Payments_${selectedMonth.slice(0, 7)}.xlsx`, [
      {
        name: `Ledger_${selectedMonth.slice(0, 7)}`,
        headers: [
          'Student Name',
          'Registration Number',
          'Fixed Charges (INR)',
          'Food Wallet Allocation (INR)',
          'Payment Dates',
          'Amounts Paid (INR)',
          'Payment Method',
          'Transaction ID',
          'Verification Status',
          'Refunds (INR)',
          'Corrections Count',
          'Adjustments (INR)',
          'Total Collections (INR)',
          'Outstanding Balance (INR)',
        ],
        rows: ledgerRows,
      },
      {
        name: 'Transactions',
        headers: [
          'Student Name',
          'Registration Number',
          'Billing Cycle',
          'Fee Component',
          'Payment Method',
          'Transaction Reference',
          'Effective Amount (INR)',
          'Refunded (INR)',
          'Status',
          'Receipt Number',
          'Paid Date',
        ],
        rows: txRows,
      },
    ]);

    showToast({
      tone: 'success',
      title: `Exported ${formatBillingMonth(selectedMonth)} Excel Report`,
      description: `Workbook downloaded with ${ledgerRows.length} student rows and ${txRows.length} payment records.`,
    });
  };

  const handleOpenStudentStatement = async (studentId: string) => {
    setStatementLoadingStudentId(studentId);
    try {
      const stmt = await fetchMonthlyStatementAdmin({
        studentId,
        billingMonth: selectedMonth,
      });
      setActiveStatement(stmt);
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Statement unavailable',
        description:
          err instanceof Error ? err.message : 'Could not fetch statement.',
      });
    } finally {
      setStatementLoadingStudentId(null);
    }
  };

  const handleCheckGatewayStatus = async (orderId: string) => {
    setReconcilingOrderId(orderId);
    try {
      const res = await verifyOnlinePaymentCallback({
        orderId,
        outcome: 'reconcile',
      });
      await onRefresh();
      showToast({
        tone: res.status === 'verified' ? 'success' : 'info',
        title: `Gateway Reconciliation: ${res.status.replace(/_/g, ' ')}`,
        description:
          res.status === 'verified'
            ? 'Provider confirmed capture; receipt issued and balances synchronized.'
            : 'Transaction has not been captured by provider yet.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Provider status check failed',
        description: err instanceof Error ? err.message : 'Unable to reconcile.',
      });
    } finally {
      setReconcilingOrderId(null);
    }
  };

  const paymentColumns: TableColumn<AdminPaymentView>[] = [
    {
      key: 'student',
      header: 'Student',
      render: (row) => (
        <div>
          <p className="font-medium text-[#202A36]">
            {row.student?.full_name ?? 'Unknown Student'}
          </p>
          <p className="text-xs text-[#5F6B78] tabular-nums">
            {row.student?.student_roll_no ?? '—'}
          </p>
        </div>
      ),
    },
    {
      key: 'month',
      header: 'Cycle',
      render: (row) => (
        <span className="text-xs text-[#202A36] tabular-nums">
          {row.monthly_account
            ? formatBillingMonth(row.monthly_account.billing_month)
            : '—'}
        </span>
      ),
    },
    {
      key: 'method',
      header: 'Method & Reference',
      render: (row) => {
        const eff = getEffectivePaymentSnapshot(row);
        return (
          <div>
            <p className="text-xs font-medium text-[#142238]">
              {formatPaymentMethodLabel(eff.method)}
              {row.is_manual_entry && (
                <span className="ml-1.5 text-[10px] bg-[#F7F7F3] px-1.5 py-0.5 rounded text-[#34465D]">
                  Manual
                </span>
              )}
              {row.is_corrected && (
                <span className="ml-1.5 text-[10px] bg-[#F9F3E6] px-1.5 py-0.5 rounded text-[#6F5524]">
                  Corrected
                </span>
              )}
            </p>
            <p className="text-xs font-mono text-[#5F6B78]">
              {eff.reference ?? '—'}
            </p>
          </div>
        );
      },
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (row) => {
        const eff = getEffectivePaymentSnapshot(row);
        return (
          <div className="text-right">
            <span className="tabular-nums font-semibold text-[#142238]">
              {formatINR(eff.amountPaise)}
            </span>
            {(row.refunded_paise ?? 0) > 0 && (
              <p className="text-[11px] text-[#9E342D] tabular-nums">
                Refunded: {formatINR(row.refunded_paise ?? 0)}
              </p>
            )}
          </div>
        );
      },
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => (
        <StatusBadge
          tone={paymentStatusToBadgeTone(row.payment_status)}
          label={formatPaymentStatusLabel(row.payment_status)}
        />
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (row) => {
        const receipt = receiptByPaymentId.get(row.id);
        return (
          <div className="inline-flex items-center gap-2">
            {canDownloadReceipt(row, receipt) && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onOpenReceipt(resolveEffectiveReceipt(receipt, payments))}
                leftIcon={<FileText className="w-3.5 h-3.5" />}
              >
                Receipt
              </Button>
            )}
            <Button
              variant={
                row.payment_status === 'pending_verification'
                  ? 'primary'
                  : 'ghost'
              }
              size="sm"
              onClick={() => handleOpenInspect(row)}
            >
              {row.payment_status === 'pending_verification'
                ? 'Review UPI'
                : 'Details'}
            </Button>
          </div>
        );
      },
    },
  ];

  const pendingVerificationCount = useMemo(
    () => payments.filter((p) => p.payment_status === 'pending_verification').length,
    [payments]
  );

  return (
    <div className="space-y-6">
      {/* Sub-navigation under Finance & Billing */}
      <div className="bg-white border border-[#142238]/10 rounded-2xl p-2 flex flex-wrap gap-1.5">
        {(
          [
            { id: 'overview', label: 'Finance Overview' },
            { id: 'management', label: 'Payment Management' },
            { id: 'settings', label: 'Payment Settings' },
            { id: 'representatives', label: 'Representatives' },
            { id: 'central_collection', label: 'Central Collection (CC)' },
            {
              id: 'approval_queue',
              label:
                pendingVerificationCount > 0
                  ? `Approval Queue (${pendingVerificationCount})`
                  : 'Approval Queue',
            },
            { id: 'rep_collections', label: 'Representative Collections' },
            { id: 'reports', label: 'Payment Reports' },
          ] as const
        ).map((nav) => (
          <button
            key={nav.id}
            type="button"
            onClick={() => setFinanceSection(nav.id)}
            className={[
              'px-3.5 py-2 rounded-xl text-xs font-medium transition-colors cursor-pointer',
              financeSection === nav.id
                ? 'bg-[#142238] text-white'
                : 'text-[#5F6B78] hover:text-[#142238] hover:bg-[#F7F7F3]',
            ].join(' ')}
          >
            {nav.label}
          </button>
        ))}
      </div>

      {financeSection !== 'overview' ? (
        <AdminPaymentCollectionCentre
          section={financeSection}
          selectedMonth={selectedMonth}
          students={students}
          allMonthlyAccounts={allMonthlyAccounts}
          payments={payments}
          receipts={receipts}
          portalSettings={portalSettings}
          batches={batches}
          representatives={paymentReps}
          centralAccounts={centralAccounts}
          storageUsage={storageUsage}
          onRefresh={handleRefreshAllFinance}
          onOpenReceipt={onOpenReceipt}
        />
      ) : (
        <div className="space-y-8">
      {/* Top Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="font-editorial text-2xl font-medium text-[#142238]">
            Financial Overview &amp; Reconciliation
          </h2>
          <p className="text-xs text-[#5F6B78] mt-0.5">
            Only server-verified transactions count toward collected totals.
          </p>
        </div>
          <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setManualModalOpen(true)}
            leftIcon={<Plus className="w-3.5 h-3.5" />}
          >
            Record Manual Payment
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleExportExcel}
            leftIcon={<FileSpreadsheet className="w-3.5 h-3.5" />}
          >
            Export Excel (.xlsx)
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setUpiIdInput(portalSettings?.official_upi_id ?? '');
              setUpiPayeeInput(
                portalSettings?.official_upi_payee_name ?? COMMITTEE_NAME
              );
              setUpiQrInput(portalSettings?.official_upi_qr_url ?? '');
              setInstructionsInput(portalSettings?.payment_instructions ?? '');
              setDueDayInput(
                portalSettings?.default_due_day_of_month
                  ? String(portalSettings.default_due_day_of_month)
                  : ''
              );
              setGatewayModeInput(
                portalSettings?.payment_gateway_mode === 'sandbox'
                  ? 'sandbox'
                  : 'unconfigured'
              );
              setGatewayProviderInput(
                (portalSettings?.payment_gateway_provider as
                  | 'razorpay'
                  | 'cashfree'
                  | 'payu') ?? 'razorpay'
              );
              setSettingsOpen(true);
            }}
            leftIcon={<Settings2 className="w-3.5 h-3.5" />}
          >
            UPI &amp; Gateway Config
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => setBillingModalOpen(true)}
            leftIcon={<CalendarPlus className="w-3.5 h-3.5" />}
          >
            Generate Monthly Billing
          </Button>
        </div>
      </div>

      {/* Financial KPI Grid (6 metrics) */}
      <section className="grid grid-cols-2 lg:grid-cols-6 gap-4">
        <div className="rounded-2xl bg-white border border-[#142238]/10 p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs text-[#5F6B78]">
            <span>Students</span>
            <Users className="w-3.5 h-3.5" />
          </div>
          <p className="mt-2 font-editorial text-2xl text-[#142238]">
            <AnimatedIntegerCounter value={students.length} />
          </p>
        </div>

        <div className="rounded-2xl bg-[#142238] text-white p-4 sm:p-5 col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between text-xs text-white/75">
            <span>Collected</span>
            <IndianRupee className="w-3.5 h-3.5 text-[#C8AD7F]" />
          </div>
          <p className="mt-2 font-editorial text-2xl text-white">
            <AnimatedMoneyCounter paise={overallMetrics.totalCollectedPaise} />
          </p>
        </div>

        <div className="rounded-2xl bg-white border border-[#142238]/10 p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs text-[#5F6B78]">
            <span>Paid / Partial / Unpaid</span>
            <CheckCircle2 className="w-3.5 h-3.5 text-[#467E59]" />
          </div>
          <p className="mt-2 font-editorial text-xl text-[#142238] tabular-nums">
            {overallMetrics.fullyPaidStudents} / {overallMetrics.partiallyPaidStudents} / {overallMetrics.unpaidStudents}
          </p>
        </div>

        <div className="rounded-2xl bg-white border border-[#142238]/10 p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs text-[#5F6B78]">
            <span>Refunds / Manual</span>
            <Clock className="w-3.5 h-3.5 text-[#B38E4D]" />
          </div>
          <p className="mt-2 font-editorial text-xl text-[#142238] tabular-nums">
            {formatINR(overallMetrics.refundsTotalPaise)} · {overallMetrics.manualPaymentsCount}
          </p>
        </div>

        <div className="rounded-2xl bg-white border border-[#142238]/10 p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs text-[#5F6B78]">
            <span>UPI Queue</span>
            <AlertTriangle className="w-3.5 h-3.5 text-[#B38E4D]" />
          </div>
          <p className="mt-2 font-editorial text-2xl text-[#6F5524] tabular-nums">
            {overallMetrics.upiAwaitingCount}
          </p>
        </div>

        <div className="rounded-2xl bg-white border border-[#142238]/10 p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs text-[#5F6B78]">
            <span>Failed</span>
            <ShieldAlert className="w-3.5 h-3.5 text-[#9E342D]" />
          </div>
          <p className="mt-2 font-editorial text-2xl text-[#9E342D] tabular-nums">
            {overallMetrics.failedCount}
          </p>
        </div>
      </section>

      {/* Monthly Reconciliation Breakdown */}
      <section className="rounded-2xl bg-white border border-[#142238]/10 p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#142238]/8">
          <div>
            <h3 className="text-base font-semibold text-[#142238]">
              Monthly Financial Reconciliation
            </h3>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Expected vs. verified collections across {reconciliation.accountCount}{' '}
              billed accounts.
            </p>
          </div>
          <div className="w-full sm:w-48">
            <Select
              compact
              aria-label="Select billing month for reconciliation"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
            >
              {availableMonths.map((m) => (
                <option key={m} value={m}>
                  {formatBillingMonth(m)}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div className="p-4 rounded-xl bg-[#F7F7F3] border border-[#142238]/8">
            <p className="text-xs text-[#5F6B78]">Expected Monthly Collection</p>
            <p className="mt-1 font-editorial text-2xl text-[#142238] tabular-nums">
              {formatINR(reconciliation.expectedCollectionPaise)}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/50">
            <p className="text-xs text-[#245235]">Actual Verified Collection</p>
            <p className="mt-1 font-editorial text-2xl text-[#245235] tabular-nums">
              {formatINR(reconciliation.actualVerifiedCollectionPaise)}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/50">
            <p className="text-xs text-[#6F5524]">Outstanding Payments</p>
            <p className="mt-1 font-editorial text-2xl text-[#6F5524] tabular-nums">
              {formatINR(reconciliation.outstandingCollectionPaise)}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-[#142238]/10">
            <p className="text-xs text-[#5F6B78]">Fixed Charges Billed</p>
            <p className="mt-1 font-editorial text-xl text-[#142238] tabular-nums">
              {formatINR(reconciliation.fixedChargeAllocationPaise)}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-[#142238]/10">
            <p className="text-xs text-[#5F6B78]">Base Food Wallet Allocated</p>
            <p className="mt-1 font-editorial text-xl text-[#142238] tabular-nums">
              {formatINR(reconciliation.baseFoodWalletAllocationPaise)}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-[#142238]/10">
            <p className="text-xs text-[#5F6B78]">
              Reduction Credits Issued (Wallet)
            </p>
            <p className="mt-1 font-editorial text-xl text-[#245235] tabular-nums">
              +{formatINR(reconciliation.reductionCreditsAllocatedPaise)}
            </p>
          </div>
        </div>

        {/* Component Collections, Opt-Outs & Excess Credit Breakdown */}
        <div className="mt-4 pt-4 border-t border-[#142238]/8 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="p-3.5 rounded-xl bg-[#EEF4EF]/60 border border-[#9DBBA5]/40">
            <p className="text-[#245235]">Fixed Charges Collected</p>
            <p className="mt-1 font-semibold text-base text-[#142238] tabular-nums">
              {formatINR(componentMetrics.fixedCollectedPaise)}
            </p>
            <p className="text-[11px] text-[#5F6B78] tabular-nums mt-0.5">
              Unpaid: {formatINR(componentMetrics.unpaidFixedPaise)}
            </p>
          </div>
          <div className="p-3.5 rounded-xl bg-[#EEF4EF]/60 border border-[#9DBBA5]/40">
            <p className="text-[#245235]">Food Wallet Collected</p>
            <p className="mt-1 font-semibold text-base text-[#142238] tabular-nums">
              {formatINR(componentMetrics.walletCollectedPaise)}
            </p>
            <p className="text-[11px] text-[#5F6B78] tabular-nums mt-0.5">
              Unpaid: {formatINR(componentMetrics.unpaidWalletPaise)}
            </p>
          </div>
          <div className="p-3.5 rounded-xl bg-[#F7F7F3] border border-[#142238]/10">
            <p className="text-[#5F6B78]">Full-Month Opt-Outs / Partial</p>
            <p className="mt-1 font-semibold text-base text-[#142238] tabular-nums">
              {componentMetrics.fullMonthOptOutCount} opt-out ·{' '}
              {componentMetrics.partialReductionCount} partial
            </p>
            <p className="text-[11px] text-[#245235] tabular-nums mt-0.5">
              Fixed credit adj: {formatINR(componentMetrics.creditsAdjustedFixedPaise)}
            </p>
          </div>
          <div className="p-3.5 rounded-xl bg-[#F9F3E6]/70 border border-[#C8AD7F]/50">
            <p className="text-[#6F5524]">Excess Negative Balances</p>
            <p className="mt-1 font-semibold text-base text-[#142238] tabular-nums">
              {componentMetrics.excessNegativeCount} student(s)
            </p>
            <p className="text-[11px] text-[#6F5524] tabular-nums mt-0.5">
              Carry-forward: −{formatINR(componentMetrics.excessNegativeTotalPaise)}
            </p>
          </div>
        </div>

        {/* Gross vs Adjustments vs Refunds vs Net Strip & Trends */}
        <div className="mt-4 pt-4 border-t border-[#142238]/8 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10">
              <p className="text-[#5F6B78]">Gross Verified</p>
              <p className="mt-1 font-semibold text-sm text-[#142238] tabular-nums">
                {formatINR(expandedOverview.grossVerifiedPaise)}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10">
              <p className="text-[#5F6B78]">Net Corrections</p>
              <p className="mt-1 font-semibold text-sm text-[#142238] tabular-nums">
                {expandedOverview.correctionsNetDeltaPaise >= 0 ? '+' : ''}
                {formatINR(expandedOverview.correctionsNetDeltaPaise)}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-[#FDF2F1]/70 border border-[#9E342D]/20">
              <p className="text-[#9E342D]">Successful Refunds</p>
              <p className="mt-1 font-semibold text-sm text-[#9E342D] tabular-nums">
                -{formatINR(expandedOverview.refundsTotalPaise)}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-[#142238] text-white">
              <p className="text-white/75">Net Verified Collection</p>
              <p className="mt-1 font-semibold text-sm tabular-nums">
                {formatINR(expandedOverview.netVerifiedPaise)}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/50">
              <p className="text-[#245235]">Collection Rate</p>
              <p className="mt-1 font-semibold text-sm text-[#245235] tabular-nums">
                {expandedOverview.collectionRatePct.toFixed(1)}%
              </p>
              <p className="text-[10px] text-[#5F6B78] tabular-nums">
                {expandedOverview.paidStudentsCount} paid · {expandedOverview.partiallyPaidStudentsCount} partial · {expandedOverview.unpaidStudentsCount} unpaid
              </p>
            </div>
          </div>

          {(expandedOverview.dailyTrend.length > 0 || expandedOverview.monthlyTrend.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
              {expandedOverview.monthlyTrend.length > 0 && (
                <div className="p-3.5 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 space-y-2">
                  <p className="font-semibold text-[#142238]">Monthly Collection Comparison</p>
                  <div className="space-y-1.5">
                    {expandedOverview.monthlyTrend.map((mt) => {
                      const pct =
                        mt.expectedPaise > 0
                          ? Math.min(100, Math.round((mt.collectedPaise / mt.expectedPaise) * 100))
                          : 0;
                      return (
                        <div key={mt.billingMonth} className="space-y-1">
                          <div className="flex justify-between tabular-nums">
                            <span className="text-[#5F6B78]">{formatBillingMonth(mt.billingMonth)}</span>
                            <span className="font-medium text-[#142238]">
                              {formatINR(mt.collectedPaise)} / {formatINR(mt.expectedPaise)} ({pct}%)
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-[#142238]/10 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-[#142238]"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {expandedOverview.dailyTrend.length > 0 && (
                <div className="p-3.5 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 space-y-2">
                  <p className="font-semibold text-[#142238]">Recent Daily Verified Collections</p>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {expandedOverview.dailyTrend.map((dt) => (
                      <div key={dt.date} className="flex items-center justify-between tabular-nums">
                        <span className="text-[#5F6B78]">
                          {formatShortDate(dt.date)} ({dt.count})
                        </span>
                        <span className="font-semibold text-[#245235]">
                          {formatINR(dt.amountPaise)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Payment Management & UPI Verification Table */}
      <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-[#142238]">
                Payment Management &amp; UPI Verification
              </h3>
              <p className="text-xs text-[#5F6B78] mt-0.5">
                Inspect UTR references, view uploaded proofs, verify/reject UPI
                submissions, and download receipts.
              </p>
            </div>
            <StatusBadge
              tone="posted"
              label={`${filteredPayments.length} Records`}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
            <SearchInput
              ariaLabel="Search payments by student, roll number, or UTR"
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search student, roll no, UTR..."
            />

            <Select
              compact
              aria-label="Filter by year"
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
            >
              <option value="all">All Years</option>
              {availableYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </Select>

            <Select
              compact
              aria-label="Filter by month"
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
            >
              <option value="all">All Months</option>
              {availableMonths.map((m) => (
                <option key={m} value={m}>
                  {formatBillingMonth(m)}
                </option>
              ))}
            </Select>

            <Select
              compact
              aria-label="Filter by component"
              value={componentFilter}
              onChange={(e) => setComponentFilter(e.target.value)}
            >
              <option value="all">All Components</option>
              <option value="fixed_only">Fixed Charges Only</option>
              <option value="wallet_only">Food Wallet Only</option>
              <option value="both">Both Together</option>
            </Select>

            <Select
              compact
              aria-label="Filter by method"
              value={methodFilter}
              onChange={(e) => setMethodFilter(e.target.value)}
            >
              <option value="all">All Methods</option>
              <option value="rep_qr">Batch Representative QR</option>
              <option value="cc_qr">CC — Central Collection</option>
              <option value="bank_qr">Direct Bank QR</option>
              <option value="dynamic_upi_qr">Dynamic UPI QR</option>
              <option value="upi_qr">UPI QR</option>
              <option value="razorpay_online">Razorpay Online</option>
              <option value="cashfree_online">Cashfree Online</option>
              <option value="payu_online">PayU Online</option>
              <option value="cash">Cash</option>
              <option value="bank_transfer">Bank Transfer</option>
              <option value="other">Other</option>
            </Select>

            <Select
              compact
              aria-label="Filter by payment status"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as 'all' | PaymentStatus)
              }
            >
              <option value="all">All Statuses</option>
              <option value="pending_verification">Pending Verification</option>
              <option value="verified">Successful</option>
              <option value="initiated">Initiated</option>
              <option value="pending">Pending</option>
              <option value="failed">Failed</option>
              <option value="rejected">Rejected</option>
              <option value="refunded">Refunded</option>
              <option value="partially_refunded">Partially Refunded</option>
              <option value="cancelled">Cancelled</option>
            </Select>
          </div>
        </div>

        <ResponsiveTable
          data={filteredPayments}
          keyExtractor={(row) => row.id}
          columns={paymentColumns}
          emptyState={
            <p className="py-10 px-6 text-center text-sm text-[#5F6B78]">
              No payment records match the selected filters.
            </p>
          }
          renderMobileRow={(row) => {
            const receipt = receiptByPaymentId.get(row.id);
            return (
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-[#142238]">
                      {row.student?.full_name ?? 'Unknown Student'}
                    </p>
                    <p className="text-xs text-[#5F6B78] tabular-nums">
                      {row.student?.student_roll_no ?? '—'} ·{' '}
                      {formatPaymentMethodLabel(row.payment_method)}
                    </p>
                  </div>
                  <StatusBadge
                    tone={paymentStatusToBadgeTone(row.payment_status)}
                    label={formatPaymentStatusLabel(row.payment_status)}
                  />
                </div>
                <p className="text-xs font-mono text-[#5F6B78]">
                  Ref: {row.upi_utr ?? row.gateway_payment_id ?? row.gateway_order_id ?? '—'}
                </p>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[#142238] tabular-nums">
                    {formatINR(row.amount_paise)}
                  </span>
                  <div className="flex items-center gap-2">
                    {canDownloadReceipt(row, receipt) && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onOpenReceipt(receipt)}
                      >
                        Receipt
                      </Button>
                    )}
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => handleOpenInspect(row)}
                    >
                      {row.payment_status === 'pending_verification'
                        ? 'Verify'
                        : 'Details'}
                    </Button>
                  </div>
                </div>
              </div>
            );
          }}
        />
      </section>

      {/* Student-Level Component Financial Breakdown */}
      <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-[#142238]">
              Student Financial Details ({formatBillingMonth(selectedMonth)})
            </h3>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Component-level Fixed Charge &amp; Food Wallet status, opt-out
              credits, and excess carry-forward balances per student.
            </p>
          </div>
          <div className="w-full sm:w-64">
            <SearchInput
              ariaLabel="Search student financial records"
              value={studentLedgerSearch}
              onChange={setStudentLedgerSearch}
              placeholder="Search student name or reg no..."
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#142238]/10 text-[11px] uppercase tracking-[0.06em] text-[#5F6B78] bg-[#F7F7F3]/60">
                <th className="py-2.5 px-5 font-medium">Student</th>
                <th className="py-2.5 px-4 font-medium">Fixed Status</th>
                <th className="py-2.5 px-4 font-medium">Wallet Status</th>
                <th className="py-2.5 px-4 font-medium text-right">
                  Fixed / Excess Bal
                </th>
                <th className="py-2.5 px-5 font-medium text-right">History</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#142238]/8">
              {(showAllLedgerRows ? studentLedgerRows : studentLedgerRows.slice(0, 25)).map(({ student, account }) => {
                const excessOut = account?.carried_out_excess_credit_paise ?? 0;
                const fixedPay =
                  account?.fixed_payable_paise ??
                  account?.fixed_charge_paise ??
                  selectedMonthDefaultFixedPaise;
                return (
                  <tr key={student.id}>
                    <td className="py-3 px-5">
                      <p className="font-medium text-[#142238]">
                        {student.full_name}
                      </p>
                      <p className="text-[11px] font-mono text-[#5F6B78]">
                        {student.student_roll_no ?? '—'}
                      </p>
                    </td>
                    <td className="py-3 px-4">
                      <StatusBadge
                        tone={paymentStatusToBadgeTone(
                          account?.fixed_payment_status ?? 'unpaid'
                        )}
                        label={formatComponentStatusLabel(
                          account?.fixed_payment_status
                        )}
                      />
                    </td>
                    <td className="py-3 px-4">
                      <StatusBadge
                        tone={paymentStatusToBadgeTone(
                          account?.wallet_payment_status ?? 'unpaid'
                        )}
                        label={formatComponentStatusLabel(
                          account?.wallet_payment_status
                        )}
                      />
                    </td>
                    <td className="py-3 px-4 text-right font-semibold tabular-nums text-[#142238]">
                      {excessOut > 0
                        ? `−${formatINR(excessOut)} (Overpaid)`
                        : formatINR(fixedPay + (account?.wallet_payable_paise ?? 0))}
                    </td>
                    <td className="py-3 px-5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {account && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setAdjustTarget({ student, account });
                              setAdjComponent('food_wallet');
                              setAdjType('credit');
                              setAdjRupees('');
                              setAdjReason('');
                              setAdjEvidence('');
                            }}
                            leftIcon={<Edit3 className="w-3.5 h-3.5" />}
                          >
                            Adjust
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={statementLoadingStudentId === student.id}
                          onClick={() => handleOpenStudentStatement(student.id)}
                          leftIcon={<FileSpreadsheet className="w-3.5 h-3.5" />}
                        >
                          Statement
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setSelectedStudentLedger(student)}
                        >
                          View Ledger
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {studentLedgerRows.length > 25 && (
          <div className="px-5 py-3 border-t border-[#142238]/8 bg-[#F7F7F3]/40 flex items-center justify-between text-xs text-[#5F6B78]">
            <span className="tabular-nums">
              Showing {showAllLedgerRows ? studentLedgerRows.length : 25} of{' '}
              {studentLedgerRows.length} student accounts
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowAllLedgerRows((prev) => !prev)}
            >
              {showAllLedgerRows ? 'Show Top 25' : `Show All ${studentLedgerRows.length}`}
            </Button>
          </div>
        )}
      </section>

      {/* Modal: Student-Level Transaction History */}
      <Modal
        open={Boolean(selectedStudentLedger)}
        onClose={() => setSelectedStudentLedger(null)}
        title={selectedStudentLedger?.full_name ?? 'Student Financial History'}
        subtitle={
          selectedStudentLedger
            ? `${selectedStudentLedger.student_roll_no ?? ''} · ${selectedStudentLedger.university_email}`
            : undefined
        }
      >
        {selectedStudentLedger && (
          <div className="space-y-4 text-xs">
            <div className="space-y-2">
              <p className="font-semibold text-[#142238]">
                Monthly Accounts History
              </p>
              {allMonthlyAccounts
                .filter((a) => a.student_id === selectedStudentLedger.id)
                .map((acct) => (
                  <div
                    key={acct.id}
                    className="rounded-xl border border-[#142238]/10 bg-[#F7F7F3]/70 p-3 space-y-1 tabular-nums"
                  >
                    <div className="flex justify-between font-semibold text-[#142238]">
                      <span>{formatBillingMonth(acct.billing_month)}</span>
                      <span>
                        {acct.carried_out_excess_credit_paise
                          ? `Excess −${formatINR(acct.carried_out_excess_credit_paise)}`
                          : `Payable ${formatINR(acct.amount_payable_paise)}`}
                      </span>
                    </div>
                    <div className="flex justify-between text-[#5F6B78]">
                      <span>
                        Fixed: {formatComponentStatusLabel(acct.fixed_payment_status)}
                      </span>
                      <span>
                        Wallet:{' '}
                        {formatComponentStatusLabel(
                          acct.wallet_payment_status,
                          acct.is_full_month_opt_out
                        )}
                      </span>
                    </div>
                  </div>
                ))}
            </div>
            <div className="space-y-2">
              <p className="font-semibold text-[#142238]">
                Payment Submissions
              </p>
              {payments.filter((p) => p.student_id === selectedStudentLedger.id)
                .length === 0 ? (
                <p className="text-[#5F6B78]">No payment submissions yet.</p>
              ) : (
                payments
                  .filter((p) => p.student_id === selectedStudentLedger.id)
                  .map((p) => (
                    <div
                      key={p.id}
                      className="rounded-lg border border-[#142238]/10 p-2.5 flex justify-between items-center tabular-nums"
                    >
                      <div>
                        <p className="font-medium text-[#142238]">
                          {p.payment_component === 'fixed_only'
                            ? 'Fixed Charges'
                            : p.payment_component === 'wallet_only'
                            ? 'Food Wallet'
                            : 'Both Together'}{' '}
                          · {formatPaymentMethodLabel(p.payment_method)}
                        </p>
                        <p className="text-[11px] text-[#5F6B78]">
                          {formatShortDate(p.paid_at ?? p.created_at)}
                        </p>
                      </div>
                      <span className="font-semibold text-[#142238]">
                        {formatINR(p.amount_paise)} (
                        {formatPaymentStatusLabel(p.payment_status)})
                      </span>
                    </div>
                  ))
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Inspect / Verify UPI Payment Modal */}
      <Modal
        open={Boolean(inspectedPayment)}
        onClose={() => !verifySubmitting && setInspectedPayment(null)}
        title="Payment Inspection & Verification"
        subtitle={
          inspectedPayment
            ? `${inspectedPayment.student?.full_name ?? 'Student'} · ${
                inspectedPayment.student?.student_roll_no ?? ''
              }`
            : undefined
        }
      >
        {inspectedPayment && (
          <div className="space-y-4">
            {verifyError && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-3.5 py-2.5 text-xs text-[#9E342D] font-medium"
              >
                {verifyError}
              </div>
            )}

            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-[#5F6B78]">Billing Cycle</span>
                <span className="font-semibold text-[#142238]">
                  {inspectedPayment.monthly_account
                    ? formatBillingMonth(
                        inspectedPayment.monthly_account.billing_month
                      )
                    : '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5F6B78]">Amount</span>
                <span className="font-semibold text-[#142238] tabular-nums">
                  {formatINR(inspectedPayment.amount_paise)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5F6B78]">Method</span>
                <span className="font-medium text-[#202A36]">
                  {formatPaymentMethodLabel(inspectedPayment.payment_method)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5F6B78]">Reference / UTR</span>
                <span className="font-mono font-semibold text-[#142238]">
                  {inspectedPayment.upi_utr ??
                    inspectedPayment.gateway_payment_id ??
                    inspectedPayment.gateway_order_id ??
                    '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5F6B78]">Status</span>
                <StatusBadge
                  tone={paymentStatusToBadgeTone(inspectedPayment.payment_status)}
                  label={formatPaymentStatusLabel(
                    inspectedPayment.payment_status
                  )}
                />
              </div>
            </div>

            {inspectedPayment.proof_storage_path && (
              <div className="space-y-2">
                {!proofUrl ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={proofLoading}
                    onClick={() =>
                      handleLoadProof(inspectedPayment.proof_storage_path!)
                    }
                    leftIcon={<ExternalLink className="w-3.5 h-3.5" />}
                  >
                    Load Uploaded Payment Proof
                  </Button>
                ) : (
                  <a
                    href={proofUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#142238] underline"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open Signed Payment Proof in New Tab
                  </a>
                )}
              </div>
            )}

            {inspectedPayment.gateway_order_id &&
              ['initiated', 'pending', 'pending_verification'].includes(
                inspectedPayment.payment_status
              ) && (
                <div className="pt-2 border-t border-[#142238]/10 flex justify-end">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={
                      reconcilingOrderId === inspectedPayment.gateway_order_id
                    }
                    onClick={() =>
                      handleCheckGatewayStatus(
                        inspectedPayment.gateway_order_id!
                      )
                    }
                    leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
                  >
                    Reconcile Gateway Status
                  </Button>
                </div>
              )}

            {(inspectedPayment.payment_status === 'verified' ||
              inspectedPayment.payment_status === 'partially_refunded') && (
              <div className="pt-2 border-t border-[#142238]/10 flex flex-wrap justify-end gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const target = inspectedPayment;
                    setInspectedPayment(null);
                    setCorrectionTarget(target);
                  }}
                  leftIcon={<Edit3 className="w-3.5 h-3.5" />}
                >
                  Issue Correction
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const target = inspectedPayment;
                    setInspectedPayment(null);
                    setRefundTarget(target);
                  }}
                  leftIcon={<RefreshCcw className="w-3.5 h-3.5" />}
                >
                  Manage Refund
                </Button>
              </div>
            )}

            {inspectedPayment.payment_status === 'pending_verification' && (
              <div className="pt-2 border-t border-[#142238]/10 space-y-3">
                {verifyDecision === 'rejected' && (
                  <Textarea
                    id="upi-reject-reason"
                    label="Rejection Reason (Required)"
                    rows={2}
                    value={rejectionReason}
                    onChange={(e) => {
                      setRejectionReason(e.target.value);
                      setVerifyError(null);
                    }}
                    placeholder="e.g., UTR not found in university bank statement"
                  />
                )}

                <div className="flex flex-wrap justify-end gap-2">
                  {verifyDecision === null ? (
                    <>
                      <Button
                        variant="reject"
                        size="sm"
                        onClick={() => setVerifyDecision('rejected')}
                        leftIcon={<X className="w-3.5 h-3.5" />}
                      >
                        Reject Submission
                      </Button>
                      <Button
                        variant="approve"
                        size="sm"
                        onClick={() => setVerifyDecision('verified')}
                        leftIcon={<Check className="w-3.5 h-3.5" />}
                      >
                        Verify &amp; Issue Receipt
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={verifySubmitting}
                        onClick={() => setVerifyDecision(null)}
                      >
                        Back
                      </Button>
                      <Button
                        variant={
                          verifyDecision === 'verified' ? 'approve' : 'reject'
                        }
                        size="sm"
                        loading={verifySubmitting}
                        onClick={handleVerifyDecision}
                      >
                        {verifyDecision === 'verified'
                          ? 'Confirm Verification'
                          : 'Confirm Rejection'}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Generate Monthly Billing Modal */}
      <Modal
        open={billingModalOpen}
        onClose={() => !billingSubmitting && setBillingModalOpen(false)}
        title="Generate Monthly Billing Cycle"
        subtitle="Idempotent server operation for all active student residents"
      >
        <form onSubmit={handleGenerateBilling} className="space-y-4">
          <Input
            label="Billing Month"
            type="month"
            value={billingMonthInput}
            onChange={(e) => setBillingMonthInput(e.target.value)}
            required
          />

          <Input
            label="Payment Due Date (Optional / Configurable)"
            type="date"
            value={billingDueDateInput}
            onChange={(e) => setBillingDueDateInput(e.target.value)}
            helperText="Leave blank if payment due date is pending committee confirmation."
          />

          <p className="text-xs text-[#5F6B78] leading-relaxed">
            Running this more than once will never duplicate monthly accounts,
            fixed charges, or base food wallets (computed automatically from the
            selected month&apos;s active fee configuration).
          </p>

          <div className="flex justify-end gap-2.5 pt-2">
            <Button
              type="button"
              variant="secondary"
              disabled={billingSubmitting}
              onClick={() => setBillingModalOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={billingSubmitting}>
              Run Billing Cycle
            </Button>
          </div>
        </form>
      </Modal>

      {/* Configurable UPI & Gateway Settings Modal */}
      <Modal
        open={settingsOpen}
        onClose={() => !settingsSubmitting && setSettingsOpen(false)}
        title="UPI QR & Gateway Configuration"
        subtitle="Admin-editable settings (Live payments require separate server approval)"
      >
        <form onSubmit={handleSaveSettings} className="space-y-4">
          <Input
            label="Official University UPI ID"
            placeholder="e.g., baseuniversity@sbi"
            value={upiIdInput}
            onChange={(e) => setUpiIdInput(e.target.value)}
            helperText="Leave blank until the official university UPI VPA is issued."
          />

          <Input
            label="UPI Payee Name"
            value={upiPayeeInput}
            onChange={(e) => setUpiPayeeInput(e.target.value)}
          />

          <Input
            label="Official UPI QR Image URL (Optional)"
            placeholder="https://... or Supabase public/signed asset URL"
            value={upiQrInput}
            onChange={(e) => setUpiQrInput(e.target.value)}
          />

          <Textarea
            id="upi-instructions-input"
            label="Student Payment Instructions"
            rows={2}
            value={instructionsInput}
            onChange={(e) => setInstructionsInput(e.target.value)}
          />

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input
              label="Default Due Day (1–28)"
              type="number"
              min={1}
              max={28}
              placeholder="Unset"
              value={dueDayInput}
              onChange={(e) => setDueDayInput(e.target.value)}
            />

            <Select
              label="Payment Provider"
              value={gatewayProviderInput}
              onChange={(e) => {
                const next = e.target.value as 'razorpay' | 'cashfree' | 'payu';
                if (next === 'razorpay') setGatewayProviderInput(next);
              }}
            >
              <option value="razorpay">Razorpay (Sandbox Supported)</option>
              <option value="cashfree" disabled>
                Cashfree (Disabled — Frontend Checkout Pending)
              </option>
              <option value="payu" disabled>
                PayU (Disabled — Full Verification Pending)
              </option>
            </Select>

            <Select
              id="gateway-mode-select"
              label="Online Gateway Mode"
              value={gatewayModeInput}
              onChange={(e) =>
                setGatewayModeInput(
                  e.target.value as Extract<
                    PaymentGatewayMode,
                    'unconfigured' | 'sandbox'
                  >
                )
              }
            >
              <option value="unconfigured">Unconfigured (Disabled)</option>
              <option value="sandbox">Sandbox Mode (Test)</option>
            </Select>
          </div>

          <div className="flex justify-end gap-2.5 pt-2">
            <Button
              type="button"
              variant="secondary"
              disabled={settingsSubmitting}
              onClick={() => setSettingsOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={settingsSubmitting}>
              Save Settings
            </Button>
          </div>
        </form>
      </Modal>

      {/* WhatsApp Simulation, Reminder Scheduler & Email Dispatch Section */}
      <AdminWhatsAppNotificationsSection
        students={students}
        selectedMonth={selectedMonth}
        portalSettings={portalSettings}
        notificationLogs={notificationLogs}
        onRefresh={onRefresh}
      />

      {/* Admin Operations Modals */}
      <ManualPaymentModal
        open={manualModalOpen}
        onClose={() => setManualModalOpen(false)}
        students={students}
        allMonthlyAccounts={allMonthlyAccounts}
        feeConfigurations={feeConfigurations}
        defaultBillingMonth={selectedMonth}
        onSuccess={onRefresh}
      />

      <PaymentCorrectionModal
        payment={correctionTarget}
        corrections={paymentCorrections}
        onClose={() => setCorrectionTarget(null)}
        onSuccess={onRefresh}
      />

      <AdminRefundModal
        payment={refundTarget}
        refunds={paymentRefunds}
        onClose={() => setRefundTarget(null)}
        onSuccess={onRefresh}
      />

      <MonthlyStatementModal
        statement={activeStatement}
        onClose={() => setActiveStatement(null)}
      />

      {/* Authorized Monthly Account Adjustment Modal */}
      <Modal
        open={Boolean(adjustTarget)}
        onClose={() => !adjSubmitting && setAdjustTarget(null)}
        title="Authorized Monthly Account Adjustment"
        subtitle={
          adjustTarget
            ? `${adjustTarget.student.full_name} (${adjustTarget.student.student_roll_no ?? '—'}) · ${formatBillingMonth(adjustTarget.account.billing_month)}`
            : undefined
        }
        footer={
          adjustTarget && (
            <>
              <Button variant="secondary" disabled={adjSubmitting} onClick={() => setAdjustTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={adjSubmitting}
                onClick={async () => {
                  const rupees = Number(adjRupees);
                  if (!Number.isFinite(rupees) || rupees === 0) {
                    showToast({ tone: 'warning', title: 'Invalid amount', description: 'Enter a non-zero adjustment amount in rupees (use negative for credit/waiver or positive for charge).' });
                    return;
                  }
                  if (adjReason.trim().length < 5) {
                    showToast({ tone: 'warning', title: 'Reason required', description: 'Enter an audit reason (min 5 characters).' });
                    return;
                  }
                  setAdjSubmitting(true);
                  try {
                    await adjustMonthlyAccountAdmin({
                      monthlyAccountId: adjustTarget.account.id,
                      component: adjComponent,
                      adjustmentType: adjType,
                      amountPaise: Math.round(rupees * 100),
                      reason: adjReason,
                      evidenceNote: adjEvidence,
                    });
                    setAdjustTarget(null);
                    await onRefresh();
                    showToast({
                      tone: 'success',
                      title: 'Adjustment recorded',
                      description: 'Immutable wallet ledger and monthly balance updated.',
                    });
                  } catch (err) {
                    showToast({
                      tone: 'warning',
                      title: 'Adjustment failed',
                      description: err instanceof Error ? err.message : 'Unable to apply adjustment.',
                    });
                  } finally {
                    setAdjSubmitting(false);
                  }
                }}
              >
                Apply Audited Adjustment
              </Button>
            </>
          )
        }
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Component"
              value={adjComponent}
              onChange={(e) => setAdjComponent(e.target.value as 'fixed_charge' | 'food_wallet')}
            >
              <option value="food_wallet">Food Wallet Charge</option>
              <option value="fixed_charge">Fixed Establishment Charge</option>
            </Select>
            <Select
              label="Adjustment Type"
              value={adjType}
              onChange={(e) =>
                setAdjType(
                  e.target.value as 'credit' | 'debit' | 'reversal' | 'post_close_correction' | 'conflict_resolution'
                )
              }
            >
              <option value="credit">Credit / Reduction (-₹)</option>
              <option value="debit">Debit / Additional Charge (+₹)</option>
              <option value="reversal">Reversal</option>
              <option value="post_close_correction">Post-Close Correction</option>
              <option value="conflict_resolution">Conflict Resolution</option>
            </Select>
          </div>
          <Input
            label="Signed Amount (₹ — negative reduces due, positive increases due)"
            type="number"
            placeholder="-500 or 200"
            value={adjRupees}
            onChange={(e) => setAdjRupees(e.target.value)}
          />
          <Textarea
            label="Mandatory Audit Reason (min 5 chars) *"
            rows={2}
            value={adjReason}
            onChange={(e) => setAdjReason(e.target.value)}
          />
          <Input
            label="Supporting Evidence Reference (Optional)"
            value={adjEvidence}
            onChange={(e) => setAdjEvidence(e.target.value)}
            placeholder="Committee resolution / ticket reference"
          />
        </div>
      </Modal>
        </div>
      )}
    </div>
  );
};
