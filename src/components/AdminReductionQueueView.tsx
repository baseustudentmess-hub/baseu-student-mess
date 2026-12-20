import React, { useMemo, useState } from 'react';
import {
  Ban,
  CalendarX2,
  Check,
  Eye,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  ResponsiveTable,
  SearchInput,
  Select,
  StatusBadge,
  Textarea,
  useToast,
  type BadgeTone,
  type TableColumn,
} from '../design-system';
import {
  REDUCTION_CREDIT_PER_DAY_PAISE,
  formatINR,
  formatShortDate,
  getCurrentIstBillingMonth,
  isFullCalendarMonthRange,
  resolveFeeConfigurationForMonth,
} from '../domain/finance';
import {
  addBlockedReductionDateAdmin,
  bulkReviewReductionBatchesAdmin,
  cancelReductionDatesAdmin,
  removeBlockedReductionDateAdmin,
  reviewReductionBatchAdmin,
  reviewReductionCancellationAdmin,
  reviewReductionRequestAdmin,
  updateBatchAdminNote,
} from '../services/adminService';
import {
  AdminAttendanceConflictsTab,
  AdminKitchenPlanningTab,
  AdminReductionAnalyticsTab,
  AdminSettlementRunsTab,
} from './AdminReductionInsightsViews';
import type {
  AdminReductionBatchView,
  AdminReductionRequestView,
  BatchRecord,
  MessFeeConfigurationRecord,
  ProfileRecord,
  ReductionAttendanceConflictRecord,
  ReductionBatchStatus,
  ReductionBlockedDateRecord,
  ReductionModificationHistoryRecord,
  ReductionSettlementRunRecord,
} from '../types/portal';

function batchBadge(status: ReductionBatchStatus): {
  tone: BadgeTone;
  label: string;
} {
  switch (status) {
    case 'approved':
      return { tone: 'approved', label: 'Approved' };
    case 'partially_cancelled':
      return { tone: 'pending', label: 'Partially Cancelled' };
    case 'rejected':
      return { tone: 'rejected', label: 'Rejected' };
    case 'cancellation_requested':
      return { tone: 'demo', label: 'Cancel Requested' };
    case 'cancelled':
      return { tone: 'posted', label: 'Cancelled' };
    default:
      return { tone: 'pending', label: 'Pending' };
  }
}

interface AdminReductionQueueViewProps {
  batches: AdminReductionBatchView[];
  legacyRequests: AdminReductionRequestView[];
  blockedDates: ReductionBlockedDateRecord[];
  feeConfigurations?: MessFeeConfigurationRecord[];
  students?: ProfileRecord[];
  batchList?: BatchRecord[];
  attendanceConflicts?: ReductionAttendanceConflictRecord[];
  modificationHistory?: ReductionModificationHistoryRecord[];
  settlementRuns?: ReductionSettlementRunRecord[];
  onRefresh: () => Promise<void>;
}

