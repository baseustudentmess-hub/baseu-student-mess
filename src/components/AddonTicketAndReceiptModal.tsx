import React from 'react';
import { Download, Printer, QrCode, ShieldCheck } from 'lucide-react';
import { Button, Modal, StatusBadge } from '../design-system';
import {
  buildPrintableAddonReceiptHtml,
  formatMealCategoryLabel,
} from '../domain/addon';
import { COMMITTEE_NAME, formatINR, formatShortDate } from '../domain/finance';
import type { AddonQrTicketRecord, AddonReceiptRecord } from '../types/addon';
import { generateQrDataUrl } from '../utils/qrCode';

interface AddonTicketModalProps {
  ticket: AddonQrTicketRecord | null;
  holderName: string;
  holderRollNo: string;
  reservationCode?: string;
  onClose: () => void;
}

function escHtml(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const AddonTicketModal: React.FC<AddonTicketModalProps> = ({
  ticket,
  holderName,
  holderRollNo,
  reservationCode,
  onClose,
}) => {
  // QR code encodes ONLY the opaque server random token (zero PII)
  const qrDataUrl = ticket ? generateQrDataUrl(ticket.qr_token, 220) : '';

  const handleDownloadTicket = () => {
    if (!ticket) return;
    const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"/><title>Add-on QR Ticket ${escHtml(ticket.ticket_code)}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#F7F7F3;padding:24px;color:#142238}
.card{max-width:420px;margin:0 auto;background:#fff;border:1px solid rgba(20,34,56,.15);border-radius:16px;padding:24px;text-align:center}
.hdr{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#5F6B78}
h2{margin:6px 0 4px;font-family:Georgia,serif}
.meta{text-align:left;background:#F7F7F3;border-radius:10px;padding:12px;font-size:12px;margin-top:14px}
.row{display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid rgba(20,34,56,.07)}
</style></head>
<body><div class="card">
<p class="hdr">${escHtml(COMMITTEE_NAME)}</p>
<h2>${escHtml(ticket.ticket_code)}</h2>
<p style="font-size:12px;color:#5F6B78;margin:0 0 12px;">Show this order confirmation QR ticket to serving staff when receiving your food.</p>
<img src="${qrDataUrl}" width="210" height="210" alt="QR Ticket"/>
<div class="meta">
<div class="row"><span>Holder</span><strong>${escHtml(holderName)} (${escHtml(holderRollNo)})</strong></div>
${reservationCode ? `<div class="row"><span>Order ID</span><strong>${escHtml(reservationCode)}</strong></div>` : ''}
<div class="row"><span>Serving Date</span><strong>${escHtml(formatShortDate(ticket.serving_date))}</strong></div>
<div class="row"><span>Serving Window</span><strong>${escHtml(new Date(ticket.collection_starts_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }))} – ${escHtml(new Date(ticket.collection_ends_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }))} IST</strong></div>
${ticket.items_summary.map((it) => `<div class="row"><span>${escHtml(it.dish_name)}</span><strong>${Number(it.quantity)} plate(s)</strong></div>`).join('')}
</div>
</div></body></html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ticket.ticket_code}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <Modal
      open={Boolean(ticket)}
      onClose={onClose}
      title="Official Add-on Order Confirmation QR"
      subtitle={ticket ? `${COMMITTEE_NAME} · ${ticket.ticket_code}` : undefined}
      footer={
        ticket && (
          <Button
            variant="primary"
            onClick={handleDownloadTicket}
            leftIcon={<Download className="w-3.5 h-3.5" />}
          >
            Download Ticket
          </Button>
        )
      }
    >
      {ticket && (
        <div className="space-y-4 text-xs">
          <div className="flex flex-col items-center p-5 rounded-2xl bg-[#F7F7F3] border border-[#142238]/10">
            <img
              src={qrDataUrl}
              alt={`Add-on QR Ticket ${ticket.ticket_code}`}
              className="w-48 h-48 rounded-xl bg-white p-2 border border-[#142238]/12"
            />
            <div className="mt-3 flex items-center gap-2">
              <span className="font-mono font-semibold text-sm text-[#142238]">
                {ticket.ticket_code}
              </span>
              <StatusBadge
                tone={
                  ticket.status === 'active' || ticket.status === 'collected'
                    ? 'approved'
                    : 'rejected'
                }
                label={
                  ticket.status === 'collected' || ticket.status === 'active'
                    ? 'CONFIRMED'
                    : ticket.status.toUpperCase()
                }
              />
            </div>
            <p className="text-[11px] text-[#5F6B78] mt-1 text-center">
              Unique order confirmation QR token (contains no personal or payment credentials).
            </p>
          </div>

          <div className="rounded-xl border border-[#142238]/10 divide-y divide-[#142238]/8 px-4">
            <div className="py-2.5 flex justify-between">
              <span className="text-[#5F6B78]">Member</span>
              <span className="font-semibold text-[#142238]">
                {holderName} ({holderRollNo})
              </span>
            </div>
            {reservationCode && (
              <div className="py-2.5 flex justify-between">
                <span className="text-[#5F6B78]">Reservation ID</span>
                <span className="font-mono font-medium text-[#142238]">
                  {reservationCode}
                </span>
              </div>
            )}
            <div className="py-2.5 flex justify-between">
              <span className="text-[#5F6B78]">Serving Date</span>
              <span className="font-medium text-[#142238] tabular-nums">
                {formatShortDate(ticket.serving_date)}
              </span>
            </div>
            <div className="py-2.5 flex justify-between">
              <span className="text-[#5F6B78]">Serving Window</span>
              <span className="font-medium text-[#142238] tabular-nums">
                {new Date(ticket.collection_starts_at).toLocaleTimeString('en-IN', {
                  timeZone: 'Asia/Kolkata',
                  hour: '2-digit',
                  minute: '2-digit',
                })}{' '}
                –{' '}
                {new Date(ticket.collection_ends_at).toLocaleTimeString('en-IN', {
                  timeZone: 'Asia/Kolkata',
                  hour: '2-digit',
                  minute: '2-digit',
                })}{' '}
                IST
              </span>
            </div>
            <div className="py-2.5 space-y-1">
              <p className="text-[#5F6B78]">Ordered Items</p>
              {ticket.items_summary.map((it, i) => (
                <div key={i} className="flex justify-between font-semibold text-[#142238]">
                  <span>
                    {it.dish_name} ({formatMealCategoryLabel(it.meal_category)})
                  </span>
                  <span className="tabular-nums">{it.quantity} plate(s)</span>
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-[#5F6B78]">
            <QrCode className="w-3.5 h-3.5 shrink-0" />
            <span>
              Show this QR ticket to serving staff when receiving your food.
            </span>
          </div>
        </div>
      )}
    </Modal>
  );
};

interface AddonReceiptModalProps {
  receipt: AddonReceiptRecord | null;
  onClose: () => void;
}

export const AddonReceiptModal: React.FC<AddonReceiptModalProps> = ({
  receipt,
  onClose,
}) => {
  const handleDownload = () => {
    if (!receipt) return;
    const html = buildPrintableAddonReceiptHtml(receipt);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${receipt.receipt_number}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    if (!receipt) return;
    const html = buildPrintableAddonReceiptHtml(receipt);
    const win = window.open('', '_blank', 'noopener,noreferrer,width=780,height=840');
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
      title="Official Add-on Payment Receipt"
      subtitle={receipt ? `${receipt.committee_name} · ${receipt.receipt_number}` : undefined}
      footer={
        receipt && (
          <>
            <Button
              variant="secondary"
              onClick={handlePrint}
              leftIcon={<Printer className="w-3.5 h-3.5" />}
            >
              Print / Save PDF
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
        <div className="space-y-4 text-xs">
          <div className="rounded-xl bg-[#142238] text-white p-5 flex items-center justify-between gap-4">
            <div>
              <p className="text-[11px] uppercase tracking-[0.08em] text-[#C8AD7F]">
                {receipt.committee_name || COMMITTEE_NAME}
              </p>
              <p className="font-editorial text-3xl font-medium tabular-nums mt-1">
                {formatINR(receipt.total_amount_paise)}
              </p>
            </div>
            <StatusBadge tone="approved" label="Confirmed" />
          </div>

          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 divide-y divide-[#142238]/8 px-4">
            <div className="py-2 flex justify-between">
              <span className="text-[#5F6B78]">Receipt No.</span>
              <span className="font-mono font-semibold text-[#142238]">
                {receipt.receipt_number}
              </span>
            </div>
            <div className="py-2 flex justify-between">
              <span className="text-[#5F6B78]">Member</span>
              <span className="font-medium text-[#142238]">
                {receipt.holder_name} ({receipt.holder_roll_no})
              </span>
            </div>
            <div className="py-2 flex justify-between">
              <span className="text-[#5F6B78]">Serving Date</span>
              <span className="font-medium text-[#142238] tabular-nums">
                {formatShortDate(receipt.serving_date)}
              </span>
            </div>
            <div className="py-2 flex justify-between">
              <span className="text-[#5F6B78]">Serving Window</span>
              <span className="font-medium text-[#142238]">
                {receipt.collection_window}
              </span>
            </div>
            <div className="py-2 flex justify-between">
              <span className="text-[#5F6B78]">Payment Ref</span>
              <span className="font-mono text-[#142238]">
                {receipt.payment_reference}
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-[#142238]/10 overflow-hidden">
            <table className="w-full text-left">
              <thead className="bg-[#F7F7F3] text-[#5F6B78]">
                <tr>
                  <th className="px-3 py-2 font-medium">Dish</th>
                  <th className="px-3 py-2 font-medium text-center">Qty</th>
                  <th className="px-3 py-2 font-medium text-right">Subtotal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#142238]/8">
                {receipt.items_snapshot.map((it, i) => (
                  <tr key={i}>
                    <td className="px-3 py-2 font-medium text-[#142238]">
                      {it.dish_name}
                    </td>
                    <td className="px-3 py-2 text-center tabular-nums">
                      {it.quantity}
                    </td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">
                      {formatINR(it.subtotal_paise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-[#5F6B78]">
            <ShieldCheck className="w-4 h-4 text-[#467E59] shrink-0" />
            <span>Issued after server-verified payment. Permanent non-editable receipt.</span>
          </div>
        </div>
      )}
    </Modal>
  );
};
