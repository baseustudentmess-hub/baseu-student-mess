import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  CalendarMinus,
  CheckCircle2,
  ClipboardList,
  Clock,
  CreditCard,
  History,
  Info,
  LayoutDashboard,
  RefreshCw,
  ShoppingBag,
  UtensilsCrossed,
  Wallet,
} from 'lucide-react';
import { StudentAddonView } from '../components/StudentAddonView';
import {
  AnimatedMoneyCounter,
  Button,
  DashboardSkeleton,
  DesktopSidebar,
  FeeLineItem,
  MobileBottomNav,
  Modal,
  PortalHeader,
  ResponsiveTable,
  StatusBadge,
  motionTokens,
  type NavItem,
  type TableColumn,
} from '../design-system';
import { Award, CalendarClock } from 'lucide-react';
import {
  BASE_FOOD_WALLET_PAISE,
  MONTHLY_FIXED_CHARGES_PAISE,
  REDUCTION_CREDIT_PER_DAY_PAISE,
  calculateStudentMessSummary,
  formatBillingMonth,
  formatComponentStatusLabel,
  formatINR,
  formatPaymentStatusLabel,
  formatShortDate,
  getCurrentIstBillingMonth,
  paymentStatusToBadgeTone,
  resolveEffectiveReceipt,
  resolveFeeConfigurationForMonth,
  resolveUpcomingFeeConfigurations,
} from '../domain/finance';
import {
  fetchStudentDashboardData,
  markStudentNotificationsRead,
  type StudentDashboardPayload,
} from '../services/studentService';
import { StudentPaymentsView } from '../components/StudentPaymentsView';
import { StudentMenuView } from '../components/StudentMenuView';
import { StudentMessHistoryView } from '../components/StudentMessHistoryView';
import {
  StudentApplicationsHistoryView,
  StudentReductionApplyView,
} from '../components/StudentReductionView';
import { DigitalReceiptModal } from '../components/DigitalReceiptModal';
import type {
  AuthSession,
  PaymentReceiptRecord,
  StudentNavTab,
  WalletTransactionRecord,
} from '../types/portal';

interface StudentDashboardProps {
  session: AuthSession;
  onLogout: () => void;
}

