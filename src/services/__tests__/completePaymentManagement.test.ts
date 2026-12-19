import { describe, expect, it } from 'vitest';
import { buildPrintableStatementHtml } from '../../components/MonthlyStatementModal';
import {
  COMMITTEE_NAME,
  computeFlexiblePaymentOptions,
  formatPaymentMethodLabel,
  formatPaymentStatusLabel,
  getEffectivePaymentSnapshot,
  resolveEffectiveReceipt,
} from '../../domain/finance';
import type {
  MessFeeConfigurationRecord,
  MonthlyAccountRecord,
  MonthlyStatementPayload,
  PaymentReceiptRecord,
  PaymentRecord,
} from '../../types/portal';
import { buildXlsxWorkbookBytes } from '../../utils/excelExport';

const FEE_CFG: MessFeeConfigurationRecord = {
  id: 'cfg-2026',
  fixed_charge_paise: 170_000,
  monthly_meal_allocation_paise: 300_000,
  daily_meal_price_paise: 10_000,
  total_monthly_fee_paise: 470_000,
  previous_fixed_charge_paise: null,
  previous_monthly_meal_allocation_paise: null,
  previous_daily_meal_price_paise: null,
  previous_total_monthly_fee_paise: null,
  effective_from: '2026-01-01',
  effective_to: null,
  created_by: null,
  change_reason: null,
  created_at: '2026-01-01T00:00:00Z',
};