export const AdminReductionQueueView: React.FC<AdminReductionQueueViewProps> = ({
  batches,
  legacyRequests,
  blockedDates,
  feeConfigurations = [],
  students = [],
  batchList = [],
  attendanceConflicts = [],
  modificationHistory = [],
  settlementRuns = [],
  onRefresh,
}) => {
  const { showToast } = useToast();
  const activeDailyRatePaise = useMemo(
    () =>
      resolveFeeConfigurationForMonth(
        feeConfigurations,
        getCurrentIstBillingMonth()
      )?.daily_meal_price_paise ?? REDUCTION_CREDIT_PER_DAY_PAISE,
    [feeConfigurations]
  );

  const getBatchDailyRate = useMemo(() => {
    return (batch: AdminReductionBatchView): number => {
      if (batch.daily_rate_snapshot_paise) {
        return batch.daily_rate_snapshot_paise;
      }
      const m = `${batch.from_date.slice(0, 7)}-01`;
      return (
        resolveFeeConfigurationForMonth(feeConfigurations, m)
          ?.daily_meal_price_paise ?? activeDailyRatePaise
      );
    };
  }, [feeConfigurations, activeDailyRatePaise]);

  const [activeSubTab, setActiveSubTab] = useState<
    'queue' | 'conflicts' | 'settlement' | 'analytics' | 'kitchen'
  >('queue');

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ReductionBatchStatus>(
    'all'
  );
  const [studentBatchFilter, setStudentBatchFilter] = useState('all');
  const [appliedDateFilter, setAppliedDateFilter] = useState('');
  const [dateFromFilter, setDateFromFilter] = useState('');
  const [dateToFilter, setDateToFilter] = useState('');
  const [adminCancelReason, setAdminCancelReason] = useState('');

  const studentBatchMap = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const s of students) map.set(s.id, s.batch_id ?? null);
    return map;
  }, [students]);

  const openConflictsCount = useMemo(
    () =>
      attendanceConflicts.filter(
        (c) => c.status === 'pending_review' || c.status === 'needs_verification'
      ).length,
    [attendanceConflicts]
  );

  // Selection for bulk approve / reject
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([]);
  const [bulkModal, setBulkModal] = useState<'approved' | 'rejected' | null>(
    null
  );

  // Single-batch review & detail modal
  const [detailBatch, setDetailBatch] =
    useState<AdminReductionBatchView | null>(null);
  const [singleReviewTarget, setSingleReviewTarget] = useState<{
    batch: AdminReductionBatchView;
    decision: 'approved' | 'rejected';
  } | null>(null);
  const [adminNoteInput, setAdminNoteInput] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [busy, setBusy] = useState(false);

  // Cancellation modal
  const [cancelReviewTarget, setCancelReviewTarget] =
    useState<AdminReductionBatchView | null>(null);

  // Blocked dates manager state
  const [blockDateInput, setBlockDateInput] = useState('');
  const [blockReasonInput, setBlockReasonInput] = useState('');

  const filteredBatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return batches.filter((b) => {
      if (statusFilter !== 'all' && b.status !== statusFilter) return false;
      if (studentBatchFilter !== 'all' && studentBatchMap.get(b.student_id) !== studentBatchFilter) {
        return false;
      }
      if (appliedDateFilter && b.submitted_at.slice(0, 10) !== appliedDateFilter) return false;
      if (dateFromFilter && b.to_date < dateFromFilter) return false;
      if (dateToFilter && b.from_date > dateToFilter) return false;
      if (!q) return true;
      const name = b.student?.full_name.toLowerCase() ?? '';
      const roll = b.student?.student_roll_no?.toLowerCase() ?? '';
      const code = b.request_code.toLowerCase();
      return name.includes(q) || roll.includes(q) || code.includes(q);
    });
  }, [
    batches,
    search,
    statusFilter,
    studentBatchFilter,
    studentBatchMap,
    appliedDateFilter,
    dateFromFilter,
    dateToFilter,
  ]);

  const pendingSelectedBatches = useMemo(
    () =>
      filteredBatches.filter(
        (b) => selectedBatchIds.includes(b.id) && b.status === 'pending'
      ),
    [filteredBatches, selectedBatchIds]
  );

  const toggleSelectBatch = (batchId: string) => {
    setSelectedBatchIds((prev) =>
      prev.includes(batchId)
        ? prev.filter((id) => id !== batchId)
        : [...prev, batchId]
    );
  };

  const openBatchDetails = (b: AdminReductionBatchView) => {
    setDetailBatch(b);
    setAdminNoteInput(b.admin_note ?? '');
  };

  const handleSaveAdminNote = async () => {
    if (!detailBatch) return;
    setBusy(true);
    try {
      await updateBatchAdminNote({
        batchId: detailBatch.id,
        adminNote: adminNoteInput,
      });
      await onRefresh();
      showToast({
        tone: 'success',
        title: 'Internal admin note saved',
        description: `Updated note on ${detailBatch.request_code}.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Save failed',
        description:
          err instanceof Error ? err.message : 'Unable to save internal note.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSingleReview = async () => {
    if (!singleReviewTarget) return;
    if (
      singleReviewTarget.decision === 'rejected' &&
      rejectionReason.trim().length < 3
    ) {
      showToast({
        tone: 'warning',
        title: 'Rejection reason required',
        description: 'Enter at least 3 characters explaining the rejection.',
      });
      return;
    }

    setBusy(true);
    try {
      await reviewReductionBatchAdmin({
        batchId: singleReviewTarget.batch.id,
        decision: singleReviewTarget.decision,
        rejectionReason:
          singleReviewTarget.decision === 'rejected'
            ? rejectionReason
            : undefined,
        adminNote: adminNoteInput,
      });
      const code = singleReviewTarget.batch.request_code;
      const days = singleReviewTarget.batch.total_days;
      const creditAmt =
        singleReviewTarget.batch.potential_credit_paise ||
        days * getBatchDailyRate(singleReviewTarget.batch);
      setSingleReviewTarget(null);
      setDetailBatch(null);
      setRejectionReason('');
      await onRefresh();
      showToast({
        tone:
          singleReviewTarget.decision === 'approved' ? 'success' : 'warning',
        title:
          singleReviewTarget.decision === 'approved'
            ? `Approved ${code} (${formatINR(creditAmt)} provisional)`
            : `Rejected ${code}`,
        description:
          singleReviewTarget.decision === 'approved'
            ? `${days} date(s) marked provisional; eligible credits apply after month-end settlement.`
            : 'Rejection reason recorded and student notified.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Review failed',
        description:
          err instanceof Error ? err.message : 'Unable to process request.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmBulkReview = async () => {
    if (!bulkModal || pendingSelectedBatches.length === 0) return;
    if (bulkModal === 'rejected' && rejectionReason.trim().length < 3) {
      showToast({
        tone: 'warning',
        title: 'Rejection reason required',
        description: 'Enter a clear reason before bulk rejecting.',
      });
      return;
    }

    setBusy(true);
    try {
      const bulkRes = await bulkReviewReductionBatchesAdmin({
        batchIds: pendingSelectedBatches.map((b) => b.id),
        decision: bulkModal,
        rejectionReason: bulkModal === 'rejected' ? rejectionReason : undefined,
      });
      setBulkModal(null);
      setSelectedBatchIds([]);
      setRejectionReason('');
      await onRefresh();
      showToast({
        tone:
          bulkRes.failed_count > 0
            ? 'warning'
            : bulkModal === 'approved'
            ? 'success'
            : 'info',
        title: `Bulk ${bulkModal}: ${bulkRes.succeeded_count} succeeded${
          bulkRes.failed_count > 0 ? `, ${bulkRes.failed_count} failed` : ''
        }`,
        description:
          bulkModal === 'approved'
            ? `${bulkRes.total_days} eligible day(s) (${formatINR(
                bulkRes.estimated_credit_paise
              )} provisional) validated server-side.`
            : 'Selected pending applications rejected.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Bulk review failed',
        description:
          err instanceof Error ? err.message : 'Failed during bulk review.',
      });
      await onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleCancellationDecision = async (approve: boolean) => {
    if (!cancelReviewTarget) return;
    setBusy(true);
    try {
      await reviewReductionCancellationAdmin({
        batchId: cancelReviewTarget.id,
        approveCancellation: approve,
        adminNote: adminNoteInput,
      });
      setCancelReviewTarget(null);
      await onRefresh();
      showToast({
        tone: approve ? 'info' : 'warning',
        title: approve ? 'Cancellation approved' : 'Cancellation declined',
        description: approve
          ? `${cancelReviewTarget.request_code} was cancelled with zero wallet credit.`
          : `${cancelReviewTarget.request_code} remains pending review.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Action failed',
        description:
          err instanceof Error ? err.message : 'Unable to review cancellation.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAddBlockedDate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!blockDateInput || blockReasonInput.trim().length < 3) {
      showToast({
        tone: 'warning',
        title: 'Blocked date & reason required',
        description: 'Pick a date and provide a brief reason.',
      });
      return;
    }
    setBusy(true);
    try {
      await addBlockedReductionDateAdmin({
        blockedDate: blockDateInput,
        reason: blockReasonInput,
      });
      setBlockDateInput('');
      setBlockReasonInput('');
      await onRefresh();
      showToast({
        tone: 'success',
        title: 'Blackout date added',
        description: `${formatShortDate(blockDateInput)} is now blocked for reductions.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Could not block date',
        description:
          err instanceof Error ? err.message : 'Unable to add blocked date.',
      });
    } finally {
      setBusy(false);
    }
  };

  const columns: TableColumn<AdminReductionBatchView>[] = [
    {
      key: 'select',
      header: 'Sel',
      render: (row) =>
        row.status === 'pending' ? (
          <input
            type="checkbox"
            checked={selectedBatchIds.includes(row.id)}
            onChange={() => toggleSelectBatch(row.id)}
            aria-label={`Select request ${row.request_code}`}
            className="h-4 w-4 rounded border-[#142238]/30 text-[#142238]"
          />
        ) : null,
    },
    {
      key: 'student',
      header: 'Student & Request ID',
      render: (row) => (
        <div>
          <p className="font-medium text-[#142238]">
            {row.student?.full_name ?? 'Unknown Student'}
          </p>
          <p className="text-xs text-[#5F6B78] font-mono tabular-nums">
            {row.student?.student_roll_no ?? '—'} · {row.request_code}
          </p>
        </div>
      ),
    },
    {
      key: 'dates',
      header: 'From – To Date',
      render: (row) => {
        const isFullMonth =
          row.is_full_month_opt_out ||
          isFullCalendarMonthRange(row.from_date, row.to_date);
        return (
          <div className="text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="font-medium text-[#142238] tabular-nums">
                {formatShortDate(row.from_date)} – {formatShortDate(row.to_date)}
              </p>
              {isFullMonth && (
                <StatusBadge tone="posted" label="Full-Month Reduction" />
              )}
            </div>
            <p className="text-[#5F6B78] tabular-nums mt-0.5">
              Submitted: {formatShortDate(row.submitted_at)}
            </p>
          </div>
        );
      },
    },
    {
      key: 'days',
      header: 'Days & Impact',
      render: (row) => {
        const ratePaise = getBatchDailyRate(row);
        const creditPaise =
          row.potential_credit_paise && row.potential_credit_paise > 0
            ? row.potential_credit_paise
            : row.total_days * ratePaise;
        return (
          <div className="text-xs tabular-nums">
            <p className="font-semibold text-[#142238]">
              {row.total_days - (row.cancelled_days_count ?? 0)} / {row.total_days} day(s)
            </p>
            <p className="text-[#245235]">
              {formatINR(creditPaise)} → Next Month Wallet (Capped)
            </p>
          </div>
        );
      },
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => {
        const badge = batchBadge(row.status);
        return <StatusBadge tone={badge.tone} label={badge.label} />;
      },
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (row) => (
        <div className="inline-flex items-center justify-end gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => openBatchDetails(row)}
            leftIcon={<Eye className="w-3.5 h-3.5" />}
          >
            Details
          </Button>
          {row.status === 'pending' && (
            <>
              <Button
                variant="approve"
                size="sm"
                onClick={() => {
                  setAdminNoteInput(row.admin_note ?? '');
                  setSingleReviewTarget({ batch: row, decision: 'approved' });
                }}
                leftIcon={<Check className="w-3.5 h-3.5" />}
              >
                Approve
              </Button>
              <Button
                variant="reject"
                size="sm"
                onClick={() => {
                  setRejectionReason('');
                  setAdminNoteInput(row.admin_note ?? '');
                  setSingleReviewTarget({ batch: row, decision: 'rejected' });
                }}
                leftIcon={<X className="w-3.5 h-3.5" />}
              >
                Reject
              </Button>
            </>
          )}
          {row.status === 'cancellation_requested' && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setAdminNoteInput(row.admin_note ?? '');
                setCancelReviewTarget(row);
              }}
            >
              Review Cancel
            </Button>
          )}
        </div>
      ),
    },
  ];

  const standaloneLegacy = useMemo(
    () => legacyRequests.filter((r) => !r.batch_id && r.status === 'pending'),
    [legacyRequests]
  );

  return (
    <div className="space-y-6">
      {/* Phase 3 Sub-Navigation */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 p-2 flex flex-wrap gap-1.5">
        {(
          [
            { id: 'queue', label: `Applications Queue (${batches.length})` },
            { id: 'conflicts', label: `Attendance Conflicts (${openConflictsCount})` },
            { id: 'settlement', label: `Provisional & Settlement (${settlementRuns.length})` },
            { id: 'analytics', label: 'Analytics & Heatmap' },
            { id: 'kitchen', label: 'Kitchen Planning' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveSubTab(tab.id)}
            className={[
              'px-3.5 py-2 rounded-xl text-xs font-medium transition-colors cursor-pointer',
              activeSubTab === tab.id
                ? 'bg-[#142238] text-white'
                : 'text-[#5F6B78] hover:text-[#142238] hover:bg-[#F7F7F3]',
            ].join(' ')}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeSubTab === 'conflicts' && (
        <AdminAttendanceConflictsTab conflicts={attendanceConflicts} onRefresh={onRefresh} />
      )}

      {activeSubTab === 'settlement' && (
        <AdminSettlementRunsTab
          batches={batches}
          settlementRuns={settlementRuns}
          onRefresh={onRefresh}
        />
      )}

      {activeSubTab === 'analytics' && <AdminReductionAnalyticsTab />}

      {activeSubTab === 'kitchen' && <AdminKitchenPlanningTab />}

      {activeSubTab === 'queue' && (
      <>
      {/* Main Multi-Day Queue */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[#142238]">
                Date-Range Reduction Requests ({filteredBatches.length})
              </h2>
              <p className="text-xs text-[#5F6B78] mt-0.5">
                Every application requires manual review. Approved dates stay provisional during the absence month and credit next month&apos;s food wallet up to the wallet cap ({formatINR(activeDailyRatePaise)}/day; fixed charges stay payable).
              </p>
            </div>

            {pendingSelectedBatches.length > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-[#5F6B78]">
                  {pendingSelectedBatches.length} selected:
                </span>
                <Button
                  variant="approve"
                  size="sm"
                  onClick={() => setBulkModal('approved')}
                >
                  Bulk Approve
                </Button>
                <Button
                  variant="reject"
                  size="sm"
                  onClick={() => {
                    setRejectionReason('');
                    setBulkModal('rejected');
                  }}
                >
                  Bulk Reject
                </Button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
            <SearchInput
              ariaLabel="Search student name or registration number"
              value={search}
              onChange={setSearch}
              placeholder="Name, reg no., request ID..."
            />
            <Select
              compact
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(
                  e.target.value as 'all' | ReductionBatchStatus
                )
              }
            >
              <option value="all">All Statuses</option>
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="partially_cancelled">Partially Cancelled</option>
              <option value="rejected">Rejected</option>
              <option value="cancellation_requested">
                Cancellation Requested
              </option>
              <option value="cancelled">Cancelled</option>
            </Select>
            <Select
              compact
              aria-label="Filter by batch"
              value={studentBatchFilter}
              onChange={(e) => setStudentBatchFilter(e.target.value)}
            >
              <option value="all">All Batches</option>
              {batchList.map((bt) => (
                <option key={bt.id} value={bt.id}>
                  {bt.name}
                </option>
              ))}
            </Select>
            <input
              type="date"
              aria-label="Filter application submission date"
              title="Application Submission Date"
              value={appliedDateFilter}
              onChange={(e) => setAppliedDateFilter(e.target.value)}
              className="h-9 px-3 rounded-lg bg-white text-xs border border-[#142238]/14"
            />
            <input
              type="date"
              aria-label="Filter absence from date"
              title="Absence From Date"
              value={dateFromFilter}
              onChange={(e) => setDateFromFilter(e.target.value)}
              className="h-9 px-3 rounded-lg bg-white text-xs border border-[#142238]/14"
            />
            <input
              type="date"
              aria-label="Filter absence to date"
              title="Absence To Date"
              value={dateToFilter}
              onChange={(e) => setDateToFilter(e.target.value)}
              className="h-9 px-3 rounded-lg bg-white text-xs border border-[#142238]/14"
            />
          </div>
        </div>

        <ResponsiveTable
          data={filteredBatches}
          keyExtractor={(row) => row.id}
          columns={columns}
          emptyState={
            <EmptyState
              icon={<ShieldCheck className="w-5 h-5" />}
              title="No matching date-range requests"
              description="Submitted student reduction ranges matching these filters will appear here."
            />
          }
          renderMobileRow={(row) => {
            const badge = batchBadge(row.status);
            return (
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-[#142238]">
                      {row.student?.full_name ?? 'Unknown Student'}
                    </p>
                    <p className="text-xs font-mono text-[#5F6B78]">
                      {row.student?.student_roll_no ?? '—'} · {row.request_code}
                    </p>
                    <p className="text-xs text-[#142238] tabular-nums mt-1">
                      {formatShortDate(row.from_date)} –{' '}
                      {formatShortDate(row.to_date)} · {row.total_days}d (
                      {formatINR(row.potential_credit_paise)})
                    </p>
                  </div>
                  <StatusBadge tone={badge.tone} label={badge.label} />
                </div>

                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    fullWidth
                    onClick={() => openBatchDetails(row)}
                  >
                    Details
                  </Button>
                  {row.status === 'pending' && (
                    <>
                      <Button
                        variant="approve"
                        size="sm"
                        fullWidth
                        onClick={() => {
                          setAdminNoteInput(row.admin_note ?? '');
                          setSingleReviewTarget({
                            batch: row,
                            decision: 'approved',
                          });
                        }}
                      >
                        Approve
                      </Button>
                      <Button
                        variant="reject"
                        size="sm"
                        fullWidth
                        onClick={() => {
                          setRejectionReason('');
                          setAdminNoteInput(row.admin_note ?? '');
                          setSingleReviewTarget({
                            batch: row,
                            decision: 'rejected',
                          });
                        }}
                      >
                        Reject
                      </Button>
                    </>
                  )}
                </div>
              </div>
            );
          }}
        />
      </div>

      {/* Legacy Pending Single-Day Requests (backward compatibility) */}
      {standaloneLegacy.length > 0 && (
        <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#142238]">
            Pending Legacy Single-Day Requests ({standaloneLegacy.length})
          </h3>
          <div className="divide-y divide-[#142238]/8">
            {standaloneLegacy.map((r) => (
              <div
                key={r.id}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div>
                  <p className="font-semibold text-[#142238]">
                    {r.student?.full_name ?? 'Student'} (
                    {r.student?.student_roll_no ?? '—'}) ·{' '}
                    {formatShortDate(r.requested_date)}
                  </p>
                  {r.reason && <p className="text-[#5F6B78]">{r.reason}</p>}
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="approve"
                    size="sm"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await reviewReductionRequestAdmin({
                          requestId: r.id,
                          decision: 'approved',
                        });
                        await onRefresh();
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Approve (+
                    {formatINR(
                      r.daily_rate_snapshot_paise ??
                        resolveFeeConfigurationForMonth(
                          feeConfigurations,
                          `${r.requested_date.slice(0, 7)}-01`
                        )?.daily_meal_price_paise ??
                        activeDailyRatePaise
                    )}
                    )
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Committee Blocked Dates Management */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2">
          <CalendarX2 className="w-4 h-4 text-[#142238]" />
          <div>
            <h3 className="text-sm font-semibold text-[#142238]">
              Committee Blackout Dates ({blockedDates.length})
            </h3>
            <p className="text-xs text-[#5F6B78]">
              Dates listed here cannot be requested by students during date-range
              submissions.
            </p>
          </div>
        </div>

        <form
          onSubmit={handleAddBlockedDate}
          className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
        >
          <div className="sm:col-span-4">
            <Input
              label="Date to Block"
              type="date"
              value={blockDateInput}
              onChange={(e) => setBlockDateInput(e.target.value)}
            />
          </div>
          <div className="sm:col-span-6">
            <Input
              label="Reason"
              placeholder="e.g., Convocation Dinner / Mandatory Mess Event"
              value={blockReasonInput}
              onChange={(e) => setBlockReasonInput(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <Button
              type="submit"
              variant="secondary"
              fullWidth
              disabled={busy}
              leftIcon={<Plus className="w-3.5 h-3.5" />}
            >
              Block
            </Button>
          </div>
        </form>

        {blockedDates.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-2">
            {blockedDates.map((bd) => (
              <div
                key={bd.blocked_date}
                className="inline-flex items-center gap-2 rounded-lg bg-[#F7F7F3] border border-[#142238]/10 px-3 py-1.5 text-xs"
              >
                <span className="font-semibold text-[#142238] tabular-nums">
                  {formatShortDate(bd.blocked_date)}
                </span>
                <span className="text-[#5F6B78]">({bd.reason})</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await removeBlockedReductionDateAdmin(bd.blocked_date);
                      await onRefresh();
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="text-[#9E342D] hover:text-[#9E342D]/80 cursor-pointer"
                  aria-label={`Unblock ${bd.blocked_date}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Full Batch Details & Internal Admin Note Modal */}
      <Modal
        open={Boolean(detailBatch)}
        onClose={() => !busy && setDetailBatch(null)}
        title={detailBatch?.request_code ?? 'Request Details'}
        subtitle={
          detailBatch
            ? `${detailBatch.student?.full_name ?? 'Student'} (${
                detailBatch.student?.student_roll_no ?? '—'
              })`
            : undefined
        }
      >
        {detailBatch && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3.5 text-xs">
              <div>
                <p className="text-[#5F6B78]">Date Range</p>
                <p className="font-semibold text-[#142238] tabular-nums">
                  {formatShortDate(detailBatch.from_date)} –{' '}
                  {formatShortDate(detailBatch.to_date)}
                </p>
              </div>
              <div>
                <p className="text-[#5F6B78]">Total Days & Potential</p>
                <p className="font-semibold text-[#245235] tabular-nums">
                  {detailBatch.total_days} days ·{' '}
                  {formatINR(detailBatch.potential_credit_paise)}
                </p>
              </div>
            </div>

            {detailBatch.reason && (
              <div className="text-xs">
                <p className="font-semibold text-[#142238]">Student Reason</p>
                <p className="text-[#5F6B78] mt-0.5">{detailBatch.reason}</p>
              </div>
            )}

            <div className="rounded-xl border border-[#142238]/10 max-h-60 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-[#F7F7F3] text-[#5F6B78]">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Date</th>
                    <th className="text-left px-3 py-2 font-medium">Status</th>
                    <th className="text-right px-3 py-2 font-medium">Date Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8">
                  {(detailBatch.dates ?? []).map((d) => (
                    <tr key={d.id}>
                      <td className="px-3 py-1.5 tabular-nums text-[#142238]">
                        {formatShortDate(d.requested_date)}
                      </td>
                      <td className="px-3 py-1.5">
                        <StatusBadge
                          tone={
                            d.status === 'approved'
                              ? 'approved'
                              : d.status === 'rejected'
                              ? 'rejected'
                              : d.status === 'cancelled'
                              ? 'posted'
                              : 'pending'
                          }
                          label={
                            d.settlement_status
                              ? `${d.status} · ${d.settlement_status.replace(/_/g, ' ')}`
                              : d.status
                          }
                        />
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        <div className="inline-flex items-center gap-1">
                          {d.status === 'pending' && (
                            <Button
                              variant="approve"
                              size="sm"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true);
                                try {
                                  await reviewReductionRequestAdmin({
                                    requestId: d.id,
                                    decision: 'approved',
                                  });
                                  await onRefresh();
                                  setDetailBatch(null);
                                  showToast({
                                    tone: 'success',
                                    title: `Approved ${formatShortDate(d.requested_date)}`,
                                  });
                                } catch (err) {
                                  showToast({
                                    tone: 'warning',
                                    title: 'Action failed',
                                    description: err instanceof Error ? err.message : 'Failed.',
                                  });
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              Approve
                            </Button>
                          )}
                          {(d.status === 'pending' || d.status === 'approved') && (
                            <Button
                              variant="reject"
                              size="sm"
                              disabled={busy}
                              onClick={async () => {
                                const reason =
                                  adminCancelReason.trim().length >= 5
                                    ? adminCancelReason.trim()
                                    : 'Cancelled by Mess Office administrator';
                                setBusy(true);
                                try {
                                  await cancelReductionDatesAdmin({
                                    requestIds: [d.id],
                                    reason,
                                  });
                                  await onRefresh();
                                  setDetailBatch(null);
                                  showToast({
                                    tone: 'info',
                                    title: `Cancelled ${formatShortDate(d.requested_date)}`,
                                  });
                                } catch (err) {
                                  showToast({
                                    tone: 'warning',
                                    title: 'Cancel failed',
                                    description: err instanceof Error ? err.message : 'Failed.',
                                  });
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              Cancel Date
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <Input
              label="Optional Admin Cancellation Reason (min 5 chars if overriding)"
              value={adminCancelReason}
              onChange={(e) => setAdminCancelReason(e.target.value)}
              placeholder="Reason for per-date cancellation / override"
            />

            {modificationHistory.filter((h) => h.batch_id === detailBatch.id).length > 0 && (
              <div className="rounded-xl border border-[#142238]/10 p-3 space-y-1.5 text-xs">
                <p className="font-semibold text-[#142238]">Audit &amp; Modification History</p>
                <div className="max-h-32 overflow-y-auto space-y-1">
                  {modificationHistory
                    .filter((h) => h.batch_id === detailBatch.id)
                    .map((h) => (
                      <div key={h.id} className="flex justify-between gap-2 text-[#5F6B78]">
                        <span>
                          <strong className="text-[#142238] capitalize">
                            {h.action_type.replace(/_/g, ' ')}
                          </strong>
                          {h.reason ? ` — ${h.reason}` : ''}
                        </span>
                        <span className="tabular-nums shrink-0">{formatShortDate(h.created_at)}</span>
                      </div>
                    ))}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <Textarea
                label="Internal Admin Note"
                rows={2}
                placeholder="Committee verification note (internal only)..."
                value={adminNoteInput}
                onChange={(e) => setAdminNoteInput(e.target.value)}
              />
              <div className="flex justify-end">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={handleSaveAdminNote}
                >
                  Save Internal Note
                </Button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Single Batch Approve / Reject Confirmation Modal */}
      <Modal
        open={Boolean(singleReviewTarget)}
        onClose={() => !busy && setSingleReviewTarget(null)}
        title={
          singleReviewTarget?.decision === 'approved'
            ? 'Approve Date-Range Reduction'
            : 'Reject Date-Range Reduction'
        }
        subtitle={
          singleReviewTarget
            ? `${singleReviewTarget.batch.request_code} · ${
                singleReviewTarget.batch.student?.full_name ?? 'Student'
              }`
            : undefined
        }
        footer={
          singleReviewTarget && (
            <>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setSingleReviewTarget(null)}
              >
                Cancel
              </Button>
              <Button
                variant={
                  singleReviewTarget.decision === 'approved'
                    ? 'approve'
                    : 'reject'
                }
                loading={busy}
                onClick={handleConfirmSingleReview}
              >
                {singleReviewTarget.decision === 'approved'
                  ? `Confirm Approval (+${formatINR(
                      singleReviewTarget.batch.potential_credit_paise
                    )})`
                  : 'Confirm Rejection'}
              </Button>
            </>
          )
        }
      >
        {singleReviewTarget && (
          <div className="space-y-4 text-xs">
            <p className="text-sm text-[#202A36]">
              {singleReviewTarget.decision === 'approved' ? (
                <>
                  Approve all{' '}
                  <strong>{singleReviewTarget.batch.total_days} dates</strong>{' '}
                  from{' '}
                  <strong>
                    {formatShortDate(singleReviewTarget.batch.from_date)}
                  </strong>{' '}
                  to{' '}
                  <strong>
                    {formatShortDate(singleReviewTarget.batch.to_date)}
                  </strong>
                  ? This creates {singleReviewTarget.batch.total_days}{' '}
                  individual{' '}
                  {formatINR(getBatchDailyRate(singleReviewTarget.batch))}{' '}
                  wallet transaction(s).
                </>
              ) : (
                <>
                  Reject{' '}
                  <strong>{singleReviewTarget.batch.request_code}</strong> (
                  {formatShortDate(singleReviewTarget.batch.from_date)} –{' '}
                  {formatShortDate(singleReviewTarget.batch.to_date)})?
                </>
              )}
            </p>
            {singleReviewTarget.decision === 'rejected' && (
              <Textarea
                label="Rejection Reason *"
                rows={3}
                placeholder="State reason clearly for student notification..."
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
              />
            )}
            <Textarea
              label="Optional Internal Admin Note"
              rows={2}
              value={adminNoteInput}
              onChange={(e) => setAdminNoteInput(e.target.value)}
            />
          </div>
        )}
      </Modal>

      {/* Bulk Approve / Reject Confirmation Modal */}
      <Modal
        open={Boolean(bulkModal)}
        onClose={() => !busy && setBulkModal(null)}
        title={
          bulkModal === 'approved'
            ? `Bulk Approve ${pendingSelectedBatches.length} Requests`
            : `Bulk Reject ${pendingSelectedBatches.length} Requests`
        }
        footer={
          <>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => setBulkModal(null)}
            >
              Cancel
            </Button>
            <Button
              variant={bulkModal === 'approved' ? 'approve' : 'reject'}
              loading={busy}
              onClick={handleConfirmBulkReview}
            >
              Confirm Bulk {bulkModal === 'approved' ? 'Approve' : 'Reject'}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
            <div className="rounded-lg bg-[#F7F7F3] border border-[#142238]/10 p-2.5">
              <span className="text-[10px] text-[#5F6B78] block">Applications</span>
              <strong className="text-sm text-[#142238]">{pendingSelectedBatches.length}</strong>
            </div>
            <div className="rounded-lg bg-[#F7F7F3] border border-[#142238]/10 p-2.5">
              <span className="text-[10px] text-[#5F6B78] block">Unique Students</span>
              <strong className="text-sm text-[#142238]">
                {new Set(pendingSelectedBatches.map((b) => b.student_id)).size}
              </strong>
            </div>
            <div className="rounded-lg bg-[#F7F7F3] border border-[#142238]/10 p-2.5">
              <span className="text-[10px] text-[#5F6B78] block">Eligible Days</span>
              <strong className="text-sm text-[#142238]">
                {pendingSelectedBatches.reduce((s, b) => s + b.total_days, 0)}
              </strong>
            </div>
            <div className="rounded-lg bg-[#EEF4EF] border border-[#9DBBA5]/50 p-2.5">
              <span className="text-[10px] text-[#245235] block">Provisional Impact</span>
              <strong className="text-sm text-[#245235]">
                {formatINR(
                  pendingSelectedBatches.reduce((s, b) => s + b.potential_credit_paise, 0)
                )}
              </strong>
            </div>
          </div>
          <p className="font-medium text-[#142238]">Selected Date Ranges:</p>
          <ul className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3 space-y-1.5 max-h-44 overflow-y-auto">
            {pendingSelectedBatches.map((b) => (
              <li key={b.id} className="flex justify-between gap-2">
                <span>
                  {b.student?.full_name ?? 'Student'} ({b.request_code}):{' '}
                  {formatShortDate(b.from_date)} – {formatShortDate(b.to_date)}
                </span>
                <span className="font-semibold tabular-nums">
                  {b.total_days}d · {formatINR(b.potential_credit_paise)}
                </span>
              </li>
            ))}
          </ul>
          {bulkModal === 'rejected' && (
            <Textarea
              label="Bulk Rejection Reason *"
              rows={2}
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
            />
          )}
        </div>
      </Modal>

      {/* Cancellation Review Modal */}
      <Modal
        open={Boolean(cancelReviewTarget)}
        onClose={() => !busy && setCancelReviewTarget(null)}
        title="Review Student Cancellation Request"
        subtitle={cancelReviewTarget?.request_code}
        footer={
          cancelReviewTarget && (
            <>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => handleCancellationDecision(false)}
              >
                Decline Cancellation
              </Button>
              <Button
                variant="reject"
                loading={busy}
                onClick={() => handleCancellationDecision(true)}
                leftIcon={<Ban className="w-4 h-4" />}
              >
                Approve Cancellation
              </Button>
            </>
          )
        }
      >
        {cancelReviewTarget && (
          <div className="space-y-3 text-xs">
            <p className="text-sm text-[#202A36]">
              <strong>{cancelReviewTarget.student?.full_name}</strong> requested
              cancellation of pending dates{' '}
              <strong>
                {formatShortDate(cancelReviewTarget.from_date)} –{' '}
                {formatShortDate(cancelReviewTarget.to_date)}
              </strong>
              .
            </p>
            {cancelReviewTarget.cancellation_reason && (
              <p className="rounded-lg bg-[#F7F7F3] p-3 text-[#5F6B78]">
                Reason: {cancelReviewTarget.cancellation_reason}
              </p>
            )}
          </div>
        )}
      </Modal>
      </>
      )}
    </div>
  );
};
