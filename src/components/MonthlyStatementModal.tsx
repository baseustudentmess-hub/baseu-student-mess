import React from 'react';
import { Download, Printer, ShieldCheck } from 'lucide-react';
import { Button, Modal, StatusBadge } from '../design-system';
import {
  COMMITTEE_NAME,
  formatBillingMonth,
  formatINR,
  formatPaymentMethodLabel,
  formatPaymentStatusLabel,
  formatShortDate,
  getEffectivePaymentSnapshot,
  paymentStatusToBadgeTone,
} from '../domain/finance';
import type { MonthlyStatementPayload } from '../types/portal';

interface MonthlyStatementModalProps {
  statement: MonthlyStatementPayload | null;
  onClose: () => void;
}

function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildPrintableStatementHtml(statement: MonthlyStatementPayload): string {
  const monthLabel = formatBillingMonth(statement.billing_month);
  const acct = statement.account;
  const fixedChargePaise = acct?.fixed_charge_paise ?? 0;
  const baseWalletPaise = acct?.base_food_wallet_paise ?? 0;
  const repBenefitPaise = acct?.representative_benefit_paise ?? 0;
  const appliedReductionPaise = acct?.reduction_credit_paise ?? 0;
  const appliedCombinedPaise = acct?.applied_combined_benefit_paise ?? Math.min(baseWalletPaise, repBenefitPaise + appliedReductionPaise);
  const fixedPayablePaise = acct?.fixed_payable_paise ?? 0;
  const walletPayablePaise = acct?.wallet_payable_paise ?? 0;
  const outstandingPaise = fixedPayablePaise + walletPayablePaise;
  const closingBalancePaise =
    (acct?.carried_out_excess_credit_paise ?? 0) > 0
      ? -(acct?.carried_out_excess_credit_paise ?? 0)
      : outstandingPaise;

  const repRowsHtml =
    statement.representative_benefits.length === 0
      ? `<tr><td colspan="4" style="text-align:center;color:#5F6B78;">No representative benefit allocations for this billing month.</td></tr>`
      : statement.representative_benefits
          .map(
            (rb) => `<tr>
              <td>${escapeHtml(formatShortDate(rb.created_at))}</td>
              <td>${escapeHtml(rb.benefit_period)} (${rb.benefit_days} days × ${escapeHtml(formatINR(rb.daily_meal_price_snapshot_paise))})</td>
              <td>${escapeHtml(rb.description)}</td>
              <td style="text-align:right;font-weight:600;">${escapeHtml(formatINR(rb.amount_paise))}</td>
            </tr>`
          )
          .join('');

  const accountAdjRowsHtml =
    (statement.adjustments ?? []).length === 0
      ? `<tr><td colspan="5" style="text-align:center;color:#5F6B78;">No authorized monthly account adjustments recorded.</td></tr>`
      : (statement.adjustments ?? [])
          .map(
            (adj) => `<tr>
              <td>${escapeHtml(formatShortDate(adj.created_at))}</td>
              <td>${escapeHtml(adj.component.replace(/_/g, ' '))}</td>
              <td>${escapeHtml(adj.adjustment_type.replace(/_/g, ' '))}</td>
              <td>${escapeHtml(adj.reason)}</td>
              <td style="text-align:right;font-weight:600;">${escapeHtml(formatINR(adj.amount_paise, { showSign: adj.amount_paise > 0 }))}</td>
            </tr>`
          )
          .join('');

  const paymentRowsHtml =
    statement.payments.length === 0
      ? `<tr><td colspan="5" style="text-align:center;color:#5F6B78;">No payment records for this month.</td></tr>`
      : statement.payments
          .map((p) => {
            const eff = getEffectivePaymentSnapshot(p);
            return `<tr>
              <td>${escapeHtml(formatShortDate(eff.paidAt))}</td>
              <td>${escapeHtml(formatPaymentMethodLabel(eff.method))}</td>
              <td style="font-family:monospace;">${escapeHtml(eff.reference ?? '—')}</td>
              <td>${escapeHtml(formatPaymentStatusLabel(p.payment_status))}${p.is_corrected ? ' (Corrected)' : ''}</td>
              <td style="text-align:right;font-weight:600;">${escapeHtml(formatINR(eff.amountPaise))}</td>
            </tr>`;
          })
          .join('');

  const refundRowsHtml =
    statement.refunds.length === 0
      ? `<tr><td colspan="5" style="text-align:center;color:#5F6B78;">No refunds issued for this billing month.</td></tr>`
      : statement.refunds
          .map(
            (r) => `<tr>
              <td>${escapeHtml(r.refund_number)}</td>
              <td>${escapeHtml(formatShortDate(r.refund_date))}</td>
              <td>${escapeHtml(r.refund_reason)}</td>
              <td>${escapeHtml(r.refund_status.replace(/_/g, ' '))}</td>
              <td style="text-align:right;font-weight:600;">${escapeHtml(formatINR(r.refund_amount_paise))}</td>
            </tr>`
          )
          .join('');

  const correctionRowsHtml =
    statement.corrections.length === 0
      ? `<tr><td colspan="4" style="text-align:center;color:#5F6B78;">No payment corrections recorded for this billing month.</td></tr>`
      : statement.corrections
          .map(
            (c) => `<tr>
              <td>${escapeHtml(formatShortDate(c.created_at))}</td>
              <td>${escapeHtml(c.original_component.replace(/_/g, ' '))} → ${escapeHtml(c.corrected_component.replace(/_/g, ' '))}</td>
              <td>${escapeHtml(c.reason)}</td>
              <td style="text-align:right;font-weight:600;">${escapeHtml(formatINR(c.corrected_amount_paise))}</td>
            </tr>`
          )
          .join('');

  const ledgerRowsHtml =
    statement.wallet_transactions.length === 0
      ? `<tr><td colspan="4" style="text-align:center;color:#5F6B78;">No wallet or credit adjustments logged for this billing month.</td></tr>`
      : statement.wallet_transactions
          .map(
            (t) => `<tr>
              <td>${escapeHtml(formatShortDate(t.created_at))}</td>
              <td>${escapeHtml(t.transaction_type.replace(/_/g, ' '))}</td>
              <td>${escapeHtml(t.description)}</td>
              <td style="text-align:right;font-weight:600;">${escapeHtml(formatINR(t.amount_paise, { showSign: t.amount_paise > 0 }))}</td>
            </tr>`
          )
          .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Monthly Statement — ${escapeHtml(statement.student.student_roll_no)} — ${escapeHtml(monthLabel)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #F7F7F3; color: #202A36; margin: 0; padding: 28px; }
    .sheet { max-width: 820px; margin: 0 auto; background: #fff; border: 1px solid rgba(20,34,56,0.14); border-radius: 12px; padding: 34px; }
    .header { border-bottom: 2px solid #142238; padding-bottom: 16px; display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
    .committee { font-family: Georgia, serif; font-size: 20px; font-weight: 600; color: #142238; margin: 0; }
    .sub { font-size: 12px; color: #5F6B78; margin: 4px 0 0; }
    .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 20px 0; }
    .kpi { border: 1px solid rgba(20,34,56,0.1); background: #F7F7F3; border-radius: 8px; padding: 12px; }
    .kpi-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: #5F6B78; }
    .kpi-val { font-family: Georgia, serif; font-size: 20px; font-weight: 600; color: #142238; margin-top: 4px; font-variant-numeric: tabular-nums; }
    h3 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.06em; color: #142238; margin: 24px 0 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { padding: 8px 10px; border-bottom: 1px solid rgba(20,34,56,0.08); text-align: left; }
    th { background: #F7F7F3; color: #5F6B78; font-weight: 600; font-size: 11px; }
    .footer { margin-top: 24px; padding-top: 12px; border-top: 1px solid rgba(20,34,56,0.1); font-size: 11px; color: #5F6B78; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <div>
        <p class="committee">${escapeHtml(statement.committee_name || COMMITTEE_NAME)}</p>
        <p class="sub">Dr. B. R. Ambedkar School of Economics University, Bengaluru · Monthly Financial Statement</p>
      </div>
      <div style="text-align:right;font-size:12px;">
        <strong>${escapeHtml(monthLabel)}${statement.is_closed ? ' · CLOSED CYCLE' : ''}</strong><br/>
        <span style="color:#5F6B78;">${escapeHtml(statement.student.full_name)} (${escapeHtml(statement.student.student_roll_no)})${statement.student.batch_name ? ' · ' + escapeHtml(statement.student.batch_name) : ''}</span>
      </div>
    </div>

    <div class="grid">
      <div class="kpi"><div class="kpi-label">Fixed Charges</div><div class="kpi-val">${escapeHtml(formatINR(fixedChargePaise))}</div></div>
      <div class="kpi"><div class="kpi-label">Base Food Wallet</div><div class="kpi-val">${escapeHtml(formatINR(baseWalletPaise))}</div></div>
      <div class="kpi"><div class="kpi-label">Applied Benefits (Capped)</div><div class="kpi-val">${escapeHtml(formatINR(appliedCombinedPaise))}</div></div>
      <div class="kpi"><div class="kpi-label">Outstanding Due</div><div class="kpi-val">${escapeHtml(formatINR(closingBalancePaise))}</div></div>
    </div>

    <h3>Payments (Verified, Pending &amp; Failed)</h3>
    <table>
      <thead><tr><th>Date</th><th>Method</th><th>Transaction Ref</th><th>Status</th><th style="text-align:right;">Amount</th></tr></thead>
      <tbody>${paymentRowsHtml}</tbody>
    </table>

    <h3>Refunds</h3>
    <table>
      <thead><tr><th>Refund No</th><th>Date</th><th>Reason</th><th>Status</th><th style="text-align:right;">Amount</th></tr></thead>
      <tbody>${refundRowsHtml}</tbody>
    </table>

    <h3>Payment Corrections</h3>
    <table>
      <thead><tr><th>Date</th><th>Component Revision</th><th>Reason</th><th style="text-align:right;">Revised Amount</th></tr></thead>
      <tbody>${correctionRowsHtml}</tbody>
    </table>

    <h3>Credits, Representative Benefits &amp; Wallet Adjustments</h3>
    <table>
      <thead><tr><th>Date</th><th>Entry Type</th><th>Description</th><th style="text-align:right;">Amount</th></tr></thead>
      <tbody>${ledgerRowsHtml}</tbody>
    </table>

    <h3>Representative Benefits</h3>
    <table>
      <thead><tr><th>Date</th><th>Period</th><th>Description</th><th style="text-align:right;">Gross Value</th></tr></thead>
      <tbody>${repRowsHtml}</tbody>
    </table>

    <h3>Authorized Account Adjustments</h3>
    <table>
      <thead><tr><th>Date</th><th>Component</th><th>Type</th><th>Reason</th><th style="text-align:right;">Adjustment</th></tr></thead>
      <tbody>${accountAdjRowsHtml}</tbody>
    </table>

    <p class="footer">
      Generated by ${escapeHtml(statement.committee_name || COMMITTEE_NAME)}.
      Note: A Monthly Billing Statement is an account ledger summary and is distinct from a Verified Payment Receipt.
      Outstanding balance due: ${escapeHtml(formatINR(outstandingPaise))}.
      ${(acct?.excess_benefit_forfeited_paise ?? 0) > 0 ? ` Excess benefits above wallet cap forfeited: ${escapeHtml(formatINR(acct?.excess_benefit_forfeited_paise ?? 0))}.` : ''}
    </p>
  </div>
</body>
</html>`;
}

export const MonthlyStatementModal: React.FC<MonthlyStatementModalProps> = ({
  statement,
  onClose,
}) => {
  const handleDownload = () => {
    if (!statement) return;
    const html = buildPrintableStatementHtml(statement);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Statement_${statement.student.student_roll_no}_${statement.billing_month.slice(0, 7)}.html`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handlePrintPdf = () => {
    if (!statement) return;
    const html = buildPrintableStatementHtml(statement);
    const win = window.open('', '_blank', 'noopener,noreferrer,width=860,height=900');
    if (!win) return;
    win.document.write(html);
    win.document.close();
    win.focus();
    win.print();
  };

  const acct = statement?.account ?? null;
  const fixedPayable = acct?.fixed_payable_paise ?? 0;
  const walletPayable = acct?.wallet_payable_paise ?? 0;
  const outstandingPaise = fixedPayable + walletPayable;

  return (
    <Modal
      open={Boolean(statement)}
      onClose={onClose}
      title={`Monthly Billing Statement — ${statement ? formatBillingMonth(statement.billing_month) : ''}`}
      subtitle={
        statement
          ? `${COMMITTEE_NAME} · ${statement.student.full_name} (${statement.student.student_roll_no})${
              statement.student.batch_name ? ` · ${statement.student.batch_name}` : ''
            }`
          : undefined
      }
      footer={
        statement && (
          <>
            <Button
              variant="secondary"
              onClick={handlePrintPdf}
              leftIcon={<Printer className="w-3.5 h-3.5" />}
            >
              Print / Save PDF
            </Button>
            <Button
              variant="primary"
              onClick={handleDownload}
              leftIcon={<Download className="w-3.5 h-3.5" />}
            >
              Download Statement
            </Button>
          </>
        )
      }
    >
      {statement && (
        <div className="space-y-5 text-xs">
          <div className="rounded-xl bg-[#142238] text-white p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[11px] uppercase tracking-[0.08em] text-[#C8AD7F]">
                {COMMITTEE_NAME}
              </p>
              <p className="font-editorial text-2xl mt-0.5 tabular-nums">
                {outstandingPaise > 0
                  ? `${formatINR(outstandingPaise)} Outstanding`
                  : (acct?.carried_out_excess_credit_paise ?? 0) > 0
                  ? `−${formatINR(acct?.carried_out_excess_credit_paise ?? 0)} Excess Credit`
                  : 'Settled (₹0 Balance)'}
              </p>
            </div>
            <StatusBadge
              tone={paymentStatusToBadgeTone(acct?.payment_status ?? 'pending')}
              label={formatPaymentStatusLabel(acct?.payment_status ?? 'pending')}
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3">
              <p className="text-[11px] text-[#5F6B78]">Fixed Charges</p>
              <p className="font-semibold text-sm text-[#142238] mt-0.5 tabular-nums">
                {formatINR(acct?.fixed_charge_paise ?? 0)}
              </p>
            </div>
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3">
              <p className="text-[11px] text-[#5F6B78]">Base Food Wallet</p>
              <p className="font-semibold text-sm text-[#142238] mt-0.5 tabular-nums">
                {formatINR(acct?.base_food_wallet_paise ?? 0)}
              </p>
            </div>
            <div className="rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/50 p-3">
              <p className="text-[11px] text-[#245235]">Applied Credits (Capped)</p>
              <p className="font-semibold text-sm text-[#245235] mt-0.5 tabular-nums">
                −{formatINR(acct?.applied_combined_benefit_paise ?? (acct?.reduction_credit_paise ?? 0) + (acct?.representative_benefit_paise ?? 0))}
              </p>
            </div>
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3">
              <p className="text-[11px] text-[#5F6B78]">Verified Paid</p>
              <p className="font-semibold text-sm text-[#142238] mt-0.5 tabular-nums">
                {formatINR((acct?.fixed_paid_paise ?? 0) + (acct?.wallet_paid_paise ?? 0))}
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <h4 className="font-semibold text-[#142238]">
              Payments ({statement.payments.length}) &amp; Refunds ({statement.refunds.length})
            </h4>
            <div className="rounded-xl border border-[#142238]/10 overflow-hidden">
              <table className="w-full text-left">
                <thead className="bg-[#F7F7F3] text-[#5F6B78]">
                  <tr>
                    <th className="px-3 py-2 font-medium">Date / Ref</th>
                    <th className="px-3 py-2 font-medium">Method</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8">
                  {statement.payments.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-3 py-4 text-center text-[#5F6B78]">
                        No payment submissions recorded for this month.
                      </td>
                    </tr>
                  ) : (
                    statement.payments.map((p) => {
                      const eff = getEffectivePaymentSnapshot(p);
                      return (
                        <tr key={p.id}>
                          <td className="px-3 py-2">
                            <p className="font-medium text-[#142238] tabular-nums">
                              {formatShortDate(eff.paidAt)}
                            </p>
                            <p className="font-mono text-[11px] text-[#5F6B78]">
                              {eff.reference ?? '—'}
                            </p>
                          </td>
                          <td className="px-3 py-2 text-[#202A36]">
                            {formatPaymentMethodLabel(eff.method)}
                          </td>
                          <td className="px-3 py-2">
                            <StatusBadge
                              tone={paymentStatusToBadgeTone(p.payment_status)}
                              label={formatPaymentStatusLabel(p.payment_status)}
                            />
                          </td>
                          <td className="px-3 py-2 text-right font-semibold tabular-nums">
                            {formatINR(eff.amountPaise)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {statement.refunds.length > 0 && (
            <div className="rounded-xl bg-[#F9F3E6]/70 border border-[#C8AD7F]/50 p-3 space-y-1.5">
              <p className="font-semibold text-[#6F5524]">
                Refunds Affecting Cycle
              </p>
              {statement.refunds.map((r) => (
                <div key={r.id} className="flex justify-between gap-2">
                  <span>
                    {r.refund_number} · {r.refund_reason} ({r.refund_status.replace(/_/g, ' ')})
                  </span>
                  <span className="font-semibold tabular-nums">
                    {formatINR(r.refund_amount_paise)}
                  </span>
                </div>
              ))}
            </div>
          )}

          {statement.corrections.length > 0 && (
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3 space-y-1">
              <p className="font-semibold text-[#142238]">Applied Corrections</p>
              {statement.corrections.map((c) => (
                <p key={c.id} className="text-[#5F6B78]">
                  Adjusted from {formatINR(c.original_amount_paise)} to{' '}
                  <strong className="text-[#142238]">{formatINR(c.corrected_amount_paise)}</strong> — {c.reason}
                </p>
              ))}
            </div>
          )}

          {(statement.adjustments ?? []).length > 0 && (
            <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3 space-y-1">
              <p className="font-semibold text-[#142238]">Authorized Account Adjustments</p>
              {(statement.adjustments ?? []).map((a) => (
                <p key={a.id} className="text-[#5F6B78]">
                  {a.component.replace(/_/g, ' ')} ({formatINR(a.amount_paise, { showSign: a.amount_paise > 0 })}): {a.reason}
                </p>
              ))}
            </div>
          )}

          {statement.wallet_transactions.length > 0 && (
            <div className="space-y-1.5">
              <h4 className="font-semibold text-[#142238]">
                Wallet &amp; Credit Ledger Entries ({statement.wallet_transactions.length})
              </h4>
              <div className="rounded-xl border border-[#142238]/10 max-h-40 overflow-y-auto divide-y divide-[#142238]/8">
                {statement.wallet_transactions.map((t) => (
                  <div key={t.id} className="px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium text-[#142238] capitalize">
                        {t.transaction_type.replace(/_/g, ' ')}
                      </p>
                      <p className="text-[11px] text-[#5F6B78] truncate">{t.description}</p>
                    </div>
                    <span className="font-semibold tabular-nums shrink-0 text-[#142238]">
                      {formatINR(t.amount_paise, { showSign: t.amount_paise > 0 })}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-start gap-2 text-[11px] text-[#5F6B78]">
            <ShieldCheck className="w-4 h-4 text-[#467E59] shrink-0 mt-0.5" />
            <span>
              Official monthly statement compiled by {COMMITTEE_NAME}. Note: This ledger statement is separate from verified payment receipts.
              {statement.is_closed ? ` Billing cycle closed ${statement.closed_at ? formatShortDate(statement.closed_at) : ''}.` : ''}
            </span>
          </div>
        </div>
      )}
    </Modal>
  );
};
