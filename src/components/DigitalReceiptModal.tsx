import React from 'react';
import { Download, Printer, ShieldCheck } from 'lucide-react';
import { Button, Modal, StatusBadge } from '../design-system';
import {
  COMMITTEE_NAME,
  formatBillingMonth,
  formatINR,
  formatPaymentMethodLabel,
  formatShortDate,
} from '../domain/finance';
import type { PaymentReceiptRecord } from '../types/portal';
import { generateQrDataUrl } from '../utils/qrCode';

interface DigitalReceiptModalProps {
  receipt: PaymentReceiptRecord | null;
  onClose: () => void;
  fixedChargePaise?: number;
  baseFoodWalletPaise?: number;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function componentDisplayLabel(comp?: string): string {
  switch (comp) {
    case 'fixed_only':
      return 'Fixed Charges Only';
    case 'wallet_only':
      return 'Food Wallet Only';
    default:
      return 'Fixed Charges + Food Wallet';
  }
}

function buildVerificationUrl(receipt: PaymentReceiptRecord): string | null {
  if (!receipt.verification_token) return null;
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://baseu-student-mess.vercel.app';
  return `${origin}/verify-receipt?token=${encodeURIComponent(receipt.verification_token)}`;
}

function buildPrintableReceiptHtml(
  receipt: PaymentReceiptRecord,
  fixedChargePaise?: number,
  baseFoodWalletPaise?: number
): string {
  const monthLabel = formatBillingMonth(receipt.billing_month);
  const amountLabel = formatINR(receipt.amount_paise);
  const methodLabel = formatPaymentMethodLabel(receipt.payment_method);
  const paidDateLabel = formatShortDate(receipt.paid_at);
  const verifiedDateLabel = receipt.verified_at ? formatShortDate(receipt.verified_at) : paidDateLabel;
  const verifyUrl = buildVerificationUrl(receipt);
  let qrDataUrl: string | null = null;
  if (verifyUrl) {
    try {
      qrDataUrl = generateQrDataUrl(verifyUrl, 128);
    } catch {
      qrDataUrl = null;
    }
  }
  const comp = receipt.payment_component ?? 'both';
  const compLabel = componentDisplayLabel(comp);
  const breakdownLabel =
    comp === 'fixed_only'
      ? `${formatINR(receipt.fixed_component_paise ?? receipt.amount_paise)} Fixed Charges Only`
      : comp === 'wallet_only'
      ? `${formatINR(receipt.wallet_component_paise ?? receipt.amount_paise)} Base Food Wallet Only`
      : receipt.fixed_component_paise !== undefined &&
        receipt.wallet_component_paise !== undefined &&
        receipt.fixed_component_paise + receipt.wallet_component_paise > 0
      ? `${formatINR(receipt.fixed_component_paise)} Fixed + ${formatINR(receipt.wallet_component_paise)} Base Food Wallet`
      : fixedChargePaise !== undefined && baseFoodWalletPaise !== undefined
      ? `${formatINR(fixedChargePaise)} Fixed + ${formatINR(baseFoodWalletPaise)} Base Food Wallet`
      : `Fixed Establishment + Base Food Wallet (${amountLabel} Cycle Tariff)`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Mess Fee Receipt — ${escapeHtml(receipt.receipt_number)}</title>
  <style>
    body { font-family: Georgia, serif; background: #F7F7F3; color: #202A36; margin: 0; padding: 32px; }
    .sheet { max-width: 680px; margin: 0 auto; background: #fff; border: 1px solid rgba(20,34,56,0.15); border-radius: 12px; padding: 36px; }
    .header { border-bottom: 2px solid #142238; padding-bottom: 16px; display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
    .uni { font-size: 18px; font-weight: 600; color: #142238; margin: 0; }
    .sub { font-family: system-ui, sans-serif; font-size: 12px; color: #5F6B78; margin: 4px 0 0; }
    .badge { font-family: system-ui, sans-serif; font-size: 11px; font-weight: 600; padding: 4px 10px; border-radius: 999px; background: #EEF4EF; color: #245235; border: 1px solid #9DBBA5; }
    .amount-box { margin: 24px 0; padding: 20px; background: #142238; color: #fff; border-radius: 10px; display: flex; justify-content: space-between; align-items: baseline; }
    .amount-label { font-family: system-ui, sans-serif; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #C8AD7F; }
    .amount-val { font-size: 32px; font-weight: 600; font-variant-numeric: tabular-nums; }
    table { width: 100%; border-collapse: collapse; font-family: system-ui, sans-serif; font-size: 13px; }
    td { padding: 10px 0; border-bottom: 1px solid rgba(20,34,56,0.08); }
    td.label { color: #5F6B78; width: 42%; }
    td.val { color: #142238; font-weight: 600; text-align: right; font-variant-numeric: tabular-nums; }
    .footer { margin-top: 24px; font-family: system-ui, sans-serif; font-size: 11px; color: #5F6B78; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <div>
        <p class="uni">${escapeHtml(receipt.committee_name ?? COMMITTEE_NAME)}</p>
        <p class="sub">Dr. B. R. Ambedkar School of Economics University, Bengaluru · Official Mess Fee Digital Receipt</p>
      </div>
      <span class="badge">${escapeHtml((receipt.verification_status ?? 'VERIFIED').toUpperCase())}</span>
    </div>
    <div class="amount-box">
      <span class="amount-label">Amount Received (${escapeHtml(monthLabel)})</span>
      <span class="amount-val">${escapeHtml(amountLabel)}</span>
    </div>
    <table>
      <tr><td class="label">Receipt Number</td><td class="val">${escapeHtml(receipt.receipt_number)}</td></tr>
      <tr><td class="label">Student Name</td><td class="val">${escapeHtml(receipt.student_name)}</td></tr>
      <tr><td class="label">Student ID</td><td class="val">${escapeHtml(receipt.student_roll_no)}</td></tr>
      ${receipt.batch_name_snapshot ? `<tr><td class="label">Batch</td><td class="val">${escapeHtml(receipt.batch_name_snapshot)}</td></tr>` : ''}
      <tr><td class="label">Billing Month</td><td class="val">${escapeHtml(monthLabel)}</td></tr>
      <tr><td class="label">Fee Component</td><td class="val">${escapeHtml(compLabel)}</td></tr>
      <tr><td class="label">Payment Method</td><td class="val">${escapeHtml(methodLabel)}</td></tr>
      ${receipt.recipient_label_snapshot ? `<tr><td class="label">Recipient / Representative</td><td class="val">${escapeHtml(receipt.recipient_label_snapshot)}</td></tr>` : ''}
      <tr><td class="label">Transaction Reference</td><td class="val">${escapeHtml(receipt.transaction_reference)}</td></tr>
      <tr><td class="label">Payment Date</td><td class="val">${escapeHtml(paidDateLabel)}</td></tr>
      <tr><td class="label">Verified Date</td><td class="val">${escapeHtml(verifiedDateLabel)}</td></tr>
      <tr><td class="label">Verification Status</td><td class="val">${escapeHtml(receipt.verification_status ?? 'Verified')}${receipt.is_corrected ? ' (Linked Correction)' : ''}</td></tr>
      <tr><td class="label">Breakdown</td><td class="val">${escapeHtml(breakdownLabel)}</td></tr>
    </table>
    ${qrDataUrl ? `<div style="margin-top:20px;display:flex;align-items:center;gap:14px;padding:12px;border:1px solid rgba(20,34,56,0.12);border-radius:8px;background:#F7F7F3;"><img src="${qrDataUrl}" alt="Verification QR" style="width:76px;height:76px;"/><div style="font-family:system-ui,sans-serif;font-size:11px;color:#5F6B78;"><strong style="color:#142238;display:block;margin-bottom:2px;">Digital Receipt Verification QR</strong>Scan to confirm authenticity at <span style="font-family:monospace;">/verify-receipt</span></div></div>` : ''}
    <p class="footer">
      Official digital receipt issued by ${escapeHtml(receipt.committee_name ?? COMMITTEE_NAME)} after server-side payment verification.
      Reduction credits from approved absence days are applied separately as top-ups to the following month's food wallet.
    </p>
  </div>
</body>
</html>`;
}

export const DigitalReceiptModal: React.FC<DigitalReceiptModalProps> = ({
  receipt,
  onClose,
  fixedChargePaise,
  baseFoodWalletPaise,
}) => {
  const handleDownload = () => {
    if (!receipt) return;
    const html = buildPrintableReceiptHtml(
      receipt,
      fixedChargePaise,
      baseFoodWalletPaise
    );
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${receipt.receipt_number}.html`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    if (!receipt) return;
    const html = buildPrintableReceiptHtml(
      receipt,
      fixedChargePaise,
      baseFoodWalletPaise
    );
    const win = window.open('', '_blank', 'noopener,noreferrer,width=760,height=840');
    if (!win) return;
    win.document.write(html);
    win.document.close();
    win.focus();
    win.print();
  };

  return (
    <Modal
      open={Boolean(receipt)}
      onClose={onClose}
      title="Official Digital Receipt"
      subtitle={receipt ? `Receipt No. ${receipt.receipt_number}` : undefined}
      footer={
        receipt && (
          <>
            <Button
              variant="secondary"
              onClick={handlePrint}
              leftIcon={<Printer className="w-3.5 h-3.5" />}
            >
              Print / PDF
            </Button>
            <Button
              variant="primary"
              onClick={handleDownload}
              leftIcon={<Download className="w-3.5 h-3.5" />}
            >
              Download Receipt
            </Button>
          </>
        )
      }
    >
      {receipt && (
        <div className="space-y-4">
          <div className="rounded-xl bg-[#142238] text-white p-5 flex items-center justify-between gap-4">
            <div>
              <p className="text-[11px] uppercase tracking-[0.08em] text-[#C8AD7F]">
                Amount Verified
              </p>
              <p className="font-editorial text-3xl font-medium tabular-nums mt-1">
                {formatINR(receipt.amount_paise)}
              </p>
            </div>
            <StatusBadge tone="approved" label="Verified" />
          </div>

          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 divide-y divide-[#142238]/8 px-4 text-xs">
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#5F6B78]">Committee</span>
              <span className="font-medium text-[#142238] text-right">
                {receipt.committee_name ?? COMMITTEE_NAME}
              </span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#5F6B78]">Verification Status</span>
              <span className="font-medium text-[#245235] text-right">
                {receipt.verification_status ?? 'Verified'}
                {receipt.is_corrected ? ' · Final Corrected Record' : ''}
              </span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#5F6B78]">Student Name</span>
              <span className="font-medium text-[#142238] text-right">
                {receipt.student_name}
              </span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#5F6B78]">Student ID</span>
              <span className="font-medium text-[#142238] tabular-nums text-right">
                {receipt.student_roll_no}
              </span>
            </div>
            {receipt.batch_name_snapshot && (
              <div className="py-2.5 flex justify-between gap-4">
                <span className="text-[#5F6B78]">Batch</span>
                <span className="font-medium text-[#142238] text-right">
                  {receipt.batch_name_snapshot}
                </span>
              </div>
            )}
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#5F6B78]">Billing Month</span>
              <span className="font-medium text-[#142238] text-right">
                {formatBillingMonth(receipt.billing_month)}
              </span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#5F6B78]">Fee Component</span>
              <span className="font-medium text-[#142238] text-right">
                {componentDisplayLabel(receipt.payment_component)}
              </span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#5F6B78]">Payment Method</span>
              <span className="font-medium text-[#142238] text-right">
                {formatPaymentMethodLabel(receipt.payment_method)}
              </span>
            </div>
            {receipt.recipient_label_snapshot && (
              <div className="py-2.5 flex justify-between gap-4">
                <span className="text-[#5F6B78]">Recipient / Representative</span>
                <span className="font-medium text-[#142238] text-right">
                  {receipt.recipient_label_snapshot}
                </span>
              </div>
            )}
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#5F6B78]">Transaction Reference</span>
              <span className="font-mono font-medium text-[#142238] text-right break-all">
                {receipt.transaction_reference}
              </span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-[#5F6B78]">Payment Date</span>
              <span className="font-medium text-[#142238] tabular-nums text-right">
                {formatShortDate(receipt.paid_at)}
              </span>
            </div>
            {receipt.verified_at && (
              <div className="py-2.5 flex justify-between gap-4">
                <span className="text-[#5F6B78]">Verified Date</span>
                <span className="font-medium text-[#142238] tabular-nums text-right">
                  {formatShortDate(receipt.verified_at)}
                </span>
              </div>
            )}
          </div>

          {(() => {
            const vUrl = buildVerificationUrl(receipt);
            if (!vUrl) return null;
            let qrUrl: string | null = null;
            try {
              qrUrl = generateQrDataUrl(vUrl, 128);
            } catch {
              qrUrl = null;
            }
            if (!qrUrl) return null;
            return (
              <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3 flex items-center gap-3 text-xs">
                <img
                  src={qrUrl}
                  alt="Receipt verification QR"
                  className="w-20 h-20 rounded-lg bg-white border border-[#142238]/10 p-1 shrink-0"
                />
                <div className="min-w-0 space-y-1">
                  <p className="font-semibold text-[#142238]">
                    Receipt Verification QR
                  </p>
                  <p className="text-[11px] text-[#5F6B78] leading-snug">
                    Scan or visit <span className="font-mono">/verify-receipt</span> with this receipt token to verify authenticity without exposing private personal records.
                  </p>
                </div>
              </div>
            );
          })()}

          <div className="flex items-start gap-2 text-[11px] text-[#5F6B78]">
            <ShieldCheck className="w-4 h-4 text-[#467E59] shrink-0 mt-0.5" />
            <span>
              Issued exclusively after server-side payment verification. Immutable
              receipt record ID: <span className="font-mono">{receipt.id}</span>
            </span>
          </div>
        </div>
      )}
    </Modal>
  );
};
