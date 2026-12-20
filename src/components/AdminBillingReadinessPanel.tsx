import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarCheck2,
  CheckCircle2,
  Download,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { Button, Input, Select, StatusBadge, useToast } from '../design-system';
import { formatBillingMonth, formatINR } from '../domain/finance';
import {
  fetchBillingReadinessPreviewAdmin,
  setFirstAutomatedBillingMonthAdmin,
} from '../services/adminService';
import type {
  BillingReadinessBatchRow,
  BillingReadinessPreviewPayload,
  BillingReadinessStudentRow,
} from '../types/portal';

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const s = String(value ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number | boolean | null | undefined>>) {
  const csv = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const UPCOMING_MONTH_OPTIONS = [
  { value: '2027-01-01', label: 'January 2027' },
  { value: '2027-02-01', label: 'February 2027' },
  { value: '2027-03-01', label: 'March 2027' },
  { value: '2027-04-01', label: 'April 2027' },
  { value: '2027-05-01', label: 'May 2027' },
  { value: '2027-06-01', label: 'June 2027' },
];

export const AdminBillingReadinessPanel: React.FC = () => {
  const { showToast } = useToast();
  const [selectedMonth, setSelectedMonth] = useState('2027-01-01');
  const [viewMode, setViewMode] = useState<'batches' | 'students'>('batches');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [savingGate, setSavingGate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<BillingReadinessPreviewPayload | null>(null);

  const loadPreview = useCallback(async (month: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchBillingReadinessPreviewAdmin(month);
      setPayload(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load billing readiness simulation.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPreview(selectedMonth);
  }, [loadPreview, selectedMonth]);

  const filteredStudents = useMemo<BillingReadinessStudentRow[]>(() => {
    if (!payload) return [];
    const q = search.trim().toLowerCase();
    if (!q) return payload.students;
    return payload.students.filter(
      (s) =>
        s.full_name.toLowerCase().includes(q) ||
        s.roll_no.toLowerCase().includes(q) ||
        s.batch_name.toLowerCase().includes(q)
    );
  }, [payload, search]);

  const filteredBatches = useMemo<BillingReadinessBatchRow[]>(() => {
    if (!payload) return [];
    const q = search.trim().toLowerCase();
    if (!q) return payload.batches;
    return payload.batches.filter((b) => b.batch_name.toLowerCase().includes(q));
  }, [payload, search]);

  const handleExportBatchesCsv = () => {
    if (!payload) return;
    downloadCsv(
      `baseu_billing_readiness_batches_${payload.billing_month}.csv`,
      [
        'Billing Month',
        'Batch',
        'Eligible Students',
        'Monthly Reps',
        'Pending Reduction Days',
        'Approved Eligible Days',
        'Held Conflict Days',
        'Expected Fixed (INR)',
        'Base Food Wallet (INR)',
        'Applied Rep Benefit (INR)',
        'Applied Reduction Credit (INR)',
        'Excess Forfeited (INR)',
        'Expected Net Wallet (INR)',
        'Expected Net Billing (INR)',
      ],
      filteredBatches.map((b) => [
        payload.billing_month,
        b.batch_name,
        b.student_count,
        b.rep_count,
        b.pending_days,
        b.approved_eligible_days,
        b.held_conflict_days,
        (b.expected_fixed_paise / 100).toFixed(2),
        (b.base_wallet_paise / 100).toFixed(2),
        (b.applied_rep_benefit_paise / 100).toFixed(2),
        (b.applied_reduction_paise / 100).toFixed(2),
        (b.excess_forfeited_paise / 100).toFixed(2),
        (b.expected_net_wallet_paise / 100).toFixed(2),
        (b.expected_net_total_paise / 100).toFixed(2),
      ])
    );
  };

  const handleExportStudentsCsv = () => {
    if (!payload) return;
    downloadCsv(
      `baseu_billing_readiness_students_${payload.billing_month}.csv`,
      [
        'Billing Month',
        'Roll No',
        'Student Name',
        'Batch',
        'Monthly Rep',
        'Account Exists',
        'Pending Days',
        'Approved Eligible Days',
        'Held Conflict Days',
        'Expected Fixed (INR)',
        'Base Food Wallet (INR)',
        'Applied Rep Benefit (INR)',
        'Applied Reduction Credit (INR)',
        'Excess Forfeited (INR)',
        'Expected Net Wallet (INR)',
        'Expected Net Total (INR)',
      ],
      filteredStudents.map((s) => [
        payload.billing_month,
        s.roll_no,
        s.full_name,
        s.batch_name,
        s.is_monthly_rep ? 'Yes' : 'No',
        s.account_exists ? 'Yes' : 'No',
        s.pending_days,
        s.approved_eligible_days,
        s.held_conflict_days,
        (s.expected_fixed_paise / 100).toFixed(2),
        (s.base_wallet_paise / 100).toFixed(2),
        (s.applied_rep_benefit_paise / 100).toFixed(2),
        (s.applied_reduction_paise / 100).toFixed(2),
        (s.excess_forfeited_paise / 100).toFixed(2),
        (s.expected_net_wallet_paise / 100).toFixed(2),
        (s.expected_net_total_paise / 100).toFixed(2),
      ])
    );
  };

  const handleUpdateFirstMonth = async (month: string) => {
    setSavingGate(true);
    try {
      await setFirstAutomatedBillingMonthAdmin(month);
      showToast({
        tone: 'success',
        title: 'Automation start gate updated',
        description: `First permitted automated billing month set to ${formatBillingMonth(month)}.`,
      });
      await loadPreview(selectedMonth);
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Could not update gate',
        description: err instanceof Error ? err.message : 'Try again.',
      });
    } finally {
      setSavingGate(false);
    }
  };

  return (
    <section
      aria-label="Billing Readiness and Dry-Run Simulation"
      className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6 space-y-5"
    >
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-[#142238] flex items-center gap-2">
              <CalendarCheck2 className="w-4 h-4 text-[#142238]" />
              Billing Readiness &amp; Dry-Run Preview
            </h2>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#EEF4EF] text-[#245235] border border-[#9DBBA5]/50">
              <ShieldCheck className="w-3 h-3" />
              Read-Only Simulation (Zero Writes)
            </span>
            {payload && (
              <StatusBadge
                tone={payload.pg_cron_active ? 'approved' : 'pending'}
                label={payload.pg_cron_active ? 'pg_cron Active' : 'pg_cron Inactive'}
              />
            )}
          </div>
          <p className="text-xs text-[#5F6B78]">
            Runs live PostgreSQL <code className="font-mono">STABLE</code> simulation against production accounts, fee configuration, mess representatives, and reduction requests. Does not create bills, wallet credits, or receipts.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-2 shrink-0">
          <div className="w-44">
            <Select
              label="Preview Month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
            >
              {UPCOMING_MONTH_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </div>
          <Button
            variant="secondary"
            size="sm"
            loading={loading}
            onClick={() => void loadPreview(selectedMonth)}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Simulate
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!payload}
            onClick={viewMode === 'batches' ? handleExportBatchesCsv : handleExportStudentsCsv}
            leftIcon={<Download className="w-3.5 h-3.5" />}
          >
            Export CSV
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl bg-[#FDF2F2] border border-[#D98282]/40 p-3 text-xs text-[#8C2D2D] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {payload && (
        <>
          {/* Explicit First Permitted Automated Billing Month Gate */}
          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="text-xs text-[#202A36] space-y-0.5">
              <div className="font-semibold flex items-center gap-1.5">
                {payload.is_before_first_automated_month ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-[#8A6D3B]" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#245235]" />
                )}
                First Permitted Automated Billing Month:{' '}
                <span className="text-[#142238]">
                  {formatBillingMonth(payload.first_automated_billing_month)}
                </span>
              </div>
              <p className="text-[11px] text-[#5F6B78]">
                {payload.is_before_first_automated_month
                  ? `Blocked: automated cron skips ${formatBillingMonth(payload.billing_month)} so historical months (e.g., Dec 2026) and Nov 2026 settlements are never re-run.`
                  : `Eligible once pg_cron is explicitly enabled. Settles ${formatBillingMonth(payload.settlement_month)} reductions first, then generates ${formatBillingMonth(payload.billing_month)} bills at 12:05 AM IST.`}
              </p>
            </div>
            <div className="w-44 shrink-0">
              <Select
                label="Automation Gate"
                disabled={savingGate}
                value={payload.first_automated_billing_month}
                onChange={(e) => void handleUpdateFirstMonth(e.target.value)}
              >
                {UPCOMING_MONTH_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          {/* 13 Readiness KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 p-3">
              <p className="text-[11px] text-[#5F6B78]">Total Active Students</p>
              <p className="mt-1 text-base font-semibold text-[#142238] tabular-nums">
                {payload.summary.total_active_students}
              </p>
            </div>
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 p-3">
              <p className="text-[11px] text-[#5F6B78]">Eligible for {formatBillingMonth(payload.billing_month)}</p>
              <p className="mt-1 text-base font-semibold text-[#142238] tabular-nums">
                {payload.summary.eligible_students}
              </p>
            </div>
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 p-3">
              <p className="text-[11px] text-[#5F6B78]">Inactive Students</p>
              <p className="mt-1 text-base font-semibold text-[#142238] tabular-nums">
                {payload.summary.inactive_students}
              </p>
            </div>
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 p-3">
              <p className="text-[11px] text-[#5F6B78]">Mess Representatives</p>
              <p className="mt-1 text-base font-semibold text-[#142238] tabular-nums">
                {payload.summary.registered_mess_reps}
                <span className="text-[11px] font-normal text-[#5F6B78]"> ({payload.summary.active_monthly_reps} monthly)</span>
              </p>
            </div>
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 p-3">
              <p className="text-[11px] text-[#5F6B78]">Pending Reduction Apps</p>
              <p className="mt-1 text-base font-semibold text-[#142238] tabular-nums">
                {payload.summary.pending_reduction_apps}
              </p>
            </div>
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 p-3">
              <p className="text-[11px] text-[#5F6B78]">Approved Provisional ({formatBillingMonth(payload.settlement_month)})</p>
              <p className="mt-1 text-base font-semibold text-[#142238] tabular-nums">
                {formatINR(payload.summary.approved_provisional_paise)}
                <span className="text-[11px] font-normal text-[#5F6B78]"> ({payload.summary.approved_provisional_days}d)</span>
              </p>
            </div>
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 p-3">
              <p className="text-[11px] text-[#5F6B78]">Unresolved Conflicts</p>
              <p className="mt-1 text-base font-semibold text-[#142238] tabular-nums">
                {payload.summary.unresolved_attendance_conflicts}
              </p>
            </div>
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 p-3">
              <p className="text-[11px] text-[#5F6B78]">Monthly Fee Config</p>
              <p className="mt-1 text-sm font-semibold text-[#142238] tabular-nums">
                {formatINR(payload.fee_config.total_monthly_fee_paise)}
              </p>
              <p className="text-[10px] text-[#5F6B78] tabular-nums">
                {formatINR(payload.fee_config.fixed_charge_paise)} + {formatINR(payload.fee_config.monthly_meal_allocation_paise)} · {formatINR(payload.fee_config.daily_meal_price_paise)}/d
              </p>
            </div>
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 p-3">
              <p className="text-[11px] text-[#5F6B78]">Expected Fixed Charges</p>
              <p className="mt-1 text-base font-semibold text-[#142238] tabular-nums">
                {formatINR(payload.summary.expected_fixed_paise)}
              </p>
            </div>
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 p-3">
              <p className="text-[11px] text-[#5F6B78]">Expected Base Wallets</p>
              <p className="mt-1 text-base font-semibold text-[#142238] tabular-nums">
                {formatINR(payload.summary.expected_wallet_paise)}
              </p>
            </div>
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 p-3">
              <p className="text-[11px] text-[#5F6B78]">Expected Rep Benefits</p>
              <p className="mt-1 text-base font-semibold text-[#245235] tabular-nums">
                -{formatINR(payload.summary.expected_rep_benefit_paise)}
              </p>
            </div>
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 p-3">
              <p className="text-[11px] text-[#5F6B78]">Expected Reduction Credits</p>
              <p className="mt-1 text-base font-semibold text-[#245235] tabular-nums">
                -{formatINR(payload.summary.expected_reduction_credit_paise)}
              </p>
              {payload.summary.expected_excess_forfeited_paise > 0 && (
                <p className="text-[10px] text-[#8A6D3B] tabular-nums">
                  {formatINR(payload.summary.expected_excess_forfeited_paise)} capped
                </p>
              )}
            </div>
            <div className="rounded-xl bg-[#142238] text-white p-3 sm:col-span-2 lg:col-span-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[11px] text-white/70">Expected Net Monthly Billing ({formatBillingMonth(payload.billing_month)})</p>
                <p className="mt-0.5 text-xl font-editorial tabular-nums">
                  {formatINR(payload.summary.expected_net_billing_paise)}
                </p>
              </div>
              <div className="text-[11px] text-white/75 text-right tabular-nums">
                <div>Existing accounts: {payload.summary.existing_accounts_count}</div>
                <div>Net food wallet: {formatINR(payload.summary.expected_net_wallet_paise)}</div>
              </div>
            </div>
          </div>

          {/* Toggle & Search */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="inline-flex rounded-xl bg-[#F7F7F3] p-1 border border-[#142238]/10 self-start">
              <button
                type="button"
                onClick={() => setViewMode('batches')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                  viewMode === 'batches' ? 'bg-white text-[#142238] shadow-xs' : 'text-[#5F6B78]'
                }`}
              >
                Batch-wise ({payload.batches.length})
              </button>
              <button
                type="button"
                onClick={() => setViewMode('students')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                  viewMode === 'students' ? 'bg-white text-[#142238] shadow-xs' : 'text-[#5F6B78]'
                }`}
              >
                Student-wise ({payload.students.length})
              </button>
            </div>
            <div className="w-full sm:w-64">
              <Input
                label="Search preview"
                placeholder={viewMode === 'batches' ? 'Filter batches...' : 'Search name, roll no, batch...'}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                leftIcon={<Search className="w-3.5 h-3.5" />}
              />
            </div>
          </div>

          {/* Batch-wise / Student-wise Table */}
          <div className="rounded-xl border border-[#142238]/10 overflow-x-auto max-h-96 overflow-y-auto">
            {viewMode === 'batches' ? (
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F7F7F3] text-[#5F6B78] sticky top-0">
                  <tr>
                    <th className="px-3.5 py-2">Batch</th>
                    <th className="px-3.5 py-2 text-right">Students</th>
                    <th className="px-3.5 py-2 text-right">Reps</th>
                    <th className="px-3.5 py-2 text-right">Fixed</th>
                    <th className="px-3.5 py-2 text-right">Base Wallet</th>
                    <th className="px-3.5 py-2 text-right">Rep Benefit</th>
                    <th className="px-3.5 py-2 text-right">Reduction</th>
                    <th className="px-3.5 py-2 text-right">Net Billing</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8">
                  {filteredBatches.map((b) => (
                    <tr key={b.batch_id ?? b.batch_name}>
                      <td className="px-3.5 py-2 font-medium text-[#142238]">{b.batch_name}</td>
                      <td className="px-3.5 py-2 text-right tabular-nums">{b.student_count}</td>
                      <td className="px-3.5 py-2 text-right tabular-nums">{b.rep_count}</td>
                      <td className="px-3.5 py-2 text-right tabular-nums">{formatINR(b.expected_fixed_paise)}</td>
                      <td className="px-3.5 py-2 text-right tabular-nums">{formatINR(b.base_wallet_paise)}</td>
                      <td className="px-3.5 py-2 text-right tabular-nums text-[#245235]">
                        {b.applied_rep_benefit_paise > 0 ? `-${formatINR(b.applied_rep_benefit_paise)}` : '—'}
                      </td>
                      <td className="px-3.5 py-2 text-right tabular-nums text-[#245235]">
                        {b.applied_reduction_paise > 0 ? `-${formatINR(b.applied_reduction_paise)}` : '—'}
                      </td>
                      <td className="px-3.5 py-2 text-right tabular-nums font-semibold text-[#142238]">
                        {formatINR(b.expected_net_total_paise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F7F7F3] text-[#5F6B78] sticky top-0">
                  <tr>
                    <th className="px-3.5 py-2">Student</th>
                    <th className="px-3.5 py-2">Batch</th>
                    <th className="px-3.5 py-2 text-right">Fixed</th>
                    <th className="px-3.5 py-2 text-right">Rep</th>
                    <th className="px-3.5 py-2 text-right">Reduction</th>
                    <th className="px-3.5 py-2 text-right">Capped</th>
                    <th className="px-3.5 py-2 text-right">Net Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8">
                  {filteredStudents.map((s) => (
                    <tr key={s.student_id}>
                      <td className="px-3.5 py-2">
                        <div className="font-medium text-[#142238]">{s.full_name}</div>
                        <div className="text-[10px] text-[#5F6B78] tabular-nums">
                          {s.roll_no}{s.is_monthly_rep ? ' · Mess Rep' : ''}{s.account_exists ? ' · Exists' : ''}
                        </div>
                      </td>
                      <td className="px-3.5 py-2 text-[#5F6B78]">{s.batch_name}</td>
                      <td className="px-3.5 py-2 text-right tabular-nums">{formatINR(s.expected_fixed_paise)}</td>
                      <td className="px-3.5 py-2 text-right tabular-nums text-[#245235]">
                        {s.applied_rep_benefit_paise > 0 ? `-${formatINR(s.applied_rep_benefit_paise)}` : '—'}
                      </td>
                      <td className="px-3.5 py-2 text-right tabular-nums text-[#245235]">
                        {s.applied_reduction_paise > 0 ? `-${formatINR(s.applied_reduction_paise)}` : '—'}
                      </td>
                      <td className="px-3.5 py-2 text-right tabular-nums text-[#8A6D3B]">
                        {s.excess_forfeited_paise > 0 ? formatINR(s.excess_forfeited_paise) : '—'}
                      </td>
                      <td className="px-3.5 py-2 text-right tabular-nums font-semibold text-[#142238]">
                        {formatINR(s.expected_net_total_paise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </section>
  );
};
