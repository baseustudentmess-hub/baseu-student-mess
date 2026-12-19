import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Award,
  CheckCircle2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Wallet,
} from 'lucide-react';
import {
  Button,
  Input,
  Modal,
  Select,
  Skeleton,
  StatusBadge,
  useToast,
} from '../design-system';
import {
  calculateRepresentativeBenefitPaise,
  formatBillingMonth,
  formatINR,
  formatShortDate,
  getCurrentIstBillingMonth,
  MONTHLY_FIXED_CHARGES_PAISE,
  REPRESENTATIVE_BENEFIT_DAYS,
  resolveFeeConfigurationForMonth,
} from '../domain/finance';
import {
  assignMessRepresentativeAdmin,
  fetchFeeConfigurations,
  fetchStudentRepresentativeOverview,
  issueMonthlyRepBenefitAdmin,
  revokeMessRepresentativeAdmin,
} from '../services/repAndFeeService';
import type {
  MessFeeConfigurationRecord,
  MessRepresentativeRecord,
  ProfileRecord,
  RepresentativeBenefitFrequency,
  RepresentativeBenefitTransactionRecord,
} from '../types/portal';

interface AdminStudentRepresentativePanelProps {
  student: ProfileRecord;
  onRefreshParent: () => Promise<void> | void;
}

export const AdminStudentRepresentativePanel: React.FC<
  AdminStudentRepresentativePanelProps
