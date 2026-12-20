import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Lock,
  Play,
  RefreshCw,
  Unlock,
} from 'lucide-react';
import {
  Button,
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
  getCurrentIstBillingMonth,
} from '../domain/finance';
import {
  closeBillingMonthAdmin,
  reopenBillingMonthAdmin,
  runMonthlyCronPipelineAdmin,
} from '../services/adminService';
import { AdminBillingReadinessPanel } from './AdminBillingReadinessPanel';
import type {
  AdminPaymentView,
  BillingCycleRecord,
  MonthlyAccountAdjustmentRecord,
  MonthlyAccountRecord,
  ReductionAttendanceConflictRecord,
  ScheduledJobRunRecord,
} from '../types/portal';

interface AdminBillingClosingViewProps {
  allMonthlyAccounts: MonthlyAccountRecord[];
  billingCycles: BillingCycleRecord[];
  payments: AdminPaymentView[];
  attendanceConflicts: ReductionAttendanceConflictRecord[];
  scheduledJobRuns: ScheduledJobRunRecord[];
  accountAdjustments: MonthlyAccountAdjustmentRecord[];
  onRefresh: () => Promise<void>;
}

export const AdminBillingClosingView: React.FC<AdminBillingClosingViewProps> = ({
  allMonthlyAccounts,
  billingCycles,
  payments,
  attendanceConflicts,
  scheduledJobRuns,
  accountAdjustments,
  onRefresh,
}) => {
  const { showToast } = useToast();
  const currentMonth = getCurrentIstBillingMonth();
  const monthOptions = useMemo(() => {
    const set = new Set<string>([currentMonth]);
    for (const c of billingCycles) set.add(c.billing_month);
    for (const a of allMonthlyAccounts) set.add(a.billing_month);
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [allMonthlyAccounts, billingCycles, currentMonth]);

  const [selectedMonth, setSelectedMonth] = useState(currentMonth);
  const [closeModalOpen, setCloseModalOpen] = useState(false);
  const [reopenModalOpen, setReopenModalOpen] = useState(false);
  const [noteInput, setNoteInput] = useState('');
  const [busy, setBusy] = useState(false);

  const selectedCycle = useMemo(
    () => billingCycles.find((c) => c.billing_month === selectedMonth) ?? null,
    [billingCycles, selectedMonth]
  );

  const summary = useMemo(() => {
    const accts = allMonthlyAccounts.filter((a) => a.billing_month === selectedMonth);
    const acctIds = new Set(accts.map((a) => a.id));
    const pendingPayments = payments.filter(
      (p) => acctIds.has(p.monthly_account_id) && p.payment_status === 'pending_verification'
    ).length;
    const unresolvedConflicts = attendanceConflicts.filter(
      (c) =>
        c.affected_billing_month === selectedMonth &&
        (c.status === 'pending_review' || c.status === 'needs_verification')
    ).length;

    return {
      accountsCount: accts.length,
      fixedBilledPaise: accts.reduce((s, a) => s + a.fixed_charge_paise, 0),
      walletBilledPaise: accts.reduce((s, a) => s + a.base_food_wallet_paise, 0),
      repBenefitsPaise: accts.reduce((s, a) => s + (a.representative_benefit_paise ?? 0), 0),
      appliedReductionPaise: accts.reduce((s, a) => s + a.reduction_credit_paise, 0),
      forfeitedExcessPaise: accts.reduce((s, a) => s + (a.excess_benefit_forfeited_paise ?? 0), 0),
      adjustmentsPaise: accts.reduce(
        (s, a) =>
          s + (a.admin_fixed_adjustment_paise ?? 0) + (a.admin_wallet_adjustment_paise ?? 0),
        0
      ),
      verifiedPaidPaise: accts.reduce(
        (s, a) => s + (a.fixed_paid_paise ?? 0) + (a.wallet_paid_paise ?? 0),
        0
      ),
      outstandingPaise: accts.reduce((s, a) => s + a.amount_payable_paise, 0),
      pendingPayments,
      unresolvedConflicts,
    };
  }, [allMonthlyAccounts, attendanceConflicts, payments, selectedMonth]);

  const lastSuccessJob = useMemo(
    () =>
      scheduledJobRuns.find(
        (j) => j.status === 'succeeded' || j.status === 'succeeded_with_warnings'
      ) ?? null,
    [scheduledJobRuns]
  );

  const handleTriggerPipeline = async () => {
    setBusy(true);
    try {
      const res = await runMonthlyCronPipelineAdmin({
        referenceTs: new Date().toISOString(),
        enforceFirstDay: false,
      });
      await onRefresh();
      showToast({
        tone: res.status === 'failed' ? 'warning' : 'success',
        title:
          res.status === 'failed'
            ? 'Monthly pipeline encountered an error'
            : 'Monthly settlement & billing pipeline completed',
        description: res.error ?? `Execution status: ${res.status}`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Pipeline trigger failed',
        description: err instanceof Error ? err.message : 'Unable to execute billing pipeline.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCloseMonth = async () => {
    setBusy(true);
    try {
      await closeBillingMonthAdmin({ billingMonth: selectedMonth, closingNote: noteInput });
      setCloseModalOpen(false);
      setNoteInput('');
      await onRefresh();
      showToast({
        tone: 'success',
        title: `${formatBillingMonth(selectedMonth)} closed`,
        description: 'Immutable financial closing snapshot recorded; post-close edits require authorized adjustments.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Closing failed',
        description: err instanceof Error ? err.message : 'Unable to close billing month.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReopenMonth = async () => {
    if (noteInput.trim().length < 5) {
      showToast({
        tone: 'warning',
        title: 'Reason required',
        description: 'Enter at least 5 characters explaining why this closed month is being reopened.',
      });
      return;
    }
    setBusy(true);
    try {
      await reopenBillingMonthAdmin({ billingMonth: selectedMonth, reason: noteInput });
      setReopenModalOpen(false);
      setNoteInput('');
      await onRefresh();
      showToast({
        tone: 'info',
        title: `${formatBillingMonth(selectedMonth)} reopened`,
        description: 'Audit log entry recorded for administrative cycle reopening.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Reopen failed',
        description: err instanceof Error ? err.message : 'Unable to reopen billing month.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <AdminBillingReadinessPanel />

      {/* Month-End Automation & Scheduled Job Status */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[#142238] flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-[#142238]" />
              Automated Settlement &amp; Billing Pipeline
            </h2>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Scheduled via built-in PostgreSQL <code className="font-mono">pg_cron</code> at 12:05 AM IST on the 1st of each month (runs idempotent month-end reduction settlement before current-month billing &amp; Mess Rep benefit allocation).
            </p>
            <p className="text-[11px] text-[#34465D] mt-1 tabular-nums">
              Last Successful Run:{' '}
              <strong>
                {lastSuccessJob
                  ? `${formatBillingMonth(lastSuccessJob.target_month)} (${formatShortDate(
                      lastSuccessJob.completed_at ?? lastSuccessJob.started_at
                    )} · ${lastSuccessJob.trigger_source})`
                  : 'Not yet executed in production'}
              </strong>
            </p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <Button
              variant="secondary"
              size="sm"
              loading={busy}
              onClick={handleTriggerPipeline}
              leftIcon={<Play className="w-3.5 h-3.5" />}
            >
              Run / Recover Pipeline Now
            </Button>
          </div>
        </div>

        {scheduledJobRuns.length > 0 && (
          <div className="rounded-xl border border-[#142238]/10 overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#F7F7F3] text-[#5F6B78]">
                <tr>
                  <th className="px-3.5 py-2">Target Month</th>
                  <th className="px-3.5 py-2">Job</th>
                  <th className="px-3.5 py-2">Trigger</th>
                  <th className="px-3.5 py-2">Attempt</th>
                  <th className="px-3.5 py-2">Timestamp</th>
                  <th className="px-3.5 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#142238]/8 tabular-nums">
                {scheduledJobRuns.slice(0, 8).map((j) => (
                  <tr key={j.id}>
                    <td className="px-3.5 py-2 font-medium text-[#142238]">
                      {formatBillingMonth(j.target_month)}
                    </td>
                    <td className="px-3.5 py-2 text-[#5F6B78]">{j.job_name}</td>
                    <td className="px-3.5 py-2 text-[#5F6B78]">{j.trigger_source}</td>
                    <td className="px-3.5 py-2">#{j.attempt_number}</td>
                    <td className="px-3.5 py-2 text-[#5F6B78]">
                      {formatShortDate(j.completed_at ?? j.started_at)}
                    </td>
                    <td className="px-3.5 py-2">
                      <StatusBadge
                        tone={j.status === 'succeeded' ? 'approved' : j.status === 'failed' ? 'rejected' : 'pending'}
                        label={j.status.replace(/_/g, ' ')}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Monthly Financial Closing & Reconciliation Checklist */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-[#142238]">
                Monthly Financial Closing — {formatBillingMonth(selectedMonth)}
              </h2>
              <StatusBadge
                tone={selectedCycle?.is_closed ? 'compulsory' : 'pending'}
                label={selectedCycle?.is_closed ? 'Closed & Locked' : 'Open Cycle'}
              />
            </div>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Closing locks automatic billing regeneration and requires auditable adjustment workflows for any post-close correction, while still allowing historical dues verification.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="w-44">
              <Select
                compact
                aria-label="Select billing cycle month"
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
              >
                {monthOptions.map((m) => (
                  <option key={m} value={m}>
                    {formatBillingMonth(m)}
                  </option>
                ))}
              </Select>
            </div>
            {selectedCycle?.is_closed ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setNoteInput('');
                  setReopenModalOpen(true);
                }}
                leftIcon={<Unlock className="w-3.5 h-3.5" />}
              >
                Reopen Cycle
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setNoteInput('');
                  setCloseModalOpen(true);
                }}
                leftIcon={<Lock className="w-3.5 h-3.5" />}
              >
                Close Billing Month
              </Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5 tabular-nums">
          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3.5">
            <p className="text-[11px] text-[#5F6B78]">Fixed Billed ({summary.accountsCount})</p>
            <p className="mt-1 font-editorial text-xl text-[#142238]">{formatINR(summary.fixedBilledPaise)}</p>
          </div>
          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3.5">
            <p className="text-[11px] text-[#5F6B78]">Food Wallet Billed</p>
            <p className="mt-1 font-editorial text-xl text-[#142238]">{formatINR(summary.walletBilledPaise)}</p>
          </div>
          <div className="rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/50 p-3.5">
            <p className="text-[11px] text-[#245235]">Rep + Reduction Applied</p>
            <p className="mt-1 font-editorial text-xl text-[#245235]">
              {formatINR(summary.repBenefitsPaise + summary.appliedReductionPaise)}
            </p>
          </div>
          <div className="rounded-xl bg-[#142238] text-white p-3.5">
            <p className="text-[11px] text-[#9DBBA5]">Verified Paid / Outstanding</p>
            <p className="mt-1 font-editorial text-lg text-white">
              {formatINR(summary.verifiedPaidPaise)} / {formatINR(summary.outstandingPaise)}
            </p>
          </div>
        </div>

        {/* Closing Checklist */}
        <div className="rounded-xl border border-[#142238]/10 bg-[#F7F7F3] p-4 space-y-2 text-xs">
          <p className="font-semibold text-[#142238]">Pre-Closing Verification Checklist</p>
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-2 text-[#34465D]">
              {summary.pendingPayments === 0 ? (
                <CheckCircle2 className="w-4 h-4 text-[#467E59]" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-[#8A6727]" />
              )}
              Pending Payment Verifications
            </span>
            <strong className="tabular-nums">{summary.pendingPayments}</strong>
          </div>
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-2 text-[#34465D]">
              {summary.unresolvedConflicts === 0 ? (
                <CheckCircle2 className="w-4 h-4 text-[#467E59]" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-[#8A6727]" />
              )}
              Unresolved Attendance Conflicts
            </span>
            <strong className="tabular-nums">{summary.unresolvedConflicts}</strong>
          </div>
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-2 text-[#34465D]">
              <RefreshCw className="w-4 h-4 text-[#34465D]" />
              Authorized Account Adjustments in Cycle
            </span>
            <strong className="tabular-nums">
              {accountAdjustments.filter((a) => a.billing_month === selectedMonth).length} (
              {formatINR(summary.adjustmentsPaise, { showSign: summary.adjustmentsPaise > 0 })})
            </strong>
          </div>
        </div>
      </div>

      {/* Close Confirmation Modal */}
      <Modal
        open={closeModalOpen}
        onClose={() => !busy && setCloseModalOpen(false)}
        title={`Close Billing Cycle — ${formatBillingMonth(selectedMonth)}`}
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setCloseModalOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={handleCloseMonth} leftIcon={<Lock className="w-4 h-4" />}>
              Lock &amp; Snapshot Month
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-[#5F6B78] leading-relaxed">
            Closing preserves unpaid balances so historical payments and verification remain possible, while locking automated billing modifications and capturing an immutable financial snapshot.
          </p>
          <Textarea
            label="Closing Note (Optional)"
            rows={2}
            placeholder="e.g., Month-end books verified and locked by Mess Committee"
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
          />
        </div>
      </Modal>

      {/* Reopen Modal */}
      <Modal
        open={reopenModalOpen}
        onClose={() => !busy && setReopenModalOpen(false)}
        title={`Reopen Closed Cycle — ${formatBillingMonth(selectedMonth)}`}
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setReopenModalOpen(false)}>
              Keep Locked
            </Button>
            <Button variant="reject" loading={busy} onClick={handleReopenMonth} leftIcon={<Unlock className="w-4 h-4" />}>
              Reopen Billing Cycle
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <Textarea
            label="Mandatory Reopen Reason (Min 5 chars)"
            rows={2}
            placeholder="State audit justification for reopening this locked cycle..."
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
          />
        </div>
      </Modal>
    </div>
  );
};
