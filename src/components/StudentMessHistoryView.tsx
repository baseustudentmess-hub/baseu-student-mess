import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Award,
  CalendarClock,
  CalendarRange,
  FileText,
  Info,
  Receipt,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import {
  AnimatedMoneyCounter,
  Button,
  EmptyState,
  ResponsiveTable,
  Select,
  Skeleton,
  StatusBadge,
  type BadgeTone,
  type TableColumn,
} from '../design-system';
import {
  REDUCTION_CREDIT_PER_DAY_PAISE,
  formatBillingMonth,
  formatComponentStatusLabel,
  formatINR,
  formatPaymentMethodLabel,
  formatPaymentStatusLabel,
  formatShortDate,
  paymentStatusToBadgeTone,
} from '../domain/finance';
import {
  fetchMonthlyStatementData,
} from '../services/studentService';
import { MonthlyStatementModal } from './MonthlyStatementModal';
import {
  fetchStudentAddonPortalData,
  type StudentAddonPortalData,
} from '../services/addonService';
import type { AddonReceiptRecord } from '../types/addon';
import { AddonReceiptModal } from './AddonTicketAndReceiptModal';
import {
  fetchPersonalMessHistory,
  filterMessHistoryTransactions,
  formatTransactionCategoryLabel,
  getMonthSummaryOrFallback,
} from '../services/messHistoryService';
import type {
  DerivedPaymentStatusLabel,
  HistoryTransactionCategory,
  MessHistoryCreditRow,
  MessHistoryPaymentItem,
  MessHistoryTransactionItem,
  MonthlyStatementPayload,
  PaymentReceiptRecord,
  PersonalMessHistoryPayload,
} from '../types/portal';

interface StudentMessHistoryViewProps {
  userId?: string;
  receipts: PaymentReceiptRecord[];
  onOpenReceipt: (receipt: PaymentReceiptRecord) => void;
}

function derivedPaymentTone(status: DerivedPaymentStatusLabel): BadgeTone {
  switch (status) {
    case 'Paid':
      return 'approved';
    case 'Partially Paid':
      return 'demo';
    case 'Failed':
      return 'rejected';
    default:
      return 'pending';
  }
}

function txStatusBadge(status: string): { tone: BadgeTone; label: string } {
  switch (status.toLowerCase()) {
    case 'verified':
      return { tone: 'approved', label: 'Verified' };
    case 'posted':
      return { tone: 'posted', label: 'Posted' };
    case 'pending_verification':
      return { tone: 'demo', label: 'Pending Verification' };
    case 'pending':
      return { tone: 'pending', label: 'Pending' };
    case 'failed':
    case 'rejected':
    case 'cancelled':
      return {
        tone: 'rejected',
        label: status.charAt(0).toUpperCase() + status.slice(1),
      };
    case 'refunded':
      return { tone: 'compulsory', label: 'Refunded' };
    default:
      return { tone: 'posted', label: status };
  }
}

