import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Bell,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  Info,
  ShieldCheck,
} from 'lucide-react';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  ResponsiveTable,
  StatusBadge,
  Textarea,
  useToast,
  type BadgeTone,
  type TableColumn,
} from '../design-system';
import {
  REDUCTION_CREDIT_PER_DAY_PAISE,
  expandDateRangeInclusive,
  formatBillingMonth,
  formatINR,
  formatShortDate,
  getCurrentIstBillingMonth,
  getCurrentIstDateString,
  getTomorrowIstDateString,
  groupDatesByCreditDestination,
  isDateEligibleForReduction,
  isDateRangeCancellable,
  isFullCalendarMonthRange,
  resolveCreditDestinationMonth,
  resolveFeeConfigurationForMonth,
} from '../domain/finance';
import {
  markStudentNotificationsRead,
  requestReductionCancellation,
  submitDateRangeReductionRequest,
} from '../services/studentService';
import type {
  MessFeeConfigurationRecord,
  ReductionBatchStatus,
  ReductionBlockedDateRecord,
  ReductionRequestBatchRecord,
  ReductionRequestRecord,
  StudentNotificationRecord,
} from '../types/portal';

function batchStatusBadge(status: ReductionBatchStatus): {
  tone: BadgeTone;
  label: string;
} {
  switch (status) {
    case 'approved':
      return { tone: 'approved', label: 'Approved' };
    case 'rejected':
      return { tone: 'rejected', label: 'Rejected' };
    case 'cancellation_requested':
      return { tone: 'demo', label: 'Cancellation Pending' };
    case 'cancelled':
      return { tone: 'posted', label: 'Cancelled' };
    default:
      return { tone: 'pending', label: 'Pending Review' };
  }
}

interface StudentReductionApplyViewProps {
  requests: ReductionRequestRecord[];
  batches: ReductionRequestBatchRecord[];
  blockedDates: ReductionBlockedDateRecord[];
  feeConfigurations?: MessFeeConfigurationRecord[];
  rulesVersion: string;
  rulesSummary: string;
  onSubmitted: () => Promise<void>;
  onNavigateToApplications: () => void;
}

export const StudentReductionApplyView: React.FC<
  StudentReductionApplyViewProps
