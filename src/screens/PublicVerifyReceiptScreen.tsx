import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Search, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Button, Input, StatusBadge } from '../design-system';
import {
  COMMITTEE_NAME,
  formatBillingMonth,
  formatINR,
  formatPaymentMethodLabel,
  formatShortDate,
} from '../domain/finance';
import { publicVerifyMessReceipt } from '../services/studentService';
import type { PublicReceiptVerificationResult } from '../types/portal';

interface PublicVerifyReceiptScreenProps {
  onNavigate: (to: string) => void;
}

export const PublicVerifyReceiptScreen: React.FC<
  PublicVerifyReceiptScreenProps
> = ({ onNavigate }) => {
  const initialToken =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('token')?.trim() ?? ''
      : '';
  const [tokenInput, setTokenInput] = useState(initialToken);
  const [loading, setLoading] = useState(Boolean(initialToken));
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<PublicReceiptVerificationResult | null>(
    null
  );

  const runVerification = useCallback(async (tok: string) => {
    const clean = tok.trim();
    if (!clean) {
      setErrorMsg('Enter a receipt verification code from the receipt QR.');
      setResult(null);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await publicVerifyMessReceipt(clean);
      setResult(data);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Could not verify receipt token at this time.'
      );
      setResult(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialToken) {
      runVerification(initialToken);
    }
  }, [initialToken, runVerification]);

  return (
    <div className="min-h-screen bg-[#F7F7F3] text-[#202A36] py-8 px-4 sm:px-6">
      <div className="max-w-xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#142238] text-[#C8AD7F] font-editorial text-xl font-semibold flex items-center justify-center">
              B
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-semibold">
                {COMMITTEE_NAME}
              </p>
              <h1 className="font-editorial text-2xl text-[#142238]">
                Official Receipt Verification
              </h1>
            </div>
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => onNavigate('/')}
            leftIcon={<ArrowLeft className="w-3.5 h-3.5" />}
          >
            Portal
          </Button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            runVerification(tokenInput);
          }}
          className="rounded-2xl bg-white border border-[#142238]/12 p-5 space-y-3"
        >
          <p className="text-xs text-[#5F6B78] leading-relaxed">
            Scan the QR code printed on a BASEU Mess Fee Digital Receipt or paste its verification token below to confirm authenticity. Only masked institutional verification details are displayed.
          </p>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="flex-1">
              <Input
                label="Verification Token"
                aria-label="Receipt verification token"
                placeholder="Paste verification token..."
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
              />
            </div>
            <Button
              type="submit"
              loading={loading}
              leftIcon={<Search className="w-3.5 h-3.5" />}
            >
              Verify Receipt
            </Button>
          </div>
        </form>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-2xl bg-[#FDF2F1] border border-[#9E342D]/30 p-5 flex items-start gap-3 text-xs text-[#9E342D]"
          >
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Verification Error</p>
              <p className="mt-0.5">{errorMsg}</p>
            </div>
          </div>
        )}

        {result && !result.found && (
          <div className="rounded-2xl bg-[#F9F3E6] border border-[#C8AD7F] p-6 text-center space-y-2">
            <ShieldAlert className="w-8 h-8 text-[#8A6727] mx-auto" />
            <h2 className="font-editorial text-xl text-[#142238]">
              Receipt Not Found
            </h2>
            <p className="text-xs text-[#6F5524] max-w-md mx-auto">
              {result.message ??
                'No verified receipt matched that verification token. Ensure the complete QR link or token was scanned.'}
            </p>
          </div>
        )}

        {result && result.found && (
          <div className="rounded-2xl bg-white border border-[#142238]/12 overflow-hidden">
            <div className="bg-[#142238] text-white p-5 flex items-center justify-between gap-4">
              <div>
                <p className="text-[11px] uppercase tracking-[0.08em] text-[#C8AD7F]">
                  {result.committee_name ?? COMMITTEE_NAME}
                </p>
                <p className="font-editorial text-2xl tabular-nums mt-1">
                  {formatINR(result.amount_paise ?? 0)}
                </p>
                <p className="text-xs font-mono text-white/75 mt-0.5">
                  {result.receipt_number}
                </p>
              </div>
              <div className="flex flex-col items-end gap-1.5">
                <StatusBadge
                  tone="approved"
                  label={result.verification_status ?? 'Verified'}
                />
                {result.is_corrected && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/15 text-[#C8AD7F] font-medium">
                    Linked Correction Record
                  </span>
                )}
              </div>
            </div>

            <div className="p-5 divide-y divide-[#142238]/8 text-xs">
              <div className="py-2.5 flex justify-between gap-4">
                <span className="text-[#5F6B78]">Masked Holder Name</span>
                <strong className="text-[#142238]">{result.masked_student_name}</strong>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <span className="text-[#5F6B78]">Masked Registration No</span>
                <strong className="font-mono text-[#142238]">{result.masked_reg_no}</strong>
              </div>
              {result.batch_name && (
                <div className="py-2.5 flex justify-between gap-4">
                  <span className="text-[#5F6B78]">Batch</span>
                  <strong className="text-[#142238]">{result.batch_name}</strong>
                </div>
              )}
              {result.billing_month && (
                <div className="py-2.5 flex justify-between gap-4">
                  <span className="text-[#5F6B78]">Billing Cycle</span>
                  <strong className="text-[#142238]">
                    {formatBillingMonth(result.billing_month)}
                  </strong>
                </div>
              )}
              <div className="py-2.5 flex justify-between gap-4">
                <span className="text-[#5F6B78]">Payment Method</span>
                <strong className="text-[#142238]">
                  {formatPaymentMethodLabel(result.payment_method ?? 'upi')}
                </strong>
              </div>
              {result.recipient_label && (
                <div className="py-2.5 flex justify-between gap-4">
                  <span className="text-[#5F6B78]">Destination / Rep</span>
                  <strong className="text-[#142238]">{result.recipient_label}</strong>
                </div>
              )}
              {result.masked_reference && (
                <div className="py-2.5 flex justify-between gap-4">
                  <span className="text-[#5F6B78]">Masked Transaction Ref</span>
                  <strong className="font-mono text-[#142238]">
                    {result.masked_reference}
                  </strong>
                </div>
              )}
              {(result.verified_at || result.issued_at) && (
                <div className="py-2.5 flex justify-between gap-4">
                  <span className="text-[#5F6B78]">Verified Date</span>
                  <strong className="tabular-nums text-[#142238]">
                    {formatShortDate((result.verified_at ?? result.issued_at) || '')}
                  </strong>
                </div>
              )}
            </div>

            <div className="bg-[#EEF4EF] px-5 py-3 flex items-center gap-2 text-[11px] text-[#245235]">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                Confirmed against immutable server receipt ledger · BASE University, Bengaluru.
              </span>
            </div>
          </div>
        )}

        <div className="flex items-center justify-center gap-2 text-[11px] text-[#5F6B78]">
          <ShieldCheck className="w-3.5 h-3.5 text-[#467E59]" />
          <span>{COMMITTEE_NAME} · Public Verification Endpoint</span>
        </div>
      </div>
    </div>
  );
};
