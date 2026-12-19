import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Copy,
  CreditCard,
  FileSpreadsheet,
  FileText,
  Globe,
  Info,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  Button,
  Input,
  Modal,
  ResponsiveTable,
  Select,
  StatusBadge,
  Textarea,
  useToast,
  type TableColumn,
} from '../design-system';
import {
  BASE_FOOD_WALLET_PAISE,
  COMMITTEE_NAME,
  MONTHLY_FIXED_CHARGES_PAISE,
  REDUCTION_CREDIT_PER_DAY_PAISE,
  buildUpiPaymentUri,
  canDownloadReceipt,
  computeFlexiblePaymentOptions,
  formatBillingMonth,
  formatComponentStatusLabel,
  formatINR,
  formatPaymentStatusLabel,
  formatShortDate,
  getCurrentIstBillingMonth,
  getEffectivePaymentSnapshot,
  isValidUpiUtr,
  paymentStatusToBadgeTone,
  resolveEffectiveReceipt,
  resolveFeeConfigurationForMonth,
} from '../domain/finance';
import {
  fetchPaymentCollectionMetadata,
  getSignedQrAssetUrl,
} from '../services/paymentCollectionService';
import {
  formatChannelLabel,
  resolveStudentPaymentVisibility,
} from '../domain/paymentCollection';
import {
  cancelInitiatedPaymentAttempt,
  createOnlinePaymentOrder,
  fetchMonthlyStatementData,
  fetchMyRepresentativeCollections,
  studentResubmitCorrectedPayment,
  submitUpiQrPayment,
  verifyOnlinePaymentCallback,
} from '../services/studentService';
import { generateQrDataUrl } from '../utils/qrCode';
import type {
  AuthSession,
  CentralCollectionAccountRecord,
  MessFeeConfigurationRecord,
  MonthlyAccountRecord,
  MonthlyStatementPayload,
  MyRepresentativeCollectionsPayload,
  PaymentComponent,
  PaymentReceiptRecord,
  PaymentRecord,
  PaymentRefundRecord,
  PaymentRepresentativeRecord,
  PaymentStatus,
  PortalSettingsRecord,
  WalletTransactionRecord,
} from '../types/portal';
import { MonthlyStatementModal } from './MonthlyStatementModal';

interface StudentPaymentsViewProps {
  session: AuthSession;
  currentAccount: MonthlyAccountRecord | null;
  allMonthlyAccounts: MonthlyAccountRecord[];
  payments: PaymentRecord[];
  receipts: PaymentReceiptRecord[];
  paymentRefunds?: PaymentRefundRecord[];
  walletTransactions: WalletTransactionRecord[];
  settings: PortalSettingsRecord | null;
  feeConfigurations?: MessFeeConfigurationRecord[];
  onRefresh: () => Promise<void>;
  onOpenReceipt: (receipt: PaymentReceiptRecord) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, cb: (resp: Record<string, unknown>) => void) => void;
    };
  }
}