function makeAccount(
  overrides: Partial<MonthlyAccountRecord> = {}
): MonthlyAccountRecord {
  return {
    id: 'acct-1',
    student_id: 'stu-1',
    billing_month: '2026-12-01',
    fixed_charge_paise: 170_000,
    base_food_wallet_paise: 300_000,
    reduction_credit_paise: 0,
    fixed_payable_paise: 170_000,
    wallet_payable_paise: 300_000,
    fixed_paid_paise: 0,
    wallet_paid_paise: 0,
    fixed_payment_status: 'unpaid',
    wallet_payment_status: 'unpaid',
    total_food_wallet_paise: 300_000,
    total_monthly_fee_paise: 470_000,
    amount_payable_paise: 470_000,
    payment_status: 'pending',
    due_date: null,
    paid_at: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

describe('Complete Payment Management System', () => {
  it('supports paying Fixed first and Food Wallet independently afterward', () => {
    const unpaid = makeAccount();
    const initialOpts = computeFlexiblePaymentOptions(unpaid, FEE_CFG);
    expect(initialOpts.every((o) => o.eligible)).toBe(true);
    expect(initialOpts.map((o) => o.amountPaise)).toEqual([
      170_000,
      300_000,
      470_000,
    ]);

    const afterFixedPaid = makeAccount({
      fixed_paid_paise: 170_000,
      fixed_payable_paise: 0,
      fixed_payment_status: 'paid',
      payment_status: 'partially_paid',
    });
    const nextOpts = computeFlexiblePaymentOptions(afterFixedPaid, FEE_CFG);
    expect(nextOpts.find((o) => o.component === 'fixed_only')?.eligible).toBe(
      false
    );
    expect(nextOpts.find((o) => o.component === 'wallet_only')?.eligible).toBe(
      true
    );
    expect(nextOpts.find((o) => o.component === 'wallet_only')?.amountPaise).toBe(
      300_000
    );
    expect(nextOpts.find((o) => o.component === 'both')?.eligible).toBe(false);
  });

  it('uses exact committee name "Student-Run Mess Committee, BASEU" and surfaces corrected receipt details without losing original row', () => {
    const correctedPayment: PaymentRecord = {
      id: 'pay-1',
      student_id: 'stu-1',
      monthly_account_id: 'acct-1',
      amount_paise: 170_000,
      payment_component: 'fixed_only',
      fixed_component_paise: 170_000,
      wallet_component_paise: 0,
      payment_method: 'cash',
      payment_reference: 'MAN-001',
      payment_status: 'verified',
      gateway_provider: null,
      gateway_order_id: null,
      gateway_payment_id: null,
      upi_utr: null,
      proof_storage_path: null,
      verified_by: 'admin-1',
      verified_at: '2026-12-14T10:00:00Z',
      rejection_reason: null,
      receipt_number: 'BASEU-202612-01001',
      paid_at: '2026-12-14T10:00:00Z',
      is_corrected: true,
      effective_amount_paise: 470_000,
      effective_component: 'both',
      effective_fixed_component_paise: 170_000,
      effective_wallet_component_paise: 300_000,
      effective_method: 'bank_transfer',
      effective_reference: 'NEFT-REV-9988',
      created_at: '2026-12-14T10:00:00Z',
    };

    const immutableReceipt: PaymentReceiptRecord = {
      id: 'rcpt-1',
      payment_id: 'pay-1',
      student_id: 'stu-1',
      monthly_account_id: 'acct-1',
      receipt_number: 'BASEU-202612-01001',
      university_name: COMMITTEE_NAME,
      student_name: 'Ananya Rao',
      student_roll_no: '245PGE001',
      billing_month: '2026-12-01',
      amount_paise: 170_000,
      payment_component: 'fixed_only',
      fixed_component_paise: 170_000,
      wallet_component_paise: 0,
      payment_method: 'cash',
      transaction_reference: 'MAN-001',
      paid_at: '2026-12-14T10:00:00Z',
      issued_at: '2026-12-14T10:00:00Z',
    };

    const snap = getEffectivePaymentSnapshot(correctedPayment);
    expect(snap.amountPaise).toBe(470_000);
    expect(snap.method).toBe('bank_transfer');
    expect(snap.reference).toBe('NEFT-REV-9988');

    const resolvedReceipt = resolveEffectiveReceipt(immutableReceipt, [
      correctedPayment,
    ]);
    expect(resolvedReceipt.committee_name).toBe(
      'Student-Run Mess Committee, BASEU'
    );
    expect(resolvedReceipt.amount_paise).toBe(470_000);
    expect(resolvedReceipt.transaction_reference).toBe('NEFT-REV-9988');
    expect(resolvedReceipt.is_corrected).toBe(true);
  });

  it('builds a valid printable Monthly Statement containing payments, refunds, corrections, and credits', () => {
    const stmt: MonthlyStatementPayload = {
      committee_name: COMMITTEE_NAME,
      billing_month: '2026-12-01',
      student: {
        id: 'stu-1',
        full_name: 'Ananya Rao',
        student_roll_no: '245PGE001',
        university_email: 'ananya@base.ac.in',
        program: 'B.Sc Economics',
        academic_year: '2026-27',
      },
      account: makeAccount({
        fixed_paid_paise: 170_000,
        fixed_payable_paise: 0,
        reduction_credit_paise: 40_000,
        representative_benefit_paise: 100_000,
        payment_status: 'partially_paid',
      }),
      payments: [],
      refunds: [
        {
          id: 'rf-1',
          refund_number: 'RFND-202612-01001',
          payment_id: 'pay-1',
          student_id: 'stu-1',
          monthly_account_id: 'acct-1',
          refund_amount_paise: 50_000,
          fixed_refund_paise: 0,
          wallet_refund_paise: 50_000,
          refund_reason: 'Duplicate transfer refund',
          refund_date: '2026-12-14',
          refund_method: 'bank_transfer',
          refund_reference: 'UTR-RFND-1',
          provider_refund_id: null,
          refund_status: 'successful',
          initiated_by: 'admin-1',
          updated_by: 'admin-1',
          processed_at: '2026-12-14T11:00:00Z',
          created_at: '2026-12-14T10:30:00Z',
          updated_at: '2026-12-14T11:00:00Z',
        },
      ],
      corrections: [
        {
          id: 'corr-1',
          payment_id: 'pay-1',
          original_amount_paise: 170_000,
          corrected_amount_paise: 470_000,
          original_component: 'fixed_only',
          corrected_component: 'both',
          reason: 'Reconciled bank batch transfer',
          created_at: '2026-12-14T10:15:00Z',
        },
      ],
      wallet_transactions: [],
      representative_benefits: [],
    };

    const html = buildPrintableStatementHtml(stmt);
    expect(html).toContain('Student-Run Mess Committee, BASEU');
    expect(html).toContain('RFND-202612-01001');
    expect(html).toContain('Reconciled bank batch transfer');
    expect(html).toContain('Ananya Rao');
  });

  it('generates a valid PK-ZIP OOXML .xlsx workbook byte buffer for admin payment exports', () => {
    const bytes = buildXlsxWorkbookBytes([
      {
        name: 'Ledger_2026_12',
        headers: ['Student Name', 'Reg No', 'Total Paid (INR)'],
        rows: [['Ananya Rao', '245PGE001', 4700]],
      },
    ]);

    // OOXML ZIP files start with PK\x03\x04 local file header signature
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);
    expect(bytes.length).toBeGreaterThan(200);
  });

  it('formats all canonical payment methods and statuses cleanly', () => {
    expect(formatPaymentStatusLabel('initiated')).toBe('Initiated');
    expect(formatPaymentStatusLabel('pending_verification')).toBe(
      'Pending Verification'
    );
    expect(formatPaymentStatusLabel('verified')).toBe('Successful');
    expect(formatPaymentStatusLabel('partially_refunded')).toBe(
      'Partially Refunded'
    );
    expect(formatPaymentMethodLabel('dynamic_upi_qr')).toBe('Dynamic UPI QR');
    expect(formatPaymentMethodLabel('cash')).toBe('Cash');
    expect(formatPaymentMethodLabel('cashfree_online')).toBe('Cashfree Online');
    expect(formatPaymentMethodLabel('payu_online')).toBe('PayU Online');
  });
});
