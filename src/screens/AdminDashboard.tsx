import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  CalendarRange,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  IndianRupee,
  Landmark,
  LayoutGrid,
  ListChecks,
  RefreshCw,
  UserPlus,
  Users,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import {
  AdminDashboardSkeleton,
  AdminMobileDrawer,
  AnimatedIntegerCounter,
  AnimatedMoneyCounter,
  Button,
  DesktopSidebar,
  Modal,
  PortalHeader,
  ResponsiveTable,
  StatusBadge,
  Textarea,
  motionTokens,
  useToast,
  type NavItem,
  type TableColumn,
} from '../design-system';
import {
  REDUCTION_CREDIT_PER_DAY_PAISE,
  formatBillingMonth,
  formatINR,
  formatShortDate,
  getCurrentIstBillingMonth,
  resolveCreditDestinationMonth,
  resolveEffectiveReceipt,
  resolveFeeConfigurationForMonth,
} from '../domain/finance';
import {
  fetchAdminDashboardData,
  reviewReductionRequestAdmin,
  type AdminDashboardPayload,
} from '../services/adminService';
import { fetchFeeConfigurations } from '../services/repAndFeeService';
import { Fingerprint, ShoppingBag, SlidersHorizontal } from 'lucide-react';
import { AdminAddonManagementView } from '../components/AdminAddonManagementView';
import { AdminAttendanceView } from '../components/AdminAttendanceView';
import {
  fetchAdminAddonPortalData,
  type AdminAddonPortalData,
} from '../services/addonService';
import { AdminFeeSettingsView } from '../components/AdminFeeSettingsView';
import { AdminFinanceView } from '../components/AdminFinanceView';
import { AdminMenuManagementView } from '../components/AdminMenuManagementView';
import { AdminReductionQueueView } from '../components/AdminReductionQueueView';
import { AdminRegistrationView } from '../components/AdminRegistrationView';
import { AdminStudentAccountsView } from '../components/AdminStudentAccountsView';
import { DigitalReceiptModal } from '../components/DigitalReceiptModal';
import type {
  AdminNavTab,
  AdminReductionRequestView,
  AuthSession,
  MessFeeConfigurationRecord,
  PaymentReceiptRecord,
  ReductionStatus,
} from '../types/portal';