function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);

  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export const StudentPaymentsView: React.FC<StudentPaymentsViewProps> = ({
  session,
  currentAccount,
  allMonthlyAccounts,
  payments,
  receipts,
  paymentRefunds = [],
  walletTransactions,
  settings,
  feeConfigurations = [],
  onRefresh,
  onOpenReceipt,
}) => {
  const { showToast } = useToast();
  const [studentSection, setStudentSection] = useState<
    'pay' | 'history' | 'receipts' | 'rep_collections'
  >('pay');
  const [selectedMethod, setSelectedMethod] = useState<'gateway' | 'bank_qr' | 'rep_qr'>('rep_qr');
  const [selectedComponent, setSelectedComponent] =
    useState<PaymentComponent>('both');

  // Collection Centre metadata (batch reps & CC central accounts)
  const [representatives, setRepresentatives] = useState<PaymentRepresentativeRecord[]>([]);
  const [centralAccounts, setCentralAccounts] = useState<CentralCollectionAccountRecord[]>([]);
  const [myBatchId, setMyBatchId] = useState<string | null>(null);
  const [qrAssetUrls, setQrAssetUrls] = useState<Record<string, string>>({});
  const [selectedRecipient, setSelectedRecipient] = useState<{
    kind: 'rep_qr' | 'cc_qr';
    id: string;
  } | null>(null);
  const [paymentDateInput, setPaymentDateInput] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [studentRemarksInput, setStudentRemarksInput] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  );
  const [submittedConfirmationMsg, setSubmittedConfirmationMsg] = useState<string | null>(null);
  const [submittedSummaryCard, setSubmittedSummaryCard] = useState<{
    amountPaise: number;
    utr: string;
    componentLabel: string;
    recipientLabel: string;
    paymentDate: string;
  } | null>(null);

  // Scoped Rep Collections view (only populated if active assigned batch rep)
  const [myRepCollections, setMyRepCollections] =
    useState<MyRepresentativeCollectionsPayload | null>(null);

  // Correction Resubmission modal
  const [resubmitTarget, setResubmitTarget] = useState<PaymentRecord | null>(null);
  const [resubmitUtr, setResubmitUtr] = useState('');
  const [resubmitDate, setResubmitDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [resubmitProofFile, setResubmitProofFile] = useState<File | null>(null);
  const [resubmitRemarks, setResubmitRemarks] = useState('');
  const [resubmitBusy, setResubmitBusy] = useState(false);

  useEffect(() => {
    let active = true;
    fetchPaymentCollectionMetadata(session.userId)
      .then((meta) => {
        if (!active) return;
        setRepresentatives(meta.representatives);
        setCentralAccounts(meta.centralAccounts);
        setMyBatchId(meta.myBatchId);
      })
      .catch(() => {
        // Non-blocking fallback
      });
    fetchMyRepresentativeCollections()
      .then((payload) => {
        if (active && payload.is_representative) {
          setMyRepCollections(payload);
        }
      })
      .catch(() => {
        // Not a rep or unavailable
      });
    return () => {
      active = false;
    };
  }, [session.userId, settings]);

  const activeFeeConfig = useMemo(
    () =>
      resolveFeeConfigurationForMonth(
        feeConfigurations,
        currentAccount?.billing_month ?? getCurrentIstBillingMonth()
      ),
    [feeConfigurations, currentAccount?.billing_month]
  );

  const defaultFixedPaise =
    activeFeeConfig?.fixed_charge_paise ?? MONTHLY_FIXED_CHARGES_PAISE;
  const defaultWalletPaise =
    activeFeeConfig?.monthly_meal_allocation_paise ?? BASE_FOOD_WALLET_PAISE;
  const activeDailyRatePaise =
    activeFeeConfig?.daily_meal_price_paise ?? REDUCTION_CREDIT_PER_DAY_PAISE;

  const paymentOptions = useMemo(
    () => computeFlexiblePaymentOptions(currentAccount, activeFeeConfig),
    [currentAccount, activeFeeConfig]
  );

  const activeOption = useMemo(() => {
    const exact = paymentOptions.find(
      (opt) => opt.component === selectedComponent && opt.eligible
    );
    if (exact) return exact;
    return (
      paymentOptions.find((opt) => opt.eligible) ??
      paymentOptions[2] ??
      paymentOptions[0]
    );
  }, [paymentOptions, selectedComponent]);

  // UPI QR submission & dynamic attempt state
  const [upiUtr, setUpiUtr] = useState('');
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [upiError, setUpiError] = useState<string | null>(null);
  const [upiSubmitting, setUpiSubmitting] = useState(false);
  const [cancellingAttemptId, setCancellingAttemptId] = useState<string | null>(
    null
  );
  const [reconcilingOrderId, setReconcilingOrderId] = useState<string | null>(
    null
  );

  // Online gateway checkout state
  const [onlineSubmitting, setOnlineSubmitting] = useState(false);
  const [onlineError, setOnlineError] = useState<string | null>(null);

  // History filters & monthly PDF statements
  const [filterYear, setFilterYear] = useState<string>('all');
  const [filterMonth, setFilterMonth] = useState<string>('all');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [filterMethod, setFilterMethod] = useState<string>('all');
  const [filterComponent, setFilterComponent] = useState<string>('all');
  const [statementMonth, setStatementMonth] = useState<string>(
    currentAccount?.billing_month ?? getCurrentIstBillingMonth()
  );
  const [statementLoading, setStatementLoading] = useState(false);
  const [activeStatement, setActiveStatement] =
    useState<MonthlyStatementPayload | null>(null);

  const accountMap = useMemo(
    () => new Map(allMonthlyAccounts.map((a) => [a.id, a])),
    [allMonthlyAccounts]
  );

  const receiptByPaymentId = useMemo(
    () => new Map(receipts.map((r) => [r.payment_id, r])),
    [receipts]
  );

  const gatewayMode = settings?.payment_gateway_mode ?? 'unconfigured';
  const gatewayProvider = settings?.payment_gateway_provider ?? 'razorpay';
  const hasOfficialUpi = Boolean(
    settings?.official_upi_id ||
      settings?.official_upi_qr_url ||
      settings?.bank_qr_storage_path ||
      settings?.bank_account_name
  );

  const visibility = useMemo(
    () =>
      resolveStudentPaymentVisibility({
        settings,
        component: activeOption.component,
        studentBatchId: myBatchId,
        representatives,
        centralAccounts,
      }),
    [settings, activeOption.component, myBatchId, representatives, centralAccounts]
  );

  // Ensure selectedMethod automatically tracks Super Admin enabled switches
  useEffect(() => {
    const enabledList: Array<'gateway' | 'bank_qr' | 'rep_qr'> = [];
    if (visibility.gatewayVisible) enabledList.push('gateway');
    if (visibility.bankQrVisible) enabledList.push('bank_qr');
    if (visibility.repQrSectionVisible) enabledList.push('rep_qr');
    if (enabledList.length > 0 && !enabledList.includes(selectedMethod)) {
      setSelectedMethod(enabledList[0]);
    }
  }, [visibility, selectedMethod]);

  // Keep selected Rep / CC recipient valid whenever reps or CC accounts change
  useEffect(() => {
    if (!visibility.repQrSectionVisible) {
      setSelectedRecipient(null);
      return;
    }
    const stillValid =
      selectedRecipient &&
      ((selectedRecipient.kind === 'rep_qr' &&
        visibility.batchRepresentatives.some((r) => r.id === selectedRecipient.id)) ||
        (selectedRecipient.kind === 'cc_qr' &&
          visibility.centralAccounts.some((c) => c.id === selectedRecipient.id)));
    if (stillValid) return;

    if (visibility.batchRepresentatives[0]) {
      setSelectedRecipient({ kind: 'rep_qr', id: visibility.batchRepresentatives[0].id });
    } else if (visibility.centralAccounts[0]) {
      setSelectedRecipient({ kind: 'cc_qr', id: visibility.centralAccounts[0].id });
    } else {
      setSelectedRecipient(null);
    }
  }, [visibility, selectedRecipient]);

  // Resolve short-lived signed URLs for Bank QR, Batch Reps & CC Accounts
  useEffect(() => {
    let active = true;
    const paths: Array<{ key: string; path: string }> = [];
    if (settings?.bank_qr_storage_path) {
      paths.push({ key: 'bank_qr', path: settings.bank_qr_storage_path });
    } else if (settings?.official_upi_qr_url) {
      paths.push({ key: 'bank_qr', path: settings.official_upi_qr_url });
    }
    for (const r of visibility.batchRepresentatives) {
      if (r.qr_storage_path) paths.push({ key: `rep:${r.id}`, path: r.qr_storage_path });
    }
    for (const c of visibility.centralAccounts) {
      if (c.qr_storage_path) paths.push({ key: `cc:${c.id}`, path: c.qr_storage_path });
    }
    Promise.all(
      paths.map(async (item) => [item.key, await getSignedQrAssetUrl(item.path)] as const)
    ).then((res) => {
      if (!active) return;
      const next: Record<string, string> = {};
      for (const [k, url] of res) {
        if (url) next[k] = url;
      }
      setQrAssetUrls(next);
    });
    return () => {
      active = false;
    };
  }, [
    settings?.bank_qr_storage_path,
    settings?.official_upi_qr_url,
    visibility.batchRepresentatives,
    visibility.centralAccounts,
  ]);

  const activeInitiatedAttempt = useMemo(() => {
    if (!currentAccount) return null;
    return (
      payments.find(
        (p) =>
          p.monthly_account_id === currentAccount.id &&
          (p.payment_status === 'initiated' || p.payment_status === 'pending')
      ) ?? null
    );
  }, [payments, currentAccount]);

  const historyYears = useMemo(() => {
    const yrs = new Set<string>();
    for (const a of allMonthlyAccounts) {
      yrs.add(a.billing_month.slice(0, 4));
    }
    return Array.from(yrs).sort((a, b) => b.localeCompare(a));
  }, [allMonthlyAccounts]);

  const filteredPayments = useMemo(() => {
    return payments.filter((p) => {
      const acct = accountMap.get(p.monthly_account_id);
      const eff = getEffectivePaymentSnapshot(p);
      if (filterYear !== 'all' && acct && !acct.billing_month.startsWith(filterYear)) {
        return false;
      }
      if (filterMonth !== 'all' && acct?.billing_month !== filterMonth) {
        return false;
      }
      if (filterStatus !== 'all' && p.payment_status !== (filterStatus as PaymentStatus)) {
        return false;
      }
      if (filterMethod !== 'all' && eff.method !== filterMethod) {
        return false;
      }
      if (filterComponent !== 'all' && eff.component !== filterComponent) {
        return false;
      }
      return true;
    });
  }, [
    payments,
    accountMap,
    filterYear,
    filterMonth,
    filterStatus,
    filterMethod,
    filterComponent,
  ]);

  const canInitiatePayment =
    Boolean(currentAccount) && paymentOptions.some((opt) => opt.eligible);

  const optedOutMonth = Boolean(currentAccount?.is_full_month_opt_out);
  const fixedPayablePaise =
    currentAccount?.fixed_payable_paise ??
    Math.max(
      0,
      (currentAccount?.fixed_charge_paise ?? defaultFixedPaise) -
        (currentAccount?.carried_in_excess_credit_paise ?? 0) -
        (currentAccount?.reduction_credit_adjusted_paise ?? 0)
    );
  const carriedOutExcessPaise =
    currentAccount?.carried_out_excess_credit_paise ?? 0;
  const walletPayablePaise = optedOutMonth
    ? 0
    : currentAccount?.wallet_payable_paise ??
      currentAccount?.base_food_wallet_paise ??
      defaultWalletPaise;

  const handleUpiSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUpiError(null);
    setSubmittedConfirmationMsg(null);
    if (!currentAccount) return;

    if (!isValidUpiUtr(upiUtr)) {
      setUpiError(
        'Enter a valid alphanumeric UPI UTR / transaction reference (8–40 characters).'
      );
      return;
    }

    if (selectedMethod === 'rep_qr' && !selectedRecipient) {
      setUpiError('Select a Batch Representative or CC — Central Collection account.');
      return;
    }

    const channelToSend: 'bank_qr' | 'rep_qr' | 'cc_qr' =
      selectedMethod === 'bank_qr'
        ? 'bank_qr'
        : selectedRecipient?.kind === 'cc_qr'
        ? 'cc_qr'
        : 'rep_qr';

    setUpiSubmitting(true);
    try {
      const compToSend = activeInitiatedAttempt
        ? activeInitiatedAttempt.payment_component ?? activeOption.component
        : activeOption.component;
      await submitUpiQrPayment({
        studentId: session.userId,
        monthlyAccountId: currentAccount.id,
        upiUtr,
        proofFile,
        paymentComponent: compToSend,
        paymentId:
          activeInitiatedAttempt &&
          (activeInitiatedAttempt.payment_method === 'dynamic_upi_qr' ||
            activeInitiatedAttempt.payment_method === 'upi_qr')
            ? activeInitiatedAttempt.id
            : undefined,
        channelMethod: channelToSend,
        submittedAmountPaise: activeOption.amountPaise,
        paidAt: `${paymentDateInput || new Date().toISOString().slice(0, 10)}T12:00:00+05:30`,
        representativeId:
          channelToSend === 'rep_qr' ? selectedRecipient?.id : undefined,
        centralAccountId:
          channelToSend === 'cc_qr' ? selectedRecipient?.id : undefined,
        idempotencyKey,
        studentRemarks: studentRemarksInput.trim() || undefined,
      });

      const recipientTitle =
        channelToSend === 'bank_qr'
          ? 'Direct Bank QR'
          : selectedRepObj
          ? `${selectedRepObj.full_name} (Rep ${selectedRepObj.slot_number === 1 ? 'A' : 'B'})`
          : selectedCcObj?.display_name ?? 'CC — Central Collection';

      setSubmittedSummaryCard({
        amountPaise: activeOption.amountPaise,
        utr: upiUtr.trim().toUpperCase(),
        componentLabel: activeOption.label,
        recipientLabel: recipientTitle,
        paymentDate: paymentDateInput,
      });
      setUpiUtr('');
      setProofFile(null);
      setStudentRemarksInput('');
      setIdempotencyKey(
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      );
      setSubmittedConfirmationMsg(
        'Your payment proof has been submitted. Your payment will be credited after admin verification.'
      );
      await onRefresh();

      showToast({
        tone: 'info',
        title: 'Payment proof submitted',
        description:
          'Your payment proof has been submitted. Your payment will be credited after admin verification.',
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to submit payment proof.';
      setUpiError(msg);
    } finally {
      setUpiSubmitting(false);
    }
  };

  const openResubmitModal = (pay: PaymentRecord) => {
    setResubmitTarget(pay);
    setResubmitUtr(pay.upi_utr ?? '');
    setResubmitDate(
      (pay.user_submitted_paid_at ?? pay.paid_at ?? pay.created_at).slice(0, 10)
    );
    setResubmitProofFile(null);
    setResubmitRemarks(pay.student_remarks ?? '');
  };

  const handleConfirmResubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resubmitTarget) return;
    if (!isValidUpiUtr(resubmitUtr)) {
      showToast({
        tone: 'warning',
        title: 'Invalid UTR format',
        description: 'Enter an 8–40 character alphanumeric UTR reference.',
      });
      return;
    }
    setResubmitBusy(true);
    try {
      await studentResubmitCorrectedPayment({
        studentId: session.userId,
        monthlyAccountId: resubmitTarget.monthly_account_id,
        paymentId: resubmitTarget.id,
        upiUtr: resubmitUtr,
        proofFile: resubmitProofFile,
        submittedAmountPaise: resubmitTarget.amount_paise,
        paidAt: `${resubmitDate || new Date().toISOString().slice(0, 10)}T12:00:00+05:30`,
        studentRemarks: resubmitRemarks.trim() || undefined,
      });
      setResubmitTarget(null);
      await onRefresh();
      showToast({
        tone: 'success',
        title: 'Corrected details resubmitted',
        description: 'Your payment has returned to Pending Verification for admin review.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Resubmission failed',
        description: err instanceof Error ? err.message : 'Unable to resubmit.',
      });
    } finally {
      setResubmitBusy(false);
    }
  };

  const handleCancelInitiated = async (paymentId: string) => {
    setCancellingAttemptId(paymentId);
    try {
      await cancelInitiatedPaymentAttempt(paymentId);
      await onRefresh();
      showToast({
        tone: 'info',
        title: 'Unresolved attempt cancelled',
        description: 'You can now choose a component or payment method cleanly.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Could not cancel attempt',
        description: err instanceof Error ? err.message : 'Please retry.',
      });
    } finally {
      setCancellingAttemptId(null);
    }
  };

  const handleReconcileOrder = async (orderId: string) => {
    setReconcilingOrderId(orderId);
    try {
      const res = await verifyOnlinePaymentCallback({
        orderId,
        outcome: 'reconcile',
      });
      await onRefresh();
      showToast({
        tone: res.status === 'verified' ? 'success' : 'info',
        title:
          res.status === 'verified'
            ? 'Payment confirmed & receipt issued'
            : `Gateway status: ${res.status.replace(/_/g, ' ')}`,
        description:
          res.status === 'verified'
            ? 'Late confirmation was reconciled and your balance updated.'
            : 'Still awaiting final capture from payment provider.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Status check failed',
        description:
          err instanceof Error
            ? err.message
            : 'Unable to query provider verification status.',
      });
    } finally {
      setReconcilingOrderId(null);
    }
  };

  const handleOpenStatement = async () => {
    setStatementLoading(true);
    try {
      const stmt = await fetchMonthlyStatementData({
        studentId: session.userId,
        billingMonth: statementMonth,
      });
      setActiveStatement(stmt);
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Could not load statement',
        description:
          err instanceof Error
            ? err.message
            : 'Monthly statement data unavailable.',
      });
    } finally {
      setStatementLoading(false);
    }
  };

  const handleOnlinePayment = async () => {
    if (!currentAccount) return;
    setOnlineError(null);
    setOnlineSubmitting(true);

    try {
      const orderInit = await createOnlinePaymentOrder(
        currentAccount.id,
        activeOption.component
      );
      const loaded = await loadRazorpayCheckoutScript();
      if (!loaded || !window.Razorpay) {
        if (orderInit.orderId) {
          await verifyOnlinePaymentCallback({
            orderId: orderInit.orderId,
            outcome: 'failed',
            failureReason: 'Payment gateway script could not load in browser',
          });
        }
        throw new Error(
          'Could not load the payment gateway checkout script. Check your network connection.'
        );
      }

      const rzp = new window.Razorpay({
        key: orderInit.keyId,
        amount: orderInit.amountPaise,
        currency: orderInit.currency,
        name: COMMITTEE_NAME,
        description: `${formatBillingMonth(currentAccount.billing_month)} Monthly Mess Fee`,
        order_id: orderInit.orderId,
        prefill: orderInit.prefill,
        theme: { color: '#142238' },
        handler: async (response: {
          razorpay_order_id?: string;
          razorpay_payment_id?: string;
          razorpay_signature?: string;
        }) => {
          try {
            const verified = await verifyOnlinePaymentCallback({
              orderId: response.razorpay_order_id ?? orderInit.orderId ?? '',
              paymentId: response.razorpay_payment_id,
              signature: response.razorpay_signature,
              outcome: 'verify',
            });
            await onRefresh();
            showToast({
              tone: 'success',
              title: 'Payment verified successfully',
              description: verified.receipt
                ? `Digital receipt ${verified.receipt.receipt_number} issued.`
                : 'Your monthly mess account is now marked Paid.',
            });
          } catch (verifyErr) {
            const msg =
              verifyErr instanceof Error
                ? verifyErr.message
                : 'Signature verification failed.';
            setOnlineError(msg);
            await onRefresh();
          } finally {
            setOnlineSubmitting(false);
          }
        },
        modal: {
          ondismiss: async () => {
            try {
              if (orderInit.orderId) {
                await verifyOnlinePaymentCallback({
                  orderId: orderInit.orderId,
                  outcome: 'cancelled',
                  failureReason: 'Checkout dismissed by student',
                });
              }
              await onRefresh();
            } finally {
              setOnlineSubmitting(false);
              showToast({
                tone: 'info',
                title: 'Payment checkout cancelled',
                description: 'No amount was verified or marked paid.',
              });
            }
          },
        },
      });

      rzp.on('payment.failed', async (errResp) => {
        const errObj = errResp.error as { description?: string } | undefined;
        try {
          if (orderInit.orderId) {
            await verifyOnlinePaymentCallback({
              orderId: orderInit.orderId,
              outcome: 'failed',
              failureReason: errObj?.description ?? 'Gateway declined transaction',
            });
          }
          await onRefresh();
        } finally {
          setOnlineSubmitting(false);
          setOnlineError(
            errObj?.description ?? 'Payment failed at gateway. Please retry.'
          );
        }
      });

      rzp.open();
    } catch (err) {
      setOnlineError(
        err instanceof Error ? err.message : 'Unable to initiate online payment.'
      );
      setOnlineSubmitting(false);
    }
  };

  const paymentColumns: TableColumn<PaymentRecord>[] = [
    {
      key: 'month',
      header: 'Billing Month',
      render: (row) => {
        const acct = accountMap.get(row.monthly_account_id);
        return (
          <span className="font-medium text-[#142238] tabular-nums">
            {acct ? formatBillingMonth(acct.billing_month) : '—'}
          </span>
        );
      },
    },
    {
      key: 'method',
      header: 'Component & Reference',
      render: (row) => {
        const eff = getEffectivePaymentSnapshot(row);
        return (
          <div>
            <p className="text-sm text-[#202A36]">
              {eff.component === 'fixed_only'
                ? 'Fixed Charges Only'
                : eff.component === 'wallet_only'
                ? 'Food Wallet Only'
                : 'Both Components'}{' '}
              · {formatChannelLabel(row)}
              {row.recipient_label_snapshot && (
                <span className="ml-1.5 text-xs text-[#34465D] font-medium">
                  ({row.recipient_label_snapshot})
                </span>
              )}
              {row.is_corrected && (
                <span className="ml-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#34465D] bg-[#F7F7F3] px-1.5 py-0.5 rounded">
                  Corrected
                </span>
              )}
            </p>
            <p className="text-xs font-mono text-[#5F6B78] mt-0.5">
              {eff.reference ?? '—'}
            </p>
            {row.payment_status === 'pending_verification' && (
              <p className="text-xs text-[#6F5524] mt-0.5 font-medium">
                Awaiting admin verification.
              </p>
            )}
            {row.payment_status === 'correction_required' && (
              <div className="mt-1 flex flex-wrap items-center gap-2">
                {row.correction_request_note && (
                  <p className="text-xs text-[#8A6727] font-medium">
                    Correction needed: {row.correction_request_note}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => openResubmitModal(row)}
                  className="text-xs font-semibold text-[#142238] underline cursor-pointer"
                >
                  Correct &amp; Resubmit Details
                </button>
              </div>
            )}
            {row.payment_status === 'rejected' && (
              <div className="mt-1 flex flex-wrap items-center gap-2">
                {row.rejection_reason && (
                  <p className="text-xs text-[#9E342D]">
                    Reason: {row.rejection_reason}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedComponent(eff.component);
                    setStudentSection('pay');
                  }}
                  className="text-xs font-semibold text-[#142238] underline cursor-pointer"
                >
                  Resubmit Payment
                </button>
              </div>
            )}
          </div>
        );
      },
    },
    {
      key: 'date',
      header: 'Date',
      render: (row) => {
        const eff = getEffectivePaymentSnapshot(row);
        return (
          <span className="tabular-nums text-xs text-[#5F6B78]">
            {formatShortDate(eff.paidAt)}
          </span>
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
      key: 'receipt',
      header: 'Receipt / Action',
      align: 'right',
      render: (row) => {
        const receipt = receiptByPaymentId.get(row.id);
        if (canDownloadReceipt(row, receipt)) {
          return (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onOpenReceipt(resolveEffectiveReceipt(receipt, payments))}
              leftIcon={<FileText className="w-3.5 h-3.5" />}
            >
              Receipt
            </Button>
          );
        }
        if (
          (row.payment_status === 'pending_verification' ||
            row.payment_status === 'initiated' ||
            row.payment_status === 'pending') &&
          row.gateway_order_id
        ) {
          return (
            <Button
              variant="ghost"
              size="sm"
              loading={reconcilingOrderId === row.gateway_order_id}
              onClick={() => handleReconcileOrder(row.gateway_order_id!)}
              leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
            >
              Check Status
            </Button>
          );
        }
        if (
          row.payment_status === 'initiated' ||
          row.payment_status === 'pending'
        ) {
          return (
            <Button
              variant="ghost"
              size="sm"
              loading={cancellingAttemptId === row.id}
              onClick={() => handleCancelInitiated(row.id)}
              leftIcon={<X className="w-3.5 h-3.5" />}
            >
              Cancel
            </Button>
          );
        }
        return <span className="text-xs text-[#5F6B78]">Unavailable</span>;
      },
    },
  ];

  const walletColumns: TableColumn<WalletTransactionRecord>[] = [
    {
      key: 'date',
      header: 'Date',
      render: (row) => (
        <span className="tabular-nums text-xs text-[#5F6B78]">
          {formatShortDate(row.created_at)}
        </span>
      ),
    },
    {
      key: 'desc',
      header: 'Source & Destination',
      render: (row) => (
        <div>
          <p className="text-sm font-medium text-[#202A36] capitalize">
            {row.transaction_type.replace(/_/g, ' ')}
          </p>
          <p className="text-xs text-[#5F6B78] mt-0.5">{row.description}</p>
        </div>
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (row) => (
        <span
          className={[
            'tabular-nums font-semibold',
            row.amount_paise > 0 ? 'text-[#245235]' : 'text-[#202A36]',
          ].join(' ')}
        >
          {formatINR(row.amount_paise, { showSign: row.amount_paise > 0 })}
        </span>
      ),
    },
  ];

  const verifiedReceipts = useMemo(
    () =>
      payments
        .map((p) => ({
          payment: p,
          receipt: receiptByPaymentId.get(p.id),
        }))
        .filter((pair) => canDownloadReceipt(pair.payment, pair.receipt)),
    [payments, receiptByPaymentId]
  );

  const selectedRepObj =
    selectedRecipient?.kind === 'rep_qr'
      ? visibility.batchRepresentatives.find((r) => r.id === selectedRecipient.id) ?? null
      : null;
  const selectedCcObj =
    selectedRecipient?.kind === 'cc_qr'
      ? visibility.centralAccounts.find((c) => c.id === selectedRecipient.id) ?? null
      : null;

  const activeQrUpi = useMemo(() => {
    const targetUpi =
      selectedMethod === 'bank_qr'
        ? settings?.official_upi_id ?? ''
        : selectedRepObj?.upi_id ?? selectedCcObj?.upi_id ?? '';
    const targetName =
      selectedMethod === 'bank_qr'
        ? settings?.official_upi_payee_name ?? COMMITTEE_NAME
        : selectedRepObj?.full_name ?? selectedCcObj?.display_name ?? COMMITTEE_NAME;
    if (!targetUpi.trim() || activeOption.amountPaise <= 0) return null;
    try {
      const uri = buildUpiPaymentUri({
        upiId: targetUpi,
        payeeName: targetName,
        amountPaise: activeOption.amountPaise,
        referenceNote: currentAccount?.billing_month ?? 'Mess Fee',
      });
      return {
        upiId: targetUpi.trim(),
        uri,
        dataUrl: generateQrDataUrl(uri, 160),
      };
    } catch {
      return null;
    }
  }, [
    selectedMethod,
    settings?.official_upi_id,
    settings?.official_upi_payee_name,
    selectedRepObj,
    selectedCcObj,
    activeOption.amountPaise,
    currentAccount?.billing_month,
  ]);

  const correctionPayments = useMemo(
    () => payments.filter((p) => p.payment_status === 'correction_required'),
    [payments]
  );

  return (
    <div className="space-y-6">
      {correctionPayments.length > 0 && (
        <div className="rounded-2xl bg-[#F9F3E6] border border-[#C8AD7F] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-start gap-2.5 text-[#6F5524]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#8A6727]" />
            <div>
              <p className="font-semibold text-[#142238]">
                Action Required: {correctionPayments.length} payment submission(s) need corrected details
              </p>
              <p className="mt-0.5">
                {correctionPayments[0]?.correction_request_note ??
                  'Mess Office requested a corrected UTR reference or clearer screenshot.'}
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="primary"
            onClick={() => openResubmitModal(correctionPayments[0])}
          >
            Correct &amp; Resubmit Now
          </Button>
        </div>
      )}

      {/* Mobile-First Student Payment Sub-Navigation */}
      <div className="bg-white border border-[#142238]/10 rounded-2xl p-2 flex flex-wrap gap-1.5">
        {[
          { id: 'pay' as const, label: 'Pay Mess Fee' },
          { id: 'history' as const, label: `Payment History (${payments.length})` },
          { id: 'receipts' as const, label: `Receipts (${verifiedReceipts.length})` },
          ...(myRepCollections?.is_representative
            ? [
                {
                  id: 'rep_collections' as const,
                  label: 'My Rep Collections (Read-Only)',
                },
              ]
            : []),
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setStudentSection(t.id)}
            className={[
              'flex-1 sm:flex-none px-4 py-2 rounded-xl text-xs font-medium cursor-pointer transition-colors',
              studentSection === t.id
                ? 'bg-[#142238] text-white'
                : 'text-[#5F6B78] hover:text-[#142238] hover:bg-[#F7F7F3]',
            ].join(' ')}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* SECTION 1: PAY MESS FEE */}
      {studentSection === 'pay' && (
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Current Month Billing Card */}
        <div className="lg:col-span-5 rounded-2xl bg-[#142238] text-white p-6 sm:p-7 space-y-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#C8AD7F]">
                {currentAccount
                  ? formatBillingMonth(currentAccount.billing_month)
                  : 'Current Billing Month'}
              </p>
              <p className="mt-2 font-editorial text-4xl font-medium tabular-nums">
                {carriedOutExcessPaise > 0 && walletPayablePaise === 0
                  ? `-${formatINR(carriedOutExcessPaise)}`
                  : formatINR(fixedPayablePaise + walletPayablePaise)}
              </p>
              <p className="text-xs text-white/65 mt-1">
                {carriedOutExcessPaise > 0
                  ? `${formatINR(carriedOutExcessPaise)} excess credit carried forward`
                  : optedOutMonth
                  ? 'Full-month food opt-out active (Fixed only)'
                  : 'Remaining net monthly charges'}
              </p>
            </div>
            <StatusBadge
              tone={paymentStatusToBadgeTone(
                currentAccount?.payment_status ?? 'pending'
              )}
              label={
                currentAccount?.payment_status === 'partially_paid'
                  ? 'Partially Paid'
                  : formatPaymentStatusLabel(
                      currentAccount?.payment_status ?? 'pending'
                    )
              }
            />
          </div>

          <div className="space-y-2.5 pt-4 border-t border-white/12 text-xs">
            <div className="flex justify-between items-center">
              <span className="text-white/65">Compulsory Fixed Charges</span>
              <div className="flex items-center gap-2">
                <span className="font-medium tabular-nums">
                  {formatINR(
                    currentAccount?.fixed_charge_paise ?? defaultFixedPaise
                  )}
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-white/10 text-white/90">
                  {fixedPayablePaise === 0 &&
                  (currentAccount?.fixed_payment_status ?? 'unpaid') === 'paid'
                    ? 'Paid'
                    : formatComponentStatusLabel(
                        currentAccount?.fixed_payment_status
                      )}
                </span>
              </div>
            </div>
            {(currentAccount?.carried_in_excess_credit_paise ?? 0) > 0 && (
              <div className="flex justify-between text-[#9DBBA5]">
                <span>Prior Excess Credit Applied</span>
                <span className="font-semibold tabular-nums">
                  −{formatINR(currentAccount?.carried_in_excess_credit_paise ?? 0)}
                </span>
              </div>
            )}
            {(currentAccount?.reduction_credit_adjusted_paise ?? 0) > 0 && (
              <div className="flex justify-between text-[#9DBBA5]">
                <span>Full-Month Opt-Out Credit Offset</span>
                <span className="font-semibold tabular-nums">
                  −{formatINR(currentAccount?.reduction_credit_adjusted_paise ?? 0)}
                </span>
              </div>
            )}
            <div className="flex justify-between items-center">
              <span className="text-white/65">Base Food Wallet</span>
              <div className="flex items-center gap-2">
                <span className="font-medium tabular-nums">
                  {formatINR(walletPayablePaise)}
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-white/10 text-white/90">
                  {formatComponentStatusLabel(
                    currentAccount?.wallet_payment_status,
                    optedOutMonth
                  )}
                </span>
              </div>
            </div>
            <div className="flex justify-between text-[#9DBBA5]">
              <span>Partial Reduction Credits (Wallet)</span>
              <span className="font-semibold tabular-nums">
                +{formatINR(currentAccount?.reduction_credit_paise ?? 0)}
              </span>
            </div>
            {(currentAccount?.representative_benefit_paise ?? 0) > 0 && (
              <div className="flex justify-between text-[#C8AD7F]">
                <span>Mess Representative Benefit (Wallet Only)</span>
                <span className="font-semibold tabular-nums">
                  +{formatINR(currentAccount?.representative_benefit_paise ?? 0)}
                </span>
              </div>
            )}
            <div className="flex justify-between pt-2 border-t border-white/10">
              <span className="text-white/85 font-medium">
                Available Food Wallet
              </span>
              <span className="font-semibold text-white tabular-nums">
                {formatINR(
                  currentAccount?.total_food_wallet_paise ??
                    (optedOutMonth ? 0 : defaultWalletPaise)
                )}
              </span>
            </div>
            {carriedOutExcessPaise > 0 && (
              <div className="flex justify-between text-[#9DBBA5]">
                <span>Excess Credit Carried Forward</span>
                <span className="font-semibold tabular-nums">
                  −{formatINR(carriedOutExcessPaise)}
                </span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-white/65">Payment Due Date</span>
              <span className="tabular-nums text-[#C8AD7F]">
                {currentAccount?.due_date
                  ? formatShortDate(currentAccount.due_date)
                  : 'Pending admin configuration'}
              </span>
            </div>
          </div>

          <div className="rounded-xl bg-white/[0.06] border border-white/10 px-3.5 py-3 flex items-start gap-2.5 text-[11px] text-white/75 leading-relaxed">
            <Info className="w-4 h-4 text-[#C8AD7F] shrink-0 mt-0.5" />
            <span>
              You may pay Fixed Charges, Food Wallet, or Both Together in one
              settlement. Partial reductions credit next month&apos;s wallet;
              approved full-month opt-outs waive the wallet and apply credits
              toward fixed charges.
            </span>
          </div>
        </div>

        {/* Payment Methods Workspace */}
        <div className="lg:col-span-7 rounded-2xl bg-white border border-[#142238]/10 p-6 sm:p-7">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#142238]/8">
            <div>
              <h2 className="text-base font-semibold text-[#142238]">
                Settle Monthly Mess Fee
              </h2>
              <p className="text-xs text-[#5F6B78] mt-0.5">
                Choose online gateway checkout or official Mess Office UPI QR.
              </p>
            </div>

            {canInitiatePayment && (
              <div
                className="flex flex-wrap gap-1.5 p-1 rounded-xl bg-[#F7F7F3] border border-[#142238]/8"
                role="tablist"
                aria-label="Payment method"
              >
                {visibility.repQrSectionVisible && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selectedMethod === 'rep_qr'}
                    onClick={() => setSelectedMethod('rep_qr')}
                    className={[
                      'px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors',
                      selectedMethod === 'rep_qr'
                        ? 'bg-white text-[#142238] shadow-2xs border border-[#142238]/10'
                        : 'text-[#5F6B78] hover:text-[#202A36]',
                    ].join(' ')}
                  >
                    <Users className="w-3.5 h-3.5" />
                    Representative QR
                  </button>
                )}
                {visibility.bankQrVisible && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selectedMethod === 'bank_qr'}
                    onClick={() => setSelectedMethod('bank_qr')}
                    className={[
                      'px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors',
                      selectedMethod === 'bank_qr'
                        ? 'bg-white text-[#142238] shadow-2xs border border-[#142238]/10'
                        : 'text-[#5F6B78] hover:text-[#202A36]',
                    ].join(' ')}
                  >
                    <Building2 className="w-3.5 h-3.5" />
                    Bank QR
                  </button>
                )}
                {visibility.gatewayVisible && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selectedMethod === 'gateway'}
                    onClick={() => setSelectedMethod('gateway')}
                    className={[
                      'px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors',
                      selectedMethod === 'gateway'
                        ? 'bg-white text-[#142238] shadow-2xs border border-[#142238]/10'
                        : 'text-[#5F6B78] hover:text-[#202A36]',
                    ].join(' ')}
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    Payment Gateway
                  </button>
                )}
              </div>
            )}
          </div>

          {submittedConfirmationMsg && (
            <div className="mt-4 rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/60 p-4 flex items-start gap-2.5 text-xs text-[#245235]">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1 space-y-1.5">
                <p className="font-semibold">{submittedConfirmationMsg}</p>
                {submittedSummaryCard && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2.5 rounded-lg bg-white/80 border border-[#9DBBA5]/40 text-[#202A36] tabular-nums">
                    <div>
                      <span className="text-[10px] text-[#5F6B78] block">Amount Submitted</span>
                      <strong>{formatINR(submittedSummaryCard.amountPaise)}</strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-[#5F6B78] block">UTR Reference</span>
                      <strong className="font-mono">{submittedSummaryCard.utr}</strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-[#5F6B78] block">Channel / Recipient</span>
                      <strong>{submittedSummaryCard.recipientLabel}</strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-[#5F6B78] block">Payment Date</span>
                      <strong>{submittedSummaryCard.paymentDate}</strong>
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setStudentSection('history')}
                  className="underline font-semibold mt-1 cursor-pointer"
                >
                  View Submission in Payment History →
                </button>
              </div>
            </div>
          )}

          {!canInitiatePayment && currentAccount?.payment_status === 'paid' ? (
            <div className="py-10 text-center space-y-3">
              <CheckCircle2 className="w-9 h-9 text-[#467E59] mx-auto" />
              <h3 className="font-editorial text-2xl text-[#142238]">
                {formatBillingMonth(currentAccount.billing_month)} is Settled
              </h3>
              <p className="text-xs text-[#5F6B78] max-w-md mx-auto">
                All applicable fee components for this month are verified or
                covered by reduction credits. View or download your official
                digital receipt below.
              </p>
            </div>
          ) : !canInitiatePayment &&
            currentAccount?.payment_status === 'pending_verification' ? (
            <div className="py-10 text-center space-y-3">
              <StatusBadge tone="pending" label="Pending Verification" />
              <h3 className="font-editorial text-2xl text-[#142238]">
                UPI Submission Awaiting Verification
              </h3>
              <p className="text-xs text-[#5F6B78] max-w-md mx-auto leading-relaxed">
                Your UPI transaction reference has been recorded and is queued
                for manual Mess Office reconciliation. A digital receipt will be
                issued once verified.
              </p>
            </div>
          ) : (
            <div className="pt-5 space-y-5">
              {/* Strict 3-Option Payment Component Selector */}
              <div className="space-y-2.5">
                <p className="text-xs font-semibold text-[#142238]">
                  Select Payment Component (No Custom or Partial Amounts)
                </p>
                <div
                  className="grid grid-cols-1 sm:grid-cols-3 gap-3"
                  role="radiogroup"
                  aria-label="Monthly fee payment component"
                >
                  {paymentOptions.map((opt) => {
                    const isSelected = activeOption.component === opt.component && opt.eligible;
                    return (
                      <button
                        key={opt.component}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        disabled={!opt.eligible}
                        onClick={() => setSelectedComponent(opt.component)}
                        className={[
                          'text-left rounded-xl border p-3.5 transition-all space-y-1.5',
                          !opt.eligible
                            ? 'bg-[#F7F7F3]/70 border-[#142238]/8 opacity-65 cursor-not-allowed'
                            : isSelected
                            ? 'bg-[#142238]/[0.04] border-[#142238] ring-1 ring-[#142238] cursor-pointer'
                            : 'bg-white border-[#142238]/14 hover:border-[#142238]/40 cursor-pointer',
                        ].join(' ')}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#34465D]">
                            {opt.component === 'fixed_only'
                              ? 'Option A'
                              : opt.component === 'wallet_only'
                              ? 'Option B'
                              : 'Option C'}
                          </span>
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#F7F7F3] text-[#142238] border border-[#142238]/10">
                            {opt.statusLabel}
                          </span>
                        </div>
                        <p className="text-xs font-semibold text-[#142238]">
                          {opt.component === 'fixed_only'
                            ? 'Fixed Charges'
                            : opt.component === 'wallet_only'
                            ? 'Food Wallet'
                            : 'Both Together'}
                        </p>
                        <p className="font-editorial text-xl text-[#142238] tabular-nums">
                          {formatINR(opt.amountPaise)}
                        </p>
                        <p className="text-[11px] text-[#5F6B78] leading-snug">
                          {opt.disabledReason ?? opt.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {!visibility.gatewayVisible && !visibility.bankQrVisible && !visibility.repQrSectionVisible ? (
                <div className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 p-4 flex items-start gap-3 text-xs text-[#6F5524]">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#8A6727]" />
                  <div>
                    <p className="font-semibold text-[#142238]">
                      No payment method currently enabled for this fee category
                    </p>
                    <p className="mt-1">
                      The Mess Administration has temporarily disabled payment channels for this selection. Check another fee component or contact the Mess Office.
                    </p>
                  </div>
                </div>
              ) : selectedMethod === 'rep_qr' && visibility.repQrSectionVisible ? (
                <div className="space-y-5">
                  {/* Batch Assigned Representatives A & B */}
                  <div className="space-y-2.5">
                    <p className="text-xs font-semibold text-[#142238]">
                      Your Batch Payment Representatives
                    </p>
                    {visibility.batchRepresentatives.length === 0 ? (
                      <div className="p-3.5 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 text-xs text-[#5F6B78]">
                        No batch representatives are currently assigned to your batch. You may use an active Central Collection account below if available.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {visibility.batchRepresentatives.map((rep) => {
                          const selected =
                            selectedRecipient?.kind === 'rep_qr' &&
                            selectedRecipient.id === rep.id;
                          return (
                            <button
                              key={rep.id}
                              type="button"
                              onClick={() =>
                                setSelectedRecipient({ kind: 'rep_qr', id: rep.id })
                              }
                              className={[
                                'text-left rounded-xl border p-3.5 transition-all space-y-1 cursor-pointer',
                                selected
                                  ? 'bg-[#142238]/[0.04] border-[#142238] ring-1 ring-[#142238]'
                                  : 'bg-white border-[#142238]/14 hover:border-[#142238]/40',
                              ].join(' ')}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#34465D]">
                                  Representative {rep.slot_number === 1 ? 'A' : 'B'}
                                </span>
                                <StatusBadge tone="approved" label="Batch Rep" />
                              </div>
                              <p className="font-semibold text-sm text-[#142238]">
                                {rep.full_name}
                              </p>
                              <p className="text-[11px] text-[#5F6B78] font-mono">
                                {rep.reg_no} · {rep.upi_id}
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* CC — Central Collection Accounts (Available to Everyone) */}
                  {visibility.centralAccounts.length > 0 && (
                    <div className="space-y-2.5 pt-2 border-t border-[#142238]/8">
                      <div className="flex items-center gap-2">
                        <Globe className="w-4 h-4 text-[#34465D]" />
                        <p className="text-xs font-semibold text-[#142238]">
                          Central Collection — Available to Everyone
                        </p>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {visibility.centralAccounts.map((cc) => {
                          const selected =
                            selectedRecipient?.kind === 'cc_qr' &&
                            selectedRecipient.id === cc.id;
                          return (
                            <button
                              key={cc.id}
                              type="button"
                              onClick={() =>
                                setSelectedRecipient({ kind: 'cc_qr', id: cc.id })
                              }
                              className={[
                                'text-left rounded-xl border p-3.5 transition-all space-y-1 cursor-pointer',
                                selected
                                  ? 'bg-[#142238]/[0.04] border-[#142238] ring-1 ring-[#142238]'
                                  : 'bg-white border-[#142238]/14 hover:border-[#142238]/40',
                              ].join(' ')}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#34465D]">
                                  CC Central Account {cc.slot_number}
                                </span>
                                <StatusBadge tone="posted" label="CC Global" />
                              </div>
                              <p className="font-semibold text-sm text-[#142238]">
                                {cc.display_name}
                              </p>
                              {cc.upi_id && (
                                <p className="text-[11px] font-mono text-[#5F6B78]">
                                  {cc.upi_id}
                                </p>
                              )}
                              {cc.description && (
                                <p className="text-[11px] text-[#5F6B78] line-clamp-2">
                                  {cc.description}
                                </p>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Selected Recipient QR Display */}
                  {(selectedRepObj || selectedCcObj) && (
                    <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 flex flex-col sm:flex-row gap-4 items-center sm:items-start">
                      {(selectedRepObj
                        ? qrAssetUrls[`rep:${selectedRepObj.id}`]
                        : selectedCcObj
                        ? qrAssetUrls[`cc:${selectedCcObj.id}`]
                        : null) ? (
                        <img
                          src={
                            (selectedRepObj
                              ? qrAssetUrls[`rep:${selectedRepObj.id}`]
                              : qrAssetUrls[`cc:${selectedCcObj!.id}`]) ?? ''
                          }
                          alt="Selected Payment Recipient QR"
                          className="w-40 h-40 object-contain rounded-xl bg-white border border-[#142238]/10 p-2 shrink-0"
                        />
                      ) : (
                        <div className="w-40 h-40 rounded-xl bg-white border border-dashed border-[#142238]/20 flex items-center justify-center text-[11px] text-[#5F6B78] text-center p-3 shrink-0">
                          QR image awaiting admin upload
                        </div>
                      )}
                      <div className="space-y-1.5 text-xs min-w-0 flex-1">
                        <p className="font-semibold text-sm text-[#142238]">
                          {selectedRepObj
                            ? `${selectedRepObj.full_name} (Representative ${selectedRepObj.slot_number === 1 ? 'A' : 'B'})`
                            : `${selectedCcObj!.display_name} (CC — Central Collection)`}
                        </p>
                        {(selectedRepObj?.upi_id || selectedCcObj?.upi_id) && (
                          <p>
                            UPI ID:{' '}
                            <span className="font-mono font-semibold text-[#142238]">
                              {selectedRepObj?.upi_id ?? selectedCcObj?.upi_id}
                            </span>
                          </p>
                        )}
                        <p className="tabular-nums">
                          Amount Payable:{' '}
                          <strong className="text-[#142238]">
                            {formatINR(activeOption.amountPaise)}
                          </strong>
                        </p>
                        {activeQrUpi && (
                          <div className="pt-1 flex flex-wrap items-center gap-2">
                            <a
                              href={activeQrUpi.uri}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#142238] text-white font-medium"
                            >
                              <Smartphone className="w-3 h-3" />
                              Pay via UPI App
                            </a>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(activeQrUpi.upiId);
                                showToast({ tone: 'info', title: 'UPI ID copied', description: activeQrUpi.upiId });
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#142238]/15 text-[#142238] font-medium cursor-pointer"
                            >
                              <Copy className="w-3 h-3" />
                              Copy UPI ID
                            </button>
                          </div>
                        )}
                        <p className="text-[#5F6B78]">
                          Scan this QR in any UPI app, confirm the prefilled amount matches your selected fee, and submit your UTR &amp; screenshot below. UPI apps may permit editing prefilled amounts; final credit happens only after verified receipt of exact funds by the Mess Office.
                        </p>
                      </div>
                      {activeQrUpi && (
                        <div className="flex flex-col items-center shrink-0">
                          <img
                            src={activeQrUpi.dataUrl}
                            alt="Prefilled UPI payment QR"
                            className="w-28 h-28 rounded-lg bg-white border border-[#142238]/15 p-1"
                          />
                          <span className="text-[10px] text-[#5F6B78] mt-1 text-center">
                            Prefilled UPI QR · Verification Required
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {upiError && (
                    <div
                      role="alert"
                      className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium"
                    >
                      {upiError}
                    </div>
                  )}

                  <form onSubmit={handleUpiSubmit} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <Input
                        label="Amount Paid"
                        value={formatINR(activeOption.amountPaise)}
                        readOnly
                      />
                      <Input
                        label="Payment Date"
                        type="date"
                        value={paymentDateInput}
                        onChange={(e) => setPaymentDateInput(e.target.value)}
                        required
                      />
                    </div>

                    <Input
                      label="UTR / UPI Transaction Reference Number"
                      placeholder="e.g., 434719823456"
                      value={upiUtr}
                      onChange={(e) => {
                        setUpiUtr(e.target.value);
                        setUpiError(null);
                      }}
                      helperText="Enter the exact 8–40 character alphanumeric UTR shown in your UPI app."
                      required
                    />

                    <Input
                      label="Remarks / Note (Optional)"
                      placeholder="e.g., Paid via GPay for April fixed fee"
                      value={studentRemarksInput}
                      onChange={(e) => setStudentRemarksInput(e.target.value)}
                    />

                    <div className="space-y-1.5">
                      <label
                        htmlFor="upi-proof-upload"
                        className="block text-[13px] font-medium text-[#202A36]"
                      >
                        Payment Screenshot (JPEG, PNG, or WebP · Max 2 MB)
                      </label>
                      <label
                        htmlFor="upi-proof-upload"
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-dashed border-[#142238]/20 bg-[#F7F7F3]/70 hover:bg-[#F7F7F3] cursor-pointer text-xs text-[#5F6B78]"
                      >
                        <span className="inline-flex items-center gap-2 truncate">
                          <Upload className="w-4 h-4 text-[#34465D] shrink-0" />
                          <span className="truncate">
                            {proofFile
                              ? `${proofFile.name} (${(proofFile.size / 1024).toFixed(0)} KB)`
                              : 'Attach payment screenshot (auto-compressed under 2 MB)'}
                          </span>
                        </span>
                        <input
                          id="upi-proof-upload"
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="sr-only"
                          onChange={(e) =>
                            setProofFile(e.target.files?.[0] ?? null)
                          }
                        />
                      </label>
                    </div>

                    <Button
                      type="submit"
                      variant="primary"
                      size="lg"
                      fullWidth
                      loading={upiSubmitting}
                      disabled={!activeOption.eligible || !selectedRecipient}
                    >
                      Submit {formatINR(activeOption.amountPaise)} Proof for Admin Verification
                    </Button>
                  </form>
                </div>
              ) : selectedMethod === 'bank_qr' && visibility.bankQrVisible ? (
                <div className="space-y-5">
                  <div className="p-3 rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 text-xs text-[#6F5524] flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#8A6727]" />
                    <span>
                      <strong>Manual Verification Required:</strong> Direct Bank QR does not auto-confirm payments. Submit your UTR and screenshot below so the Mess Office can match your transfer against bank records.
                    </span>
                  </div>

                  {!hasOfficialUpi ? (
                <div className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 p-4 flex items-start gap-3 text-xs text-[#6F5524]">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#8A6727]" />
                  <div>
                    <p className="font-semibold text-[#142238]">
                      Direct Bank QR details not configured yet
                    </p>
                    <p className="mt-1">
                      {COMMITTEE_NAME} has not configured the official bank account QR yet.
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 flex flex-col sm:flex-row gap-4 items-center sm:items-start">
                    {(qrAssetUrls['bank_qr'] ??
                      activeInitiatedAttempt?.dynamic_qr_url ??
                      settings?.official_upi_qr_url) && (
                      <img
                        src={
                          qrAssetUrls['bank_qr'] ??
                          activeInitiatedAttempt?.dynamic_qr_url ??
                          settings?.official_upi_qr_url ??
                          ''
                        }
                        alt="Official Student-Run Mess Committee, BASEU Bank QR Code"
                        className="w-36 h-36 object-contain rounded-lg bg-white border border-[#142238]/10 p-2 shrink-0"
                      />
                    )}
                    <div className="space-y-1.5 text-xs min-w-0 flex-1">
                      <p className="font-semibold text-[#142238] text-sm">
                        {settings?.bank_account_name || settings?.official_upi_payee_name || COMMITTEE_NAME}
                      </p>
                      {settings?.bank_name_branch && (
                        <p className="text-[#5F6B78]">{settings.bank_name_branch}</p>
                      )}
                      {settings?.bank_account_number_masked && (
                        <p className="text-[#202A36] tabular-nums">
                          Account: <span className="font-mono font-semibold">{settings.bank_account_number_masked}</span>
                          {settings.bank_ifsc_code ? ` · IFSC: ${settings.bank_ifsc_code}` : ''}
                        </p>
                      )}
                      {settings?.official_upi_id && (
                        <p className="text-[#202A36]">
                          Official UPI ID:{' '}
                          <span className="font-mono font-semibold text-[#142238]">
                            {settings.official_upi_id}
                          </span>
                        </p>
                      )}
                      <p className="text-[#202A36] tabular-nums">
                        Exact Amount Payable:{' '}
                        <span className="font-semibold text-[#142238]">
                          {formatINR(activeOption.amountPaise)}
                        </span>
                      </p>
                      {activeQrUpi && (
                        <div className="pt-1 flex flex-wrap items-center gap-2">
                          <a
                            href={activeQrUpi.uri}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#142238] text-white font-medium"
                          >
                            <Smartphone className="w-3 h-3" />
                            Pay via UPI App
                          </a>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(activeQrUpi.upiId);
                              showToast({ tone: 'info', title: 'UPI ID copied', description: activeQrUpi.upiId });
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#142238]/15 text-[#142238] font-medium cursor-pointer"
                          >
                            <Copy className="w-3 h-3" />
                            Copy UPI ID
                          </button>
                        </div>
                      )}
                      <p className="text-[#5F6B78] leading-relaxed">
                        {settings?.payment_instructions}
                      </p>
                    </div>
                    {activeQrUpi && (
                      <div className="flex flex-col items-center shrink-0">
                        <img
                          src={activeQrUpi.dataUrl}
                          alt="Prefilled Direct Bank UPI QR"
                          className="w-28 h-28 rounded-lg bg-white border border-[#142238]/15 p-1"
                        />
                        <span className="text-[10px] text-[#5F6B78] mt-1 text-center">
                          Prefilled UPI QR · Verification Required
                        </span>
                      </div>
                    )}
                  </div>

                  {upiError && (
                    <div
                      role="alert"
                      className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium"
                    >
                      {upiError}
                    </div>
                  )}

                  <form onSubmit={handleUpiSubmit} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <Input
                        label="Amount Paid"
                        value={formatINR(activeOption.amountPaise)}
                        readOnly
                      />
                      <Input
                        label="Payment Date"
                        type="date"
                        value={paymentDateInput}
                        onChange={(e) => setPaymentDateInput(e.target.value)}
                        required
                      />
                    </div>
                    <Input
                      label="UPI Transaction Reference / UTR"
                      placeholder="e.g., 434719823456"
                      value={upiUtr}
                      onChange={(e) => {
                        setUpiUtr(e.target.value);
                        setUpiError(null);
                      }}
                      helperText="Enter the exact 8–40 character alphanumeric UTR shown in your UPI app."
                      required
                    />

                    <div className="space-y-1.5">
                      <label
                        htmlFor="upi-proof-upload-bank"
                        className="block text-[13px] font-medium text-[#202A36]"
                      >
                        Payment Proof Screenshot (JPEG, PNG, or WebP · Max 2 MB)
                      </label>
                      <label
                        htmlFor="upi-proof-upload-bank"
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-dashed border-[#142238]/20 bg-[#F7F7F3]/70 hover:bg-[#F7F7F3] cursor-pointer text-xs text-[#5F6B78]"
                      >
                        <span className="inline-flex items-center gap-2 truncate">
                          <Upload className="w-4 h-4 text-[#34465D] shrink-0" />
                          <span className="truncate">
                            {proofFile
                              ? `${proofFile.name} (${(proofFile.size / 1024).toFixed(0)} KB)`
                              : 'Attach JPEG, PNG, or WebP screenshot (max 2 MB)'}
                          </span>
                        </span>
                        <input
                          id="upi-proof-upload-bank"
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="sr-only"
                          onChange={(e) =>
                            setProofFile(e.target.files?.[0] ?? null)
                          }
                        />
                      </label>
                    </div>

                    <Button
                      type="submit"
                      variant="primary"
                      size="lg"
                      fullWidth
                      loading={upiSubmitting}
                      disabled={!activeOption.eligible}
                    >
                      Submit {formatINR(activeOption.amountPaise)} Bank QR Proof for Verification
                    </Button>
                  </form>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              {gatewayMode === 'unconfigured' ? (
                <div className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 p-4 flex items-start gap-3 text-xs text-[#6F5524] leading-relaxed">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#8A6727]" />
                  <div>
                    <p className="font-semibold text-[#142238]">
                      Online payment gateway awaiting server configuration
                    </p>
                    <p className="mt-1">
                      Gateway mode is currently <strong>unconfigured</strong>.
                      Razorpay sandbox keys and admin Sandbox mode activation
                      are required before online payments can be initiated.
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 space-y-2 text-xs text-[#5F6B78]">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[#142238] capitalize">
                          Server-Verified {gatewayProvider} Checkout (
                          {gatewayMode})
                        </span>
                        <ShieldCheck className="w-4 h-4 text-[#467E59]" />
                      </div>
                    <p className="leading-relaxed">
                      Order amount (
                      <strong className="text-[#142238] tabular-nums">
                        {formatINR(activeOption.amountPaise)}
                      </strong>{' '}
                      — {activeOption.label}) is computed exclusively on the
                      server and verified via HMAC-SHA256 signature and gateway
                      webhook before any receipt is issued.
                    </p>
                  </div>

                  {onlineError && (
                    <div
                      role="alert"
                      className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium"
                    >
                      {onlineError}
                    </div>
                  )}

                  <Button
                    type="button"
                    variant="primary"
                    size="lg"
                    fullWidth
                    loading={onlineSubmitting}
                    disabled={!activeOption.eligible}
                    onClick={handleOnlinePayment}
                  >
                    Pay {formatINR(activeOption.amountPaise)} Now
                  </Button>
                </>
              )}
            </div>
          )}
            </div>
          )}
        </div>
      </section>
      )}

      {/* SECTION 2: PAYMENT HISTORY */}
      {studentSection === 'history' && (
      <>
      <section className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
        <div className="rounded-xl bg-white border border-[#142238]/10 p-3.5">
          <span className="text-[#5F6B78] block">Total Monthly Fee</span>
          <strong className="font-editorial text-lg text-[#142238] tabular-nums">
            {formatINR(fixedPayablePaise + walletPayablePaise)}
          </strong>
        </div>
        <div className="rounded-xl bg-white border border-[#142238]/10 p-3.5">
          <span className="text-[#5F6B78] block">Fixed Fee Status</span>
          <strong className="text-sm text-[#142238]">
            {formatComponentStatusLabel(currentAccount?.fixed_payment_status)}
          </strong>
        </div>
        <div className="rounded-xl bg-white border border-[#142238]/10 p-3.5">
          <span className="text-[#5F6B78] block">Meal Wallet Status</span>
          <strong className="text-sm text-[#142238]">
            {formatComponentStatusLabel(currentAccount?.wallet_payment_status, optedOutMonth)}
          </strong>
        </div>
        <div className="rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/60 p-3.5">
          <span className="text-[#245235] block">Amount Paid</span>
          <strong className="font-editorial text-lg text-[#245235] tabular-nums">
            {formatINR((currentAccount?.fixed_paid_paise ?? 0) + (currentAccount?.wallet_paid_paise ?? 0))}
          </strong>
        </div>
        <div className="rounded-xl bg-white border border-[#142238]/10 p-3.5 col-span-2 sm:col-span-1">
          <span className="text-[#5F6B78] block">Remaining Balance</span>
          <strong className="font-editorial text-lg text-[#142238] tabular-nums">
            {formatINR(
              Math.max(
                0,
                (currentAccount?.amount_payable_paise ?? fixedPayablePaise + walletPayablePaise) -
                  ((currentAccount?.fixed_paid_paise ?? 0) + (currentAccount?.wallet_paid_paise ?? 0))
              )
            )}
          </strong>
        </div>
      </section>

      {/* Monthly PDF Statement & Complete Payment History */}
      <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[#142238]">
                Complete Payment History, Statements &amp; Receipts
              </h2>
              <p className="text-xs text-[#5F6B78] mt-0.5">
                Official receipts and monthly financial statements issued by{' '}
                {COMMITTEE_NAME}.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-40">
                <Select
                  compact
                  aria-label="Statement month"
                  value={statementMonth}
                  onChange={(e) => setStatementMonth(e.target.value)}
                >
                  {allMonthlyAccounts.map((a) => (
                    <option key={a.id} value={a.billing_month}>
                      {formatBillingMonth(a.billing_month)}
                    </option>
                  ))}
                </Select>
              </div>
              <Button
                variant="secondary"
                size="sm"
                loading={statementLoading}
                onClick={handleOpenStatement}
                leftIcon={<FileSpreadsheet className="w-3.5 h-3.5" />}
              >
                Monthly Statement (PDF)
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <Select
              compact
              aria-label="Filter payments by year"
              value={filterYear}
              onChange={(e) => setFilterYear(e.target.value)}
            >
              <option value="all">All Years</option>
              {historyYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </Select>

            <Select
              compact
              aria-label="Filter payments by month"
              value={filterMonth}
              onChange={(e) => setFilterMonth(e.target.value)}
            >
              <option value="all">All Months</option>
              {allMonthlyAccounts.map((a) => (
                <option key={a.id} value={a.billing_month}>
                  {formatBillingMonth(a.billing_month)}
                </option>
              ))}
            </Select>

            <Select
              compact
              aria-label="Filter payments by status"
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
            >
              <option value="all">All Statuses</option>
              <option value="verified">Successful</option>
              <option value="pending_verification">Pending Verification</option>
              <option value="correction_required">Correction Required</option>
              <option value="initiated">Initiated</option>
              <option value="failed">Failed</option>
              <option value="rejected">Rejected</option>
              <option value="refunded">Refunded</option>
              <option value="partially_refunded">Partially Refunded</option>
            </Select>

            <Select
              compact
              aria-label="Filter payments by method"
              value={filterMethod}
              onChange={(e) => setFilterMethod(e.target.value)}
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
              aria-label="Filter payments by fee component"
              value={filterComponent}
              onChange={(e) => setFilterComponent(e.target.value)}
            >
              <option value="all">All Components</option>
              <option value="fixed_only">Fixed Charges</option>
              <option value="wallet_only">Food Wallet</option>
              <option value="both">Both Together</option>
            </Select>
          </div>
        </div>

        <ResponsiveTable
          data={filteredPayments}
          keyExtractor={(row) => row.id}
          columns={paymentColumns}
          emptyState={
            <p className="py-10 px-6 text-center text-sm text-[#5F6B78]">
              No payment attempts or verified settlements match these filters.
            </p>
          }
          renderMobileRow={(row) => {
            const acct = accountMap.get(row.monthly_account_id);
            const receipt = receiptByPaymentId.get(row.id);
            const eff = getEffectivePaymentSnapshot(row);
            return (
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-[#142238]">
                      {acct ? formatBillingMonth(acct.billing_month) : 'Cycle'}
                    </p>
                    <p className="text-xs text-[#5F6B78]">
                      {formatChannelLabel(row)} ·{' '}
                      <span className="font-mono">{eff.reference ?? '—'}</span>
                    </p>
                    {row.recipient_label_snapshot && (
                      <p className="text-[11px] text-[#34465D]">
                        Recipient: {row.recipient_label_snapshot}
                      </p>
                    )}
                    {row.payment_status === 'pending_verification' && (
                      <p className="text-[11px] text-[#6F5524] font-medium">
                        Awaiting admin verification.
                      </p>
                    )}
                    {row.payment_status === 'rejected' && (
                      <div className="mt-1 space-y-1">
                        {row.rejection_reason && (
                          <p className="text-[11px] text-[#9E342D]">
                            Reason: {row.rejection_reason}
                          </p>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedComponent(eff.component);
                            setStudentSection('pay');
                          }}
                          className="text-[11px] font-semibold text-[#142238] underline cursor-pointer"
                        >
                          Resubmit Payment
                        </button>
                      </div>
                    )}
                  </div>
                  <StatusBadge
                    tone={paymentStatusToBadgeTone(row.payment_status)}
                    label={formatPaymentStatusLabel(row.payment_status)}
                  />
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="tabular-nums text-[#5F6B78]">
                    {formatShortDate(eff.paidAt)}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[#142238] tabular-nums">
                      {formatINR(eff.amountPaise)}
                    </span>
                    {canDownloadReceipt(row, receipt) && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          onOpenReceipt(resolveEffectiveReceipt(receipt, payments))
                        }
                      >
                        Receipt
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          }}
        />
      </section>

      {paymentRefunds.length > 0 && (
        <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
          <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-[#142238]">
                Admin-Processed Refunds
              </h2>
              <p className="text-xs text-[#5F6B78] mt-0.5">
                Refund status and official refund references issued by{' '}
                {COMMITTEE_NAME}.
              </p>
            </div>
            <StatusBadge tone="posted" label={`${paymentRefunds.length} Refunds`} />
          </div>
          <div className="divide-y divide-[#142238]/8">
            {paymentRefunds.map((rf) => (
              <div
                key={rf.id}
                className="px-5 sm:px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div>
                  <p className="font-semibold text-[#142238]">
                    {rf.refund_number} · {formatINR(rf.refund_amount_paise)}
                  </p>
                  <p className="text-[#5F6B78] mt-0.5">
                    {rf.refund_reason} · {formatShortDate(rf.refund_date)}
                    {rf.refund_reference ? ` · Ref: ${rf.refund_reference}` : ''}
                  </p>
                </div>
                <StatusBadge
                  tone={paymentStatusToBadgeTone(rf.refund_status)}
                  label={formatPaymentStatusLabel(rf.refund_status)}
                />
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Wallet Transaction History */}
      <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[#142238]">
              Food Wallet Transaction History
            </h2>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Append-only allocations and approved{' '}
              {formatINR(activeDailyRatePaise)}/day reduction credits.
            </p>
          </div>
          <StatusBadge
            tone="posted"
            label={`${walletTransactions.length} Entries`}
          />
        </div>

        <ResponsiveTable
          data={walletTransactions}
          keyExtractor={(row) => row.id}
          columns={walletColumns}
          emptyState={
            <p className="py-10 px-6 text-center text-sm text-[#5F6B78]">
              No wallet ledger transactions recorded yet.
            </p>
          }
          renderMobileRow={(row) => (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-[#202A36] capitalize">
                  {row.transaction_type.replace(/_/g, ' ')}
                </span>
                <span
                  className={[
                    'text-sm font-semibold tabular-nums',
                    row.amount_paise > 0 ? 'text-[#245235]' : 'text-[#202A36]',
                  ].join(' ')}
                >
                  {formatINR(row.amount_paise, {
                    showSign: row.amount_paise > 0,
                  })}
                </span>
              </div>
              <p className="text-xs text-[#5F6B78]">{row.description}</p>
              <p className="text-[11px] text-[#5F6B78] tabular-nums">
                {formatShortDate(row.created_at)}
              </p>
            </div>
          )}
        />
      </section>
      </>
      )}

      {/* SECTION 3: DIGITAL RECEIPTS */}
      {studentSection === 'receipts' && (
        <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
          <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8">
            <h2 className="text-base font-semibold text-[#142238]">
              Verified Digital Receipts ({verifiedReceipts.length})
            </h2>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Official receipts are issued strictly for approved and gateway-verified payments belonging to your account.
            </p>
          </div>
          {verifiedReceipts.length === 0 ? (
            <div className="py-12 px-6 text-center text-sm text-[#5F6B78]">
              No verified payment receipts yet. Receipts appear automatically once your payment is verified.
            </div>
          ) : (
            <div className="divide-y divide-[#142238]/8">
              {verifiedReceipts.map(({ payment, receipt }) => {
                if (!receipt) return null;
                const effReceipt = resolveEffectiveReceipt(receipt, payments);
                return (
                  <div
                    key={receipt.id}
                    className="px-5 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <strong className="font-mono text-sm text-[#142238]">
                          {effReceipt.receipt_number}
                        </strong>
                        <StatusBadge tone="approved" label="Verified Receipt" />
                      </div>
                      <p className="text-[#202A36]">
                        {formatBillingMonth(effReceipt.billing_month)} · {formatChannelLabel(payment)}
                        {payment.recipient_label_snapshot ? ` (${payment.recipient_label_snapshot})` : ''}
                      </p>
                      <p className="text-[#5F6B78] tabular-nums">
                        Ref: <span className="font-mono">{effReceipt.transaction_reference}</span> · Paid:{' '}
                        {formatShortDate(effReceipt.paid_at)}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-editorial text-xl text-[#142238] tabular-nums">
                        {formatINR(effReceipt.amount_paise)}
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => onOpenReceipt(effReceipt)}
                        leftIcon={<FileText className="w-3.5 h-3.5" />}
                      >
                        View / Print
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* SECTION 4: MY REPRESENTATIVE COLLECTIONS (Read-Only for Active Batch Reps) */}
      {studentSection === 'rep_collections' && myRepCollections?.is_representative && (
        <section className="space-y-4">
          <div className="rounded-2xl bg-white border border-[#142238]/10 p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="font-editorial text-xl text-[#142238]">
                  My Batch Representative Collections (Read-Only)
                </h2>
                <p className="text-xs text-[#5F6B78] mt-0.5">
                  Scoped custody view showing verified collections, admin settlements, and remaining balance held for your assigned batch slot. Admin verification remains strictly with the Mess Office.
                </p>
              </div>
              <StatusBadge tone="approved" label="Assigned Representative" />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {myRepCollections.representatives.map((rep) => (
                <div
                  key={rep.id}
                  className="p-4 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 space-y-2 text-xs"
                >
                  <div className="flex justify-between items-center">
                    <strong className="text-sm text-[#142238]">
                      {rep.batch_name ?? 'Batch'} · Slot {rep.slot_number}
                    </strong>
                    <span className="font-mono text-[#5F6B78]">{rep.upi_id}</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 tabular-nums">
                    <div>
                      <span className="text-[10px] text-[#5F6B78] block">Verified Collected</span>
                      <strong className="text-[#245235]">{formatINR(rep.verified_collected_paise)}</strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-[#5F6B78] block">Pending Queue</span>
                      <strong className="text-[#6F5524]">{formatINR(rep.pending_paise)}</strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-[#5F6B78] block">Settled to Office</span>
                      <strong className="text-[#142238]">{formatINR(rep.settled_paise)}</strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-[#5F6B78] block">Remaining Held</span>
                      <strong className="text-[#142238]">{formatINR(rep.remaining_paise)}</strong>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="overflow-x-auto pt-2">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                    <th className="py-2 px-3">Student (Masked)</th>
                    <th className="py-2 px-3">Fee Component</th>
                    <th className="py-2 px-3">Reference</th>
                    <th className="py-2 px-3 text-right">Amount</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8">
                  {myRepCollections.payments.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-[#5F6B78]">
                        No student submissions recorded against your representative QR yet.
                      </td>
                    </tr>
                  ) : (
                    myRepCollections.payments.map((p) => (
                      <tr key={p.id}>
                        <td className="py-2 px-3">
                          <div className="font-medium text-[#142238]">{p.masked_student_name}</div>
                          <div className="text-[11px] font-mono text-[#5F6B78]">{p.masked_reg_no}</div>
                        </td>
                        <td className="py-2 px-3">{p.payment_component}</td>
                        <td className="py-2 px-3 font-mono">{p.masked_utr ?? '—'}</td>
                        <td className="py-2 px-3 text-right tabular-nums font-semibold">
                          {formatINR(p.amount_paise)}
                        </td>
                        <td className="py-2 px-3">
                          <StatusBadge
                            tone={paymentStatusToBadgeTone(p.payment_status)}
                            label={formatPaymentStatusLabel(p.payment_status)}
                          />
                        </td>
                        <td className="py-2 px-3 text-[#5F6B78] tabular-nums">
                          {formatShortDate(p.paid_at ?? p.created_at)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* Correction Resubmission Modal */}
      <Modal
        open={Boolean(resubmitTarget)}
        onClose={() => !resubmitBusy && setResubmitTarget(null)}
        title="Correct & Resubmit Payment Proof"
        subtitle="Update your UTR reference, date, or screenshot as requested by the Mess Office."
      >
        {resubmitTarget && (
          <form onSubmit={handleConfirmResubmit} className="space-y-3.5 text-xs">
            <div className="p-3 rounded-xl bg-[#F9F3E6] border border-[#C8AD7F] text-[#6F5524]">
              <strong>Admin Correction Request:</strong>{' '}
              {resubmitTarget.correction_request_note ??
                'Please verify your UTR / screenshot and resubmit.'}
            </div>
            <Input
              label="Corrected UTR / Reference Number"
              value={resubmitUtr}
              onChange={(e) => setResubmitUtr(e.target.value)}
              required
            />
            <Input
              label="Payment Date"
              type="date"
              value={resubmitDate}
              onChange={(e) => setResubmitDate(e.target.value)}
              required
            />
            <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 space-y-1.5">
              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-[#142238]/15 font-medium text-[#142238] cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>
                  {resubmitProofFile
                    ? resubmitProofFile.name
                    : 'Upload Updated Screenshot (Optional if unchanged)'}
                </span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => setResubmitProofFile(e.target.files?.[0] ?? null)}
                  className="hidden"
                />
              </label>
            </div>
            <Textarea
              id="resubmit-remarks"
              label="Clarification Note for Mess Office (Optional)"
              rows={2}
              value={resubmitRemarks}
              onChange={(e) => setResubmitRemarks(e.target.value)}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="secondary"
                type="button"
                disabled={resubmitBusy}
                onClick={() => setResubmitTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" loading={resubmitBusy}>
                Resubmit for Verification
              </Button>
            </div>
          </form>
        )}
      </Modal>
      <MonthlyStatementModal
        statement={activeStatement}
        onClose={() => setActiveStatement(null)}
      />
    </div>
  );
};
