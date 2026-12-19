import React, { useMemo, useState } from 'react';
import { History, RefreshCcw, ReceiptIndianRupee } from 'lucide-react';
import {
  Button,
  Input,
  Modal,
  Select,
  StatusBadge,
  Textarea,
  useToast,
} from '../design-system';
import {
  COMMITTEE_NAME,
  computeFlexiblePaymentOptions,
  formatINR,
  formatPaymentMethodLabel,
  formatShortDate,
  getEffectivePaymentSnapshot,
  paymentStatusToBadgeTone,
  resolveFeeConfigurationForMonth,
} from '../domain/finance';
import {
  correctPaymentAdmin,
  initiateRefundAdmin,
  recordManualPaymentAdmin,
  updateRefundStatusAdmin,
} from '../services/adminService';
import type {
  AdminPaymentView,
  MessFeeConfigurationRecord,
  MonthlyAccountRecord,
  PaymentComponent,
  PaymentCorrectionRecord,
  PaymentRefundRecord,
  ProfileRecord,
  RefundStatus,
} from '../types/portal';

// ---------------------------------------------------------------------------
// 1. Admin Manual Payment Entry Modal (Cash / Bank Transfer / Other)
// ---------------------------------------------------------------------------
interface ManualPaymentModalProps {
  open: boolean;
  onClose: () => void;
  students: ProfileRecord[];
  allMonthlyAccounts: MonthlyAccountRecord[];
  feeConfigurations: MessFeeConfigurationRecord[];
  defaultBillingMonth: string;
  onSuccess: () => Promise<void>;
}

