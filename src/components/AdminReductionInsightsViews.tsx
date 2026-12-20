import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Check,
  ChefHat,
  Download,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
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
  formatShortDate,
  getCurrentIstDateString,
  getTomorrowIstDateString,
  sanitizeCsvCell,
} from '../domain/finance';
import {
  fetchKitchenPlanningAdmin,
  fetchReductionAnalyticsAdmin,
  resolveAttendanceConflictAdmin,
  settleMonthReductionsAdmin,
} from '../services/adminService';
import type {
  AdminReductionBatchView,
  AttendanceConflictStatus,
  KitchenPlanningSummary,
  ReductionAnalyticsPayload,
  ReductionAttendanceConflictRecord,
  ReductionSettlementRunRecord,
} from '../types/portal';

// ---------------------------------------------------------------------------
// 1. Attendance Conflict Review Queue (Decision 3, Section 10)
// ---------------------------------------------------------------------------
export const AdminAttendanceConflictsTab: React.FC<{
  conflicts: ReductionAttendanceConflictRecord[];
  onRefresh: () => Promise<void>;
}> = ({ conflicts, onRefresh }) => {
  const { showToast } = useToast();
  const [statusFilter, setStatusFilter] = useState<'all' | AttendanceConflictStatus>('pending_review');
  const [actionTarget, setActionTarget] = useState<{
    conflict: ReductionAttendanceConflictRecord;
    action: 'confirm_disqualify' | 'dismiss' | 'request_verification';
  } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const filtered = useMemo(
    () =>
      conflicts.filter((c) =>
        statusFilter === 'all' ? true : c.status === statusFilter
      ),
    [conflicts, statusFilter]
  );

  const handleConfirm = async () => {
    if (!actionTarget) return;
    setBusy(true);
    try {
      await resolveAttendanceConflictAdmin({
        conflictId: actionTarget.conflict.id,
        action: actionTarget.action,
        note,
      });
      setActionTarget(null);
      setNote('');
      await onRefresh();
      showToast({
        tone: actionTarget.action === 'confirm_disqualify' ? 'warning' : 'success',
        title:
          actionTarget.action === 'confirm_disqualify'
            ? 'Conflict confirmed (affected date cancelled)'
            : actionTarget.action === 'dismiss'
            ? 'Attendance conflict dismissed'
            : 'Marked for additional verification',
        description:
          actionTarget.action === 'confirm_disqualify'
            ? 'Reduction credit cancelled strictly for the conflicted date with zero extra penalty.'
            : 'Conflict status updated cleanly.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Failed to update conflict',
        description: err instanceof Error ? err.message : 'Unable to resolve attendance conflict.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-[#142238] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#8A6727]" />
            Attendance Conflict Verification Queue ({conflicts.length})
          </h3>
          <p className="text-xs text-[#5F6B78] mt-0.5">
            Biometric or manual attendance punches detected on approved reduction dates. Provisional credits stay held until verified by an admin — zero automatic penalty applies.
          </p>
        </div>
        <div className="w-48 shrink-0">
          <Select
            compact
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | AttendanceConflictStatus)}
            aria-label="Filter attendance conflicts"
          >
            <option value="all">All Conflicts ({conflicts.length})</option>
            <option value="pending_review">Pending Review</option>
            <option value="needs_verification">Needs Verification</option>
            <option value="confirmed_disqualified">Confirmed Cancelled</option>
            <option value="dismissed">Dismissed</option>
          </Select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl bg-white border border-[#142238]/10 p-8">
          <EmptyState
            icon={<ShieldCheck className="w-5 h-5" />}
            title="No attendance conflicts matching filter"
            description="When a resident records mess attendance on an approved reduction date, the conflict appears here for manual verification."
          />
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((c) => (
            <div
              key={c.id}
              className="rounded-2xl bg-white border border-[#142238]/10 p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-semibold text-[#142238]">
                    {c.student?.full_name ?? 'Resident'} ({c.student?.student_roll_no ?? 'N/A'})
                  </p>
                  <StatusBadge
                    tone={
                      c.status === 'dismissed'
                        ? 'approved'
                        : c.status === 'confirmed_disqualified'
                        ? 'rejected'
                        : 'pending'
                    }
                    label={c.status.replace(/_/g, ' ')}
                  />
                </div>
                <p className="text-xs text-[#34465D] tabular-nums">
                  Absence Date: <strong>{formatShortDate(c.attendance_date)}</strong> · Target Wallet:{' '}
                  {formatBillingMonth(c.credit_destination_month)} · Provisional Credit Affected:{' '}
                  <strong>{formatINR(c.provisional_credit_paise)}</strong>
                </p>
                <p className="text-[11px] text-[#5F6B78] tabular-nums">
                  Supporting Evidence: {c.meal_punch_count} attendance punch(es) · Latest punch{' '}
                  {formatShortDate(c.latest_punch_at)}
                  {c.review_note ? ` · Note: ${c.review_note}` : ''}
                </p>
              </div>

              {(c.status === 'pending_review' || c.status === 'needs_verification') && (
                <div className="flex flex-wrap gap-2 shrink-0">
                  <Button
                    variant="reject"
                    size="sm"
                    onClick={() => {
                      setNote('');
                      setActionTarget({ conflict: c, action: 'confirm_disqualify' });
                    }}
                    leftIcon={<X className="w-3.5 h-3.5" />}
                  >
                    Confirm &amp; Cancel Date
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setNote('');
                      setActionTarget({ conflict: c, action: 'dismiss' });
                    }}
                    leftIcon={<Check className="w-3.5 h-3.5" />}
                  >
                    Dismiss Attendance
                  </Button>
                  {c.status !== 'needs_verification' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setNote('');
                        setActionTarget({ conflict: c, action: 'request_verification' });
                      }}
                    >
                      Verify Further
                    </Button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <Modal
        open={Boolean(actionTarget)}
        onClose={() => !busy && setActionTarget(null)}
        title={
          actionTarget?.action === 'confirm_disqualify'
            ? 'Confirm Attendance Conflict'
            : actionTarget?.action === 'dismiss'
            ? 'Dismiss Attendance Record'
            : 'Request Additional Verification'
        }
        subtitle={
          actionTarget
            ? `${actionTarget.conflict.student?.full_name ?? 'Resident'} · ${formatShortDate(
                actionTarget.conflict.attendance_date
              )}`
            : undefined
        }
        footer={
          actionTarget && (
            <>
              <Button variant="secondary" disabled={busy} onClick={() => setActionTarget(null)}>
                Cancel
              </Button>
              <Button
                variant={actionTarget.action === 'confirm_disqualify' ? 'reject' : 'primary'}
                loading={busy}
                onClick={handleConfirm}
              >
                Confirm Action
              </Button>
            </>
          )
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-[#5F6B78] leading-relaxed">
            {actionTarget?.action === 'confirm_disqualify'
              ? `Cancels the reduction strictly for ${formatShortDate(
                  actionTarget.conflict.attendance_date
                )} (${formatINR(
                  actionTarget.conflict.provisional_credit_paise
                )}). No extra penalty applies.`
              : actionTarget?.action === 'dismiss'
              ? 'Marks the attendance punch as erroneous/dismissed and restores provisional reduction eligibility.'
              : 'Places this conflict on hold for further investigation before month-end credit finalization.'}
          </p>
          <Textarea
            label="Admin Review Note"
            rows={2}
            placeholder="Record verification remarks..."
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
      </Modal>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 2. Provisional Credits & Month-End Settlement Tab (Decision 7, Section 12)
// ---------------------------------------------------------------------------
export const AdminSettlementRunsTab: React.FC<{
  batches: AdminReductionBatchView[];
  settlementRuns: ReductionSettlementRunRecord[];
  onRefresh: () => Promise<void>;
}> = ({ batches, settlementRuns, onRefresh }) => {
  const { showToast } = useToast();
  const [settlementMonth, setSettlementMonth] = useState(() => {
    const dt = new Date();
    dt.setUTCMonth(dt.getUTCMonth() - 1);
    return `${dt.toISOString().slice(0, 7)}-01`;
  });
  const [busy, setBusy] = useState(false);

  const provisionalCount = useMemo(
    () =>
      batches.reduce(
        (sum, b) =>
          sum +
          (b.dates ?? []).filter((d) => d.settlement_status === 'provisional').length,
        0
      ),
    [batches]
  );

  const heldCount = useMemo(
    () =>
      batches.reduce(
        (sum, b) =>
          sum +
          (b.dates ?? []).filter(
            (d) =>
              d.settlement_status === 'held_conflict' ||
              d.settlement_status === 'under_attendance_review'
          ).length,
        0
      ),
    [batches]
  );

  const appliedCount = useMemo(
    () =>
      batches.reduce(
        (sum, b) =>
          sum +
          (b.dates ?? []).filter((d) => d.settlement_status === 'applied').length,
        0
      ),
    [batches]
  );

  const triggerSettlement = async (settleResolvedHolds: boolean) => {
    setBusy(true);
    try {
      const res = await settleMonthReductionsAdmin({
        settlementMonth,
        triggerSource: settleResolvedHolds ? 'recovery_retry' : 'admin_manual',
        settleResolvedHolds,
      });
      await onRefresh();
      showToast({
        tone: 'success',
        title: res.already_settled
          ? `${formatBillingMonth(res.settlement_month)} already settled`
          : `Settled ${formatBillingMonth(res.settlement_month)} reductions`,
        description: res.already_settled
          ? 'Idempotency guard prevented duplicate credits. Use "Settle Resolved Holds" for newly cleared conflicts.'
          : `${res.finalized_dates_count ?? 0} date(s) finalized · ${formatINR(
              res.capped_applied_credits_paise ?? 0
            )} applied to ${formatBillingMonth(res.credit_destination_month)}.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Settlement failed',
        description: err instanceof Error ? err.message : 'Unable to settle reductions.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78]">Provisional Dates</p>
          <p className="mt-1 font-editorial text-2xl text-[#142238] tabular-nums">{provisionalCount}</p>
        </div>
        <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#8A6727]">Held / Conflict Dates</p>
          <p className="mt-1 font-editorial text-2xl text-[#8A6727] tabular-nums">{heldCount}</p>
        </div>
        <div className="rounded-xl bg-[#142238] text-white p-4">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#9DBBA5]">Finalized &amp; Applied</p>
          <p className="mt-1 font-editorial text-2xl text-white tabular-nums">{appliedCount}</p>
        </div>
      </div>

      <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-base font-semibold text-[#142238]">
            Month-End Reduction Settlement Controls
          </h3>
          <p className="text-xs text-[#5F6B78]">
            Finalizes eligible approved dates from the completed month, applies the destination food wallet cap, excludes cancelled/disqualified dates, and holds unresolved attendance conflicts.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Input
            label="Absence Month"
            type="month"
            value={settlementMonth.slice(0, 7)}
            onChange={(e) => setSettlementMonth(`${e.target.value}-01`)}
          />
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            onClick={() => triggerSettlement(false)}
          >
            Run Month-End Settlement
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={busy}
            onClick={() => triggerSettlement(true)}
          >
            Settle Resolved Holds
          </Button>
        </div>
      </div>

      <div className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 py-4 border-b border-[#142238]/8">
          <h3 className="text-sm font-semibold text-[#142238]">
            Settlement Execution Log ({settlementRuns.length})
          </h3>
        </div>
        {settlementRuns.length === 0 ? (
          <div className="p-6 text-center text-xs text-[#5F6B78]">
            No month-end settlement runs executed yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#F7F7F3] text-[#5F6B78]">
                <tr>
                  <th className="px-4 py-2.5">Absence Month</th>
                  <th className="px-4 py-2.5">Target Wallet</th>
                  <th className="px-4 py-2.5">Source</th>
                  <th className="px-4 py-2.5 text-right">Students / Dates</th>
                  <th className="px-4 py-2.5 text-right">Applied / Forfeited</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#142238]/8 tabular-nums">
                {settlementRuns.map((run) => (
                  <tr key={run.id}>
                    <td className="px-4 py-2.5 font-medium text-[#142238]">
                      {formatBillingMonth(run.settlement_month)}
                    </td>
                    <td className="px-4 py-2.5 text-[#5F6B78]">
                      {formatBillingMonth(run.credit_destination_month)}
                    </td>
                    <td className="px-4 py-2.5 text-[#5F6B78]">{run.trigger_source}</td>
                    <td className="px-4 py-2.5 text-right">
                      {run.eligible_students_count} / {run.finalized_dates_count}d
                      {run.held_conflict_dates_count > 0
                        ? ` (${run.held_conflict_dates_count} held)`
                        : ''}
                    </td>
                    <td className="px-4 py-2.5 text-right font-semibold text-[#245235]">
                      {formatINR(run.capped_applied_credits_paise)}
                      {run.forfeited_excess_paise > 0
                        ? ` (${formatINR(run.forfeited_excess_paise)} cap)`
                        : ''}
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusBadge
                        tone={run.status === 'completed' ? 'approved' : run.status === 'failed' ? 'rejected' : 'pending'}
                        label={run.status.replace(/_/g, ' ')}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 3. Mess Reduction Analytics Dashboard (Section 20)
// ---------------------------------------------------------------------------
export const AdminReductionAnalyticsTab: React.FC = () => {
  const { showToast } = useToast();
  const [fromDate, setFromDate] = useState(() => {
    const today = getCurrentIstDateString();
    return `${today.slice(0, 7)}-01`;
  });
  const [toDate, setToDate] = useState(() => {
    const [y, m] = getCurrentIstDateString().slice(0, 7).split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  });
  const [data, setData] = useState<ReductionAnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchReductionAnalyticsAdmin({ fromDate, toDate });
      setData(res);
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Analytics unavailable',
        description: err instanceof Error ? err.message : 'Unable to load reduction analytics.',
      });
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, showToast]);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics]);

  const handleExportCsv = () => {
    if (!data) return;
    const rows = [
      ['Date', 'Approved Absences', 'Pending Absences', 'Attendance Conflicts', 'Provisional/Finalized Credit (INR)'],
      ...data.daily_heatmap.map((d) => [
        d.day,
        d.approved_absences,
        d.pending_absences,
        d.conflict_count,
        (d.credit_paise / 100).toFixed(2),
      ]),
    ];
    const csv = rows.map((r) => r.map(sanitizeCsvCell).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `BASEU_Reduction_Analytics_${fromDate}_to_${toDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const maxDailyAbsence = useMemo(
    () => Math.max(1, ...(data?.daily_heatmap ?? []).map((d) => d.approved_absences)),
    [data]
  );

  return (
    <div className="space-y-5">
      <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-[#142238] flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[#142238]" />
            Mess Reduction Analytics (Live Database Records)
          </h3>
          <p className="text-xs text-[#5F6B78] mt-0.5">
            Track reduction volume, credit lifecycle exposure, batch comparisons, and calendar heatmap directly from production records.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Input label="From" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          <Input label="To" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
          <Button variant="secondary" size="sm" onClick={loadAnalytics} leftIcon={<RefreshCw className="w-3.5 h-3.5" />}>
            Update
          </Button>
          <Button variant="primary" size="sm" disabled={!data} onClick={handleExportCsv} leftIcon={<Download className="w-3.5 h-3.5" />}>
            Export CSV
          </Button>
        </div>
      </div>

      {loading || !data ? (
        <div className="rounded-2xl bg-white border border-[#142238]/10 p-8 text-center text-xs text-[#5F6B78]">
          Loading reduction analytics…
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
              <p className="text-[11px] uppercase text-[#5F6B78]">Pending / Approved Apps</p>
              <p className="mt-1 font-editorial text-2xl text-[#142238] tabular-nums">
                {data.kpis.pending_applications} / {data.kpis.approved_applications}
              </p>
            </div>
            <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
              <p className="text-[11px] uppercase text-[#5F6B78]">Approved Absence Days</p>
              <p className="mt-1 font-editorial text-2xl text-[#142238] tabular-nums">
                {data.kpis.approved_absence_days}
              </p>
            </div>
            <div className="rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/50 p-4">
              <p className="text-[11px] uppercase text-[#245235]">Provisional / Finalized</p>
              <p className="mt-1 font-editorial text-xl text-[#245235] tabular-nums">
                {formatINR(data.kpis.provisional_credits_paise)} / {formatINR(data.kpis.finalized_credits_paise)}
              </p>
            </div>
            <div className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 p-4">
              <p className="text-[11px] uppercase text-[#6F5524]">Cancelled / Open Conflicts</p>
              <p className="mt-1 font-editorial text-xl text-[#6F5524] tabular-nums">
                {formatINR(data.kpis.cancelled_credits_paise)} · {data.kpis.open_attendance_conflicts}
              </p>
            </div>
          </div>

          {/* Calendar Heatmap & Daily Absence Bars */}
          <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-semibold text-[#142238]">
                Daily Absence Calendar Heatmap ({data.daily_heatmap.length} Days)
              </h4>
              <span className="text-[11px] text-[#5F6B78] tabular-nums">
                Peak day absences: {maxDailyAbsence}
              </span>
            </div>
            <div className="grid grid-cols-4 sm:grid-cols-7 md:grid-cols-10 gap-2">
              {data.daily_heatmap.map((d) => {
                const intensity = d.approved_absences / maxDailyAbsence;
                const bg =
                  d.approved_absences === 0
                    ? 'bg-[#F7F7F3] text-[#5F6B78]'
                    : intensity >= 0.66
                    ? 'bg-[#142238] text-white'
                    : intensity >= 0.33
                    ? 'bg-[#34465D] text-white'
                    : 'bg-[#9DBBA5]/35 text-[#142238]';
                return (
                  <div
                    key={d.day}
                    className={`rounded-lg p-2 border border-[#142238]/10 text-center text-[11px] tabular-nums ${bg}`}
                    title={`${d.day}: ${d.approved_absences} approved, ${d.pending_absences} pending`}
                  >
                    <p className="font-semibold">{d.day.slice(8)}</p>
                    <p className="text-[10px] opacity-85">{d.approved_absences} abs</p>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Batch-wise Reduction Comparison */}
          <div className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
            <div className="px-5 py-4 border-b border-[#142238]/8">
              <h4 className="text-sm font-semibold text-[#142238]">Batch-wise Reduction Statistics</h4>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F7F7F3] text-[#5F6B78]">
                  <tr>
                    <th className="px-4 py-2.5">Batch</th>
                    <th className="px-4 py-2.5 text-right">Active Students</th>
                    <th className="px-4 py-2.5 text-right">Approved Days</th>
                    <th className="px-4 py-2.5 text-right">Pending Days</th>
                    <th className="px-4 py-2.5 text-right">Cancelled Days</th>
                    <th className="px-4 py-2.5 text-right">Reduction Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8 tabular-nums">
                  {data.batch_stats.map((b) => (
                    <tr key={b.batch_name}>
                      <td className="px-4 py-2.5 font-medium text-[#142238]">{b.batch_name}</td>
                      <td className="px-4 py-2.5 text-right">{b.active_students}</td>
                      <td className="px-4 py-2.5 text-right font-semibold text-[#245235]">{b.approved_days}</td>
                      <td className="px-4 py-2.5 text-right text-[#8A6727]">{b.pending_days}</td>
                      <td className="px-4 py-2.5 text-right text-[#5F6B78]">{b.cancelled_days}</td>
                      <td className="px-4 py-2.5 text-right font-semibold text-[#142238]">
                        {formatINR(b.credit_paise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// 4. Kitchen Planning Operational Dashboard (Section 21)
// ---------------------------------------------------------------------------
export const AdminKitchenPlanningTab: React.FC = () => {
  const { showToast } = useToast();
  const [targetDate, setTargetDate] = useState(() => getTomorrowIstDateString());
  const [data, setData] = useState<KitchenPlanningSummary | null>(null);
  const [loading, setLoading] = useState(true);

  const loadKitchen = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchKitchenPlanningAdmin({ targetDate, daysAhead: 14 });
      setData(res);
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Kitchen planning unavailable',
        description: err instanceof Error ? err.message : 'Unable to load kitchen headcount summary.',
      });
    } finally {
      setLoading(false);
    }
  }, [targetDate, showToast]);

  useEffect(() => {
    loadKitchen();
  }, [loadKitchen]);

  return (
    <div className="space-y-5">
      <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-[#142238] flex items-center gap-2">
            <ChefHat className="w-4 h-4 text-[#142238]" />
            Kitchen Planning Headcount Forecast
          </h3>
          <p className="text-xs text-[#5F6B78] mt-0.5">
            Estimated dining turnout computed from active students minus approved mess reductions. Expected attendance is an operational estimate only (no student financial records exposed).
          </p>
        </div>
        <div className="flex items-end gap-2 shrink-0">
          <Input
            label="Serving Date"
            type="date"
            value={targetDate}
            onChange={(e) => setTargetDate(e.target.value)}
          />
          <Button variant="secondary" size="sm" onClick={loadKitchen} leftIcon={<RefreshCw className="w-3.5 h-3.5" />}>
            Refresh
          </Button>
        </div>
      </div>

      {loading || !data ? (
        <div className="rounded-2xl bg-white border border-[#142238]/10 p-8 text-center text-xs text-[#5F6B78]">
          Loading kitchen planning forecast…
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
              <p className="text-[11px] uppercase text-[#5F6B78]">Active Eligible Students</p>
              <p className="mt-1 font-editorial text-2xl text-[#142238] tabular-nums">
                {data.active_eligible_students}
              </p>
            </div>
            <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
              <p className="text-[11px] uppercase text-[#245235]">Approved Absences</p>
              <p className="mt-1 font-editorial text-2xl text-[#245235] tabular-nums">
                {data.approved_absences}
              </p>
            </div>
            <div className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 p-4">
              <p className="text-[11px] uppercase text-[#6F5524]">Pending Requests</p>
              <p className="mt-1 font-editorial text-2xl text-[#6F5524] tabular-nums">
                {data.pending_absences}
              </p>
            </div>
            <div className="rounded-xl bg-[#142238] text-white p-4">
              <p className="text-[11px] uppercase text-[#9DBBA5]">Estimated Expected Diners</p>
              <p className="mt-1 font-editorial text-2xl text-white tabular-nums">
                {data.expected_attendance}
              </p>
              <p className="text-[10px] text-white/65 mt-0.5">Operational estimate only</p>
            </div>
          </div>

          <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 space-y-3">
            <h4 className="text-sm font-semibold text-[#142238]">
              14-Day Upcoming Expected Attendance Trend (Estimated)
            </h4>
            <div className="grid grid-cols-2 sm:grid-cols-7 gap-2">
              {data.upcoming_trend.map((day) => (
                <div
                  key={day.plan_date}
                  className="rounded-xl border border-[#142238]/10 bg-[#F7F7F3] p-2.5 text-xs tabular-nums"
                >
                  <p className="font-semibold text-[#142238]">{formatShortDate(day.plan_date)}</p>
                  <p className="mt-1 text-base font-editorial text-[#142238]">{day.expected_attendance}</p>
                  <p className="text-[10px] text-[#5F6B78]">
                    -{day.approved_absences} appr · {day.pending_absences} pend
                  </p>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
            <div className="px-5 py-4 border-b border-[#142238]/8">
              <h4 className="text-sm font-semibold text-[#142238]">
                Batch-wise Estimated Attendance ({formatShortDate(data.target_date)})
              </h4>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F7F7F3] text-[#5F6B78]">
                  <tr>
                    <th className="px-4 py-2.5">Batch</th>
                    <th className="px-4 py-2.5 text-right">Eligible Students</th>
                    <th className="px-4 py-2.5 text-right">Approved Absences</th>
                    <th className="px-4 py-2.5 text-right">Pending Requests</th>
                    <th className="px-4 py-2.5 text-right">Est. Expected Diners</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8 tabular-nums">
                  {data.batch_breakdown.map((b) => (
                    <tr key={b.batch_id}>
                      <td className="px-4 py-2.5 font-medium text-[#142238]">{b.batch_name}</td>
                      <td className="px-4 py-2.5 text-right">{b.active_students}</td>
                      <td className="px-4 py-2.5 text-right text-[#245235]">{b.approved_absences}</td>
                      <td className="px-4 py-2.5 text-right text-[#8A6727]">{b.pending_absences}</td>
                      <td className="px-4 py-2.5 text-right font-semibold text-[#142238]">
                        {b.expected_attendance}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