export const StudentMessHistoryView: React.FC<StudentMessHistoryViewProps> = ({
  userId,
  receipts,
  onOpenReceipt,
}) => {
  const [payload, setPayload] = useState<PersonalMessHistoryPayload | null>(
    null
  );
  const [addonHistory, setAddonHistory] = useState<StudentAddonPortalData | null>(
    null
  );
  const [historyScope, setHistoryScope] = useState<'all' | 'mess_fees' | 'addons'>(
    'all'
  );
  const [selectedAddonReceipt, setSelectedAddonReceipt] =
    useState<AddonReceiptRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedMonth, setSelectedMonth] = useState<string>('');
  const [statementModal, setStatementModal] = useState<MonthlyStatementPayload | null>(null);
  const [loadingStatement, setLoadingStatement] = useState(false);

  // Transaction filters
  const [txMonthFilter, setTxMonthFilter] = useState<string>('all');
  const [txCategoryFilter, setTxCategoryFilter] = useState<
    'all' | HistoryTransactionCategory
  >('all');
  const [txStatusFilter, setTxStatusFilter] = useState<string>('all');

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [data, addonData] = await Promise.all([
        fetchPersonalMessHistory(),
        userId
          ? fetchStudentAddonPortalData(userId).catch(() => null)
          : Promise.resolve(null),
      ]);
      setPayload(data);
      setAddonHistory(addonData);
      setSelectedMonth((prev) =>
        prev && data.months.some((m) => m.billing_month === prev)
          ? prev
          : data.selected_month || data.months[0]?.billing_month || ''
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load personal mess history.'
      );
    } finally {
      setLoading(false);
    }
  }, [userId]);

  const handleOpenStatement = async () => {
    const targetMonth = selectedMonth || payload?.months[0]?.billing_month;
    if (!userId || !targetMonth) return;
    setLoadingStatement(true);
    try {
      const st = await fetchMonthlyStatementData({
        studentId: userId,
        billingMonth: targetMonth,
      });
      setStatementModal(st);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load monthly statement.');
    } finally {
      setLoadingStatement(false);
    }
  };

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const receiptByPaymentId = useMemo(
    () => new Map(receipts.map((r) => [r.payment_id, r])),
    [receipts]
  );

  const showMessFees = historyScope === 'all' || historyScope === 'mess_fees';
  const showAddons = historyScope === 'all' || historyScope === 'addons';
  const addonReceiptsByReservationId = useMemo(() => {
    const map = new Map<string, AddonReceiptRecord>();
    for (const r of addonHistory?.receipts ?? []) {
      map.set(r.reservation_id, r);
    }
    return map;
  }, [addonHistory]);

  const activeMonthSummary = useMemo(() => {
    if (!payload) return null;
    return getMonthSummaryOrFallback(payload, selectedMonth);
  }, [payload, selectedMonth]);

  const filteredTransactions = useMemo(() => {
    if (!payload) return [];
    return filterMessHistoryTransactions(payload.transactions, {
      month: txMonthFilter,
      category: txCategoryFilter,
      status: txStatusFilter,
    });
  }, [payload, txMonthFilter, txCategoryFilter, txStatusFilter]);

  const txColumns: TableColumn<MessHistoryTransactionItem>[] = [
    {
      key: 'date',
      header: 'Date',
      render: (row) => (
        <span className="text-xs text-[#5F6B78] tabular-nums whitespace-nowrap">
          {formatShortDate(row.transaction_date)}
        </span>
      ),
    },
    {
      key: 'description',
      header: 'Description & Type',
      render: (row) => (
        <div>
          <p className="text-sm font-medium text-[#142238]">
            {formatTransactionCategoryLabel(row.category)}
          </p>
          <p className="text-xs text-[#5F6B78] mt-0.5">{row.description}</p>
        </div>
      ),
    },
    {
      key: 'direction',
      header: 'Credit / Debit',
      render: (row) => (
        <span
          className={[
            'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold',
            row.direction === 'credit'
              ? 'bg-[#EEF4EF] text-[#245235]'
              : 'bg-[#FDF2F1] text-[#9E342D]',
          ].join(' ')}
        >
          {row.direction === 'credit' ? (
            <ArrowDownLeft className="w-3 h-3" />
          ) : (
            <ArrowUpRight className="w-3 h-3" />
          )}
          {row.direction === 'credit' ? 'Credit' : 'Debit'}
        </span>
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (row) => (
        <span
          className={[
            'font-semibold tabular-nums whitespace-nowrap',
            row.direction === 'credit' ? 'text-[#245235]' : 'text-[#202A36]',
          ].join(' ')}
        >
          {row.direction === 'credit' ? '+' : '−'}
          {formatINR(row.amount_paise)}
        </span>
      ),
    },
    {
      key: 'reference',
      header: 'Reference',
      render: (row) => (
        <span className="font-mono text-xs text-[#5F6B78] break-all">
          {row.reference_number ?? '—'}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      align: 'right',
      render: (row) => {
        const badge = txStatusBadge(row.status);
        return <StatusBadge tone={badge.tone} label={badge.label} />;
      },
    },
  ];

  const paymentColumns: TableColumn<MessHistoryPaymentItem>[] = [
    {
      key: 'month',
      header: 'Billing Cycle',
      render: (row) => (
        <span className="font-medium text-[#142238]">
          {formatBillingMonth(row.billing_month)}
        </span>
      ),
    },
    {
      key: 'date',
      header: 'Payment Date',
      render: (row) => (
        <span className="text-xs text-[#5F6B78] tabular-nums">
          {formatShortDate(row.payment_date)}
        </span>
      ),
    },
    {
      key: 'method',
      header: 'Method & Reference',
      render: (row) => (
        <div>
          <p className="text-xs font-medium text-[#142238]">
            {formatPaymentMethodLabel(row.payment_method)}
          </p>
          <p className="text-[11px] font-mono text-[#5F6B78]">
            {row.transaction_reference ?? 'Awaiting gateway / UTR ref'}
          </p>
        </div>
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (row) => (
        <span className="font-semibold text-[#142238] tabular-nums">
          {formatINR(row.amount_paise)}
        </span>
      ),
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
      key: 'receipt',
      header: 'Receipt',
      align: 'right',
      render: (row) => {
        const receipt = receiptByPaymentId.get(row.id);
        if (row.payment_status === 'verified' && receipt) {
          return (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onOpenReceipt(receipt)}
              leftIcon={<FileText className="w-3.5 h-3.5" />}
            >
              {receipt.receipt_number}
            </Button>
          );
        }
        return (
          <span className="text-xs text-[#5F6B78]">
            {row.payment_status === 'verified'
              ? row.receipt_number ?? 'Issued'
              : 'Verified only'}
          </span>
        );
      },
    },
  ];

  const creditColumns: TableColumn<MessHistoryCreditRow>[] = [
    {
      key: 'reduction_month',
      header: 'Reduction Month',
      render: (row) => (
        <span className="font-medium text-[#142238]">
          {formatBillingMonth(row.reduction_month)}
        </span>
      ),
    },
    {
      key: 'approved_days',
      header: 'Approved Days',
      render: (row) => (
        <span className="tabular-nums font-semibold text-[#142238]">
          {row.approved_days} day{row.approved_days === 1 ? '' : 's'}
        </span>
      ),
    },
    {
      key: 'credit_earned',
      header: 'Credit Earned',
      render: (row) => (
        <span className="tabular-nums font-semibold text-[#245235]">
          +{formatINR(row.credit_earned_paise)}
        </span>
      ),
    },
    {
      key: 'applied_month',
      header: 'Applied Month',
      align: 'right',
      render: (row) => (
        <div className="text-right">
          <p className="font-medium text-[#142238]">
            {formatBillingMonth(row.applied_month)}
          </p>
          <p className="text-[11px] text-[#5F6B78] tabular-nums">
            Wallet credited: {formatINR(row.applied_in_wallet_paise)}
          </p>
        </div>
      ),
    },
  ];

  if (loading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-16 w-full" />
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  if (error || !payload) {
    return (
      <div className="rounded-2xl bg-white border border-[#9E342D]/25 p-8 text-center max-w-xl mx-auto space-y-4">
        <AlertTriangle className="w-8 h-8 text-[#9E342D] mx-auto" />
        <h2 className="font-editorial text-2xl text-[#142238]">
          Unable to load personal mess history
        </h2>
        <p className="text-sm text-[#5F6B78]">
          {error ?? 'No financial history response returned.'}
        </p>
        <Button variant="primary" onClick={loadHistory}>
          Retry
        </Button>
      </div>
    );
  }

  const fixedFeePaise =
    activeMonthSummary?.fixed_charge_paise ??
    payload.fee_structure.fixed_charge_paise;
  const walletAllocPaise =
    activeMonthSummary?.base_food_wallet_paise ??
    payload.fee_structure.base_food_wallet_paise;
  const totalFeePaise =
    activeMonthSummary?.total_monthly_fee_paise ??
    payload.fee_structure.total_monthly_fee_paise;
  const dailyMealRatePaise =
    activeMonthSummary?.daily_meal_price_paise ??
    payload.fee_structure.daily_meal_price_paise ??
    REDUCTION_CREDIT_PER_DAY_PAISE;
  const creditPerDayPaise =
    payload.fee_structure.reduction_credit_per_day_paise ||
    dailyMealRatePaise;
  const upcomingFeeChanges = payload.upcoming_fee_changes ?? [];
  const repBenefits = payload.representative_benefits ?? [];

  return (
    <div className="space-y-7">
      {/* Month Selector Bar */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 flex items-center justify-center shrink-0">
            <CalendarRange className="w-4 h-4 text-[#142238]" />
          </div>
          <div>
            <p className="text-xs font-semibold text-[#142238]">
              Monthly Billing Period
            </p>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Select any recorded month to inspect server-verified fee, wallet,
              reduction credits, and payment status.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-0.5 text-xs">
            {(
              [
                { id: 'all', label: 'All History' },
                { id: 'mess_fees', label: 'Mess Fees' },
                { id: 'addons', label: 'Add-ons' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setHistoryScope(opt.id)}
                className={[
                  'px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer',
                  historyScope === opt.id
                    ? 'bg-[#142238] text-white'
                    : 'text-[#5F6B78] hover:text-[#142238]',
                ].join(' ')}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="w-48">
            <Select
              compact
              aria-label="Select billing month"
              value={activeMonthSummary?.billing_month ?? ''}
              onChange={(e) => setSelectedMonth(e.target.value)}
            >
              {payload.months.map((m) => (
                <option key={m.billing_month} value={m.billing_month}>
                  {formatBillingMonth(m.billing_month)}
                </option>
              ))}
            </Select>
          </div>
          {userId && (activeMonthSummary?.billing_month ?? selectedMonth) && (
            <Button
              variant="secondary"
              size="sm"
              loading={loadingStatement}
              onClick={handleOpenStatement}
              leftIcon={<FileText className="w-3.5 h-3.5" />}
            >
              Statement (PDF)
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={loadHistory}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Upcoming Fee Revision Notice (when scheduled by Admin) */}
      {upcomingFeeChanges.length > 0 && (
        <div className="rounded-2xl bg-[#F9F3E6] border border-[#C8AD7F]/60 px-5 py-4 flex items-start gap-3 text-xs text-[#6F5524]">
          <CalendarClock className="w-4 h-4 text-[#8A6727] shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold text-[#142238]">
              Upcoming Mess Fee Revision Scheduled
            </p>
            <div className="space-y-0.5">
              {upcomingFeeChanges.map((cfg) => (
                <p key={cfg.id} className="tabular-nums">
                  From <strong>{formatBillingMonth(cfg.effective_from)}</strong>
                  : {formatINR(cfg.total_monthly_fee_paise)} / month (Fixed{' '}
                  {formatINR(cfg.fixed_charge_paise)} + Meal Wallet{' '}
                  {formatINR(cfg.monthly_meal_allocation_paise)} · Daily rate{' '}
                  {formatINR(cfg.daily_meal_price_paise)}/day)
                  {cfg.change_reason ? ` — ${cfg.change_reason}` : ''}
                </p>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Section 1: Four Top Summary Cards */}
      {showMessFees && (
      <>
      <section
        aria-label="Monthly financial overview"
        className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4"
      >
        {/* A. Monthly Mess Fee */}
        <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
                Monthly Mess Fee
              </p>
              <StatusBadge tone="compulsory" label="Standard Structure" />
            </div>
            <p className="mt-2 font-editorial text-3xl text-[#142238] tabular-nums">
              <AnimatedMoneyCounter paise={totalFeePaise} />
            </p>
          </div>
          <div className="pt-3 border-t border-[#142238]/8 space-y-1.5 text-xs">
            <div className="flex justify-between items-center">
              <span className="text-[#5F6B78]">
                Fixed charges ({formatComponentStatusLabel(activeMonthSummary?.fixed_payment_status)})
              </span>
              <span className="font-medium text-[#142238] tabular-nums">
                {formatINR(fixedFeePaise)}
              </span>
            </div>
            {(activeMonthSummary?.reduction_credit_adjusted_paise ?? 0) > 0 && (
              <div className="flex justify-between text-[#245235]">
                <span>Opt-out credit adjusted</span>
                <span className="font-medium tabular-nums">
                  −{formatINR(activeMonthSummary?.reduction_credit_adjusted_paise ?? 0)}
                </span>
              </div>
            )}
            {(activeMonthSummary?.carried_in_excess_credit_paise ?? 0) > 0 && (
              <div className="flex justify-between text-[#245235]">
                <span>Prior excess credit applied</span>
                <span className="font-medium tabular-nums">
                  −{formatINR(activeMonthSummary?.carried_in_excess_credit_paise ?? 0)}
                </span>
              </div>
            )}
            <div className="flex justify-between items-center">
              <span className="text-[#5F6B78]">
                Food wallet ({formatComponentStatusLabel(activeMonthSummary?.wallet_payment_status, activeMonthSummary?.is_full_month_opt_out)})
              </span>
              <span className="font-medium text-[#142235] tabular-nums">
                {formatINR(walletAllocPaise)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#5F6B78]">Daily meal rate</span>
              <span className="font-medium text-[#34465D] tabular-nums">
                {formatINR(dailyMealRatePaise)} / day
              </span>
            </div>
          </div>
        </div>

        {/* B. Food Wallet Balance */}
        <div className="rounded-2xl bg-[#142238] text-white p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] uppercase tracking-[0.08em] text-[#9DBBA5] font-medium">
                Food Wallet Balance
              </p>
              <Wallet className="w-4 h-4 text-[#C8AD7F]" />
            </div>
            <p className="mt-2 font-editorial text-3xl text-white tabular-nums">
              <AnimatedMoneyCounter
                paise={activeMonthSummary?.remaining_wallet_paise ?? 0}
              />
            </p>
            <p className="text-[11px] text-white/60 mt-1">
              {activeMonthSummary?.amount_spent_paise
                ? `Spent recorded: ${formatINR(
                    activeMonthSummary.amount_spent_paise
                  )}`
                : 'No meal consumption deductions tracked'}
            </p>
          </div>
          <div className="pt-3 border-t border-white/12 space-y-1.5 text-xs">
            <div className="flex justify-between">
              <span className="text-white/70">Base wallet allocated</span>
              <span className="font-medium tabular-nums">
                {formatINR(walletAllocPaise)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-white/70">Reduction credits added</span>
              <span className="font-medium text-[#9DBBA5] tabular-nums">
                +{formatINR(activeMonthSummary?.credits_applied_paise ?? 0)}
              </span>
            </div>
            {(activeMonthSummary?.representative_benefit_paise ?? 0) > 0 && (
              <div className="flex justify-between">
                <span className="text-white/70">Mess Rep benefit</span>
                <span className="font-medium text-[#C8AD7F] tabular-nums">
                  +
                  {formatINR(
                    activeMonthSummary?.representative_benefit_paise ?? 0
                  )}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* C. Approved Reduction Credits */}
        <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
                Approved Reduction Credits
              </p>
              <StatusBadge
                tone="approved"
                label={`${
                  activeMonthSummary?.approved_reduction_days_in_month ?? 0
                } Approved Days`}
              />
            </div>
            <p className="mt-2 font-editorial text-3xl text-[#245235] tabular-nums">
              +
              <AnimatedMoneyCounter
                paise={
                  activeMonthSummary?.reduction_credits_earned_paise ?? 0
                }
              />
            </p>
            <p className="text-[11px] text-[#5F6B78] mt-1">
              {(activeMonthSummary?.provisional_reduction_credits_paise ?? 0) > 0
                ? `${formatINR(activeMonthSummary?.provisional_reduction_credits_paise ?? 0)} provisional (awaiting settlement)`
                : `Earned in ${
                    activeMonthSummary
                      ? formatBillingMonth(activeMonthSummary.billing_month)
                      : 'this month'
                  }`}
            </p>
          </div>
          <div className="pt-3 border-t border-[#142238]/8 space-y-1.5 text-xs">
            <div className="flex justify-between">
              <span className="text-[#5F6B78]">Applied to wallet</span>
              <span className="font-medium text-[#142238]">
                {activeMonthSummary?.earned_credits_destination_month
                  ? formatBillingMonth(
                      activeMonthSummary.earned_credits_destination_month
                    )
                  : 'Next calendar month'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#5F6B78]">Finalized in this cycle</span>
              <span className="font-medium text-[#245235] tabular-nums">
                +{formatINR(activeMonthSummary?.credits_applied_paise ?? 0)}
              </span>
            </div>
            {(activeMonthSummary?.excess_benefit_forfeited_paise ?? 0) > 0 && (
              <div className="flex justify-between text-[#9E342D]">
                <span>Above wallet cap</span>
                <span className="font-medium tabular-nums">
                  {formatINR(activeMonthSummary?.excess_benefit_forfeited_paise ?? 0)} forfeited
                </span>
              </div>
            )}
          </div>
        </div>

        {/* D. Payment Status */}
        <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
                Payment Status
              </p>
              <StatusBadge
                tone={derivedPaymentTone(
                  activeMonthSummary?.computed_payment_status ?? 'Pending'
                )}
                label={activeMonthSummary?.computed_payment_status ?? 'Pending'}
              />
            </div>
            <p className="mt-2 font-editorial text-3xl text-[#142238] tabular-nums">
              {(activeMonthSummary?.carried_out_excess_credit_paise ?? 0) > 0 ? (
                <span className="text-[#245235]">
                  −{formatINR(activeMonthSummary?.carried_out_excess_credit_paise ?? 0)}
                </span>
              ) : (
                <AnimatedMoneyCounter
                  paise={activeMonthSummary?.outstanding_paise ?? totalFeePaise}
                />
              )}
            </p>
            <p className="text-[11px] text-[#5F6B78] mt-1">
              {(activeMonthSummary?.carried_out_excess_credit_paise ?? 0) > 0
                ? 'Excess credit carried forward to next month'
                : 'Outstanding payable balance'}
            </p>
          </div>
          <div className="pt-3 border-t border-[#142238]/8 space-y-1.5 text-xs">
            <div className="flex justify-between">
              <span className="text-[#5F6B78]">Total payable</span>
              <span className="font-medium text-[#142238] tabular-nums">
                {formatINR(
                  activeMonthSummary?.amount_payable_paise ?? totalFeePaise
                )}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#5F6B78]">Verified paid</span>
              <span className="font-medium text-[#245235] tabular-nums">
                {formatINR(activeMonthSummary?.amount_paid_paise ?? 0)}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Section 3: Chronological Transaction Breakdown */}
      <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#142238]">
              Transaction Breakdown ({filteredTransactions.length})
            </h2>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Read-only chronological ledger combining monthly wallet
              allocations, reduction credits, and payments.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <Select
              compact
              aria-label="Filter transactions by month"
              value={txMonthFilter}
              onChange={(e) => setTxMonthFilter(e.target.value)}
            >
              <option value="all">All Months</option>
              {payload.months.map((m) => (
                <option key={m.billing_month} value={m.billing_month}>
                  {formatBillingMonth(m.billing_month)}
                </option>
              ))}
            </Select>

            <Select
              compact
              aria-label="Filter transactions by type"
              value={txCategoryFilter}
              onChange={(e) =>
                setTxCategoryFilter(
                  e.target.value as 'all' | HistoryTransactionCategory
                )
              }
            >
              <option value="all">All Transaction Types</option>
              <option value="wallet_allocation">Monthly Wallet Allocation</option>
              <option value="reduction_credit">Approved Reduction Credit</option>
              <option value="representative_benefit">
                Mess Representative Benefit
              </option>
              <option value="payment_received">Payment Received</option>
              <option value="payment_refund">Payment Refund</option>
              <option value="fixed_charge">Compulsory Fixed Charge</option>
              <option value="adjustment">Authorized Adjustment</option>
            </Select>

            <Select
              compact
              aria-label="Filter transactions by status"
              value={txStatusFilter}
              onChange={(e) => setTxStatusFilter(e.target.value)}
            >
              <option value="all">All Statuses</option>
              <option value="posted">Posted</option>
              <option value="verified">Verified</option>
              <option value="pending_verification">Pending Verification</option>
              <option value="pending">Pending</option>
              <option value="failed">Failed</option>
              <option value="rejected">Rejected</option>
              <option value="refunded">Refunded</option>
            </Select>
          </div>
        </div>

        <ResponsiveTable
          data={filteredTransactions}
          keyExtractor={(row) => row.id}
          columns={txColumns}
          emptyState={
            <EmptyState
              icon={<Receipt className="w-5 h-5" />}
              title="No matching transactions found"
              description="No ledger entries or payment transactions match the selected filters."
            />
          }
          renderMobileRow={(row) => {
            const badge = txStatusBadge(row.status);
            return (
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-[#142238]">
                      {formatTransactionCategoryLabel(row.category)}
                    </p>
                    <p className="text-xs text-[#5F6B78]">{row.description}</p>
                    <p className="text-[11px] text-[#5F6B78] tabular-nums mt-0.5">
                      {formatShortDate(row.transaction_date)}
                      {row.reference_number ? ` · Ref: ${row.reference_number}` : ''}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p
                      className={[
                        'text-sm font-semibold tabular-nums',
                        row.direction === 'credit'
                          ? 'text-[#245235]'
                          : 'text-[#142238]',
                      ].join(' ')}
                    >
                      {row.direction === 'credit' ? '+' : '−'}
                      {formatINR(row.amount_paise)}
                    </p>
                    <div className="mt-1">
                      <StatusBadge tone={badge.tone} label={badge.label} />
                    </div>
                  </div>
                </div>
              </div>
            );
          }}
        />
      </section>

      {/* Section 4: Payment History & Verified Receipts */}
      <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#142238]">
              Payment History & Receipts ({payload.payments.length})
            </h2>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Digital receipts are issued strictly after server or Mess Office
              verification.
            </p>
          </div>
          <ShieldCheck className="w-4 h-4 text-[#245235] shrink-0" />
        </div>

        <ResponsiveTable
          data={payload.payments}
          keyExtractor={(row) => row.id}
          columns={paymentColumns}
          emptyState={
            <EmptyState
              icon={<Receipt className="w-5 h-5" />}
              title="No payment submissions recorded"
              description="Submitted online payments and UPI QR references will appear here with their verification status."
            />
          }
          renderMobileRow={(row) => {
            const receipt = receiptByPaymentId.get(row.id);
            return (
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-[#142238]">
                      {formatBillingMonth(row.billing_month)}
                    </p>
                    <p className="text-xs text-[#5F6B78]">
                      {formatPaymentMethodLabel(row.payment_method)} ·{' '}
                      {formatShortDate(row.payment_date)}
                    </p>
                    <p className="text-[11px] font-mono text-[#5F6B78] mt-0.5">
                      Ref: {row.transaction_reference ?? '—'}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-semibold text-[#142238] tabular-nums">
                      {formatINR(row.amount_paise)}
                    </p>
                    <div className="mt-1">
                      <StatusBadge
                        tone={paymentStatusToBadgeTone(row.payment_status)}
                        label={formatPaymentStatusLabel(row.payment_status)}
                      />
                    </div>
                  </div>
                </div>
                {row.payment_status === 'verified' && receipt && (
                  <Button
                    variant="secondary"
                    size="sm"
                    fullWidth
                    onClick={() => onOpenReceipt(receipt)}
                    leftIcon={<FileText className="w-3.5 h-3.5" />}
                  >
                    View Digital Receipt ({receipt.receipt_number})
                  </Button>
                )}
              </div>
            );
          }}
        />
      </section>

      {/* Mess Representative Benefit Credits (shown when student has received rep benefits) */}
      {repBenefits.length > 0 && (
        <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
          <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[#142238]">
                Mess Representative Benefit Credits ({repBenefits.length})
              </h2>
              <p className="text-xs text-[#5F6B78] mt-0.5">
                10-day Food Wallet credits calculated using the applicable
                daily meal rate snapshot at the time of award.
              </p>
            </div>
            <Award className="w-4 h-4 text-[#C8AD7F] shrink-0" />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#142238]/10 text-[11px] uppercase tracking-[0.06em] text-[#5F6B78] bg-[#F7F7F3]/60">
                  <th className="py-2.5 px-5 font-medium">Billing Period</th>
                  <th className="py-2.5 px-5 font-medium">Rate Snapshot</th>
                  <th className="py-2.5 px-5 font-medium">Awarded On</th>
                  <th className="py-2.5 px-5 font-medium text-right">
                    Food Wallet Credit
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#142238]/8">
                {repBenefits.map((b) => (
                  <tr key={b.id}>
                    <td className="py-3 px-5 font-medium text-[#142238] tabular-nums">
                      {formatBillingMonth(b.billing_month)}
                    </td>
                    <td className="py-3 px-5 text-[#5F6B78] tabular-nums">
                      {b.benefit_days} days ×{' '}
                      {formatINR(b.daily_meal_price_snapshot_paise)}/day
                    </td>
                    <td className="py-3 px-5 text-[#5F6B78] tabular-nums">
                      {formatShortDate(b.created_at)}
                    </td>
                    <td className="py-3 px-5 text-right font-semibold text-[#245235] tabular-nums">
                      +{formatINR(b.amount_paise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Section 5: Reduction Credit History & Rules Explanation */}
      <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-[#142238]/8 space-y-3">
          <h2 className="text-base font-semibold text-[#142238]">
            Reduction Credit History
          </h2>
          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 flex items-start gap-3 text-xs text-[#34465D] leading-relaxed">
            <Info className="w-4 h-4 text-[#142238] shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-[#142238]">
                How Approved Reduction Credits Work
              </p>
              <p className="mt-1">
                Approved reductions remain provisional until month-end settlement,
                then credit up to the{' '}
                <strong>{formatINR(walletAllocPaise)} food wallet cap</strong> in
                the following calendar month (currently{' '}
                <strong>{formatINR(creditPerDayPaise)}/day</strong>). Compulsory{' '}
                {formatINR(fixedFeePaise)} fixed charges are never reduced and
                excess credit above the monthly food wallet does not carry
                forward.
              </p>
            </div>
          </div>
        </div>

        {(payload.attendance_conflicts?.length ?? 0) > 0 && (
          <div className="px-5 sm:px-6 py-4 bg-[#FFFDF9] border-b border-[#142238]/8 space-y-2 text-xs">
            <p className="font-semibold text-[#142238]">
              Attendance Conflicts &amp; Verification Log
            </p>
            {(payload.attendance_conflicts ?? []).map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[#34465D] tabular-nums">
                  {formatShortDate(c.attendance_date)} — {c.meal_punch_count} punch(es) detected ({formatINR(c.provisional_credit_paise)})
                </span>
                <StatusBadge
                  tone={c.status === 'dismissed' ? 'approved' : c.status === 'confirmed_disqualified' ? 'rejected' : 'pending'}
                  label={c.status.replace(/_/g, ' ')}
                />
              </div>
            ))}
          </div>
        )}

        <ResponsiveTable
          data={payload.reduction_credits}
          keyExtractor={(row) => `${row.reduction_month}-${row.applied_month}`}
          columns={creditColumns}
          emptyState={
            <EmptyState
              icon={<CalendarRange className="w-5 h-5" />}
              title="No approved reduction credits earned yet"
              description={`Once the Mess Committee approves a mess reduction request, your ${formatINR(
                creditPerDayPaise
              )}/day credit schedule and destination month will appear here.`}
            />
          }
          renderMobileRow={(row) => (
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-[#142238]">
                  {formatBillingMonth(row.reduction_month)}
                </p>
                <p className="text-xs text-[#5F6B78]">
                  {row.approved_days} approved day
                  {row.approved_days === 1 ? '' : 's'} → Applied in{' '}
                  {formatBillingMonth(row.applied_month)}
                </p>
              </div>
              <span className="text-sm font-semibold text-[#245235] tabular-nums">
                +{formatINR(row.credit_earned_paise)}
              </span>
            </div>
          )}
        />
      </section>
      </>
      )}

      {/* Section 6: Add-on Pre-Booking History & Receipts */}
      {showAddons && (
        <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
          <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[#142238]">
                Add-on Pre-booking Payments &amp; Receipts (
                {(addonHistory?.reservations ?? []).length})
              </h2>
              <p className="text-xs text-[#5F6B78] mt-0.5">
                Verified add-on dish reservations, complimentary allocations, and daily-numbered ADD receipts.
              </p>
            </div>
            <Receipt className="w-4 h-4 text-[#142238] shrink-0" />
          </div>

          {(addonHistory?.reservations ?? []).length === 0 ? (
            <EmptyState
              icon={<Receipt className="w-5 h-5" />}
              title="No add-on reservations in history"
              description="Reserved extra meals and special dishes will appear here alongside their receipts."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#142238]/10 text-[11px] uppercase tracking-[0.06em] text-[#5F6B78] bg-[#F7F7F3]/60">
                    <th className="py-2.5 px-5 font-medium">Code</th>
                    <th className="py-2.5 px-5 font-medium">Serving Date</th>
                    <th className="py-2.5 px-5 font-medium">Items</th>
                    <th className="py-2.5 px-5 font-medium">Amount</th>
                    <th className="py-2.5 px-5 font-medium">Status</th>
                    <th className="py-2.5 px-5 font-medium text-right">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8">
                  {(addonHistory?.reservations ?? []).map((r) => {
                    const addonReceipt = addonReceiptsByReservationId.get(r.id);
                    return (
                      <tr key={r.id}>
                        <td className="py-3 px-5 font-mono font-semibold text-[#142238]">
                          {r.reservation_code}
                        </td>
                        <td className="py-3 px-5 tabular-nums text-[#5F6B78]">
                          {formatShortDate(r.serving_date)}
                        </td>
                        <td className="py-3 px-5 text-[#202A36]">
                          {(r.items ?? []).map((it) => `${it.dish_name} × ${it.quantity}`).join(', ')}
                        </td>
                        <td className="py-3 px-5 tabular-nums font-semibold text-[#142238]">
                          {formatINR(r.total_amount_paise)}
                        </td>
                        <td className="py-3 px-5">
                          <StatusBadge
                            tone={
                              r.status === 'confirmed' || r.status === 'collected'
                                ? 'approved'
                                : r.status === 'cancelled' || r.status === 'payment_conflict'
                                ? 'rejected'
                                : 'pending'
                            }
                            label={r.status}
                          />
                        </td>
                        <td className="py-3 px-5 text-right">
                          {addonReceipt ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => setSelectedAddonReceipt(addonReceipt)}
                            >
                              {addonReceipt.receipt_number}
                            </Button>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <AddonReceiptModal
        receipt={selectedAddonReceipt}
        onClose={() => setSelectedAddonReceipt(null)}
      />
      <MonthlyStatementModal
        statement={statementModal}
        onClose={() => setStatementModal(null)}
      />
    </div>
  );
};