export const ManualPaymentModal: React.FC<ManualPaymentModalProps> = ({
  open,
  onClose,
  students,
  allMonthlyAccounts,
  feeConfigurations,
  defaultBillingMonth,
  onSuccess,
}) => {
  const { showToast } = useToast();
  const activeStudents = useMemo(
    () => students.filter((s) => s.account_status === 'active'),
    [students]
  );

  const [studentId, setStudentId] = useState<string>('');
  const [billingMonth, setBillingMonth] = useState<string>(
    defaultBillingMonth.slice(0, 7)
  );
  const [component, setComponent] = useState<PaymentComponent>('both');
  const [method, setMethod] = useState<'cash' | 'bank_transfer' | 'other'>(
    'cash'
  );
  const [reference, setReference] = useState('');
  const [paidDate, setPaidDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [remarks, setRemarks] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveStudentId = studentId || activeStudents[0]?.id || '';
  const selectedStudent = activeStudents.find(
    (s) => s.id === effectiveStudentId
  );
  const billingMonthIso = `${billingMonth}-01`;

  const selectedAccount = useMemo(
    () =>
      allMonthlyAccounts.find(
        (a) =>
          a.student_id === effectiveStudentId &&
          a.billing_month === billingMonthIso
      ) ?? null,
    [allMonthlyAccounts, effectiveStudentId, billingMonthIso]
  );

  const feeConfig = useMemo(
    () => resolveFeeConfigurationForMonth(feeConfigurations, billingMonthIso),
    [feeConfigurations, billingMonthIso]
  );

  const options = useMemo(
    () => computeFlexiblePaymentOptions(selectedAccount, feeConfig),
    [selectedAccount, feeConfig]
  );

  const selectedOption =
    options.find((o) => o.component === component) ?? options[2];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!effectiveStudentId) {
      setError('Please select an active resident student.');
      return;
    }
    if (selectedAccount && !selectedOption.eligible) {
      setError(
        selectedOption.disabledReason ??
          'Selected component is not payable for this billing cycle.'
      );
      return;
    }
    if (method === 'bank_transfer' && reference.trim().length < 4) {
      setError('Enter the bank UTR / reference number for bank transfers.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await recordManualPaymentAdmin({
        studentId: effectiveStudentId,
        billingMonth: billingMonthIso,
        paymentComponent: component,
        paymentMethod: method,
        referenceNumber: reference || undefined,
        paidAt: `${paidDate}T12:00:00+05:30`,
        remarks: remarks || undefined,
      });

      await onSuccess();
      setReference('');
      setRemarks('');
      onClose();
      showToast({
        tone: 'success',
        title: 'Manual payment recorded & verified',
        description: `Receipt ${res.receipt.receipt_number} (${formatINR(res.payment.amount_paise)}) issued under ${COMMITTEE_NAME}.`,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to record manual payment.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title="Record Manual Official Payment"
      subtitle={`${COMMITTEE_NAME} · Validated strictly against Mess Fee Configuration`}
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-xs">
        {error && (
          <div
            role="alert"
            className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-3.5 py-2.5 text-[#9E342D] font-medium"
          >
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="Resident Student *"
            value={effectiveStudentId}
            onChange={(e) => setStudentId(e.target.value)}
          >
            {activeStudents.map((s) => (
              <option key={s.id} value={s.id}>
                {s.full_name} ({s.student_roll_no ?? 'No ID'})
              </option>
            ))}
          </Select>

          <Input
            label="Billing Month *"
            type="month"
            value={billingMonth}
            onChange={(e) => setBillingMonth(e.target.value)}
            required
          />
        </div>

        {selectedStudent && (
          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 px-3.5 py-2.5 flex flex-wrap justify-between gap-2">
            <span className="text-[#5F6B78]">
              Reg. No:{' '}
              <strong className="font-mono text-[#142238]">
                {selectedStudent.student_roll_no ?? '—'}
              </strong>
            </span>
            <span className="text-[#5F6B78]">
              Month Tariff:{' '}
              <strong className="text-[#142238] tabular-nums">
                {formatINR(
                  selectedAccount?.amount_payable_paise ??
                    feeConfig?.total_monthly_fee_paise ??
                    470_000
                )}
              </strong>
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {options.map((opt) => {
            const active = component === opt.component;
            return (
              <button
                key={opt.component}
                type="button"
                onClick={() => setComponent(opt.component)}
                className={[
                  'text-left rounded-xl border p-3 transition-all cursor-pointer',
                  active
                    ? 'bg-[#142238] text-white border-[#142238]'
                    : 'bg-white border-[#142238]/15 text-[#142238]',
                ].join(' ')}
              >
                <p className="text-[11px] font-medium opacity-80">
                  {opt.component === 'fixed_only'
                    ? 'Fixed Charges'
                    : opt.component === 'wallet_only'
                    ? 'Food Wallet'
                    : 'Both Together'}
                </p>
                <p className="font-editorial text-lg tabular-nums mt-0.5">
                  {formatINR(opt.amountPaise)}
                </p>
                <p className="text-[10px] opacity-75 mt-0.5">{opt.statusLabel}</p>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Select
            label="Payment Method *"
            value={method}
            onChange={(e) =>
              setMethod(e.target.value as 'cash' | 'bank_transfer' | 'other')
            }
          >
            <option value="cash">Cash (Mess Counter)</option>
            <option value="bank_transfer">Bank Transfer (NEFT/IMPS)</option>
            <option value="other">Other Official Mode</option>
          </Select>

          <Input
            label="Receipt / Bank Reference"
            placeholder={method === 'cash' ? 'Optional voucher #' : 'UTR / Ref #'}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
          />

          <Input
            label="Payment Date *"
            type="date"
            value={paidDate}
            onChange={(e) => setPaidDate(e.target.value)}
            required
          />
        </div>

        <Textarea
          label="Remarks / Counter Notes"
          rows={2}
          placeholder="Optional audit note (e.g., Paid in cash to Mess Warden)"
          value={remarks}
          onChange={(e) => setRemarks(e.target.value)}
        />

        <div className="flex justify-end gap-2 pt-2">
          <Button
            type="button"
            variant="secondary"
            disabled={submitting}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={submitting}
            leftIcon={<ReceiptIndianRupee className="w-3.5 h-3.5" />}
          >
            Confirm &amp; Issue Receipt ({formatINR(selectedOption.amountPaise)})
          </Button>
        </div>
      </form>
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// 2. Admin Payment Correction Modal (Append-Only Audit Trail)
// ---------------------------------------------------------------------------
interface PaymentCorrectionModalProps {
  payment: AdminPaymentView | null;
  corrections: PaymentCorrectionRecord[];
  onClose: () => void;
  onSuccess: () => Promise<void>;
}

export const PaymentCorrectionModal: React.FC<PaymentCorrectionModalProps> = ({
  payment,
  corrections,
  onClose,
  onSuccess,
}) => {
  const { showToast } = useToast();
  const eff = payment ? getEffectivePaymentSnapshot(payment) : null;

  const [component, setComponent] = useState<PaymentComponent>(
    eff?.component ?? 'both'
  );
  const [fixedInr, setFixedInr] = useState(
    eff ? String(Math.round(eff.fixedComponentPaise / 100)) : '0'
  );
  const [walletInr, setWalletInr] = useState(
    eff ? String(Math.round(eff.walletComponentPaise / 100)) : '0'
  );
  const [method, setMethod] = useState(eff?.method ?? 'upi_qr');
  const [reference, setReference] = useState(eff?.reference ?? '');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (payment) {
      const snap = getEffectivePaymentSnapshot(payment);
      setComponent(snap.component);
      setFixedInr(String(Math.round(snap.fixedComponentPaise / 100)));
      setWalletInr(String(Math.round(snap.walletComponentPaise / 100)));
      setMethod(snap.method);
      setReference(snap.reference ?? '');
      setReason('');
      setError(null);
    }
  }, [payment]);

  const historyForPayment = useMemo(
    () =>
      payment
        ? corrections.filter((c) => c.payment_id === payment.id)
        : [],
    [corrections, payment]
  );

  const fixedPaise = Math.max(0, Math.round(Number(fixedInr || 0) * 100));
  const walletPaise = Math.max(0, Math.round(Number(walletInr || 0) * 100));
  const totalCorrectedPaise = fixedPaise + walletPaise;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payment) return;
    setError(null);

    if (totalCorrectedPaise <= 0) {
      setError('Corrected amount must be greater than ₹0.');
      return;
    }
    if (reason.trim().length < 5) {
      setError('Enter a detailed correction reason (min 5 characters).');
      return;
    }

    setSubmitting(true);
    try {
      await correctPaymentAdmin({
        paymentId: payment.id,
        correctedComponent: component,
        correctedAmountPaise: totalCorrectedPaise,
        correctedFixedPaise: fixedPaise,
        correctedWalletPaise: walletPaise,
        correctedMethod: method,
        correctedReference: reference,
        reason,
      });

      await onSuccess();
      onClose();
      showToast({
        tone: 'success',
        title: 'Immutable payment correction logged',
        description: `Effective settled amount updated to ${formatINR(totalCorrectedPaise)} while preserving original audit values.`,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save payment correction.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={Boolean(payment)}
      onClose={() => !submitting && onClose()}
      title="Issue Payment Correction Entry"
      subtitle={
        payment
          ? `${payment.student?.full_name ?? 'Student'} · Original ${formatINR(
              payment.amount_paise
            )} preserved permanently`
          : undefined
      }
    >
      {payment && (
        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          {error && (
            <div
              role="alert"
              className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-3.5 py-2.5 text-[#9E342D] font-medium"
            >
              {error}
            </div>
          )}

          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3.5 flex flex-wrap justify-between gap-3">
            <div>
              <p className="text-[11px] text-[#5F6B78]">
                Immutable Original Payment
              </p>
              <p className="font-semibold text-[#142238] tabular-nums">
                {formatINR(payment.amount_paise)} (
                {formatPaymentMethodLabel(payment.payment_method)})
              </p>
            </div>
            <div className="text-right">
              <p className="text-[11px] text-[#5F6B78]">
                New Effective Amount
              </p>
              <p className="font-semibold text-[#245235] tabular-nums">
                {formatINR(totalCorrectedPaise)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Select
              label="Corrected Component"
              value={component}
              onChange={(e) => {
                const nextComp = e.target.value as PaymentComponent;
                setComponent(nextComp);
                if (nextComp === 'fixed_only') setWalletInr('0');
                if (nextComp === 'wallet_only') setFixedInr('0');
              }}
            >
              <option value="fixed_only">Fixed Charges Only</option>
              <option value="wallet_only">Food Wallet Only</option>
              <option value="both">Both Together</option>
            </Select>

            <Input
              label="Fixed Component (₹)"
              type="number"
              min={0}
              disabled={component === 'wallet_only'}
              value={fixedInr}
              onChange={(e) => setFixedInr(e.target.value)}
            />

            <Input
              label="Food Wallet Component (₹)"
              type="number"
              min={0}
              disabled={component === 'fixed_only'}
              value={walletInr}
              onChange={(e) => setWalletInr(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Corrected Method"
              value={method}
              onChange={(e) => setMethod(e.target.value)}
            >
              <option value="upi_qr">UPI QR</option>
              <option value="dynamic_upi_qr">Dynamic UPI QR</option>
              <option value="razorpay_online">Razorpay Online</option>
              <option value="cashfree_online">Cashfree Online</option>
              <option value="payu_online">PayU Online</option>
              <option value="cash">Cash</option>
              <option value="bank_transfer">Bank Transfer</option>
              <option value="other">Other</option>
            </Select>

            <Input
              label="Corrected Transaction Reference"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </div>

          <Textarea
            label="Mandatory Correction Reason *"
            rows={2}
            placeholder="Explain why this confirmed payment is being corrected (recorded permanently in admin audit history)..."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            required
          />

          {historyForPayment.length > 0 && (
            <div className="rounded-xl border border-[#142238]/10 p-3 space-y-2 bg-[#F7F7F3]/50">
              <p className="font-semibold text-[#142238] inline-flex items-center gap-1.5">
                <History className="w-3.5 h-3.5" />
                Admin-Only Correction Audit Trail ({historyForPayment.length})
              </p>
              {historyForPayment.map((c) => (
                <div
                  key={c.id}
                  className="text-[11px] text-[#5F6B78] border-t border-[#142238]/8 pt-1.5"
                >
                  <p className="text-[#142238] font-medium tabular-nums">
                    {formatShortDate(c.created_at)} ·{' '}
                    {formatINR(c.original_amount_paise)} →{' '}
                    {formatINR(c.corrected_amount_paise)}
                  </p>
                  <p>Reason: {c.reason}</p>
                </div>
              ))}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={submitting}>
              Save Append-Only Correction
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// 3. Admin Refund Initiation & Lifecycle Modal
// ---------------------------------------------------------------------------
interface AdminRefundModalProps {
  payment: AdminPaymentView | null;
  refunds: PaymentRefundRecord[];
  onClose: () => void;
  onSuccess: () => Promise<void>;
}

export const AdminRefundModal: React.FC<AdminRefundModalProps> = ({
  payment,
  refunds,
  onClose,
  onSuccess,
}) => {
  const { showToast } = useToast();
  const eff = payment ? getEffectivePaymentSnapshot(payment) : null;

  const paymentRefunds = useMemo(
    () =>
      payment ? refunds.filter((r) => r.payment_id === payment.id) : [],
    [refunds, payment]
  );

  const usedPaise = useMemo(
    () =>
      paymentRefunds
        .filter((r) =>
          ['requested_by_admin', 'processing', 'successful'].includes(
            r.refund_status
          )
        )
        .reduce((s, r) => s + r.refund_amount_paise, 0),
    [paymentRefunds]
  );

  const remainingRefundablePaise = Math.max(
    0,
    (eff?.amountPaise ?? 0) - usedPaise
  );

  const [refundInr, setRefundInr] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [refundDate, setRefundDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [refundMethod, setRefundMethod] = useState<
    'gateway_refund' | 'upi_transfer' | 'bank_transfer' | 'cash' | 'other'
  >('bank_transfer');
  const [refundRef, setRefundRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (payment) {
      setRefundInr(String(Math.round(remainingRefundablePaise / 100)));
      setRefundReason('');
      setRefundRef('');
      setError(null);
    }
  }, [payment, remainingRefundablePaise]);

  const handleInitiate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payment) return;
    setError(null);

    const paise = Math.round(Number(refundInr || 0) * 100);
    if (paise <= 0 || paise > remainingRefundablePaise) {
      setError(
        `Enter a valid refund amount between ₹1 and ${formatINR(
          remainingRefundablePaise
        )}.`
      );
      return;
    }
    if (refundReason.trim().length < 5) {
      setError('Mandatory refund reason must be at least 5 characters.');
      return;
    }

    setBusy(true);
    try {
      const res = await initiateRefundAdmin({
        paymentId: payment.id,
        refundAmountPaise: paise,
        refundReason,
        refundDate,
        refundMethod,
        refundReference: refundRef || undefined,
      });
      await onSuccess();
      setRefundReason('');
      setRefundRef('');
      showToast({
        tone: 'info',
        title: `Refund ${res.refund.refund_number} initiated`,
        description: `Status: Requested by Admin (${formatINR(paise)}). Progress it below once bank/gateway settlement completes.`,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to initiate refund.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleTransition = async (
    refundId: string,
    nextStatus: Exclude<RefundStatus, 'requested_by_admin'>
  ) => {
    setBusy(true);
    setError(null);
    try {
      await updateRefundStatusAdmin({
        refundId,
        nextStatus,
        refundReference: refundRef || undefined,
      });
      await onSuccess();
      showToast({
        tone: nextStatus === 'successful' ? 'success' : 'info',
        title: `Refund updated to ${nextStatus}`,
        description:
          nextStatus === 'successful'
            ? 'Student balance and payment status reconciled atomically.'
            : 'Status logged in audit trail.',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={Boolean(payment)}
      onClose={() => !busy && onClose()}
      title="Admin-Controlled Refund Management"
      subtitle={
        payment
          ? `${payment.student?.full_name ?? 'Student'} · Remaining Refundable: ${formatINR(
              remainingRefundablePaise
            )}`
          : undefined
      }
    >
      {payment && (
        <div className="space-y-5 text-xs">
          {error && (
            <div
              role="alert"
              className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-3.5 py-2.5 text-[#9E342D] font-medium"
            >
              {error}
            </div>
          )}

          {paymentRefunds.length > 0 && (
            <div className="space-y-2">
              <p className="font-semibold text-[#142238]">
                Recorded Refunds for This Payment ({paymentRefunds.length})
              </p>
              {paymentRefunds.map((rf) => (
                <div
                  key={rf.id}
                  className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold text-[#142238] tabular-nums">
                        {rf.refund_number} · {formatINR(rf.refund_amount_paise)}
                      </p>
                      <p className="text-[11px] text-[#5F6B78]">
                        {rf.refund_reason} · {formatShortDate(rf.refund_date)}
                      </p>
                    </div>
                    <StatusBadge
                      tone={paymentStatusToBadgeTone(rf.refund_status)}
                      label={rf.refund_status.replace(/_/g, ' ')}
                    />
                  </div>
                  {(rf.refund_status === 'requested_by_admin' ||
                    rf.refund_status === 'processing') && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {rf.refund_status === 'requested_by_admin' && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => handleTransition(rf.id, 'processing')}
                        >
                          Mark Processing
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="approve"
                        disabled={busy}
                        onClick={() => handleTransition(rf.id, 'successful')}
                      >
                        Mark Refund Successful
                      </Button>
                      <Button
                        size="sm"
                        variant="reject"
                        disabled={busy}
                        onClick={() => handleTransition(rf.id, 'cancelled')}
                      >
                        Cancel Refund
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {remainingRefundablePaise > 0 && (
            <form
              onSubmit={handleInitiate}
              className="space-y-4 pt-3 border-t border-[#142238]/10"
            >
              <div className="flex items-center justify-between">
                <p className="font-semibold text-[#142238] inline-flex items-center gap-1.5">
                  <RefreshCcw className="w-3.5 h-3.5" />
                  Initiate New Full or Partial Refund
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setRefundInr(String(Math.round(remainingRefundablePaise / 100)))
                  }
                >
                  Use Full Remaining ({formatINR(remainingRefundablePaise)})
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Input
                  label="Refund Amount (₹) *"
                  type="number"
                  min={1}
                  max={Math.round(remainingRefundablePaise / 100)}
                  value={refundInr}
                  onChange={(e) => setRefundInr(e.target.value)}
                  required
                />

                <Select
                  label="Refund Method *"
                  value={refundMethod}
                  onChange={(e) =>
                    setRefundMethod(
                      e.target.value as
                        | 'gateway_refund'
                        | 'upi_transfer'
                        | 'bank_transfer'
                        | 'cash'
                        | 'other'
                    )
                  }
                >
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="upi_transfer">UPI Transfer</option>
                  <option value="gateway_refund">Gateway Refund</option>
                  <option value="cash">Cash Refund</option>
                  <option value="other">Other</option>
                </Select>

                <Input
                  label="Refund Date *"
                  type="date"
                  value={refundDate}
                  onChange={(e) => setRefundDate(e.target.value)}
                  required
                />
              </div>

              <Input
                label="Refund Reference / Bank UTR (Optional)"
                placeholder="e.g., RFND-UTR-88392"
                value={refundRef}
                onChange={(e) => setRefundRef(e.target.value)}
              />

              <Textarea
                label="Mandatory Refund Reason *"
                rows={2}
                placeholder="e.g., Hostel departure / duplicate transfer verified..."
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                required
              />

              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={onClose}
                >
                  Close
                </Button>
                <Button type="submit" variant="primary" loading={busy}>
                  Initiate Refund
                </Button>
              </div>
            </form>
          )}
        </div>
      )}
    </Modal>
  );
};