interface AdminDashboardProps {
  session: AuthSession;
  onLogout: () => void;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  session,
  onLogout,
}) => {
  const { showToast } = useToast();
  const [activeTab, setActiveTab] = useState<AdminNavTab>('operations');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [payload, setPayload] = useState<AdminDashboardPayload | null>(null);
  const [feeConfigurations, setFeeConfigurations] = useState<
    MessFeeConfigurationRecord[]
  >([]);
  const [adminAddonData, setAdminAddonData] =
    useState<AdminAddonPortalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<'all' | ReductionStatus>(
    'all'
  );

  // Review workflow modals (never optimistic before server confirmation)
  const [reviewModal, setReviewModal] = useState<{
    request: AdminReductionRequestView;
    decision: 'approved' | 'rejected';
  } | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  // Deep-link trigger to open Invitation modal inside Registration Management
  const [inviteModalRequested, setInviteModalRequested] = useState(false);

  const [selectedReceipt, setSelectedReceipt] =
    useState<PaymentReceiptRecord | null>(null);

  const loadAdminData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [data, feeCfgs, addonRes] = await Promise.all([
        fetchAdminDashboardData(),
        fetchFeeConfigurations().catch(() => []),
        fetchAdminAddonPortalData().catch(() => null),
      ]);
      setPayload(data);
      setFeeConfigurations(feeCfgs);
      setAdminAddonData(addonRes);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Failed to load admin operations.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAdminData();
  }, [loadAdminData]);

  const currentIstMonth = getCurrentIstBillingMonth();
  const activeAdminFee = useMemo(
    () => resolveFeeConfigurationForMonth(feeConfigurations, currentIstMonth),
    [feeConfigurations, currentIstMonth]
  );
  const activeDailyRatePaise =
    activeAdminFee?.daily_meal_price_paise ?? REDUCTION_CREDIT_PER_DAY_PAISE;
  const getRequestDailyRatePaise = useCallback(
    (req: AdminReductionRequestView) => {
      if (req.daily_rate_snapshot_paise) {
        return req.daily_rate_snapshot_paise;
      }
      const m = `${req.requested_date.slice(0, 7)}-01`;
      return (
        resolveFeeConfigurationForMonth(feeConfigurations, m)
          ?.daily_meal_price_paise ?? activeDailyRatePaise
      );
    },
    [feeConfigurations, activeDailyRatePaise]
  );

  const students = payload?.students ?? [];
  const requests = payload?.requests ?? [];
  const reductionBatches = payload?.reductionBatches ?? [];
  const blockedDates = payload?.blockedDates ?? [];
  const auditLogs = payload?.auditLogs ?? [];
  const currentMonthAccounts = payload?.currentMonthAccounts ?? [];
  const allMonthlyAccounts = payload?.allMonthlyAccounts ?? [];
  const payments = payload?.payments ?? [];
  const receipts = payload?.receipts ?? [];
  const verifiedPaymentsTotalPaise = payload?.verifiedPaymentsTotalPaise ?? 0;

  const counts = useMemo(() => {
    const pending = requests.filter((r) => r.status === 'pending').length;
    const approved = requests.filter((r) => r.status === 'approved').length;
    const rejected = requests.filter((r) => r.status === 'rejected').length;
    const upiPending = payments.filter(
      (p) =>
        p.payment_method === 'upi_qr' &&
        p.payment_status === 'pending_verification'
    ).length;
    const activeStudents = students.filter(
      (s) => s.account_status === 'active'
    ).length;
    return { pending, approved, rejected, upiPending, activeStudents };
  }, [requests, students, payments]);

  const filteredRequests = useMemo(() => {
    if (statusFilter === 'all') return requests;
    return requests.filter((r) => r.status === statusFilter);
  }, [requests, statusFilter]);

  const adminNavItems: NavItem<AdminNavTab>[] = [
    {
      id: 'operations',
      label: 'Operations Overview',
      icon: <LayoutGrid className="w-4 h-4" />,
    },
    {
      id: 'registrations',
      label: 'Registration Management',
      icon: <ClipboardCheck className="w-4 h-4" />,
    },
    {
      id: 'menus',
      label: 'Menu Management',
      icon: <UtensilsCrossed className="w-4 h-4" />,
    },
    {
      id: 'addons',
      label: 'Add-on Management',
      mobileLabel: 'Add-ons',
      icon: <ShoppingBag className="w-4 h-4" />,
    },
    {
      id: 'finance',
      label: 'Finance & Billing',
      icon: <Landmark className="w-4 h-4" />,
      badgeCount: counts.upiPending,
    },
    {
      id: 'queue',
      label: 'Approval Queue',
      icon: <ListChecks className="w-4 h-4" />,
      badgeCount: counts.pending,
    },
    {
      id: 'attendance',
      label: 'Biometric Sync',
      mobileLabel: 'Attendance',
      icon: <Fingerprint className="w-4 h-4" />,
    },
    {
      id: 'residents',
      label: 'Student Accounts',
      icon: <Users className="w-4 h-4" />,
    },
    {
      id: 'cycles',
      label: 'Fee Cycles & Logs',
      icon: <CalendarRange className="w-4 h-4" />,
    },
    {
      id: 'settings',
      label: 'Settings · Mess Fees',
      mobileLabel: 'Fees',
      icon: <SlidersHorizontal className="w-4 h-4" />,
    },
  ];

  const openReviewModal = (
    request: AdminReductionRequestView,
    decision: 'approved' | 'rejected'
  ) => {
    setReviewError(null);
    setRejectionReason('');
    setReviewModal({ request, decision });
  };

  const handleConfirmReview = async () => {
    if (!reviewModal) return;
    const { request, decision } = reviewModal;

    if (decision === 'rejected' && rejectionReason.trim().length < 3) {
      setReviewError('Please enter a clear rejection reason (min 3 characters).');
      return;
    }

    setReviewSubmitting(true);
    setReviewError(null);
    try {
      await reviewReductionRequestAdmin({
        requestId: request.id,
        decision,
        rejectionReason: decision === 'rejected' ? rejectionReason : undefined,
      });

      const approvedRatePaise = getRequestDailyRatePaise(request);
      setReviewModal(null);
      await loadAdminData();

      showToast({
        tone: decision === 'approved' ? 'success' : 'warning',
        title:
          decision === 'approved'
            ? `Approved ${request.student?.full_name ?? 'student'}'s request`
            : `Rejected ${request.student?.full_name ?? 'student'}'s request`,
        description:
          decision === 'approved'
            ? `${formatINR(
                approvedRatePaise
              )} credited atomically to ${formatBillingMonth(
                resolveCreditDestinationMonth(request.requested_date)
              )} food wallet.`
            : 'Rejection reason recorded in database and audit log.',
      });
    } catch (err) {
      setReviewError(
        err instanceof Error ? err.message : 'Unable to process review action.'
      );
    } finally {
      setReviewSubmitting(false);
    }
  };

  const queueColumns: TableColumn<AdminReductionRequestView>[] = [
    {
      key: 'student',
      header: 'Resident',
      render: (row) => (
        <div>
          <p className="font-medium text-[#202A36]">
            {row.student?.full_name ?? 'Unknown Resident'}
          </p>
          <p className="text-xs text-[#5F6B78] tabular-nums mt-0.5">
            {row.student?.student_roll_no ?? '—'}
            {row.student?.hostel_block ? ` · ${row.student.hostel_block}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'requested',
      header: 'Requested Date & Reason',
      render: (row) => (
        <div>
          <p className="text-sm font-medium text-[#142238] tabular-nums">
            {formatShortDate(row.requested_date)} ·{' '}
            <span className="text-[#245235]">
              {formatINR(getRequestDailyRatePaise(row))}
            </span>
          </p>
          <p className="text-xs text-[#5F6B78] mt-0.5">{row.reason}</p>
          {row.status === 'rejected' && row.rejection_reason && (
            <p className="text-xs text-[#9E342D] mt-0.5">
              Rejected: {row.rejection_reason}
            </p>
          )}
        </div>
      ),
    },
    {
      key: 'submitted',
      header: 'Submitted (IST)',
      render: (row) => (
        <span className="tabular-nums text-xs text-[#5F6B78]">
          {formatShortDate(row.submitted_at)}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => (
        <StatusBadge
          tone={row.status === 'cancelled' ? 'posted' : row.status}
          label={
            row.status === 'approved'
              ? 'Approved'
              : row.status === 'rejected'
              ? 'Rejected'
              : row.status === 'cancelled'
              ? 'Cancelled'
              : 'Pending'
          }
        />
      ),
    },
    {
      key: 'actions',
      header: 'Review Actions',
      align: 'right',
      render: (row) =>
        row.status === 'pending' ? (
          <div className="inline-flex items-center justify-end gap-2">
            <Button
              variant="approve"
              size="sm"
              onClick={() => openReviewModal(row, 'approved')}
              leftIcon={<Check className="w-3.5 h-3.5" />}
            >
              Approve
            </Button>
            <Button
              variant="reject"
              size="sm"
              onClick={() => openReviewModal(row, 'rejected')}
              leftIcon={<X className="w-3.5 h-3.5" />}
            >
              Reject
            </Button>
          </div>
        ) : (
          <span className="text-xs text-[#5F6B78] tabular-nums">
            Reviewed {row.reviewed_at ? formatShortDate(row.reviewed_at) : '—'}
          </span>
        ),
    },
  ];

  const pageTitleMap: Record<AdminNavTab, string> = {
    operations: 'Mess Operations',
    registrations: 'Student Registration Management',
    menus: 'Menu Management',
    addons: 'Add-on Management',
    finance: 'Finance & Billing',
    queue: 'Approval Queue',
    attendance: 'Biometric Attendance & Sync',
    residents: 'Student Accounts',
    cycles: 'Fee Cycles & Logs',
    settings: 'Settings — Mess Fee Management',
  };

  const currentCycleLabel = formatBillingMonth(getCurrentIstBillingMonth());

  return (
    <div className="min-h-screen flex bg-[#F7F7F3] text-[#202A36]">
      <DesktopSidebar
        items={adminNavItems}
        activeId={activeTab}
        onSelect={setActiveTab}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        role="admin"
        userName={session.name}
        userIdentifier={session.identifier}
        onLogout={onLogout}
      />

      <AdminMobileDrawer
        open={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        items={adminNavItems}
        activeId={activeTab}
        onSelect={setActiveTab}
        userName={session.name}
        userIdentifier={session.identifier}
        onLogout={onLogout}
      />

      <div className="flex-1 min-w-0 flex flex-col pb-12">
        <PortalHeader
          title={pageTitleMap[activeTab]}
          breadcrumb="Operations Console"
          subtitle={`${currentCycleLabel} · Live Database Operations`}
          role="admin"
          userName={session.name}
          userEmail={session.email}
          userIdentifier={session.identifier}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onLogout={onLogout}
          rightSlot={
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={loadAdminData}
                leftIcon={
                  <RefreshCw
                    className={[
                      'w-3.5 h-3.5',
                      loading ? 'animate-spin' : '',
                    ].join(' ')}
                  />
                }
              >
                <span className="hidden sm:inline">Refresh</span>
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setActiveTab('registrations');
                  setInviteModalRequested(true);
                }}
                leftIcon={<UserPlus className="w-3.5 h-3.5" />}
              >
                <span className="hidden sm:inline">Invite Student</span>
                <span className="sm:hidden">Invite</span>
              </Button>
            </div>
          }
        />

        <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-8">
          {loading ? (
            <AdminDashboardSkeleton />
          ) : loadError ? (
            <div className="rounded-2xl bg-white border border-[#9E342D]/25 p-8 text-center max-w-xl mx-auto space-y-4">
              <AlertTriangle className="w-8 h-8 text-[#9E342D] mx-auto" />
              <h2 className="font-editorial text-2xl text-[#142238]">
                Unable to load admin operations
              </h2>
              <p className="text-sm text-[#5F6B78]">{loadError}</p>
              <div className="flex justify-center">
                <Button variant="primary" onClick={loadAdminData}>
                  Retry Connection
                </Button>
              </div>
            </div>
          ) : (
            <AnimatePresence mode="wait">
              {activeTab === 'operations' && (
                <motion.div
                  key="operations"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                  className="space-y-8"
                >
                  {true && (
                    <section
                      aria-label="Campus mess operations metrics"
                      className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
                    >
                      <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-[#5F6B78]">
                            Registered Students
                          </span>
                          <Users className="w-4 h-4 text-[#34465D]" />
                        </div>
                        <p className="mt-3 font-editorial text-3xl text-[#142238]">
                          <AnimatedIntegerCounter value={students.length} />
                        </p>
                        <p className="mt-1 text-xs text-[#5F6B78] tabular-nums">
                          {counts.activeStudents} active accounts
                        </p>
                      </div>

                      <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-[#5F6B78]">
                            Pending Requests
                          </span>
                          <Clock className="w-4 h-4 text-[#B38E4D]" />
                        </div>
                        <p className="mt-3 font-editorial text-3xl text-[#142238] tabular-nums">
                          {counts.pending}
                        </p>
                        <p className="mt-1 text-xs text-[#6F5524]">
                          Awaiting Mess Office review
                        </p>
                      </div>

                      <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-[#5F6B78]">
                            Approved Requests
                          </span>
                          <CheckCircle2 className="w-4 h-4 text-[#467E59]" />
                        </div>
                        <p className="mt-3 font-editorial text-3xl text-[#245235] tabular-nums">
                          {counts.approved}
                        </p>
                        <p className="mt-1 text-xs text-[#5F6B78] tabular-nums">
                          {counts.rejected} rejected total
                        </p>
                      </div>

                      <div className="rounded-2xl bg-[#142238] text-white p-5 sm:p-6">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-white/75">
                            Verified Payments
                          </span>
                          <IndianRupee className="w-4 h-4 text-[#C8AD7F]" />
                        </div>
                        <p className="mt-3 font-editorial text-3xl text-white">
                          <AnimatedMoneyCounter
                            paise={verifiedPaymentsTotalPaise}
                          />
                        </p>
                        <p className="mt-1 text-[11px] text-[#C8AD7F]">
                          From verified payment records
                        </p>
                      </div>
                    </section>
                  )}

                  {/* Approval Queue */}
                  <section
                    aria-label="Reduction approval queue"
                    className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden"
                  >
                    <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <h2 className="text-base font-semibold text-[#142238] tracking-[-0.01em]">
                            {activeTab === 'operations'
                              ? 'Pending Approval Preview'
                              : 'All Reduction Requests'}
                          </h2>
                          <StatusBadge tone="approved" label="Server-Verified" />
                        </div>
                        <p className="text-xs text-[#5F6B78] mt-0.5">
                          Approving atomically credits{' '}
                          {formatINR(activeDailyRatePaise)} (or applicable date
                          rate) to the student&apos;s next-month food wallet and
                          logs an audit record.
                        </p>
                      </div>

                      <div
                        className="inline-flex flex-wrap items-center p-1 rounded-xl bg-[#F7F7F3] border border-[#142238]/8 self-start sm:self-auto max-w-full"
                        role="group"
                        aria-label="Filter requests by status"
                      >
                        {(
                          [
                            { id: 'all', label: 'All' },
                            { id: 'pending', label: 'Pending' },
                            { id: 'approved', label: 'Approved' },
                            { id: 'rejected', label: 'Rejected' },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setStatusFilter(tab.id)}
                            className={[
                              'px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer',
                              statusFilter === tab.id
                                ? 'bg-white text-[#142238] shadow-2xs border border-[#142238]/10'
                                : 'text-[#5F6B78] hover:text-[#202A36]',
                            ].join(' ')}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <ResponsiveTable
                      data={filteredRequests}
                      keyExtractor={(row) => row.id}
                      columns={queueColumns}
                      emptyState={
                        <div className="py-12 px-6 text-center">
                          <p className="text-sm font-medium text-[#202A36]">
                            No reduction requests found for this filter.
                          </p>
                          <p className="text-xs text-[#5F6B78] mt-1">
                            Submitted student applications will appear here for
                            committee action.
                          </p>
                        </div>
                      }
                      renderMobileRow={(row) => (
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <p className="text-sm font-semibold text-[#142238]">
                                {row.student?.full_name ?? 'Unknown Resident'}
                              </p>
                              <p className="text-xs text-[#5F6B78] tabular-nums">
                                {row.student?.student_roll_no ?? '—'}
                              </p>
                            </div>
                            <StatusBadge
                              tone={
                                row.status === 'cancelled'
                                  ? 'posted'
                                  : row.status
                              }
                              label={
                                row.status === 'approved'
                                  ? 'Approved'
                                  : row.status === 'rejected'
                                  ? 'Rejected'
                                  : row.status === 'cancelled'
                                  ? 'Cancelled'
                                  : 'Pending'
                              }
                            />
                          </div>

                          <div className="text-xs text-[#202A36] bg-[#F7F7F3] rounded-xl p-3 space-y-1">
                            <p className="font-medium tabular-nums">
                              {formatShortDate(row.requested_date)} · Credit:{' '}
                              {formatINR(getRequestDailyRatePaise(row))}
                            </p>
                            <p className="text-[#5F6B78]">{row.reason}</p>
                            {row.status === 'rejected' && row.rejection_reason && (
                              <p className="text-[#9E342D] font-medium">
                                Reason: {row.rejection_reason}
                              </p>
                            )}
                          </div>

                          {row.status === 'pending' && (
                            <div className="grid grid-cols-2 gap-2">
                              <Button
                                variant="approve"
                                size="sm"
                                fullWidth
                                onClick={() => openReviewModal(row, 'approved')}
                                leftIcon={<Check className="w-3.5 h-3.5" />}
                              >
                                Approve
                              </Button>
                              <Button
                                variant="reject"
                                size="sm"
                                fullWidth
                                onClick={() => openReviewModal(row, 'rejected')}
                                leftIcon={<X className="w-3.5 h-3.5" />}
                              >
                                Reject
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                    />
                  </section>

                  {/* Audit Activity Feed */}
                  {activeTab === 'operations' && (
                    <section
                      aria-label="Recent administrative audit log"
                      className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6"
                    >
                      <div className="flex items-center justify-between pb-4 border-b border-[#142238]/8">
                        <h2 className="text-base font-semibold text-[#142238] tracking-[-0.01em]">
                          Recent Administrative Audit Log
                        </h2>
                        <span className="text-xs text-[#5F6B78]">
                          Append-Only
                        </span>
                      </div>

                      {auditLogs.length === 0 ? (
                        <p className="py-8 text-center text-sm text-[#5F6B78]">
                          No administrative actions recorded yet.
                        </p>
                      ) : (
                        <ul className="divide-y divide-[#142238]/[0.07]">
                          {auditLogs.slice(0, 8).map((log) => (
                            <li
                              key={log.id}
                              className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                            >
                              <div>
                                <p className="text-sm text-[#202A36]">
                                  <span className="font-medium">
                                    {log.actor?.full_name ?? 'Administrator'}
                                  </span>{' '}
                                  —{' '}
                                  <span className="capitalize">
                                    {log.action.replace(/_/g, ' ')}
                                  </span>
                                </p>
                                <p className="text-xs text-[#5F6B78] mt-0.5 tabular-nums">
                                  Table: {log.target_table}
                                  {log.target_id ? ` · ${log.target_id}` : ''}
                                </p>
                              </div>
                              <span className="text-xs text-[#5F6B78] tabular-nums shrink-0">
                                {formatShortDate(log.created_at)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                  )}
                </motion.div>
              )}

              {activeTab === 'queue' && (
                <motion.div
                  key="queue"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                >
                  <AdminReductionQueueView
                    batches={reductionBatches}
                    legacyRequests={requests}
                    blockedDates={blockedDates}
                    feeConfigurations={feeConfigurations}
                    onRefresh={loadAdminData}
                  />
                </motion.div>
              )}

              {activeTab === 'attendance' && (
                <motion.div
                  key="attendance"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                >
                  <AdminAttendanceView
                    students={students}
                    onRefreshParent={loadAdminData}
                  />
                </motion.div>
              )}

              {activeTab === 'registrations' && (
                <motion.div
                  key="registrations"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                >
                  <AdminRegistrationView
                    onRefreshParent={loadAdminData}
                    inviteModalExternalOpen={inviteModalRequested}
                    onCloseInviteModalExternal={() =>
                      setInviteModalRequested(false)
                    }
                  />
                </motion.div>
              )}

              {activeTab === 'menus' && (
                <motion.div
                  key="menus"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                >
                  <AdminMenuManagementView />
                </motion.div>
              )}

              {activeTab === 'finance' && (
                <motion.div
                  key="finance"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                >
                  <AdminFinanceView
                    students={students}
                    allMonthlyAccounts={allMonthlyAccounts}
                    payments={payments}
                    receipts={receipts}
                    paymentCorrections={payload?.paymentCorrections ?? []}
                    paymentRefunds={payload?.paymentRefunds ?? []}
                    notificationLogs={payload?.notificationLogs ?? []}
                    portalSettings={payload?.portalSettings ?? null}
                    feeConfigurations={feeConfigurations}
                    onRefresh={loadAdminData}
                    onOpenReceipt={setSelectedReceipt}
                  />
                </motion.div>
              )}

              {activeTab === 'residents' && (
                <motion.div
                  key="residents"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                >
                  <AdminStudentAccountsView
                    students={students}
                    auditLogs={auditLogs}
                    onRefresh={loadAdminData}
                  />
                </motion.div>
              )}

              {activeTab === 'cycles' && (
                <motion.div
                  key="cycles"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                  className="space-y-6"
                >
                  <div className="rounded-2xl bg-white border border-[#142238]/10 p-6">
                    <h2 className="text-base font-semibold text-[#142238]">
                      {currentCycleLabel} — Monthly Accounts Initialized (
                      {currentMonthAccounts.length})
                    </h2>
                    <p className="text-xs text-[#5F6B78] mt-1">
                      Each account reflects its effective monthly fee
                      configuration, approved next-month reduction credits, and
                      Mess Representative food wallet benefits.
                    </p>
                    <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="p-4 rounded-xl bg-[#F7F7F3] border border-[#142238]/8">
                        <p className="text-xs text-[#5F6B78]">
                          Total Fixed Charges
                        </p>
                        <p className="mt-1 font-editorial text-2xl text-[#142238] tabular-nums">
                          {formatINR(
                            currentMonthAccounts.reduce(
                              (sum, a) => sum + a.fixed_charge_paise,
                              0
                            )
                          )}
                        </p>
                      </div>
                      <div className="p-4 rounded-xl bg-[#F7F7F3] border border-[#142238]/8">
                        <p className="text-xs text-[#5F6B78]">
                          Total Base Wallets
                        </p>
                        <p className="mt-1 font-editorial text-2xl text-[#142238] tabular-nums">
                          {formatINR(
                            currentMonthAccounts.reduce(
                              (sum, a) => sum + a.base_food_wallet_paise,
                              0
                            )
                          )}
                        </p>
                      </div>
                      <div className="p-4 rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/50">
                        <p className="text-xs text-[#245235]">
                          Reduction Credits Applied
                        </p>
                        <p className="mt-1 font-editorial text-2xl text-[#245235] tabular-nums">
                          +
                          {formatINR(
                            currentMonthAccounts.reduce(
                              (sum, a) => sum + a.reduction_credit_paise,
                              0
                            )
                          )}
                        </p>
                      </div>
                    </div>
                  </div>
                </motion.div>
              )}

              {activeTab === 'settings' && (
                <motion.div
                  key="settings"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: motionTokens.durationBase,
                    ease: motionTokens.easeOut,
                  }}
                >
                  <AdminFeeSettingsView onRefreshParent={loadAdminData} />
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
                  <AdminAddonManagementView
                    data={adminAddonData}
                    onRefresh={loadAdminData}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          )}
        </main>
      </div>

      {/* Approve / Reject Confirmation Modal */}
      <Modal
        open={Boolean(reviewModal)}
        onClose={() => !reviewSubmitting && setReviewModal(null)}
        title={
          reviewModal?.decision === 'approved'
            ? 'Confirm Mess Reduction Approval'
            : 'Reject Mess Reduction Request'
        }
        subtitle={
          reviewModal
            ? `${reviewModal.request.student?.full_name ?? 'Resident'} · ${formatShortDate(
                reviewModal.request.requested_date
              )}`
            : undefined
        }
        footer={
          reviewModal && (
            <>
              <Button
                variant="secondary"
                disabled={reviewSubmitting}
                onClick={() => setReviewModal(null)}
              >
                Cancel
              </Button>
              <Button
                variant={
                  reviewModal.decision === 'approved' ? 'approve' : 'reject'
                }
                loading={reviewSubmitting}
                onClick={handleConfirmReview}
              >
                {reviewModal.decision === 'approved'
                  ? `Confirm & Credit ${formatINR(
                      getRequestDailyRatePaise(reviewModal.request)
                    )}`
                  : 'Confirm Rejection'}
              </Button>
            </>
          )
        }
      >
        {reviewModal && (
          <div className="space-y-4">
            {reviewError && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-3.5 py-2.5 text-xs text-[#9E342D] font-medium"
              >
                {reviewError}
              </div>
            )}

            <div className="p-4 rounded-xl bg-[#F7F7F3] border border-[#142238]/8 space-y-1.5 text-xs">
              <p>
                <span className="text-[#5F6B78]">Requested Date:</span>{' '}
                <span className="font-semibold text-[#142238] tabular-nums">
                  {formatShortDate(reviewModal.request.requested_date)}
                </span>
              </p>
              <p>
                <span className="text-[#5F6B78]">Stated Reason:</span>{' '}
                <span className="text-[#202A36]">
                  {reviewModal.request.reason}
                </span>
              </p>
              {reviewModal.decision === 'approved' && (
                <p className="text-[#245235] font-medium pt-1">
                  Approving atomically credits{' '}
                  {formatINR(getRequestDailyRatePaise(reviewModal.request))} to
                  the{' '}
                  {formatBillingMonth(
                    resolveCreditDestinationMonth(
                      reviewModal.request.requested_date
                    )
                  )}{' '}
                  food wallet. Compulsory fixed charges remain unchanged.
                </p>
              )}
            </div>

            {reviewModal.decision === 'rejected' && (
              <Textarea
                id="rejection-reason-input"
                label="Rejection Reason (Required)"
                rows={3}
                placeholder="Provide an institutional reason visible to the student..."
                value={rejectionReason}
                onChange={(e) => {
                  setRejectionReason(e.target.value);
                  setReviewError(null);
                }}
              />
            )}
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
            ? allMonthlyAccounts.find(
                (a) => a.id === selectedReceipt.monthly_account_id
              )?.fixed_charge_paise
            : undefined
        }
        baseFoodWalletPaise={
          selectedReceipt
            ? allMonthlyAccounts.find(
                (a) => a.id === selectedReceipt.monthly_account_id
              )?.base_food_wallet_paise
            : undefined
        }
      />
    </div>
  );
};
