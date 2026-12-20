import { describe, expect, it } from 'vitest';
import {
  BASE_FOOD_WALLET_PAISE,
  MONTHLY_FIXED_CHARGES_PAISE,
  TOTAL_MONTHLY_PAYABLE_PAISE,
  canDownloadReceipt,
  computeMonthlyReconciliation,
  isValidUpiUtr,
  normalizeUpiUtr,
} from '../../domain/finance';
import { normalizeStudentRpcError } from '../studentService';
import type {
  MonthlyAccountRecord,
  PaymentReceiptRecord,
  PaymentRecord,
} from '../../types/portal';

const sampleAccounts: MonthlyAccountRecord[] = [
  {
    id: 'acct-1',
    student_id: 'stu-1',
    billing_month: '2026-12-01',
    fixed_charge_paise: MONTHLY_FIXED_CHARGES_PAISE,
    base_food_wallet_paise: BASE_FOOD_WALLET_PAISE,
    reduction_credit_paise: 50_000, // ₹500 top-up
    total_food_wallet_paise: 350_000, // ₹3,500 available wallet
    total_monthly_fee_paise: TOTAL_MONTHLY_PAYABLE_PAISE,
    amount_payable_paise: 0, // Paid in full
    payment_status: 'paid',
    due_date: null,
    paid_at: '2026-12-05T10:00:00Z',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-05T10:00:00Z',
  },
  {
    id: 'acct-2',
    student_id: 'stu-2',
    billing_month: '2026-12-01',
    fixed_charge_paise: MONTHLY_FIXED_CHARGES_PAISE,
    base_food_wallet_paise: BASE_FOOD_WALLET_PAISE,
    reduction_credit_paise: 20_000,
    total_food_wallet_paise: 320_000,
    total_monthly_fee_paise: TOTAL_MONTHLY_PAYABLE_PAISE,
    amount_payable_paise: 450_000, // Net payable after ₹200 credit
    payment_status: 'pending_verification',
    due_date: null,
    paid_at: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-06T00:00:00Z',
  },
];

const basePayment: PaymentRecord = {
  id: 'pay-1',
  student_id: 'stu-1',
  monthly_account_id: 'acct-1',
  amount_paise: TOTAL_MONTHLY_PAYABLE_PAISE,
  payment_method: 'upi_qr',
  payment_reference: 'UTR-434719823456',
  payment_status: 'verified',
  gateway_provider: null,
  gateway_order_id: null,
  gateway_payment_id: null,
  upi_utr: '434719823456',
  proof_storage_path: null,
  verified_by: 'adm-1',
  verified_at: '2026-12-05T10:00:00Z',
  rejection_reason: null,
  receipt_number: 'BASE-202612-01001',
  paid_at: '2026-12-05T10:00:00Z',
  created_at: '2026-12-05T09:00:00Z',
};

const sampleReceipt: PaymentReceiptRecord = {
  id: 'rec-1',
  payment_id: 'pay-1',
  student_id: 'stu-1',
  monthly_account_id: 'acct-1',
  receipt_number: 'BASE-202612-01001',
  university_name: 'Dr. B. R. Ambedkar School of Economics University, Bengaluru',
  student_name: 'Ananya Deshmukh',
  student_roll_no: 'BASE-2024-EC-042',
  billing_month: '2026-12-01',
  amount_paise: TOTAL_MONTHLY_PAYABLE_PAISE,
  payment_method: 'upi_qr',
  transaction_reference: '434719823456',
  paid_at: '2026-12-05T10:00:00Z',
  issued_at: '2026-12-05T10:00:00Z',
};

describe('Phase 3 payment reconciliation and financial integrity', () => {
  it('excludes pending, pending_verification, failed, cancelled, and rejected payments from verified collections', () => {
    const payments: PaymentRecord[] = [
      basePayment, // ₹4,700 verified
      {
        ...basePayment,
        id: 'pay-2',
        student_id: 'stu-2',
        monthly_account_id: 'acct-2',
        payment_status: 'pending_verification',
        receipt_number: null,
      },
      {
        ...basePayment,
        id: 'pay-3',
        student_id: 'stu-2',
        monthly_account_id: 'acct-2',
        payment_status: 'failed',
        receipt_number: null,
      },
      {
        ...basePayment,
        id: 'pay-4',
        student_id: 'stu-2',
        monthly_account_id: 'acct-2',
        payment_status: 'cancelled',
        receipt_number: null,
      },
    ];

    const summary = computeMonthlyReconciliation(
      '2026-12-01',
      sampleAccounts,
      payments
    );

    expect(summary.accountCount).toBe(2);
    expect(summary.expectedCollectionPaise).toBe(870_000); // (₹4,700 - ₹500) + (₹4,700 - ₹200)
    expect(summary.actualVerifiedCollectionPaise).toBe(470_000); // Only 1 verified
    expect(summary.outstandingCollectionPaise).toBe(450_000);
    expect(summary.fixedChargeAllocationPaise).toBe(340_000);
    expect(summary.baseFoodWalletAllocationPaise).toBe(600_000);
    expect(summary.reductionCreditsAllocatedPaise).toBe(70_000); // ₹500 + ₹200
    expect(summary.pendingVerificationCount).toBe(1);
    expect(summary.failedOrCancelledCount).toBe(2);
  });

  it('allows digital receipt download strictly for verified payments with an issued receipt', () => {
    expect(canDownloadReceipt(basePayment, sampleReceipt)).toBe(true);
    expect(
      canDownloadReceipt(
        { ...basePayment, payment_status: 'pending_verification' },
        sampleReceipt
      )
    ).toBe(false);
    expect(
      canDownloadReceipt(
        { ...basePayment, payment_status: 'failed' },
        sampleReceipt
      )
    ).toBe(false);
    expect(canDownloadReceipt(basePayment, null)).toBe(false);
  });

  it('validates and normalizes UPI UTR references', () => {
    expect(normalizeUpiUtr(' 4347 1982 3456 ')).toBe('434719823456');
    expect(isValidUpiUtr('434719823456')).toBe(true);
    expect(isValidUpiUtr('UPI_REF_2026_01')).toBe(true);
    expect(isValidUpiUtr('12345')).toBe(false);
    expect(isValidUpiUtr('BAD UTR WITH $%')).toBe(false);
  });

  it('maps duplicate UTR and unconfigured UPI errors clearly', () => {
    expect(
      normalizeStudentRpcError(
        new Error('This UPI transaction reference (UTR) has already been submitted.')
      )
    ).toMatch(/UTR.*already been submitted/i);

    expect(
      normalizeStudentRpcError(
        new Error('Official UPI payment details have not been configured by the Mess Office yet.')
      )
    ).toMatch(/Official UPI QR details/i);
  });
});