> = ({
  requests,
  batches,
  blockedDates,
  feeConfigurations = [],
  rulesVersion,
  rulesSummary,
  onSubmitted,
  onNavigateToApplications,
}) => {
  const { showToast } = useToast();
  const todayIst = getCurrentIstDateString();
  const tomorrowIst = getTomorrowIstDateString();
  const currentMonth = getCurrentIstBillingMonth();

  const [fromDate, setFromDate] = useState<string>(tomorrowIst);
  const [toDate, setToDate] = useState<string>(tomorrowIst);
  const [reason, setReason] = useState<string>('');
  const [rulesConfirmed, setRulesConfirmed] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);

  const [submittedReceipt, setSubmittedReceipt] = useState<{
    batch: ReductionRequestBatchRecord;
    dates: ReductionRequestRecord[];
  } | null>(null);

  // Calendar browser month (YYYY-MM)
  const [calendarMonth, setCalendarMonth] = useState<string>(() =>
    tomorrowIst.slice(0, 7)
  );

  // Lookup existing non-cancelled requests and blocked dates by ISO date
  const requestByDate = useMemo(() => {
    const map = new Map<string, ReductionRequestRecord>();
    for (const r of requests) {
      if (r.status !== 'cancelled') {
        map.set(r.requested_date, r);
      }
    }
    return map;
  }, [requests]);

  const blockedByDate = useMemo(() => {
    const map = new Map<string, ReductionBlockedDateRecord>();
    for (const b of blockedDates) {
      map.set(b.blocked_date, b);
    }
    return map;
  }, [blockedDates]);

  // Resolve daily credit rate dynamically for each requested date
  const getDailyRateForDate = useMemo(() => {
    return (dateIso: string): number => {
      const monthIso = `${dateIso.slice(0, 7)}-01`;
      return (
        resolveFeeConfigurationForMonth(feeConfigurations, monthIso)
          ?.daily_meal_price_paise ?? REDUCTION_CREDIT_PER_DAY_PAISE
      );
    };
  }, [feeConfigurations]);

  const activeDailyRatePaise = useMemo(
    () => getDailyRateForDate(fromDate || todayIst),
    [getDailyRateForDate, fromDate, todayIst]
  );

  // Upcoming approved reduction summary + current month approved count
  const upcomingSummary = useMemo(() => {
    const currentMonthApprovedRows = requests.filter(
      (r) =>
        r.status === 'approved' &&
        `${r.requested_date.slice(0, 7)}-01` === currentMonth
    );
    const currentMonthApproved = currentMonthApprovedRows.length;
    const currentMonthApprovedCreditPaise = currentMonthApprovedRows.reduce(
      (sum, r) =>
        sum + (r.daily_rate_snapshot_paise ?? getDailyRateForDate(r.requested_date)),
      0
    );

    const upcomingBatch = [...batches]
      .filter((b) => b.status === 'approved' && b.to_date >= todayIst)
      .sort((a, b) => a.from_date.localeCompare(b.from_date))[0];

    const nextSingleDate = [...requests]
      .filter((r) => r.status === 'approved' && r.requested_date >= todayIst)
      .sort((a, b) => a.requested_date.localeCompare(b.requested_date))[0];

    return {
      currentMonthApproved,
      currentMonthApprovedCreditPaise,
      nextPeriodLabel: upcomingBatch
        ? upcomingBatch.from_date === upcomingBatch.to_date
          ? formatShortDate(upcomingBatch.from_date)
          : `${formatShortDate(upcomingBatch.from_date)} – ${formatShortDate(
              upcomingBatch.to_date
            )} (${upcomingBatch.total_days} days)`
        : nextSingleDate
        ? formatShortDate(nextSingleDate.requested_date)
        : null,
    };
  }, [requests, batches, currentMonth, todayIst]);

  // Expanded selected date range & live conflict/eligibility validation
  const rangeAnalysis = useMemo(() => {
    const expanded = expandDateRangeInclusive(fromDate, toDate);
    const conflictDates: string[] = [];
    const blockedInRange: string[] = [];
    const ineligiblePastDates: string[] = [];

    for (const d of expanded) {
      if (!isDateEligibleForReduction(d)) {
        ineligiblePastDates.push(d);
      }
      if (requestByDate.has(d)) {
        conflictDates.push(d);
      }
      if (blockedByDate.has(d)) {
        blockedInRange.push(d);
      }
    }

    const validOrder = Boolean(fromDate && toDate && toDate >= fromDate);
    const exceedsMax = validOrder && expanded.length === 0;
    const allocations = groupDatesByCreditDestination(
      expanded,
      getDailyRateForDate
    );
    const potentialCreditPaise = expanded.reduce(
      (sum, d) => sum + getDailyRateForDate(d),
      0
    );

    const hasIssue =
      !validOrder ||
      exceedsMax ||
      expanded.length === 0 ||
      ineligiblePastDates.length > 0 ||
      conflictDates.length > 0 ||
      blockedInRange.length > 0;

    return {
      expanded,
      validOrder,
      exceedsMax,
      ineligiblePastDates,
      conflictDates,
      blockedInRange,
      allocations,
      potentialCreditPaise,
      hasIssue,
    };
  }, [fromDate, toDate, requestByDate, blockedByDate, getDailyRateForDate]);

  // Calendar month days generator
  const calendarGrid = useMemo(() => {
    const [year, month] = calendarMonth.split('-').map(Number);
    const firstDay = new Date(Date.UTC(year, month - 1, 1));
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const firstIsoDow = firstDay.getUTCDay() === 0 ? 7 : firstDay.getUTCDay(); // 1=Mon..7=Sun

    const cells: ({ dateIso: string; dayNum: number } | null)[] = [];
    for (let pad = 1; pad < firstIsoDow; pad++) {
      cells.push(null);
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const dateIso = `${year}-${String(month).padStart(2, '0')}-${String(
        d
      ).padStart(2, '0')}`;
      cells.push({ dateIso, dayNum: d });
    }
    return cells;
  }, [calendarMonth]);

  const shiftCalendarMonth = (deltaMonths: number) => {
    const [y, m] = calendarMonth.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
    setCalendarMonth(dt.toISOString().slice(0, 7));
  };

  const handleCalendarDayClick = (dateIso: string) => {
    if (
      !isDateEligibleForReduction(dateIso) ||
      requestByDate.has(dateIso) ||
      blockedByDate.has(dateIso)
    ) {
      return;
    }

    setFormError(null);
    if (!fromDate || (fromDate && toDate && fromDate !== toDate)) {
      setFromDate(dateIso);
      setToDate(dateIso);
    } else if (dateIso < fromDate) {
      setFromDate(dateIso);
      setToDate(fromDate);
    } else {
      setToDate(dateIso);
    }
  };

  const handleOpenConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!rangeAnalysis.validOrder) {
      setFormError('To Date cannot be earlier than From Date.');
      return;
    }
    if (rangeAnalysis.exceedsMax) {
      setFormError(
        'A single reduction request cannot exceed 31 days.'
      );
      return;
    }
    if (rangeAnalysis.ineligiblePastDates.length > 0) {
      setFormError(
        `Advance notice required (11:59 PM IST preceding day): ${rangeAnalysis.ineligiblePastDates
          .map(formatShortDate)
          .join(', ')} cannot be requested.`
      );
      return;
    }
    if (rangeAnalysis.blockedInRange.length > 0) {
      setFormError(
        `Committee-blocked dates in selected range: ${rangeAnalysis.blockedInRange
          .map(formatShortDate)
          .join(', ')}.`
      );
      return;
    }
    if (rangeAnalysis.conflictDates.length > 0) {
      setFormError(
        `Duplicate date conflict — you already have existing requests for: ${rangeAnalysis.conflictDates
          .map(formatShortDate)
          .join(', ')}. Please choose a non-overlapping range.`
      );
      return;
    }

    setConfirmOpen(true);
  };

  const handleSubmitConfirmed = async () => {
    if (!rulesConfirmed) {
      setFormError(
        'Please confirm that you will not consume meals and agree to the mess reduction rules.'
      );
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      const result = await submitDateRangeReductionRequest({
        fromDate,
        toDate,
        reason,
        rulesVersion,
        rulesAccepted: rulesConfirmed,
      });
      setConfirmOpen(false);
      setReason('');
      setRulesConfirmed(false);
      setSubmittedReceipt(result);
      await onSubmitted();
      showToast({
        tone: 'success',
        title: `Reduction submitted (${result.batch.request_code})`,
        description: `${result.batch.total_days} day(s) queued for Mess Committee verification.`,
      });
    } catch (err) {
      setConfirmOpen(false);
      const msg =
        err instanceof Error
          ? err.message
          : 'Unable to submit mess reduction request.';
      setFormError(msg);
      showToast({
        tone: 'warning',
        title: 'Submission rejected',
        description: msg,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const selectedSet = useMemo(
    () => new Set(rangeAnalysis.expanded),
    [rangeAnalysis.expanded]
  );

  const isFullMonthSelection = isFullCalendarMonthRange(fromDate, toDate);

  const handleSelectNextFullMonth = () => {
    const [cy, cm] = currentMonth.split('-').map(Number);
    const nextMonthStart = new Date(Date.UTC(cy, cm, 1));
    const ny = nextMonthStart.getUTCFullYear();
    const nm = nextMonthStart.getUTCMonth() + 1;
    const lastDay = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
    const fullFrom = `${ny}-${String(nm).padStart(2, '0')}-01`;
    const fullTo = `${ny}-${String(nm).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    setFromDate(fullFrom);
    setToDate(fullTo);
    setFormError(null);
  };

  return (
    <div className="space-y-6">
      {/* B. Upcoming Reduction Summary Strip */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 flex items-center justify-between gap-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
              Next Approved Reduction Period
            </p>
            <p className="mt-1.5 text-base font-semibold text-[#142238]">
              {upcomingSummary.nextPeriodLabel ?? 'No upcoming approved period'}
            </p>
          </div>
          <StatusBadge
            tone={upcomingSummary.nextPeriodLabel ? 'approved' : 'posted'}
            label={upcomingSummary.nextPeriodLabel ? 'Scheduled' : 'None'}
          />
        </div>

        <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 flex items-center justify-between gap-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
              Approved Days ({formatBillingMonth(currentMonth)})
            </p>
            <p className="mt-1.5 font-editorial text-2xl text-[#245235] tabular-nums">
              {upcomingSummary.currentMonthApproved} day
              {upcomingSummary.currentMonthApproved === 1 ? '' : 's'} · +
              {formatINR(upcomingSummary.currentMonthApprovedCreditPaise)}
            </p>
          </div>
          <span className="text-xs text-[#5F6B78] text-right">
            Credits next month
          </span>
        </div>
      </div>

      {/* Submission Confirmation Card */}
      {submittedReceipt && (
        <div className="rounded-2xl bg-[#EEF4EF] border border-[#9DBBA5] p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-[#245235] shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-semibold text-[#142238]">
                  Request Submitted — {submittedReceipt.batch.request_code}
                </p>
                <p className="text-xs text-[#245235] mt-0.5 tabular-nums">
                  Submitted {formatShortDate(submittedReceipt.batch.submitted_at)}{' '}
                  · {submittedReceipt.batch.total_days} day(s) (
                  {formatShortDate(submittedReceipt.batch.from_date)} –{' '}
                  {formatShortDate(submittedReceipt.batch.to_date)})
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <StatusBadge tone="pending" label="Pending Approval" />
              <Button
                variant="secondary"
                size="sm"
                onClick={onNavigateToApplications}
              >
                View in History
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {submittedReceipt.dates.map((d) => (
              <span
                key={d.id}
                className="px-2.5 py-1 rounded-lg bg-white border border-[#9DBBA5]/60 text-[11px] font-medium text-[#142238] tabular-nums"
              >
                {formatShortDate(d.requested_date)} · Pending
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Main Split: From–To Date Range Form + Interactive Reduction Calendar */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-2xl bg-white border border-[#142238]/10 p-6 sm:p-7 space-y-5">
          <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#142238]/8">
            <div>
              <h2 className="font-editorial text-2xl font-medium text-[#142238]">
                Apply for Mess Reduction (Date Range)
              </h2>
              <p className="text-xs text-[#5F6B78] mt-1">
                Mandatory 1-day advance rule: deadline 11:59 PM IST before From
                Date.
              </p>
            </div>
            <StatusBadge
              tone="pending"
              label={`${formatINR(activeDailyRatePaise)} / Approved Day`}
            />
          </div>

          {formError && (
            <div
              role="alert"
              className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium leading-relaxed"
            >
              {formError}
            </div>
          )}

          <form onSubmit={handleOpenConfirm} noValidate className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 px-3.5 py-2.5 text-xs">
              <span className="text-[#34465D]">
                Need a full-month food component opt-out? Select the entire next
                calendar month in one click.
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleSelectNextFullMonth}
              >
                Select Full Next Month
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="From Date (IST) *"
                type="date"
                min={tomorrowIst}
                value={fromDate}
                onChange={(e) => {
                  const val = e.target.value;
                  setFromDate(val);
                  if (!toDate || val > toDate) setToDate(val);
                  setFormError(null);
                }}
              />
              <Input
                label="To Date (IST) *"
                type="date"
                min={fromDate || tomorrowIst}
                value={toDate}
                onChange={(e) => {
                  setToDate(e.target.value);
                  setFormError(null);
                }}
              />
            </div>

            {/* Conflict Warning */}
            {rangeAnalysis.conflictDates.length > 0 && (
              <div className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 p-3.5 text-xs text-[#6F5524] flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">
                    Overlapping Dates Detected ({rangeAnalysis.conflictDates.length})
                  </p>
                  <p className="mt-0.5">
                    Existing request(s) found for:{' '}
                    <span className="font-medium">
                      {rangeAnalysis.conflictDates
                        .map(formatShortDate)
                        .join(', ')}
                    </span>
                    . Adjust From/To Date to remove duplicates.
                  </p>
                </div>
              </div>
            )}

            {/* Expanded Range Summary Preview */}
            {rangeAnalysis.validOrder && rangeAnalysis.expanded.length > 0 && (
              <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#142238]/8">
                  <span className="font-semibold text-[#142238]">
                    Selected Date Range Summary
                  </span>
                  <span className="font-semibold text-[#245235] tabular-nums">
                    {rangeAnalysis.expanded.length} day(s) · Estimated{' '}
                    {formatINR(rangeAnalysis.potentialCreditPaise)}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[#5F6B78]">
                  <div>
                    <p>From Date</p>
                    <p className="font-medium text-[#142238] tabular-nums">
                      {formatShortDate(fromDate)}
                    </p>
                  </div>
                  <div>
                    <p>To Date</p>
                    <p className="font-medium text-[#142238] tabular-nums">
                      {formatShortDate(toDate)}
                    </p>
                  </div>
                  <div>
                    <p>Estimated Credit ({formatINR(activeDailyRatePaise)}/day)</p>
                    <p className="font-medium text-[#245235] tabular-nums">
                      {formatINR(rangeAnalysis.potentialCreditPaise)}
                    </p>
                  </div>
                </div>

                <div className="space-y-1 text-[#34465D]">
                  {isFullMonthSelection ? (
                    <div className="rounded-lg bg-[#EEF4EF] border border-[#9DBBA5]/60 p-3 space-y-1 text-[#245235]">
                      <p className="font-semibold text-[#142238]">
                        Full-Month Food Component Opt-Out (
                        {formatBillingMonth(`${fromDate.slice(0, 7)}-01`)})
                      </p>
                      <p>
                        Approving all calendar days waives the normal base food
                        wallet for that month and offsets your compulsory fixed
                        charges using eligible reduction credits ({' '}
                        {formatINR(rangeAnalysis.potentialCreditPaise)} max
                        before attendance adjustments). Any credit above your
                        fixed charge carries forward indefinitely.
                      </p>
                    </div>
                  ) : (
                    <>
                      <p className="font-medium text-[#142238]">
                        Target Credit Allocation (After Committee Approval):
                      </p>
                      {rangeAnalysis.allocations.map((alloc) => (
                        <p key={alloc.destinationMonth} className="tabular-nums">
                          • {alloc.dayCount} day(s) →{' '}
                          <strong>
                            {formatBillingMonth(alloc.destinationMonth)} Food
                            Wallet
                          </strong>{' '}
                          ({formatINR(alloc.creditPaise)} estimated)
                        </p>
                      ))}
                      <p className="text-[11px] text-[#5F6B78] pt-1">
                        Estimated potential credit only. Credits are awarded
                        only after committee approval and never reduce
                        compulsory fixed charges or the monthly fee payable.
                      </p>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5 pt-1">
                  {rangeAnalysis.expanded.map((d) => {
                    const isConflict = requestByDate.has(d);
                    const isBlocked = blockedByDate.has(d);
                    return (
                      <span
                        key={d}
                        className={[
                          'px-2 py-0.5 rounded-md text-[11px] tabular-nums border',
                          isConflict || isBlocked
                            ? 'bg-[#FDF2F1] text-[#9E342D] border-[#9E342D]/30 font-semibold'
                            : 'bg-white text-[#142238] border-[#142238]/12',
                        ].join(' ')}
                      >
                        {formatShortDate(d)}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            <Textarea
              id="reduction-reason-range"
              label="Reason for Absence (Optional)"
              rows={2}
              maxLength={400}
              placeholder="e.g., Academic conference travel, internship, or home visit"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setFormError(null);
              }}
            />

            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              disabled={rangeAnalysis.hasIssue}
            >
              Review Request Summary ({rangeAnalysis.expanded.length || 0} Day
              {rangeAnalysis.expanded.length === 1 ? '' : 's'})
            </Button>
          </form>
        </div>

        {/* A. Interactive Reduction Calendar */}
        <div className="lg:col-span-5 space-y-4">
          <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-sm font-semibold text-[#142238]">
                  Reduction Calendar
                </p>
                <p className="text-[11px] text-[#5F6B78]">
                  Click eligible future dates to set From / To range.
                </p>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => shiftCalendarMonth(-1)}
                  className="p-1.5 rounded-lg hover:bg-[#F7F7F3] text-[#142238] cursor-pointer"
                  aria-label="Previous calendar month"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-xs font-semibold text-[#142238] min-w-[110px] text-center">
                  {formatBillingMonth(`${calendarMonth}-01`)}
                </span>
                <button
                  type="button"
                  onClick={() => shiftCalendarMonth(1)}
                  className="p-1.5 rounded-lg hover:bg-[#F7F7F3] text-[#142238] cursor-pointer"
                  aria-label="Next calendar month"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold uppercase text-[#5F6B78]">
              {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((wd) => (
                <div key={wd} className="py-1">
                  {wd}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1.5">
              {calendarGrid.map((cell, idx) => {
                if (!cell) return <div key={`empty-${idx}`} />;
                const existing = requestByDate.get(cell.dateIso);
                const blocked = blockedByDate.get(cell.dateIso);
                const eligible = isDateEligibleForReduction(cell.dateIso);
                const isSelected = selectedSet.has(cell.dateIso);
                const disabled = !eligible || Boolean(existing) || Boolean(blocked);

                let cellStyle =
                  'bg-[#F7F7F3] text-[#142238] border-[#142238]/10 hover:border-[#142238]/40';
                if (!eligible) {
                  cellStyle =
                    'bg-white text-[#5F6B78]/40 border-transparent cursor-not-allowed';
                } else if (existing?.status === 'approved') {
                  cellStyle =
                    'bg-[#EEF4EF] text-[#245235] border-[#9DBBA5] font-semibold cursor-not-allowed';
                } else if (existing?.status === 'pending') {
                  cellStyle =
                    'bg-[#F9F3E6] text-[#6F5524] border-[#C8AD7F] font-semibold cursor-not-allowed';
                } else if (existing?.status === 'rejected') {
                  cellStyle =
                    'bg-[#FDF2F1] text-[#9E342D] border-[#9E342D]/35 font-semibold cursor-not-allowed';
                } else if (blocked) {
                  cellStyle =
                    'bg-[#F0F2F5] text-[#34465D] border-[#34465D]/30 cursor-not-allowed line-through';
                } else if (isSelected) {
                  cellStyle =
                    'bg-[#142238] text-white border-[#142238] font-semibold';
                }

                return (
                  <button
                    key={cell.dateIso}
                    type="button"
                    disabled={disabled}
                    onClick={() => handleCalendarDayClick(cell.dateIso)}
                    title={
                      existing
                        ? `${formatShortDate(cell.dateIso)}: Already ${existing.status}`
                        : blocked
                        ? `Blocked: ${blocked.reason}`
                        : cell.dateIso
                    }
                    className={[
                      'h-9 rounded-lg border text-xs tabular-nums transition-colors flex flex-col items-center justify-center',
                      disabled ? '' : 'cursor-pointer',
                      cellStyle,
                    ].join(' ')}
                  >
                    <span>{cell.dayNum}</span>
                  </button>
                );
              })}
            </div>

            <div className="pt-3 border-t border-[#142238]/8 flex flex-wrap gap-3 text-[11px] text-[#5F6B78]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#142238]" />
                Selected
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#EEF4EF] border border-[#9DBBA5]" />
                Approved
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#F9F3E6] border border-[#C8AD7F]" />
                Pending
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#FDF2F1] border border-[#9E342D]/40" />
                Rejected
              </span>
            </div>
          </div>

          <div className="rounded-2xl bg-[#142238] text-white p-5 space-y-2.5 text-xs text-white/80 leading-relaxed">
            <div className="flex items-center gap-2 text-[#C8AD7F] font-semibold uppercase tracking-wider text-[11px]">
              <ShieldCheck className="w-4 h-4" />
              <span>Rules Summary (v{rulesVersion})</span>
            </div>
            <p>{rulesSummary}</p>
          </div>
        </div>
      </div>

      {/* Confirmation Summary Modal before Submission */}
      <Modal
        open={confirmOpen}
        onClose={() => !submitting && setConfirmOpen(false)}
        title="Reduction Request Summary"
        subtitle="Verify all dates and accept the mess reduction rules before submitting"
        footer={
          <>
            <Button
              variant="secondary"
              disabled={submitting}
              onClick={() => setConfirmOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={submitting}
              disabled={!rulesConfirmed}
              onClick={handleSubmitConfirmed}
            >
              Submit Reduction Request
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-[#5F6B78]">From Date</span>
              <span className="font-semibold text-[#142238] tabular-nums">
                {formatShortDate(fromDate)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#5F6B78]">To Date</span>
              <span className="font-semibold text-[#142238] tabular-nums">
                {formatShortDate(toDate)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#5F6B78]">Total Days</span>
              <span className="font-semibold text-[#142238] tabular-nums">
                {rangeAnalysis.expanded.length}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#5F6B78]">Credit per Day</span>
              <span className="font-medium text-[#142238] tabular-nums">
                {formatINR(activeDailyRatePaise)}
              </span>
            </div>
            <div className="flex justify-between pt-2 border-t border-[#142238]/10">
              <span className="font-semibold text-[#142238]">
                Estimated Potential Credit
              </span>
              <span className="font-semibold text-[#245235] tabular-nums">
                {formatINR(rangeAnalysis.potentialCreditPaise)}
              </span>
            </div>
            <div className="pt-1 text-[#5F6B78]">
              Credit Allocation:{' '}
              <strong className="text-[#142238]">
                {rangeAnalysis.allocations
                  .map((a) => `${formatBillingMonth(a.destinationMonth)} Food Wallet`)
                  .join(' & ')}
              </strong>{' '}
              (after committee approval)
            </div>
          </div>

          <label className="flex items-start gap-2.5 text-xs text-[#202A36] cursor-pointer select-none rounded-xl bg-white border border-[#142238]/12 p-3.5">
            <input
              type="checkbox"
              checked={rulesConfirmed}
              onChange={(e) => setRulesConfirmed(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-[#142238]/30 text-[#142238]"
            />
            <span className="leading-relaxed">
              I confirm that I will not consume meals at the mess on the
              selected dates and agree to the mess reduction rules.
            </span>
          </label>
        </div>
      </Modal>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Student Reduction History & Notifications View (`My Applications` tab)
// ---------------------------------------------------------------------------

interface StudentApplicationsHistoryViewProps {
  requests: ReductionRequestRecord[];
  batches: ReductionRequestBatchRecord[];
  notifications: StudentNotificationRecord[];
  feeConfigurations?: MessFeeConfigurationRecord[];
  onRefresh: () => Promise<void>;
  onApplyNow: () => void;
}

export const StudentApplicationsHistoryView: React.FC<
  StudentApplicationsHistoryViewProps
> = ({
  requests,
  batches,
  notifications,
  feeConfigurations = [],
  onRefresh,
  onApplyNow,
}) => {
  const { showToast } = useToast();
  const [selectedBatch, setSelectedBatch] =
    useState<ReductionRequestBatchRecord | null>(null);
  const [cancelTarget, setCancelTarget] =
    useState<ReductionRequestBatchRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  const getDailyRateForDate = useMemo(() => {
    return (dateIso: string): number => {
      const monthIso = `${dateIso.slice(0, 7)}-01`;
      return (
        resolveFeeConfigurationForMonth(feeConfigurations, monthIso)
          ?.daily_meal_price_paise ?? REDUCTION_CREDIT_PER_DAY_PAISE
      );
    };
  }, [feeConfigurations]);

  const activeDailyRatePaise = useMemo(
    () => getDailyRateForDate(getCurrentIstDateString()),
    [getDailyRateForDate]
  );

  const metrics = useMemo(() => {
    const activeRows = requests.filter((r) => r.status !== 'cancelled');
    const approved = activeRows.filter((r) => r.status === 'approved');
    const pending = activeRows.filter((r) => r.status === 'pending');
    const rejected = activeRows.filter((r) => r.status === 'rejected');
    const creditsPaise = approved.reduce(
      (sum, r) =>
        sum + (r.daily_rate_snapshot_paise ?? getDailyRateForDate(r.requested_date)),
      0
    );

    const allocMonths = Array.from(
      new Set(approved.map((r) => resolveCreditDestinationMonth(r.requested_date)))
    )
      .sort()
      .map(formatBillingMonth);

    return {
      totalDates: activeRows.length,
      approvedCount: approved.length,
      pendingCount: pending.length,
      rejectedCount: rejected.length,
      creditsPaise,
      allocMonths,
    };
  }, [requests, getDailyRateForDate]);

  const unreadNotifs = useMemo(
    () => notifications.filter((n) => !n.is_read),
    [notifications]
  );

  const handleMarkAllRead = async () => {
    await markStudentNotificationsRead(unreadNotifs.map((n) => n.id));
    await onRefresh();
  };

  const handleConfirmCancellation = async () => {
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      await requestReductionCancellation({
        batchId: cancelTarget.id,
        reason: cancelReason,
      });
      setCancelTarget(null);
      setCancelReason('');
      setSelectedBatch(null);
      await onRefresh();
      showToast({
        tone: 'info',
        title: 'Cancellation request submitted',
        description:
          'Your cancellation request is pending Mess Committee approval.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Cancellation failed',
        description:
          err instanceof Error
            ? err.message
            : 'Unable to request cancellation.',
      });
    } finally {
      setCancelling(false);
    }
  };

  const legacyStandaloneRequests = useMemo(
    () => requests.filter((r) => !r.batch_id),
    [requests]
  );

  const batchColumns: TableColumn<ReductionRequestBatchRecord>[] = [
    {
      key: 'code',
      header: 'Request ID',
      render: (row) => (
        <div>
          <p className="font-mono text-xs font-semibold text-[#142238]">
            {row.request_code}
          </p>
          <p className="text-[11px] text-[#5F6B78] tabular-nums">
            {formatShortDate(row.submitted_at)}
          </p>
        </div>
      ),
    },
    {
      key: 'range',
      header: 'Date Range',
      render: (row) => (
        <div>
          <p className="text-sm font-medium text-[#142238] tabular-nums">
            {formatShortDate(row.from_date)} – {formatShortDate(row.to_date)}
          </p>
          {row.reason && (
            <p className="text-xs text-[#5F6B78] mt-0.5 truncate max-w-xs">
              {row.reason}
            </p>
          )}
        </div>
      ),
    },
    {
      key: 'days',
      header: 'Days / Potential',
      render: (row) => (
        <div className="text-xs tabular-nums">
          <p className="font-semibold text-[#142238]">
            {row.total_days} day{row.total_days === 1 ? '' : 's'}
          </p>
          <p className="text-[#245235]">{formatINR(row.potential_credit_paise)}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => {
        const badge = batchStatusBadge(row.status);
        return <StatusBadge tone={badge.tone} label={badge.label} />;
      },
    },
    {
      key: 'actions',
      header: 'Details',
      align: 'right',
      render: (row) => (
        <div className="inline-flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSelectedBatch(row)}
            leftIcon={<Eye className="w-3.5 h-3.5" />}
          >
            View
          </Button>
          {isDateRangeCancellable(row.status, row.from_date) && (
            <Button
              variant="reject"
              size="sm"
              onClick={() => {
                setCancelReason('');
                setCancelTarget(row);
              }}
            >
              Cancel
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Reduction History KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
        <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
            Dates Requested
          </p>
          <p className="mt-1 font-editorial text-2xl text-[#142238] tabular-nums">
            {metrics.totalDates}
          </p>
        </div>
        <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
            Approved
          </p>
          <p className="mt-1 font-editorial text-2xl text-[#245235] tabular-nums">
            {metrics.approvedCount}
          </p>
        </div>
        <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
            Pending
          </p>
          <p className="mt-1 font-editorial text-2xl text-[#8A6727] tabular-nums">
            {metrics.pendingCount}
          </p>
        </div>
        <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
            Rejected
          </p>
          <p className="mt-1 font-editorial text-2xl text-[#9E342D] tabular-nums">
            {metrics.rejectedCount}
          </p>
        </div>
        <div className="col-span-2 lg:col-span-1 rounded-xl bg-[#142238] text-white p-4">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#9DBBA5] font-medium">
            Credits Earned
          </p>
          <p className="mt-1 font-editorial text-2xl text-white tabular-nums">
            {formatINR(metrics.creditsPaise)}
          </p>
          <p className="text-[11px] text-white/65 truncate mt-0.5">
            {metrics.allocMonths.length > 0
              ? metrics.allocMonths.join(', ')
              : 'Pending approval'}
          </p>
        </div>
      </div>

      {/* Notifications Feed */}
      {notifications.length > 0 && (
        <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#142238]" />
              <h3 className="text-sm font-semibold text-[#142238]">
                Status Updates &amp; Notifications
              </h3>
              {unreadNotifs.length > 0 && (
                <StatusBadge
                  tone="pending"
                  label={`${unreadNotifs.length} Unread`}
                />
              )}
            </div>
            {unreadNotifs.length > 0 && (
              <Button variant="ghost" size="sm" onClick={handleMarkAllRead}>
                Mark all read
              </Button>
            )}
          </div>
          <ul className="divide-y divide-[#142238]/[0.07]">
            {notifications.slice(0, 5).map((n) => (
              <li
                key={n.id}
                className={[
                  'py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs',
                  n.is_read ? 'opacity-75' : '',
                ].join(' ')}
              >
                <div>
                  <p className="font-semibold text-[#142238]">{n.title}</p>
                  <p className="text-[#5F6B78]">{n.message}</p>
                </div>
                <span className="text-[#5F6B78] tabular-nums shrink-0">
                  {formatShortDate(n.created_at)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Date-Range Reduction Requests */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#142238]">
              Reduction Applications ({batches.length})
            </h2>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Select a request to inspect individual date statuses and earned
              credits.
            </p>
          </div>
          <Button variant="primary" size="sm" onClick={onApplyNow}>
            New Date Range
          </Button>
        </div>

        <ResponsiveTable
          data={batches}
          keyExtractor={(row) => row.id}
          columns={batchColumns}
          emptyState={
            <EmptyState
              icon={<Calendar className="w-5 h-5" />}
              title="No date-range reduction requests yet"
              description={`Apply at least one calendar day before your absence to earn ${formatINR(
                activeDailyRatePaise
              )}/day toward next month's food wallet upon committee approval.`}
              action={
                <Button variant="primary" size="sm" onClick={onApplyNow}>
                  Apply for Mess Reduction
                </Button>
              }
            />
          }
          renderMobileRow={(row) => {
            const badge = batchStatusBadge(row.status);
            return (
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs font-semibold text-[#142238]">
                      {row.request_code}
                    </p>
                    <p className="text-sm font-medium text-[#142238] tabular-nums mt-0.5">
                      {formatShortDate(row.from_date)} –{' '}
                      {formatShortDate(row.to_date)} ({row.total_days}d)
                    </p>
                  </div>
                  <StatusBadge tone={badge.tone} label={badge.label} />
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    fullWidth
                    onClick={() => setSelectedBatch(row)}
                  >
                    Inspect Dates
                  </Button>
                  {isDateRangeCancellable(row.status, row.from_date) && (
                    <Button
                      variant="reject"
                      size="sm"
                      fullWidth
                      onClick={() => {
                        setCancelReason('');
                        setCancelTarget(row);
                      }}
                    >
                      Cancel
                    </Button>
                  )}
                </div>
              </div>
            );
          }}
        />
      </div>

      {/* Legacy Single-Day Records (if any pre-upgrade rows exist without batch_id) */}
      {legacyStandaloneRequests.length > 0 && (
        <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#142238]">
            Previous Single-Day Reduction Entries ({legacyStandaloneRequests.length})
          </h3>
          <div className="divide-y divide-[#142238]/[0.07]">
            {legacyStandaloneRequests.map((r) => (
              <div
                key={r.id}
                className="py-2.5 flex items-center justify-between gap-3 text-xs"
              >
                <div>
                  <span className="font-semibold text-[#142238] tabular-nums">
                    {formatShortDate(r.requested_date)}
                  </span>
                  {r.reason && (
                    <span className="text-[#5F6B78]"> · {r.reason}</span>
                  )}
                </div>
                <StatusBadge
                  tone={
                    r.status === 'approved'
                      ? 'approved'
                      : r.status === 'rejected'
                      ? 'rejected'
                      : 'pending'
                  }
                  label={
                    r.status === 'approved'
                      ? `Approved (+${formatINR(
                          r.daily_rate_snapshot_paise ??
                            getDailyRateForDate(r.requested_date)
                        )})`
                      : r.status === 'rejected'
                      ? 'Rejected'
                      : 'Pending'
                  }
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Batch Detail Modal showing Individual Date Status & Credit Breakdown */}
      <Modal
        open={Boolean(selectedBatch)}
        onClose={() => setSelectedBatch(null)}
        title={selectedBatch?.request_code ?? 'Request Details'}
        subtitle={
          selectedBatch
            ? `${formatShortDate(selectedBatch.from_date)} – ${formatShortDate(
                selectedBatch.to_date
              )} · Submitted ${formatShortDate(selectedBatch.submitted_at)}`
            : undefined
        }
      >
        {selectedBatch && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs text-[#5F6B78]">Overall Status</span>
              <StatusBadge
                tone={batchStatusBadge(selectedBatch.status).tone}
                label={batchStatusBadge(selectedBatch.status).label}
              />
            </div>

            {selectedBatch.rejection_reason && (
              <div className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/20 p-3 text-xs text-[#9E342D]">
                <strong>Rejection Reason:</strong>{' '}
                {selectedBatch.rejection_reason}
              </div>
            )}

            <div className="rounded-xl border border-[#142238]/10 overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-[#F7F7F3] text-[#5F6B78]">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Date</th>
                    <th className="text-left px-3 py-2 font-medium">Status</th>
                    <th className="text-right px-3 py-2 font-medium">Credit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8">
                  {(selectedBatch.dates ?? []).map((d) => (
                    <tr key={d.id}>
                      <td className="px-3 py-2 font-medium text-[#142238] tabular-nums">
                        {formatShortDate(d.requested_date)}
                      </td>
                      <td className="px-3 py-2">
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
                          label={d.status}
                        />
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums font-medium">
                        {d.status === 'approved'
                          ? formatINR(
                              d.daily_rate_snapshot_paise ??
                                getDailyRateForDate(d.requested_date)
                            )
                          : d.status === 'rejected'
                          ? '₹0'
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center gap-2 text-[11px] text-[#5F6B78]">
              <Info className="w-3.5 h-3.5 shrink-0" />
              <span>
                Approved dates credit their configured daily rate (currently{' '}
                {formatINR(activeDailyRatePaise)}/day) to the following calendar
                month&apos;s food wallet.
              </span>
            </div>
          </div>
        )}
      </Modal>

      {/* Request Cancellation Confirmation Modal */}
      <Modal
        open={Boolean(cancelTarget)}
        onClose={() => !cancelling && setCancelTarget(null)}
        title="Request Reduction Cancellation"
        subtitle={
          cancelTarget
            ? `${cancelTarget.request_code} · ${formatShortDate(
                cancelTarget.from_date
              )} – ${formatShortDate(cancelTarget.to_date)}`
            : undefined
        }
        footer={
          cancelTarget && (
            <>
              <Button
                variant="secondary"
                disabled={cancelling}
                onClick={() => setCancelTarget(null)}
              >
                Keep Request
              </Button>
              <Button
                variant="reject"
                loading={cancelling}
                onClick={handleConfirmCancellation}
                leftIcon={<Ban className="w-4 h-4" />}
              >
                Submit Cancellation Request
              </Button>
            </>
          )
        }
      >
        <div className="space-y-3">
          <p className="text-xs text-[#5F6B78] leading-relaxed">
            Cancellation requires Mess Committee approval and is allowed only
            while all dates remain in the future.
          </p>
          <Textarea
            label="Cancellation Reason (Optional)"
            rows={2}
            placeholder="e.g., Travel plans changed"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
          />
        </div>
      </Modal>
    </div>
  );
};