> = ({ student, onRefreshParent }) => {
  const { showToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [designations, setDesignations] = useState<MessRepresentativeRecord[]>(
    []
  );
  const [benefits, setBenefits] = useState<
    RepresentativeBenefitTransactionRecord[]
  >([]);
  const [feeConfigs, setFeeConfigs] = useState<MessFeeConfigurationRecord[]>(
    []
  );

  // Assignment form state
  const [frequency, setFrequency] =
    useState<RepresentativeBenefitFrequency>('monthly');
  const [issueInitialBenefit, setIssueInitialBenefit] = useState(true);

  // Confirmation modal states
  const [confirmAssignOpen, setConfirmAssignOpen] = useState(false);
  const [confirmMonthlyOpen, setConfirmMonthlyOpen] = useState(false);
  const [confirmRevokeOpen, setConfirmRevokeOpen] = useState(false);
  const [revocationReason, setRevocationReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [repData, fees] = await Promise.all([
        fetchStudentRepresentativeOverview(student.id),
        fetchFeeConfigurations(),
      ]);
      setDesignations(repData.designations);
      setBenefits(repData.benefits);
      setFeeConfigs(fees);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load Mess Representative details.'
      );
    } finally {
      setLoading(false);
    }
  }, [student.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const currentIstMonth = getCurrentIstBillingMonth();
  const activeFee = useMemo(
    () => resolveFeeConfigurationForMonth(feeConfigs, currentIstMonth),
    [feeConfigs, currentIstMonth]
  );
  const dailyMealPricePaise = activeFee?.daily_meal_price_paise ?? 10_000;
  const fixedChargeFallbackPaise =
    activeFee?.fixed_charge_paise ?? MONTHLY_FIXED_CHARGES_PAISE;
  const benefitPreviewPaise =
    calculateRepresentativeBenefitPaise(dailyMealPricePaise);

  const activeRep = useMemo(
    () => designations.find((d) => d.status === 'active') ?? null,
    [designations]
  );
  const latestRevokedRep = useMemo(
    () => designations.find((d) => d.status === 'revoked') ?? null,
    [designations]
  );

  const totalBenefitsCreditedPaise = useMemo(
    () => benefits.reduce((sum, item) => sum + item.amount_paise, 0),
    [benefits]
  );

  const currentMonthAlreadyCredited = useMemo(() => {
    if (!activeRep) return false;
    return benefits.some(
      (b) =>
        b.representative_id === activeRep.id &&
        b.billing_month === currentIstMonth
    );
  }, [activeRep, benefits, currentIstMonth]);

  const handleConfirmAssign = async () => {
    setSubmitting(true);
    try {
      const res = await assignMessRepresentativeAdmin({
        studentId: student.id,
        benefitFrequency: frequency,
        issueInitialBenefit,
      });
      setConfirmAssignOpen(false);
      await loadData();
      await onRefreshParent();
      showToast({
        tone: 'success',
        title: `${student.full_name} designated as Mess Representative`,
        description: res.initial_benefit
          ? `${formatINR(
              res.initial_benefit.amount_paise
            )} credited to Food Wallet (${
              frequency === 'monthly' ? 'Monthly' : 'One-Time'
            }).`
          : 'Representative designation saved without initial credit.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Assignment failed',
        description:
          err instanceof Error
            ? err.message
            : 'Could not assign Mess Representative.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmMonthlyBenefit = async () => {
    if (!activeRep) return;
    setSubmitting(true);
    try {
      const tx = await issueMonthlyRepBenefitAdmin({
        representativeId: activeRep.id,
        billingMonth: currentIstMonth,
      });
      setConfirmMonthlyOpen(false);
      await loadData();
      await onRefreshParent();
      showToast({
        tone: 'success',
        title: 'Monthly representative benefit credited',
        description: `${formatINR(
          tx.amount_paise
        )} added to Food Wallet for ${formatBillingMonth(currentIstMonth)}.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Benefit credit failed',
        description:
          err instanceof Error
            ? err.message
            : 'Could not credit monthly representative benefit.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!activeRep) return;
    setSubmitting(true);
    try {
      await revokeMessRepresentativeAdmin({
        representativeId: activeRep.id,
        revocationReason: revocationReason.trim() || undefined,
      });
      setConfirmRevokeOpen(false);
      setRevocationReason('');
      await loadData();
      await onRefreshParent();
      showToast({
        tone: 'warning',
        title: 'Representative status revoked',
        description:
          'Future monthly credits are stopped. All historical benefits remain preserved.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Revocation failed',
        description:
          err instanceof Error
            ? err.message
            : 'Could not revoke representative status.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      aria-label="Mess Representative"
      className="rounded-xl border border-[#142238]/12 bg-[#F7F7F3]/70 p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Award className="w-4 h-4 text-[#C8AD7F]" />
          <h3 className="text-sm font-semibold text-[#142238]">
            Mess Representative
          </h3>
        </div>
        <div className="flex items-center gap-2">
          {activeRep ? (
            <StatusBadge
              tone="approved"
              label={`Active · ${
                activeRep.benefit_frequency === 'monthly'
                  ? 'Monthly'
                  : 'One-Time'
              }`}
            />
          ) : latestRevokedRep ? (
            <StatusBadge tone="rejected" label="Revoked" />
          ) : (
            <StatusBadge tone="pending" label="Not Designated" />
          )}
          <button
            type="button"
            onClick={() => void loadData()}
            className="text-xs text-[#5F6B78] hover:text-[#142238] p-1 rounded-md cursor-pointer"
            title="Refresh Mess Representative status"
          >
            <RefreshCw
              className={['w-3.5 h-3.5', loading ? 'animate-spin' : ''].join(
                ' '
              )}
            />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : error ? (
        <div className="rounded-lg bg-[#FDF2F1] border border-[#9E342D]/25 p-3 text-xs text-[#9E342D] flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      ) : (
        <>
          {/* Summary KPI strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
            <div className="rounded-lg bg-white border border-[#142238]/10 p-3">
              <p className="text-[11px] uppercase tracking-[0.06em] text-[#5F6B78]">
                Total Benefits Credited
              </p>
              <p className="mt-1 font-editorial text-xl text-[#245235] tabular-nums">
                {formatINR(totalBenefitsCreditedPaise)}
              </p>
            </div>
            <div className="rounded-lg bg-white border border-[#142238]/10 p-3">
              <p className="text-[11px] uppercase tracking-[0.06em] text-[#5F6B78]">
                Assignment Date
              </p>
              <p className="mt-1 font-medium text-[#142238] tabular-nums">
                {activeRep
                  ? formatShortDate(activeRep.assigned_at)
                  : latestRevokedRep
                  ? formatShortDate(latestRevokedRep.assigned_at)
                  : '—'}
              </p>
            </div>
            <div className="rounded-lg bg-white border border-[#142238]/10 p-3 col-span-2 sm:col-span-1">
              <p className="text-[11px] uppercase tracking-[0.06em] text-[#5F6B78]">
                Revocation Date
              </p>
              <p className="mt-1 font-medium text-[#142238] tabular-nums">
                {activeRep
                  ? 'Active'
                  : latestRevokedRep?.revoked_at
                  ? formatShortDate(latestRevokedRep.revoked_at)
                  : '—'}
              </p>
            </div>
          </div>

          {activeRep ? (
            <div className="rounded-xl bg-white border border-[#142238]/10 p-3.5 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-[#142238]">
                    Active Designation (
                    {activeRep.benefit_frequency === 'monthly'
                      ? 'Monthly Recurring'
                      : 'One-Time Benefit'}
                    )
                  </p>
                  <p className="text-[#5F6B78] mt-0.5 tabular-nums">
                    Current calculation: {REPRESENTATIVE_BENEFIT_DAYS} days ×{' '}
                    {formatINR(dailyMealPricePaise)}/day ={' '}
                    <strong className="text-[#245235]">
                      {formatINR(benefitPreviewPaise)}
                    </strong>{' '}
                    (Food Wallet only)
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {activeRep.benefit_frequency === 'monthly' &&
                  (currentMonthAlreadyCredited ? (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#EEF4EF] border border-[#9DBBA5]/60 px-2.5 py-1.5 text-xs font-medium text-[#245235]">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {formatBillingMonth(currentIstMonth)} benefit credited
                    </span>
                  ) : (
                    <Button
                      variant="approve"
                      size="sm"
                      onClick={() => setConfirmMonthlyOpen(true)}
                      leftIcon={<Wallet className="w-3.5 h-3.5" />}
                    >
                      Credit {formatBillingMonth(currentIstMonth)} Benefit (
                      {formatINR(benefitPreviewPaise)})
                    </Button>
                  ))}

                <Button
                  variant="reject"
                  size="sm"
                  onClick={() => setConfirmRevokeOpen(true)}
                >
                  Revoke Status
                </Button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-white border border-[#142238]/10 p-3.5 space-y-3 text-xs">
              {latestRevokedRep?.revocation_reason && (
                <div className="rounded-lg bg-[#FDF2F1] border border-[#9E342D]/20 px-3 py-2 text-[#9E342D]">
                  Previous revocation note: {latestRevokedRep.revocation_reason}
                </div>
              )}

              {student.account_status !== 'active' ? (
                <p className="text-[#5F6B78]">
                  Only <strong>active</strong> student accounts can be
                  designated as a Mess Representative.
                </p>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                    <Select
                      label="Benefit Frequency"
                      value={frequency}
                      onChange={(e) =>
                        setFrequency(
                          e.target.value as RepresentativeBenefitFrequency
                        )
                      }
                    >
                      <option value="monthly">
                        Monthly Benefit (10× daily rate / month)
                      </option>
                      <option value="one_time">
                        One-Time Benefit (10× daily rate once)
                      </option>
                    </Select>

                    <div className="rounded-lg bg-[#F7F7F3] border border-[#142238]/10 px-3 py-2.5 tabular-nums">
                      <p className="text-[11px] uppercase tracking-[0.06em] text-[#5F6B78]">
                        Computed Benefit ({formatBillingMonth(currentIstMonth)})
                      </p>
                      <p className="font-semibold text-[#245235] mt-0.5">
                        {REPRESENTATIVE_BENEFIT_DAYS} ×{' '}
                        {formatINR(dailyMealPricePaise)} ={' '}
                        {formatINR(benefitPreviewPaise)}
                      </p>
                    </div>
                  </div>

                  <label className="flex items-start gap-2.5 cursor-pointer text-xs text-[#202A36]">
                    <input
                      type="checkbox"
                      checked={issueInitialBenefit}
                      onChange={(e) =>
                        setIssueInitialBenefit(e.target.checked)
                      }
                      className="mt-0.5 rounded border-[#142238]/25 text-[#142238]"
                    />
                    <span>
                      Credit initial{' '}
                      <strong className="tabular-nums">
                        {formatINR(benefitPreviewPaise)}
                      </strong>{' '}
                      to Food Wallet for {formatBillingMonth(currentIstMonth)}{' '}
                      immediately (Fixed charges{' '}
                      <span className="tabular-nums">
                        {formatINR(fixedChargeFallbackPaise)}
                      </span>{' '}
                      remain untouched).
                    </span>
                  </label>

                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => setConfirmAssignOpen(true)}
                    leftIcon={<Plus className="w-3.5 h-3.5" />}
                  >
                    Assign as Mess Representative
                  </Button>
                </>
              )}
            </div>
          )}

          {/* Benefit Transaction History */}
          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5F6B78]">
              Representative Benefit History ({benefits.length})
            </p>
            {benefits.length === 0 ? (
              <p className="text-xs text-[#5F6B78] bg-white rounded-lg border border-[#142238]/8 px-3 py-2.5">
                No Mess Representative benefit transactions recorded for this
                student yet.
              </p>
            ) : (
              <div className="rounded-lg bg-white border border-[#142238]/10 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#142238]/10 text-[11px] uppercase tracking-[0.06em] text-[#5F6B78]">
                      <th className="py-2 px-3 font-medium">Period</th>
                      <th className="py-2 px-3 font-medium">Rate Snapshot</th>
                      <th className="py-2 px-3 font-medium text-right">
                        Wallet Credit
                      </th>
                      <th className="py-2 px-3 font-medium text-right">
                        Awarded
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#142238]/8">
                    {benefits.map((tx) => (
                      <tr key={tx.id}>
                        <td className="py-2 px-3 font-medium text-[#142238] tabular-nums">
                          {formatBillingMonth(tx.billing_month)}
                          <span className="block text-[11px] font-mono text-[#5F6B78]">
                            {tx.benefit_period}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-[#5F6B78] tabular-nums">
                          {tx.benefit_days} days ×{' '}
                          {formatINR(tx.daily_meal_price_snapshot_paise)}
                        </td>
                        <td className="py-2 px-3 text-right font-semibold text-[#245235] tabular-nums">
                          +{formatINR(tx.amount_paise)}
                        </td>
                        <td className="py-2 px-3 text-right text-[#5F6B78] tabular-nums">
                          {formatShortDate(tx.created_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* Confirmation: Assign Representative */}
      <Modal
        open={confirmAssignOpen}
        onClose={() => !submitting && setConfirmAssignOpen(false)}
        title="Confirm Mess Representative Assignment"
        subtitle={`Assign ${student.full_name} (${student.student_roll_no ?? student.university_email})`}
      >
        <div className="space-y-4 text-sm text-[#202A36]">
          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-[#5F6B78]">Benefit Frequency</span>
              <span className="font-semibold text-[#142238]">
                {frequency === 'monthly'
                  ? 'Monthly Recurring'
                  : 'One-Time Benefit'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#5F6B78]">Applicable Daily Meal Price</span>
              <span className="font-semibold text-[#142238] tabular-nums">
                {formatINR(dailyMealPricePaise)} / day
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#5F6B78]">
                Food Wallet Credit ({REPRESENTATIVE_BENEFIT_DAYS} days)
              </span>
              <span className="font-semibold text-[#245235] tabular-nums">
                {issueInitialBenefit
                  ? `+${formatINR(benefitPreviewPaise)}`
                  : '₹0 immediately (assign only)'}
              </span>
            </div>
          </div>

          <p className="text-xs text-[#5F6B78] leading-relaxed">
            Representative benefits are credited strictly to the student&apos;s{' '}
            <strong>Food Wallet only</strong>. Compulsory fixed charges and
            the monthly fee payable remain unchanged.
          </p>

          <div className="flex justify-end gap-2.5 pt-2">
            <Button
              variant="secondary"
              onClick={() => setConfirmAssignOpen(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={submitting}
              onClick={handleConfirmAssign}
            >
              Confirm Assignment
            </Button>
          </div>
        </div>
      </Modal>

      {/* Confirmation: Issue Monthly Benefit */}
      <Modal
        open={confirmMonthlyOpen}
        onClose={() => !submitting && setConfirmMonthlyOpen(false)}
        title="Confirm Monthly Representative Credit"
        subtitle={`${student.full_name} · ${formatBillingMonth(currentIstMonth)}`}
      >
        <div className="space-y-4 text-sm text-[#202A36]">
          <p className="text-xs text-[#5F6B78] leading-relaxed">
            This will atomically credit{' '}
            <strong className="text-[#245235] tabular-nums">
              {formatINR(benefitPreviewPaise)}
            </strong>{' '}
            ({REPRESENTATIVE_BENEFIT_DAYS} ×{' '}
            {formatINR(dailyMealPricePaise)}) to this
            student&apos;s Food Wallet for{' '}
            <strong>{formatBillingMonth(currentIstMonth)}</strong>. Duplicate
            credits for the same billing period are prevented at the database
            level.
          </p>
          <div className="flex justify-end gap-2.5">
            <Button
              variant="secondary"
              onClick={() => setConfirmMonthlyOpen(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              variant="approve"
              loading={submitting}
              onClick={handleConfirmMonthlyBenefit}
            >
              Credit Food Wallet
            </Button>
          </div>
        </div>
      </Modal>

      {/* Confirmation: Revoke Representative */}
      <Modal
        open={confirmRevokeOpen}
        onClose={() => !submitting && setConfirmRevokeOpen(false)}
        title="Revoke Mess Representative Status"
        subtitle={`${student.full_name} (${student.student_roll_no ?? student.university_email})`}
      >
        <div className="space-y-4">
          <p className="text-xs text-[#5F6B78] leading-relaxed">
            Revoking representative status stops all future monthly benefits
            immediately while keeping historical benefit credits and wallet
            transactions permanently intact.
          </p>
          <Input
            label="Reason for Revocation (Optional)"
            placeholder="e.g., End of semester committee term"
            value={revocationReason}
            onChange={(e) => setRevocationReason(e.target.value)}
          />
          <div className="flex justify-end gap-2.5">
            <Button
              variant="secondary"
              onClick={() => setConfirmRevokeOpen(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              variant="reject"
              loading={submitting}
              onClick={handleConfirmRevoke}
            >
              Confirm Revocation
            </Button>
          </div>
        </div>
      </Modal>
    </section>
  );
};
