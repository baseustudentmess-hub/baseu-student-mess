import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  IndianRupee,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  ResponsiveTable,
  Skeleton,
  StatusBadge,
  Textarea,
  useToast,
  type TableColumn,
} from '../design-system';
import {
  REDUCTION_CREDIT_PER_DAY_PAISE,
  calculateRepresentativeBenefitPaise,
  formatBillingMonth,
  formatINR,
  formatShortDate,
  getCurrentIstBillingMonth,
  resolveFeeConfigurationForMonth,
  resolveUpcomingFeeConfigurations,
} from '../domain/finance';
import {
  applyMessFeeConfigurationAdmin,
  fetchFeeConfigurations,
  previewMessFeeImpactAdmin,
} from '../services/repAndFeeService';
import type {
  FeeImpactPreviewPayload,
  MessFeeConfigurationRecord,
} from '../types/portal';

function getNextMonthInputDefault(currentBillingMonth: string): string {
  const [y, m] = currentBillingMonth.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m, 1)); // m is already 1-based, so UTC(y, m, 1) is next month
  return dt.toISOString().slice(0, 7); // YYYY-MM
}

interface AdminFeeSettingsViewProps {
  onRefreshParent?: () => Promise<void> | void;
}

export const AdminFeeSettingsView: React.FC<AdminFeeSettingsViewProps> = ({
  onRefreshParent,
}) => {
  const { showToast } = useToast();
  const currentIstMonth = getCurrentIstBillingMonth();
  const minFutureMonth = useMemo(
    () => getNextMonthInputDefault(currentIstMonth),
    [currentIstMonth]
  );

  const [configs, setConfigs] = useState<MessFeeConfigurationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Form inputs (in whole rupees -> converted cleanly to integer paise)
  const [applyMode, setApplyMode] = useState<'current_month' | 'future_month'>(
    'future_month'
  );
  const [fixedRupees, setFixedRupees] = useState('1700');
  const [mealRupees, setMealRupees] = useState('3000');
  const [dailyRupees, setDailyRupees] = useState('100');
  const [effectiveMonthInput, setEffectiveMonthInput] =
    useState(minFutureMonth);
  const [changeReason, setChangeReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [impactPreview, setImpactPreview] =
    useState<FeeImpactPreviewPayload | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadConfigs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await fetchFeeConfigurations();
      setConfigs(rows);
      const current = resolveFeeConfigurationForMonth(rows, currentIstMonth);
      if (current) {
        setFixedRupees(String(Math.round(current.fixed_charge_paise / 100)));
        setMealRupees(
          String(Math.round(current.monthly_meal_allocation_paise / 100))
        );
        setDailyRupees(String(Math.round(current.daily_meal_price_paise / 100)));
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load mess fee configurations.'
      );
    } finally {
      setLoading(false);
    }
  }, [currentIstMonth]);

  useEffect(() => {
    loadConfigs();
  }, [loadConfigs]);

  const currentConfig = useMemo(
    () => resolveFeeConfigurationForMonth(configs, currentIstMonth),
    [configs, currentIstMonth]
  );

  const upcomingConfigs = useMemo(
    () => resolveUpcomingFeeConfigurations(configs, currentIstMonth),
    [configs, currentIstMonth]
  );

  const parsedFixedPaise = Math.round(Number(fixedRupees || 0) * 100);
  const parsedMealPaise = Math.round(Number(mealRupees || 0) * 100);
  const parsedDailyPaise = Math.round(Number(dailyRupees || 0) * 100);
  const computedTotalPaise =
    (Number.isFinite(parsedFixedPaise) ? parsedFixedPaise : 0) +
    (Number.isFinite(parsedMealPaise) ? parsedMealPaise : 0);
  const computedRepBenefitPaise = calculateRepresentativeBenefitPaise(
    Number.isFinite(parsedDailyPaise) ? parsedDailyPaise : 0
  );

  const targetMonthIso =
    applyMode === 'current_month'
      ? currentIstMonth
      : `${effectiveMonthInput}-01`;

  const existingBaseConfig = useMemo(
    () =>
      resolveFeeConfigurationForMonth(configs, targetMonthIso) ?? currentConfig,
    [configs, targetMonthIso, currentConfig]
  );

  const existingFixedPaise = existingBaseConfig?.fixed_charge_paise ?? 170_000;
  const existingMealPaise =
    existingBaseConfig?.monthly_meal_allocation_paise ?? 300_000;
  const existingDailyPaise =
    existingBaseConfig?.daily_meal_price_paise ?? REDUCTION_CREDIT_PER_DAY_PAISE;
  const existingTotalPaise = existingFixedPaise + existingMealPaise;

  const fixedDiffPaise = parsedFixedPaise - existingFixedPaise;
  const mealDiffPaise = parsedMealPaise - existingMealPaise;
  const dailyDiffPaise = parsedDailyPaise - existingDailyPaise;
  const totalDiffPaise = computedTotalPaise - existingTotalPaise;

  const handleOpenConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (
      !Number.isFinite(parsedFixedPaise) ||
      parsedFixedPaise < 0 ||
      !Number.isFinite(parsedMealPaise) ||
      parsedMealPaise < 0
    ) {
      setFormError(
        'Fixed charges and monthly meal allocation must be ₹0 or more.'
      );
      return;
    }

    if (!Number.isFinite(parsedDailyPaise) || parsedDailyPaise <= 0) {
      setFormError('Daily meal price must be greater than ₹0.');
      return;
    }

    if (applyMode === 'future_month') {
      if (!/^\d{4}-\d{2}$/.test(effectiveMonthInput)) {
        setFormError('Select a valid future effective month.');
        return;
      }

      const effectiveMonthDate = `${effectiveMonthInput}-01`;
      if (effectiveMonthDate <= currentIstMonth) {
        setFormError(
          `Future schedule must start after ${formatBillingMonth(
            currentIstMonth
          )}. Select "Current Month" above to update the active billing cycle.`
        );
        return;
      }
    }

    setConfirmOpen(true);
    setLoadingPreview(true);
    try {
      const preview = await previewMessFeeImpactAdmin({
        fixedChargePaise: parsedFixedPaise,
        monthlyMealAllocationPaise: parsedMealPaise,
        dailyMealPricePaise: parsedDailyPaise,
        applyMode,
        effectiveFromMonth:
          applyMode === 'future_month' ? `${effectiveMonthInput}-01` : undefined,
      });
      setImpactPreview(preview);
    } catch {
      setImpactPreview(null);
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleConfirmSchedule = async () => {
    setSubmitting(true);
    try {
      const result = await applyMessFeeConfigurationAdmin({
        fixedChargePaise: parsedFixedPaise,
        monthlyMealAllocationPaise: parsedMealPaise,
        dailyMealPricePaise: parsedDailyPaise,
        applyMode,
        effectiveFromMonth:
          applyMode === 'future_month' ? `${effectiveMonthInput}-01` : undefined,
        changeReason,
      });
      setConfirmOpen(false);
      setChangeReason('');
      await Promise.all([loadConfigs(), onRefreshParent?.()]);
      showToast({
        tone: 'success',
        title:
          applyMode === 'current_month'
            ? `Applied fee structure to ${formatBillingMonth(currentIstMonth)}`
            : `Fee update scheduled for ${formatBillingMonth(
                result.configuration.effective_from
              )}`,
        description:
          applyMode === 'current_month'
            ? `Synchronized ${result.accounts_synchronized} account(s) (${result.already_paid_accounts} paid, ${result.pending_verification_accounts} pending, ${result.unpaid_accounts} unpaid).`
            : `Total Monthly Fee: ${formatINR(
                result.configuration.total_monthly_fee_paise
              )} · Daily Meal Price: ${formatINR(
                result.configuration.daily_meal_price_paise
              )}.`,
      });
    } catch (err) {
      setConfirmOpen(false);
      const msg =
        err instanceof Error
          ? err.message
          : 'Unable to apply mess fee configuration.';
      setFormError(msg);
      showToast({
        tone: 'warning',
        title: 'Fee update rejected',
        description: msg,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const formatSignedDiff = (diff: number) =>
    diff === 0
      ? 'No change'
      : diff > 0
      ? `+${formatINR(diff)}`
      : `−${formatINR(Math.abs(diff))}`;

  const historyColumns: TableColumn<MessFeeConfigurationRecord>[] = [
    {
      key: 'effective',
      header: 'Effective Month',
      render: (row) => (
        <div className="space-y-1">
          <p className="font-semibold text-[#142238]">
            {formatBillingMonth(row.effective_from)}
          </p>
          <div className="flex flex-wrap gap-1">
            <StatusBadge
              tone={
                row.application_scope === 'current_month' ? 'demo' : 'posted'
              }
              label={
                row.application_scope === 'current_month'
                  ? 'Current Month'
                  : 'Future Month'
              }
            />
            {row.is_active_version === false && (
              <StatusBadge tone="rejected" label="Superseded" />
            )}
          </div>
          <p className="text-[11px] text-[#5F6B78] tabular-nums">
            Logged {formatShortDate(row.created_at)}
          </p>
        </div>
      ),
    },
    {
      key: 'previous',
      header: 'Previous Config',
      render: (row) =>
        row.previous_total_monthly_fee_paise !== null ? (
          <div className="text-xs text-[#5F6B78] tabular-nums">
            <p>
              Total: {formatINR(row.previous_total_monthly_fee_paise)}
            </p>
            <p>
              Fixed {formatINR(row.previous_fixed_charge_paise ?? 0)} · Meal{' '}
              {formatINR(row.previous_monthly_meal_allocation_paise ?? 0)} · Daily{' '}
              {formatINR(row.previous_daily_meal_price_paise ?? 0)}
            </p>
          </div>
        ) : (
          <span className="text-xs text-[#5F6B78]">Initial Baseline</span>
        ),
    },
    {
      key: 'new_cfg',
      header: 'New Structure & Component Diff',
      render: (row) => (
        <div className="text-xs tabular-nums">
          <p className="font-semibold text-[#142238]">
            Total: {formatINR(row.total_monthly_fee_paise)}
            {row.previous_total_monthly_fee_paise !== null && (
              <span className="ml-1.5 text-[11px] text-[#34465D]">
                (
                {formatSignedDiff(
                  row.total_diff_paise ??
                    row.total_monthly_fee_paise -
                      row.previous_total_monthly_fee_paise
                )}
                )
              </span>
            )}
          </p>
          <p className="text-[#5F6B78]">
            Fixed {formatINR(row.fixed_charge_paise)} · Meal{' '}
            {formatINR(row.monthly_meal_allocation_paise)} · Daily{' '}
            {formatINR(row.daily_meal_price_paise)}
          </p>
        </div>
      ),
    },
    {
      key: 'admin',
      header: 'Admin & Reason',
      render: (row) => (
        <div className="text-xs">
          <p className="font-medium text-[#142238]">
            {row.creator?.full_name ?? 'System / Mess Office'}
          </p>
          <p className="text-[#5F6B78] mt-0.5">
            {row.change_reason ?? '—'}
          </p>
        </div>
      ),
    },
  ];

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-80 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-2xl bg-white border border-[#9E342D]/25 p-8 text-center max-w-xl mx-auto space-y-4">
        <AlertTriangle className="w-8 h-8 text-[#9E342D] mx-auto" />
        <h2 className="font-editorial text-2xl text-[#142238]">
          Unable to load Mess Fee Management
        </h2>
        <p className="text-sm text-[#5F6B78]">{error}</p>
        <Button variant="primary" onClick={loadConfigs}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Current Active Month Fee Overview */}
      <section className="rounded-2xl bg-[#142238] text-white p-6 sm:p-7 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="text-[11px] uppercase tracking-[0.12em] text-[#C8AD7F] font-semibold">
              Active Billing Configuration ·{' '}
              {formatBillingMonth(currentIstMonth)}
            </p>
            <h2 className="mt-1 font-editorial text-2xl sm:text-3xl font-normal">
              Mess Fee Management
            </h2>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={loadConfigs}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Refresh
          </Button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-3 border-t border-white/12">
          <div>
            <p className="text-xs text-white/65">Monthly Fixed Charges</p>
            <p className="mt-1 font-editorial text-2xl tabular-nums">
              {formatINR(currentConfig?.fixed_charge_paise ?? 170000)}
            </p>
          </div>
          <div>
            <p className="text-xs text-white/65">Monthly Meal Allocation</p>
            <p className="mt-1 font-editorial text-2xl text-[#9DBBA5] tabular-nums">
              {formatINR(
                currentConfig?.monthly_meal_allocation_paise ?? 300000
              )}
            </p>
          </div>
          <div>
            <p className="text-xs text-white/65">Total Monthly Fee</p>
            <p className="mt-1 font-editorial text-2xl tabular-nums">
              {formatINR(currentConfig?.total_monthly_fee_paise ?? 470000)}
            </p>
          </div>
          <div>
            <p className="text-xs text-white/65">
              Daily Meal Price (Rep Benefit: 10×)
            </p>
            <p className="mt-1 font-editorial text-2xl text-[#C8AD7F] tabular-nums">
              {formatINR(currentConfig?.daily_meal_price_paise ?? 10000)}
              <span className="text-xs font-sans text-white/75 ml-1.5">
                (Rep:{' '}
                {formatINR(
                  calculateRepresentativeBenefitPaise(
                    currentConfig?.daily_meal_price_paise ?? 10000
                  )
                )}
                )
              </span>
            </p>
          </div>
        </div>
      </section>

      {/* Scheduled Future Fee Banner */}
      {upcomingConfigs.length > 0 && (
        <div className="rounded-2xl bg-[#EEF4EF] border border-[#9DBBA5] p-5 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#245235]">
            <CalendarClock className="w-4 h-4" />
            <span>Upcoming Scheduled Fee Changes</span>
          </div>
          {upcomingConfigs.map((uc) => (
            <p key={uc.id} className="text-xs text-[#202A36] tabular-nums">
              • Effective{' '}
              <strong>{formatBillingMonth(uc.effective_from)}</strong>: Total
              Monthly Fee{' '}
              <strong>{formatINR(uc.total_monthly_fee_paise)}</strong> (Fixed{' '}
              {formatINR(uc.fixed_charge_paise)} + Meal Wallet{' '}
              {formatINR(uc.monthly_meal_allocation_paise)}) · Daily Meal Rate{' '}
              <strong>{formatINR(uc.daily_meal_price_paise)}</strong>
            </p>
          ))}
        </div>
      )}

      {/* Centralized Fee Configuration Editor */}
      <section className="rounded-2xl bg-white border border-[#142238]/10 p-6 sm:p-7 space-y-5">
        <div className="pb-4 border-b border-[#142238]/8">
          <h3 className="text-base font-semibold text-[#142238]">
            Update Mess Fee Configuration
          </h3>
          <p className="text-xs text-[#5F6B78] mt-1 leading-relaxed">
            Configure compulsory Fixed Charges, Monthly Food Wallet Allocation,
            and Daily Meal Price (used for both Mess Reduction credits &amp; 10×
            Representative benefits). Verified payments and issued digital
            receipts are never overwritten.
          </p>
        </div>

        {/* Option A: Current Month vs Option B: Future Month */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Fee application scope">
          <button
            type="button"
            role="radio"
            aria-checked={applyMode === 'current_month'}
            onClick={() => {
              setApplyMode('current_month');
              setFormError(null);
            }}
            className={[
              'text-left rounded-xl border p-4 transition-all cursor-pointer space-y-1',
              applyMode === 'current_month'
                ? 'bg-[#142238]/[0.04] border-[#142238] ring-1 ring-[#142238]'
                : 'bg-white border-[#142238]/14 hover:border-[#142238]/40',
            ].join(' ')}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#142238]">
                Option A — Apply to Current Month ({formatBillingMonth(currentIstMonth)})
              </span>
              <StatusBadge tone="demo" label="Immediate" />
            </div>
            <p className="text-[11px] text-[#5F6B78] leading-snug">
              Synchronizes {formatBillingMonth(currentIstMonth)} balances. Paid
              accounts record separate fee-difference adjustments without
              modifying verified receipts.
            </p>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={applyMode === 'future_month'}
            onClick={() => {
              setApplyMode('future_month');
              setFormError(null);
            }}
            className={[
              'text-left rounded-xl border p-4 transition-all cursor-pointer space-y-1',
              applyMode === 'future_month'
                ? 'bg-[#142238]/[0.04] border-[#142238] ring-1 ring-[#142238]'
                : 'bg-white border-[#142238]/14 hover:border-[#142238]/40',
            ].join(' ')}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#142238]">
                Option B — Schedule for Future Month
              </span>
              <StatusBadge tone="posted" label="Forward Only" />
            </div>
            <p className="text-[11px] text-[#5F6B78] leading-snug">
              Applies automatically from the selected future calendar month
              onward. Current cycle balances remain untouched.
            </p>
          </button>
        </div>

        {formError && (
          <div
            role="alert"
            className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium"
          >
            {formError}
          </div>
        )}

        <form onSubmit={handleOpenConfirm} className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Input
              label="Monthly Fixed Charges (₹) *"
              type="number"
              min="0"
              step="1"
              value={fixedRupees}
              onChange={(e) => setFixedRupees(e.target.value)}
              leftIcon={<IndianRupee className="w-4 h-4" />}
            />
            <Input
              label="Food Wallet Allocation (₹) *"
              type="number"
              min="0"
              step="1"
              value={mealRupees}
              onChange={(e) => setMealRupees(e.target.value)}
              leftIcon={<IndianRupee className="w-4 h-4" />}
            />
            <Input
              label="Daily Meal Price (₹) *"
              type="number"
              min="1"
              step="1"
              value={dailyRupees}
              onChange={(e) => setDailyRupees(e.target.value)}
              helperText={`Reduction: ${formatINR(
                parsedDailyPaise
              )}/day · Rep: ${formatINR(computedRepBenefitPaise)}`}
              leftIcon={<IndianRupee className="w-4 h-4" />}
            />
            {applyMode === 'future_month' ? (
              <Input
                label="Effective From Month *"
                type="month"
                min={minFutureMonth}
                value={effectiveMonthInput}
                onChange={(e) => setEffectiveMonthInput(e.target.value)}
                helperText="Strictly future billing month"
              />
            ) : (
              <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/12 px-3.5 py-2.5 flex flex-col justify-center">
                <p className="text-[11px] font-medium text-[#5F6B78]">
                  Effective Month
                </p>
                <p className="text-sm font-semibold text-[#142238] mt-0.5">
                  {formatBillingMonth(currentIstMonth)}
                </p>
              </div>
            )}
          </div>

          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div>
              <p className="font-semibold text-[#142238]">
                Auto-Computed Total Monthly Fee (Fixed + Food Wallet)
              </p>
              <p className="text-[#5F6B78] mt-0.5 tabular-nums">
                Diff vs current baseline: Total {formatSignedDiff(totalDiffPaise)}{' '}
                (Fixed {formatSignedDiff(fixedDiffPaise)} · Wallet{' '}
                {formatSignedDiff(mealDiffPaise)} · Daily{' '}
                {formatSignedDiff(dailyDiffPaise)})
              </p>
            </div>
            <div className="text-right shrink-0">
              <p className="font-editorial text-2xl text-[#142238] tabular-nums">
                {formatINR(computedTotalPaise)}
              </p>
              <StatusBadge
                tone={applyMode === 'current_month' ? 'demo' : 'posted'}
                label={`Effective ${formatBillingMonth(targetMonthIso)}`}
              />
            </div>
          </div>

          <Textarea
            label="Administrative Reason for Change (Optional)"
            rows={2}
            placeholder="e.g., Senate mess tariff revision"
            value={changeReason}
            onChange={(e) => setChangeReason(e.target.value)}
          />

          <div className="flex justify-end">
            <Button
              type="submit"
              variant="primary"
              leftIcon={<ShieldCheck className="w-4 h-4" />}
            >
              Review Changes &amp; Confirm
            </Button>
          </div>
        </form>
      </section>

      {/* Immutable Fee Configuration Audit History */}
      <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8">
          <h3 className="text-base font-semibold text-[#142238]">
            Fee Configuration History ({configs.length})
          </h3>
          <p className="text-xs text-[#5F6B78] mt-0.5">
            Append-only log of all historical and upcoming fee structures.
          </p>
        </div>

        <ResponsiveTable
          data={configs}
          keyExtractor={(row) => row.id}
          columns={historyColumns}
          emptyState={
            <EmptyState
              icon={<CheckCircle2 className="w-5 h-5" />}
              title="No fee configuration history found"
              description="Apply migration 0008 to initialize baseline fee tracking."
            />
          }
          renderMobileRow={(row) => (
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#142238]">
                  {formatBillingMonth(row.effective_from)}
                </span>
                <span className="font-semibold text-[#142238] tabular-nums">
                  {formatINR(row.total_monthly_fee_paise)}
                </span>
              </div>
              <p className="text-[#5F6B78] tabular-nums">
                Fixed {formatINR(row.fixed_charge_paise)} · Meal{' '}
                {formatINR(row.monthly_meal_allocation_paise)} · Daily{' '}
                {formatINR(row.daily_meal_price_paise)}
              </p>
              {row.change_reason && (
                <p className="text-[#5F6B78]">{row.change_reason}</p>
              )}
            </div>
          )}
        />
      </section>

      {/* Confirmation Dialog with Before-vs-After Component Comparison */}
      <Modal
        open={confirmOpen}
        onClose={() => !submitting && setConfirmOpen(false)}
        title={
          applyMode === 'current_month'
            ? 'Confirm Current-Month Fee Update'
            : 'Confirm Future Mess Fee Schedule'
        }
        subtitle={`Effective Month: ${formatBillingMonth(targetMonthIso)} (${
          applyMode === 'current_month' ? 'Current Cycle' : 'Future Cycle'
        })`}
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
              onClick={handleConfirmSchedule}
              leftIcon={<ShieldCheck className="w-4 h-4" />}
            >
              {applyMode === 'current_month'
                ? 'Apply to Current Month'
                : 'Confirm Fee Schedule'}
            </Button>
          </>
        }
      >
        <div className="space-y-4 text-xs">
          <div className="rounded-xl border border-[#142238]/12 overflow-hidden">
            <table className="w-full text-left tabular-nums">
              <thead>
                <tr className="bg-[#F7F7F3] text-[#5F6B78] border-b border-[#142238]/10">
                  <th className="py-2 px-3 font-medium">Component</th>
                  <th className="py-2 px-3 font-medium text-right">Existing</th>
                  <th className="py-2 px-3 font-medium text-right">New</th>
                  <th className="py-2 px-3 font-medium text-right">Diff</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#142238]/8">
                <tr>
                  <td className="py-2 px-3 text-[#5F6B78]">Fixed Charges</td>
                  <td className="py-2 px-3 text-right">{formatINR(existingFixedPaise)}</td>
                  <td className="py-2 px-3 text-right font-semibold">{formatINR(parsedFixedPaise)}</td>
                  <td className="py-2 px-3 text-right font-medium text-[#34465D]">{formatSignedDiff(fixedDiffPaise)}</td>
                </tr>
                <tr>
                  <td className="py-2 px-3 text-[#5F6B78]">Food Wallet</td>
                  <td className="py-2 px-3 text-right">{formatINR(existingMealPaise)}</td>
                  <td className="py-2 px-3 text-right font-semibold">{formatINR(parsedMealPaise)}</td>
                  <td className="py-2 px-3 text-right font-medium text-[#34465D]">{formatSignedDiff(mealDiffPaise)}</td>
                </tr>
                <tr className="bg-[#F7F7F3]/50 font-semibold">
                  <td className="py-2 px-3 text-[#142238]">Total Monthly Fee</td>
                  <td className="py-2 px-3 text-right">{formatINR(existingTotalPaise)}</td>
                  <td className="py-2 px-3 text-right text-[#142238]">{formatINR(computedTotalPaise)}</td>
                  <td className="py-2 px-3 text-right text-[#142238]">{formatSignedDiff(totalDiffPaise)}</td>
                </tr>
                <tr>
                  <td className="py-2 px-3 text-[#5F6B78]">Daily Meal Price</td>
                  <td className="py-2 px-3 text-right">{formatINR(existingDailyPaise)}</td>
                  <td className="py-2 px-3 text-right font-semibold text-[#245235]">{formatINR(parsedDailyPaise)}</td>
                  <td className="py-2 px-3 text-right font-medium text-[#245235]">{formatSignedDiff(dailyDiffPaise)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {loadingPreview ? (
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3 text-[#5F6B78]">
              Calculating student &amp; ledger impact preview…
            </div>
          ) : (
            impactPreview && (
              <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3.5 space-y-2">
                <p className="font-semibold text-[#142238]">
                  Live Account Impact Preview ({formatBillingMonth(impactPreview.effective_month)})
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 tabular-nums">
                  <div className="bg-white rounded-lg p-2 border border-[#142238]/8">
                    <span className="text-[10px] text-[#5F6B78] block">Fully Paid</span>
                    <strong className="text-[#142238]">{impactPreview.impacted_accounts.fully_paid_students}</strong>
                  </div>
                  <div className="bg-white rounded-lg p-2 border border-[#142238]/8">
                    <span className="text-[10px] text-[#5F6B78] block">Partially Paid</span>
                    <strong className="text-[#142238]">{impactPreview.impacted_accounts.partially_paid_students}</strong>
                  </div>
                  <div className="bg-white rounded-lg p-2 border border-[#142238]/8">
                    <span className="text-[10px] text-[#5F6B78] block">Unpaid</span>
                    <strong className="text-[#142238]">{impactPreview.impacted_accounts.unpaid_students}</strong>
                  </div>
                  <div className="bg-white rounded-lg p-2 border border-[#142238]/8">
                    <span className="text-[10px] text-[#5F6B78] block">Pending Verification</span>
                    <strong className="text-[#8A6727]">{impactPreview.impacted_accounts.pending_verification_students}</strong>
                  </div>
                  <div className="bg-white rounded-lg p-2 border border-[#142238]/8">
                    <span className="text-[10px] text-[#5F6B78] block">Active Reps (10×)</span>
                    <strong className="text-[#245235]">{impactPreview.impacted_accounts.active_representatives}</strong>
                  </div>
                  <div className="bg-white rounded-lg p-2 border border-[#142238]/8">
                    <span className="text-[10px] text-[#5F6B78] block">With Reductions</span>
                    <strong className="text-[#245235]">{impactPreview.impacted_accounts.students_with_reductions}</strong>
                  </div>
                </div>
                {impactPreview.impacted_accounts.potential_overpayment_cases > 0 && (
                  <p className="text-[11px] text-[#9E342D] font-medium">
                    Note: {impactPreview.impacted_accounts.potential_overpayment_cases} already-paid account(s) paid more than the proposed tariff. Verified payment receipts stay preserved; issue refunds or adjustments separately if required.
                  </p>
                )}
              </div>
            )
          )}

          <p className="text-[#5F6B78] leading-relaxed">
            {applyMode === 'current_month'
              ? `Applying to ${formatBillingMonth(
                  currentIstMonth
                )} updates unpaid accounts immediately and calculates separate adjustment deltas for already-paid students without overwriting any verified payment or issued digital receipt.`
              : `Scheduling for ${formatBillingMonth(
                  targetMonthIso
                )} leaves current and historical cycles untouched.`}
          </p>
        </div>
      </Modal>
    </div>
  );
};