export const StudentDashboard: React.FC<StudentDashboardProps> = ({
  session,
  onLogout,
}) => {
  const [activeTab, setActiveTab] = useState<StudentNavTab>('overview');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false
  );

  const [payload, setPayload] = useState<StudentDashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedTx, setSelectedTx] = useState<WalletTransactionRecord | null>(
    null
  );
  const [selectedReceipt, setSelectedReceipt] =
    useState<PaymentReceiptRecord | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchStudentDashboardData(session.userId);
      setPayload(data);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Failed to load student ledger.'
      );
    } finally {
      setLoading(false);
    }
  }, [session.userId]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const currentAccount = payload?.currentMonthAccount ?? null;
  const requests = payload?.reductionRequests ?? [];
  const currentIstMonth = getCurrentIstBillingMonth();
  const activeFeeConfig = useMemo(
    () =>
      resolveFeeConfigurationForMonth(
        payload?.feeConfigurations ?? [],
        currentAccount?.billing_month ?? currentIstMonth
      ),
    [payload?.feeConfigurations, currentAccount?.billing_month, currentIstMonth]
  );
  const upcomingFeeChanges = useMemo(
    () =>
      resolveUpcomingFeeConfigurations(
        payload?.feeConfigurations ?? [],
        currentAccount?.billing_month ?? currentIstMonth
      ),
    [payload?.feeConfigurations, currentAccount?.billing_month, currentIstMonth]
  );
  const activeRepDesignation = useMemo(
    () =>
      (payload?.representativeDesignations ?? []).find(
        (d) => d.status === 'active'
      ) ?? null,
    [payload?.representativeDesignations]
  );
  const reductionBatches = payload?.reductionBatches ?? [];
  const blockedDates = payload?.blockedDates ?? [];
  const notifications = payload?.notifications ?? [];
  const unreadNotifs = useMemo(
    () => notifications.filter((n) => !n.is_read),
    [notifications]
  );
  const openConflictsCount = useMemo(
    () =>
      (payload?.attendanceConflicts ?? []).filter(
        (c) => c.status === 'pending_review' || c.status === 'needs_verification'
      ).length,
    [payload?.attendanceConflicts]
  );
  const lifecycle = payload?.creditLifecycleSummary ?? null;
  const transactions = payload?.walletTransactions ?? [];
  const payments = payload?.payments ?? [];
  const receipts = payload?.receipts ?? [];
  const monthlyAccounts = payload?.allMonthlyAccounts ?? [];

  const activeDailyRatePaise =
    activeFeeConfig?.daily_meal_price_paise ?? REDUCTION_CREDIT_PER_DAY_PAISE;
  const activeRulesVersion = payload?.settings?.active_rules_version ?? '2026.1';
  const rulesSummaryText =
    payload?.settings?.rules_summary ??
    `Requests must be submitted before 11:59 PM IST on the day preceding the requested absence. Each approved one-day reduction credits ${formatINR(
      activeDailyRatePaise
    )} to the following month’s food wallet. Compulsory fixed charges are never reduced.`;

  const approvedCount = useMemo(
    () => requests.filter((r) => r.status === 'approved').length,
    [requests]
  );
  const pendingCount = useMemo(
    () => requests.filter((r) => r.status === 'pending').length,
    [requests]
  );

  const summary = useMemo(() => {
    if (!currentAccount) {
      return calculateStudentMessSummary({
        monthlyFixedChargesPaise:
          activeFeeConfig?.fixed_charge_paise ?? MONTHLY_FIXED_CHARGES_PAISE,
        baseFoodWalletPaise:
          activeFeeConfig?.monthly_meal_allocation_paise ??
          BASE_FOOD_WALLET_PAISE,
        carriedForwardCreditsPaise: 0,
        representativeBenefitsPaise: 0,
        approvedReductionDays: approvedCount,
        pendingReductionDays: pendingCount,
        dailyCreditPerDayPaise: activeDailyRatePaise,
        spentFromWalletPaise: 0,
      });
    }

    return calculateStudentMessSummary({
      monthlyFixedChargesPaise: currentAccount.fixed_charge_paise,
      baseFoodWalletPaise: currentAccount.base_food_wallet_paise,
      carriedForwardCreditsPaise: currentAccount.reduction_credit_paise,
      representativeBenefitsPaise: currentAccount.representative_benefit_paise ?? 0,
      approvedReductionDays: approvedCount,
      pendingReductionDays: pendingCount,
      dailyCreditPerDayPaise: activeDailyRatePaise,
      spentFromWalletPaise: 0,
    });
  }, [
    currentAccount,
    activeFeeConfig,
    activeDailyRatePaise,
    approvedCount,
    pendingCount,
  ]);

  const cycleLabel = currentAccount
    ? formatBillingMonth(currentAccount.billing_month)
    : 'Current Cycle';

  const txColumns: TableColumn<WalletTransactionRecord>[] = [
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
      key: 'entry',
      header: 'Ledger Entry',
      render: (row) => (
        <div>
          <p className="font-medium text-[#202A36] capitalize">
            {row.transaction_type.replace(/_/g, ' ')}
          </p>
          <p className="text-xs text-[#5F6B78] mt-0.5">{row.description}</p>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Category',
      render: (row) => (
        <StatusBadge
          tone={
            row.transaction_type === 'reduction_credit' ||
            row.transaction_type === 'representative_benefit'
              ? 'approved'
              : row.transaction_type === 'fixed_charge'
              ? 'compulsory'
              : row.transaction_type === 'attendance_reversal' ||
                row.transaction_type === 'account_reversal' ||
                row.transaction_type === 'payment_refund' ||
                row.transaction_type === 'benefit_cap_forfeiture'
              ? 'rejected'
              : 'posted'
          }
          label={
            row.transaction_type === 'reduction_credit'
              ? 'Reduction Credit'
              : row.transaction_type === 'representative_benefit'
              ? 'Mess Rep Benefit'
              : row.transaction_type === 'fixed_charge'
              ? 'Fixed Fee'
              : row.transaction_type === 'base_wallet'
              ? 'Base Wallet'
              : row.transaction_type === 'attendance_reversal'
              ? 'Attendance Reversal'
              : row.transaction_type === 'account_adjustment_fixed' ||
                row.transaction_type === 'account_adjustment_wallet' ||
                row.transaction_type === 'account_reversal'
              ? 'Account Adjustment'
              : row.transaction_type === 'fee_revision_fixed' ||
                row.transaction_type === 'fee_revision_wallet'
              ? 'Fee Revision'
              : row.transaction_type === 'fee_payment_fixed' ||
                row.transaction_type === 'fee_payment_wallet'
              ? 'Fee Payment'
              : row.transaction_type === 'payment_refund'
              ? 'Refund'
              : 'Adjustment'
          }
        />
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (row) => (
        <button
          type="button"
          onClick={() => setSelectedTx(row)}
          className={[
            'tabular-nums font-semibold inline-flex items-center gap-1 hover:underline cursor-pointer',
            row.amount_paise > 0 ? 'text-[#245235]' : 'text-[#202A36]',
          ].join(' ')}
        >
          <span>{formatINR(row.amount_paise, { showSign: row.amount_paise > 0 })}</span>
          <ArrowUpRight className="w-3.5 h-3.5 opacity-50" />
        </button>
      ),
    },
  ];

  const studentNavItems = useMemo<NavItem<StudentNavTab>[]>(
    () => [
      {
        id: 'overview',
        label: 'Overview',
        mobileLabel: 'Overview',
        icon: <LayoutDashboard className="w-4 h-4" />,
      },
      {
        id: 'menu',
        label: 'Mess Menu',
        mobileLabel: 'Menu',
        icon: <UtensilsCrossed className="w-4 h-4" />,
      },
      {
        id: 'addons',
        label: 'Add-on Meals',
        mobileLabel: 'Add-ons',
        icon: <ShoppingBag className="w-4 h-4" />,
      },
      {
        id: 'reduction',
        label: 'Mess Reduction',
        mobileLabel: 'Reduction',
        icon: <CalendarMinus className="w-4 h-4" />,
      },
      {
        id: 'applications',
        label: 'My Applications',
        mobileLabel: 'Requests',
        icon: <ClipboardList className="w-4 h-4" />,
        badgeCount: pendingCount,
      },
      {
        id: 'payments',
        label: 'Payments & Wallet',
        mobileLabel: 'Wallet',
        icon: <CreditCard className="w-4 h-4" />,
      },
      {
        id: 'history',
        label: 'My Mess History',
        mobileLabel: 'History',
        icon: <History className="w-4 h-4" />,
      },
    ],
    [pendingCount]
  );
  const pageTitleMap: Record<StudentNavTab, string> = {
    overview: 'Mess Overview',
    menu: 'Mess Menu',
    addons: 'Add-on Meals & Pre-Booking',
    reduction: 'Mess Reduction',
    applications: 'My Applications',
    payments: 'Payments & Wallet',
    history: 'My Mess History',
  };

  return (
    <div className="min-h-screen flex bg-[#F7F7F3] text-[#202A36]">
      <DesktopSidebar
        items={studentNavItems}
        activeId={activeTab}
        onSelect={setActiveTab}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        role={session.role}
        userName={session.name}
        userIdentifier={session.identifier}
        onLogout={onLogout}
      />

      <div className="flex-1 min-w-0 flex flex-col pb-20 md:pb-10">
        <PortalHeader
          title={pageTitleMap[activeTab]}
          breadcrumb={session.role === 'teacher' ? 'Faculty Portal' : 'Resident Portal'}
          subtitle={`${cycleLabel}${session.program ? ` · ${session.program}` : ''}`}
          role={session.role}
          userName={session.name}
          userEmail={session.email}
          userIdentifier={session.identifier}
          onLogout={onLogout}
          rightSlot={
            <Button
              variant="secondary"
              size="sm"
              onClick={loadDashboard}
              leftIcon={
                <RefreshCw
                  className={[
                    'w-3.5 h-3.5',
                    loading ? 'animate-spin' : '',
                  ].join(' ')}
                />
              }
            >
              <span className="hidden sm:inline">Refresh Ledger</span>
              <span className="sm:hidden">Refresh</span>
            </Button>
          }
        />

        <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-8">
          {loading ? (
            <DashboardSkeleton />
          ) : loadError ? (
            <div className="rounded-2xl bg-white border border-[#9E342D]/25 p-8 text-center max-w-xl mx-auto space-y-4">
              <AlertTriangle className="w-8 h-8 text-[#9E342D] mx-auto" />
              <h2 className="font-editorial text-2xl text-[#142238]">
                Unable to load your mess ledger
              </h2>
              <p className="text-sm text-[#5F6B78]">{loadError}</p>
              <div className="flex justify-center">
                <Button variant="primary" onClick={loadDashboard}>
                  Retry Connection
                </Button>
              </div>
            </div>
          ) : (
            <AnimatePresence mode="wait">
              {activeTab === 'overview' && (
                <motion.div
                  key="overview"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                  className="space-y-8"
                >
                  {/* Resident Context Row */}
                  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold uppercase tracking-[0.08em] text-[#5F6B78]">
                          Welcome back, {session.name}
                        </span>
                        <StatusBadge tone="approved" label="Live Ledger" />
                      </div>
                      <p className="text-sm text-[#5F6B78] mt-1 tabular-nums">
                        {session.identifier}
                        {session.hostelBlock ? ` · ${session.hostelBlock}` : ''}
                      </p>
                    </div>

                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => setActiveTab('reduction')}
                      leftIcon={<CalendarMinus className="w-3.5 h-3.5" />}
                    >
                      Apply for Mess Reduction
                    </Button>
                  </div>

                  {/* Primary Financial Composition: Food Wallet Hero + Fee Breakdown */}
                  <section
                    aria-label="Food wallet and monthly fee summary"
                    className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch"
                  >
                    <motion.div
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: motionTokens.durationBase,
                        delay: 0.04,
                        ease: motionTokens.easeOut,
                      }}
                      className="lg:col-span-7 rounded-2xl bg-[#142238] text-white p-6 sm:p-8 flex flex-col justify-between relative overflow-hidden"
                    >
                      <div
                        aria-hidden="true"
                        className="absolute top-0 right-0 w-64 h-64 rounded-full border border-[#C8AD7F]/15 translate-x-1/3 -translate-y-1/3 pointer-events-none"
                      />

                      <div className="relative z-10">
                        <div className="flex items-center justify-between gap-3">
                          <div className="inline-flex items-center gap-2 text-xs font-medium uppercase tracking-[0.08em] text-[#C8AD7F]">
                            <Wallet className="w-3.5 h-3.5" />
                            <span>Food Wallet Allocation &amp; Benefits</span>
                          </div>
                          <span className="text-xs text-white/60 tabular-nums">
                            {cycleLabel}
                          </span>
                        </div>

                        <div className="mt-5 flex items-baseline gap-3 flex-wrap">
                          <AnimatedMoneyCounter
                            paise={summary.totalAvailableWalletPaise}
                            className="font-editorial text-4xl sm:text-5xl font-medium tracking-[-0.02em] text-white"
                          />
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-[#9DBBA5]/18 text-[#9DBBA5] border border-[#9DBBA5]/30 tabular-nums">
                            -{formatINR(summary.carriedForwardCreditsPaise)}{' '}
                            applied reduction
                          </span>
                          {summary.representativeBenefitsPaise > 0 && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-[#C8AD7F]/20 text-[#E6D4B2] border border-[#C8AD7F]/35 tabular-nums">
                              <Award className="w-3 h-3" />-
                              {formatINR(summary.representativeBenefitsPaise)}{' '}
                              rep benefit
                            </span>
                          )}
                        </div>

                        <p className="mt-3 text-sm text-white/70 leading-relaxed max-w-lg">
                          Monthly wallet entitlement is{' '}
                          <span className="text-white font-medium tabular-nums">
                            {formatINR(summary.baseFoodWalletPaise)}
                          </span>
                          . Finalized reduction credits (
                          <span className="text-[#9DBBA5] font-medium tabular-nums">
                            {formatINR(summary.carriedForwardCreditsPaise)}
                          </span>
                          )
                          {summary.representativeBenefitsPaise > 0 && (
                            <>
                              {' '}
                              and Mess Rep benefit (
                              <span className="text-[#E6D4B2] font-medium tabular-nums">
                                {formatINR(summary.representativeBenefitsPaise)}
                              </span>
                              )
                            </>
                          )}{' '}
                          reduce your wallet payable up to the{' '}
                          {formatINR(summary.baseFoodWalletPaise)} cap (net wallet charge:{' '}
                          <span className="text-white font-semibold tabular-nums">
                            {formatINR(
                              currentAccount?.net_food_wallet_charge_paise ??
                                summary.netFoodWalletChargePaise ??
                                summary.baseFoodWalletPaise
                            )}
                          </span>
                          ).
                        </p>
                      </div>

                      <div className="relative z-10 mt-8 pt-6 border-t border-white/12 grid grid-cols-2 sm:grid-cols-4 gap-4 sm:gap-5">
                        <div>
                          <p className="text-[11px] uppercase tracking-[0.07em] text-white/55">
                            Base Food Wallet
                          </p>
                          <p className="mt-1 text-lg font-semibold text-white tabular-nums">
                            {formatINR(summary.baseFoodWalletPaise)}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] uppercase tracking-[0.07em] text-white/55">
                            Applied Credits
                          </p>
                          <p className="mt-1 text-lg font-semibold text-[#9DBBA5] tabular-nums">
                            {formatINR(
                              (summary.carriedForwardCreditsPaise ?? 0) +
                                (summary.representativeBenefitsPaise ?? 0)
                            )}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] uppercase tracking-[0.07em] text-white/55">
                            Net Wallet Due
                          </p>
                          <p className="mt-1 text-lg font-semibold text-white tabular-nums">
                            {formatINR(
                              currentAccount?.wallet_payable_paise ??
                                summary.netFoodWalletChargePaise ??
                                summary.baseFoodWalletPaise
                            )}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] uppercase tracking-[0.07em] text-white/55">
                            Fixed Charges
                          </p>
                          <p className="mt-1 text-lg font-semibold text-[#C8AD7F] tabular-nums">
                            {formatINR(summary.fixedChargesPaise)}
                          </p>
                        </div>
                      </div>
                    </motion.div>

                    <motion.div
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: motionTokens.durationBase,
                        delay: 0.1,
                        ease: motionTokens.easeOut,
                      }}
                      className="lg:col-span-5 rounded-2xl bg-white border border-[#142238]/10 p-6 sm:p-7 flex flex-col justify-between"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#142238]/8">
                          <h2 className="text-sm font-semibold text-[#142238] tracking-[-0.01em]">
                            Monthly Fee Structure
                          </h2>
                          <StatusBadge
                            tone={paymentStatusToBadgeTone(
                              currentAccount?.payment_status ?? 'pending'
                            )}
                            label={formatPaymentStatusLabel(
                              currentAccount?.payment_status ?? 'pending'
                            )}
                          />
                        </div>

                        <div className="mt-2">
                          <FeeLineItem
                            label="Fixed Establishment Charges"
                            sublabel="Compulsory monthly fee — never reduced by mess reductions"
                            paise={
                              currentAccount?.fixed_payable_paise ??
                              summary.fixedChargesPaise
                            }
                            badge={
                              <StatusBadge
                                tone={paymentStatusToBadgeTone(
                                  currentAccount?.fixed_payment_status ??
                                    'unpaid'
                                )}
                                label={formatComponentStatusLabel(
                                  currentAccount?.fixed_payment_status
                                )}
                              />
                            }
                          />

                          <FeeLineItem
                            label="Net Food Wallet Charge"
                            sublabel={
                              (currentAccount?.applied_combined_benefit_paise ??
                                summary.appliedCombinedBenefitPaise ??
                                0) > 0
                                ? `After ${formatINR(
                                    currentAccount?.applied_combined_benefit_paise ??
                                      summary.appliedCombinedBenefitPaise ??
                                      0
                                  )} applied benefits (capped at ${formatINR(
                                    summary.baseFoodWalletPaise
                                  )})`
                                : 'Monthly dining allocation before settled benefits'
                            }
                            paise={
                              currentAccount?.net_food_wallet_charge_paise ??
                              summary.netFoodWalletChargePaise ??
                              summary.baseFoodWalletPaise
                            }
                            badge={
                              <StatusBadge
                                tone={paymentStatusToBadgeTone(
                                  currentAccount?.wallet_payment_status ??
                                    'unpaid'
                                )}
                                label={formatComponentStatusLabel(
                                  currentAccount?.wallet_payment_status
                                )}
                              />
                            }
                          />

                          <FeeLineItem
                            label="Net Remaining Payable"
                            sublabel={`Daily reduction rate ${formatINR(
                              activeDailyRatePaise
                            )}/day`}
                            paise={
                              currentAccount?.amount_payable_paise ??
                              summary.totalMonthlyFeePaise
                            }
                            emphasis="total"
                          />
                        </div>

                        {activeRepDesignation && (
                          <div className="mt-3 rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/50 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-[#245235]">
                            <span className="inline-flex items-center gap-1.5 font-medium">
                              <Award className="w-3.5 h-3.5 shrink-0" />
                              Active Mess Representative (
                              {activeRepDesignation.benefit_frequency ===
                              'monthly'
                                ? 'Monthly Benefit'
                                : 'One-Time Benefit'}
                              )
                            </span>
                            <span className="font-semibold tabular-nums">
                              Wallet only
                            </span>
                          </div>
                        )}

                        {upcomingFeeChanges.length > 0 && (
                          <div className="mt-3 rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-[#6F5524]">
                            <CalendarClock className="w-4 h-4 text-[#8A6727] shrink-0 mt-0.5" />
                            <div>
                              <p className="font-semibold text-[#142238]">
                                Upcoming Fee Change ·{' '}
                                {formatBillingMonth(
                                  upcomingFeeChanges[0].effective_from
                                )}
                              </p>
                              <p className="mt-0.5 tabular-nums">
                                {formatINR(
                                  upcomingFeeChanges[0].total_monthly_fee_paise
                                )}{' '}
                                / month (Fixed{' '}
                                {formatINR(
                                  upcomingFeeChanges[0].fixed_charge_paise
                                )}{' '}
                                + Meal{' '}
                                {formatINR(
                                  upcomingFeeChanges[0]
                                    .monthly_meal_allocation_paise
                                )}
                                )
                              </p>
                            </div>
                          </div>
                        )}

                        {currentAccount?.payment_status !== 'paid' &&
                          currentAccount?.payment_status !==
                            'pending_verification' && (
                            <div className="mt-3 flex justify-end">
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => setActiveTab('payments')}
                                rightIcon={<ArrowUpRight className="w-3.5 h-3.5" />}
                              >
                                Settle{' '}
                                {formatINR(
                                  currentAccount?.amount_payable_paise ??
                                    summary.totalMonthlyFeePaise
                                )}{' '}
                                Fee
                              </Button>
                            </div>
                          )}
                      </div>

                      <div className="mt-5 rounded-xl bg-[#F7F7F3] border border-[#142238]/8 px-4 py-3 flex items-start gap-2.5">
                        <Info className="w-4 h-4 text-[#34465D] shrink-0 mt-0.5" />
                        <p className="text-xs text-[#5F6B78] leading-relaxed">
                          Approved reductions remain provisional during the absence
                          month and settle at month-end ({formatINR(activeDailyRatePaise)}
                          /day) into the following month&apos;s food wallet up to the{' '}
                          {formatINR(summary.baseFoodWalletPaise)} cap. Fixed charges (
                          <span className="tabular-nums">
                            {formatINR(summary.fixedChargesPaise)}
                          </span>
                          ) remain compulsory.
                        </p>
                      </div>
                    </motion.div>
                  </section>

                  {/* Metrics Strip */}
                  <section
                    aria-label="Reduction and credit lifecycle summary"
                    className="rounded-2xl bg-white border border-[#142238]/10 grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#142238]/8"
                  >
                    <div className="p-5 sm:p-6">
                      <div className="flex items-center gap-2 text-xs text-[#5F6B78] font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5 text-[#467E59]" />
                        <span>Provisional Credits</span>
                      </div>
                      <p className="mt-2 font-editorial text-2xl sm:text-3xl text-[#142238] tabular-nums">
                        {formatINR(lifecycle?.approved_provisional_paise ?? 0)}
                      </p>
                      <p className="mt-1 text-xs text-[#5F6B78] tabular-nums">
                        Awaiting month-end settlement
                      </p>
                    </div>

                    <div className="p-5 sm:p-6 border-l border-[#142238]/8 lg:border-l-0">
                      <div className="flex items-center gap-2 text-xs text-[#5F6B78] font-medium">
                        <Clock className="w-3.5 h-3.5 text-[#B38E4D]" />
                        <span>Pending / Review</span>
                      </div>
                      <p className="mt-2 font-editorial text-2xl sm:text-3xl text-[#142238] tabular-nums">
                        {formatINR(
                          (lifecycle?.pending_approval_paise ??
                            summary.potentialNextCycleCreditPaise) +
                            (lifecycle?.under_attendance_review_paise ?? 0)
                        )}
                      </p>
                      <p className="mt-1 text-xs text-[#5F6B78] tabular-nums">
                        {summary.pendingReductionDays} pending day(s)
                        {openConflictsCount > 0
                          ? ` · ${openConflictsCount} attendance review`
                          : ''}
                      </p>
                    </div>

                    <div className="p-5 sm:p-6">
                      <p className="text-xs text-[#5F6B78] font-medium">
                        Finalized Credits Applied
                      </p>
                      <p className="mt-2 font-editorial text-2xl sm:text-3xl text-[#245235] tabular-nums">
                        {formatINR(summary.carriedForwardCreditsPaise)}
                      </p>
                      <p className="mt-1 text-xs text-[#5F6B78]">
                        In {cycleLabel} wallet
                        {(currentAccount?.excess_benefit_forfeited_paise ?? 0) > 0
                          ? ` · ${formatINR(
                              currentAccount!.excess_benefit_forfeited_paise!
                            )} cap limit`
                          : ''}
                      </p>
                    </div>

                    <div className="p-5 sm:p-6 border-l border-[#142238]/8 lg:border-l-0">
                      <p className="text-xs text-[#5F6B78] font-medium">
                        Cancelled / Disqualified
                      </p>
                      <p className="mt-2 font-editorial text-2xl sm:text-3xl text-[#142238] tabular-nums">
                        {formatINR(lifecycle?.cancelled_or_disqualified_paise ?? 0)}
                      </p>
                      <p className="mt-1 text-xs text-[#5F6B78] tabular-nums">
                        Lifetime self-cancelled or conflicted
                      </p>
                    </div>
                  </section>

                  {/* In-App Notifications Summary (Unread or Latest 3) */}
                  {notifications.length > 0 && (
                    <section
                      aria-label="Recent notifications"
                      className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6 space-y-3"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Bell className="w-4 h-4 text-[#142238]" />
                          <h2 className="text-sm font-semibold text-[#142238]">
                            Portal Alerts &amp; Notifications
                          </h2>
                          {unreadNotifs.length > 0 && (
                            <StatusBadge
                              tone="pending"
                              label={`${unreadNotifs.length} Unread`}
                            />
                          )}
                        </div>
                        {unreadNotifs.length > 0 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={async () => {
                              try {
                                await markStudentNotificationsRead(
                                  unreadNotifs.map((n) => n.id)
                                );
                                await loadDashboard();
                              } catch {
                                /* non-blocking */
                              }
                            }}
                          >
                            Mark all read
                          </Button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        {notifications.slice(0, 3).map((n) => (
                          <div
                            key={n.id}
                            className={[
                              'rounded-xl border px-3.5 py-2.5 text-xs',
                              n.is_read
                                ? 'bg-[#F7F7F3] border-[#142238]/8 text-[#5F6B78]'
                                : 'bg-[#F9F3E6] border-[#C8AD7F]/60 text-[#202A36]',
                            ].join(' ')}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="font-semibold text-[#142238] truncate">
                                {n.title}
                              </p>
                              <span className="text-[10px] shrink-0 tabular-nums opacity-75">
                                {formatShortDate(n.created_at)}
                              </span>
                            </div>
                            <p className="mt-1 leading-relaxed line-clamp-2">
                              {n.message}
                            </p>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* Recent Wallet Transactions */}
                  <section
                    aria-label="Recent wallet transactions"
                    className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden"
                  >
                    <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <h2 className="text-base font-semibold text-[#142238] tracking-[-0.01em]">
                          Recent Wallet &amp; Fee Transactions
                        </h2>
                        <p className="text-xs text-[#5F6B78] mt-0.5">
                          Immutable audit ledger recorded in integer paise.
                        </p>
                      </div>
                      <StatusBadge
                        tone="posted"
                        label={`${transactions.length} Entries`}
                      />
                    </div>

                    <ResponsiveTable
                      data={transactions.slice(0, 8)}
                      keyExtractor={(row) => row.id}
                      columns={txColumns}
                      emptyState={
                        <div className="py-12 px-6 text-center text-sm text-[#5F6B78]">
                          No wallet transactions recorded yet for your account.
                        </div>
                      }
                      renderMobileRow={(row) => (
                        <button
                          type="button"
                          onClick={() => setSelectedTx(row)}
                          className="w-full text-left space-y-2 cursor-pointer"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-[#202A36] capitalize">
                                {row.transaction_type.replace('_', ' ')}
                              </p>
                              <p className="text-xs text-[#5F6B78] mt-0.5">
                                {row.description}
                              </p>
                            </div>
                            <span
                              className={[
                                'tabular-nums text-sm font-semibold shrink-0',
                                row.amount_paise > 0
                                  ? 'text-[#245235]'
                                  : 'text-[#202A36]',
                              ].join(' ')}
                            >
                              {formatINR(row.amount_paise, {
                                showSign: row.amount_paise > 0,
                              })}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-xs text-[#5F6B78]">
                            <span className="tabular-nums">
                              {formatShortDate(row.created_at)}
                            </span>
                            <StatusBadge
                              tone={
                                row.transaction_type === 'reduction_credit'
                                  ? 'approved'
                                  : 'posted'
                              }
                              label={row.transaction_type.replace('_', ' ')}
                            />
                          </div>
                        </button>
                      )}
                    />
                  </section>
                </motion.div>
              )}

              {activeTab === 'reduction' && (
                <motion.div
                  key="reduction"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                >
                  <StudentReductionApplyView
                    requests={requests}
                    batches={reductionBatches}
                    blockedDates={blockedDates}
                    feeConfigurations={payload?.feeConfigurations ?? []}
                    rulesVersion={activeRulesVersion}
                    rulesSummary={rulesSummaryText}
                    onSubmitted={loadDashboard}
                    onNavigateToApplications={() => setActiveTab('applications')}
                  />
                </motion.div>
              )}

              {activeTab === 'applications' && (
                <motion.div
                  key="applications"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                >
                  <StudentApplicationsHistoryView
                    requests={requests}
                    batches={reductionBatches}
                    notifications={notifications}
                    attendanceConflicts={payload?.attendanceConflicts ?? []}
                    modificationHistory={payload?.reductionModificationHistory ?? []}
                    creditLifecycle={lifecycle}
                    feeConfigurations={payload?.feeConfigurations ?? []}
                    onRefresh={loadDashboard}
                    onApplyNow={() => setActiveTab('reduction')}
                  />
                </motion.div>
              )}

              {activeTab === 'menu' && (
                <motion.div
                  key="menu"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                >
                  <StudentMenuView />
                </motion.div>
              )}

              {activeTab === 'addons' && (
                <motion.div
                  key="addons"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                >
                  <StudentAddonView session={session} />
                </motion.div>
              )}

              {activeTab === 'payments' && (
                <motion.div
                  key="payments"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                >
                  <StudentPaymentsView
                    session={session}
                    currentAccount={currentAccount}
                    allMonthlyAccounts={monthlyAccounts}
                    payments={payments}
                    receipts={receipts}
                    paymentRefunds={payload?.paymentRefunds ?? []}
                    walletTransactions={transactions}
                    settings={payload?.settings ?? null}
                    feeConfigurations={payload?.feeConfigurations ?? []}
                    onRefresh={loadDashboard}
                    onOpenReceipt={setSelectedReceipt}
                  />
                </motion.div>
              )}

              {activeTab === 'history' && (
                <motion.div
                  key="history"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                >
                  <StudentMessHistoryView
                    userId={session.userId}
                    receipts={receipts}
                    onOpenReceipt={setSelectedReceipt}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          )}
        </main>
      </div>

      <MobileBottomNav
        items={studentNavItems}
        activeId={activeTab}
        onSelect={setActiveTab}
      />

      {/* Transaction Inspection Modal */}
      <Modal
        open={Boolean(selectedTx)}
        onClose={() => setSelectedTx(null)}
        title={
          selectedTx
            ? selectedTx.transaction_type.replace('_', ' ').toUpperCase()
            : 'Ledger Entry'
        }
        subtitle={
          selectedTx
            ? `${formatShortDate(selectedTx.created_at)} · Immutable Ledger Entry`
            : undefined
        }
        footer={
          <Button variant="primary" onClick={() => setSelectedTx(null)}>
            Close
          </Button>
        }
      >
        {selectedTx && (
          <div className="space-y-4">
            <div className="flex items-center justify-between p-4 rounded-xl bg-[#F7F7F3] border border-[#142238]/8">
              <span className="text-xs font-medium uppercase tracking-[0.06em] text-[#5F6B78]">
                Recorded Amount
              </span>
              <span className="font-editorial text-2xl font-medium text-[#142238] tabular-nums">
                {formatINR(selectedTx.amount_paise, {
                  showSign: selectedTx.amount_paise > 0,
                })}
              </span>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-[#5F6B78]">
                Description
              </p>
              <p className="text-sm text-[#202A36] mt-1">
                {selectedTx.description}
              </p>
            </div>
            <p className="text-xs text-[#5F6B78] tabular-nums pt-2 border-t border-[#142238]/8">
              Transaction ID: {selectedTx.id}
            </p>
          </div>
        )}
      </Modal>

      <DigitalReceiptModal
        receipt={
          selectedReceipt
            ? resolveEffectiveReceipt(selectedReceipt, payments)
            : null
        }
        onClose={() => setSelectedReceipt(null)}
        fixedChargePaise={
          selectedReceipt
            ? monthlyAccounts.find(
                (a) => a.billing_month === selectedReceipt.billing_month
              )?.fixed_charge_paise
            : undefined
        }
        baseFoodWalletPaise={
          selectedReceipt
            ? monthlyAccounts.find(
                (a) => a.billing_month === selectedReceipt.billing_month
              )?.base_food_wallet_paise
            : undefined
        }
      />
    </div>
  );
};
