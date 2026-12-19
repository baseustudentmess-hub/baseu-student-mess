import { describe, expect, it } from 'vitest';
import migration0018Sql from '../../../supabase/migrations/202612210018_phase2_complete_payment_management.sql?raw';
import { buildAddonCsvReport, buildServingListCsv } from '../../domain/addon';
import {
  buildUpiPaymentUri,
  computeExpandedFinancialOverview,
  computeFlexiblePaymentOptions,
  formatPaymentStatusLabel,
  isValidUpiId,
  paymentStatusToBadgeTone,
  resolveEffectiveReceipt,
  sanitizeCsvCell,
  validatePaymentProofFile,
} from '../../domain/finance';
import {
  buildPaymentReportCsv,
  buildTabularCsv,
  computeRepresentativeSettlementSummary,
  mapReceiptsToRegisterRows,
} from '../../domain/paymentCollection';
import type {
  AdminPaymentView,
  BatchRecord,
  MonthlyAccountRecord,
  PaymentReceiptRecord,
  PaymentRecord,
  PaymentRepresentativeRecord,
  RepresentativeSettlementRecord,
} from '../../types/portal';
import { generateQrDataUrl } from '../../utils/qrCode';

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function makePayment(overrides: Partial<PaymentRecord>): PaymentRecord {
  return {
    id: 'p-default',
    student_id: 's1',
    monthly_account_id: 'm1',
    amount_paise: 470000,
    payment_method: 'rep_qr',
    payment_reference: null,
    payment_status: 'verified',
    gateway_provider: null,
    gateway_order_id: null,
    gateway_payment_id: null,
    upi_utr: null,
    proof_storage_path: null,
    verified_by: null,
    verified_at: null,
    rejection_reason: null,
    receipt_number: null,
    paid_at: null,
    created_at: '2026-12-10T10:00:00Z',
    ...overrides,
  };
}

function makeAdminPayment(overrides: Partial<AdminPaymentView>): AdminPaymentView {
  return {
    ...makePayment(overrides),
    student: {
      id: 's1',
      full_name: 'Student One',
      student_roll_no: '245PGE002',
      university_email: 's1@base.ac.in',
      hostel_block: null,
    },
    monthly_account: null,
    ...overrides,
  };
}

describe('Phase 2 Complete Payment System — Domain & Security Regression Tests', () => {
  it('neutralizes CSV formula injection across all export helpers', () => {
    const payloads = ['=CMD|"/C calc"!A0', '+1+1', '-2*3', '@SUM(A1:A2)', '\t=1', '\r=1', '  =HYPERLINK()'];
    for (const p of payloads) {
      const sanitized = sanitizeCsvCell(p);
      expect(sanitized.startsWith(`"'`)).toBe(true);
    }

    const csv = buildPaymentReportCsv({
      title: '=1+1',
      rows: [
        {
          paymentId: 'p1',
          studentId: 's1',
          studentName: '=MALICIOUS()',
          registrationNumber: '+24TEST01',
          batch: 'Batch A',
          batchId: 'b1',
          feeCategory: 'Both Components',
          componentKey: 'both',
          amountPaise: 470000,
          amountInr: 4700,
          paymentMethod: 'Batch Rep QR',
          channelKind: 'rep_qr',
          representativeName: '@REP',
          representativeId: 'r1',
          centralAccountId: '',
          representativeUpiId: 'rep@upi',
          utrNumber: '-UTR123456',
          gatewayTransactionId: '—',
          paymentDate: '19 Dec 2026',
          paymentDateIso: '2026-12-19',
          verificationStatus: 'Successful',
          rawStatus: 'verified',
          verifiedBy: 'Admin',
          verificationDate: '19 Dec 2026',
          proofStoragePath: null,
        },
      ],
    });
    expect(csv).toContain(`"'=MALICIOUS()"`);
    expect(csv).toContain(`"'+24TEST01"`);
    expect(csv).toContain(`"'@REP"`);
    expect(csv).toContain(`"'-UTR123456"`);

    const tabCsv = buildTabularCsv({
      title: 'Settlements',
      headers: ['Rep', 'Ref'],
      rows: [['+Evil', '=DANGEROUS']],
    });
    expect(tabCsv).toContain(`"'+Evil"`);
    expect(tabCsv).toContain(`"'=DANGEROUS"`);

    const addonCsv = buildAddonCsvReport({
      reservations: [
        {
          id: 'res1',
          reservation_code: '=RES01',
          holder_id: null,
          user_id: null,
          customer_category: 'baseu_student',
          customer_name: '@Injected',
          customer_reg_no: '+123',
          identity_match_status: 'verified_account',
          serving_date: '2026-12-21',
          status: 'confirmed',
          booking_type: 'paid',
          order_source: 'public_page',
          total_amount_paise: 10000,
          payment_id: null,
          items: [{ id: 'i1', listing_id: 'l1', dish_name: '=Paneer', quantity: 1, unit_price_paise: 10000, subtotal_paise: 10000 }],
          created_at: '2026-12-20T10:00:00Z',
        } as unknown as Parameters<typeof buildAddonCsvReport>[0]['reservations'][number],
      ],
      payments: [],
    });
    expect(addonCsv).toContain(`"'=RES01"`);
    expect(addonCsv).toContain(`"'@Injected"`);

    const servingCsv = buildServingListCsv({
      selectedServingDate: '2026-12-21',
      selectedDish: 'All Dishes',
      generatedAtIso: '2026-12-20T10:00:00Z',
      totalOrders: 1,
      grandTotalQuantity: 2,
      rows: [
        {
          studentName: '=BadStudent',
          registrationNumber: '-24ABC',
          dish: '+Egg',
          quantity: 2,
          orderId: 'o1',
          orderDate: '2026-12-20',
          servingDate: '2026-12-21',
        },
      ],
      dishTotals: [{ dish: '+Egg', totalQuantity: 2 }],
    });
    expect(servingCsv).toContain(`"'=BadStudent"`);
    expect(servingCsv).toContain(`"'-24ABC"`);
    expect(servingCsv).toContain(`"'+Egg"`);
  });

  it('validates UPI VPA format, builds compact UPI URIs, and renders offline QR without overflow', () => {
    expect(isValidUpiId('mess.rep@okicici')).toBe(true);
    expect(isValidUpiId('9876543210@ybl')).toBe(true);
    expect(isValidUpiId('invalid upi')).toBe(false);
    expect(isValidUpiId('missingat.com')).toBe(false);

    const uri = buildUpiPaymentUri({
      upiId: 'baseumess.rep@okaxis',
      payeeName: 'Very Long Representative Full Name For Testing Truncation',
      amountPaise: 470000,
      referenceNote: '2026-12-01 Monthly Fee Payment',
    });
    expect(uri.startsWith('upi://pay?')).toBe(true);
    expect(uri).toContain('am=4700.00');
    expect(uri).toContain('cu=INR');
    expect(utf8ByteLength(uri)).toBeLessThanOrEqual(106);

    const qrDataUrl = generateQrDataUrl(uri, 160);
    expect(qrDataUrl.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);

    const verifyUrl =
      'https://baseu-student-mess.vercel.app/verify-receipt?token=0123456789abcdef0123456789abcdef';
    expect(utf8ByteLength(verifyUrl)).toBeLessThanOrEqual(106);
    expect(generateQrDataUrl(verifyUrl, 128)).toContain('data:image/svg+xml');
  });

  it('validates proof image uploads for size, MIME/extension, and path traversal', () => {
    expect(
      validatePaymentProofFile({ name: 'upi_proof.jpg', type: 'image/jpeg', size: 250_000 })
    ).toBeNull();
    expect(
      validatePaymentProofFile({ name: '../../etc/passwd', type: 'image/png', size: 1000 })
    ).toMatch(/Invalid file name/i);
    expect(
      validatePaymentProofFile({ name: 'big.png', type: 'image/png', size: 3 * 1024 * 1024 })
    ).toMatch(/2 MB/i);
    expect(
      validatePaymentProofFile({ name: 'payload.exe', type: 'application/octet-stream', size: 1000 })
    ).toMatch(/Unsupported file format/i);
  });

  it('handles correction_required status labels, badges, and receipt snapshots cleanly', () => {
    expect(formatPaymentStatusLabel('correction_required')).toBe('Correction Required');
    expect(paymentStatusToBadgeTone('correction_required')).toBe('pending');

    const baseReceipt: PaymentReceiptRecord = {
      id: 'rcpt-1',
      payment_id: 'pay-1',
      student_id: 'stu-1',
      monthly_account_id: 'acct-1',
      receipt_number: 'BASEU-MESS-202612-0001',
      university_name: 'BASEU',
      student_name: 'Ananya',
      student_roll_no: '24TEST001',
      batch_name_snapshot: 'Batch 2024',
      recipient_label_snapshot: 'Rep A (24TEST002)',
      verification_token: 'abc123token',
      verified_at: '2026-12-19T12:00:00Z',
      billing_month: '2026-12-01',
      amount_paise: 170000,
      payment_method: 'rep_qr',
      transaction_reference: 'UTR99887766',
      paid_at: '2026-12-19T11:30:00Z',
      issued_at: '2026-12-19T12:00:00Z',
    };
    const correctedPayment = makePayment({
      id: 'pay-1',
      student_id: 'stu-1',
      monthly_account_id: 'acct-1',
      amount_paise: 170000,
      payment_method: 'rep_qr',
      payment_component: 'fixed_only',
      fixed_component_paise: 170000,
      wallet_component_paise: 0,
      payment_status: 'verified',
      is_corrected: true,
      effective_amount_paise: 470000,
      effective_component: 'both',
      effective_fixed_component_paise: 170000,
      effective_wallet_component_paise: 300000,
      created_at: '2026-12-19T11:00:00Z',
    });

    const eff = resolveEffectiveReceipt(baseReceipt, [correctedPayment]);
    expect(eff.is_corrected).toBe(true);
    expect(eff.amount_paise).toBe(470000);
    expect(eff.verification_status).toBe('Verified (Corrected)');
    expect(eff.batch_name_snapshot).toBe('Batch 2024');
    expect(eff.verification_token).toBe('abc123token');

    const regRows = mapReceiptsToRegisterRows([eff], [], []);
    expect(regRows[0][0]).toBe('BASEU-MESS-202612-0001');
    expect(regRows[0][10]).toBe('Corrected');
  });

  it('keeps representative settlements reconciled cleanly without inflating student collections', () => {
    const batches: BatchRecord[] = [
      { id: 'b1', code: '245PGE', name: 'Batch 2024', roll_prefix: '245PGE', academic_year: '2024-29', is_active: true, created_at: '', updated_at: '' },
    ];
    const reps: PaymentRepresentativeRecord[] = [
      {
        id: 'rep-1',
        batch_id: 'b1',
        slot_number: 1,
        full_name: 'Rep A',
        reg_no: '245PGE001',
        upi_id: 'repa@okaxis',
        qr_storage_path: null,
        is_active: true,
        created_at: '',
        updated_at: '',
      },
    ];
    const payments: AdminPaymentView[] = [
      makeAdminPayment({
        id: 'p1',
        student_id: 's1',
        monthly_account_id: 'm1',
        amount_paise: 470000,
        payment_method: 'rep_qr',
        representative_id: 'rep-1',
        payment_status: 'verified',
      }),
      makeAdminPayment({
        id: 'p2',
        student_id: 's2',
        monthly_account_id: 'm2',
        amount_paise: 170000,
        payment_method: 'rep_qr',
        representative_id: 'rep-1',
        payment_status: 'pending_verification',
        student: { id: 's2', full_name: 'Student Two', student_roll_no: '245PGE003', university_email: 's2@base.ac.in', hostel_block: null },
      }),
    ];
    const settlements: RepresentativeSettlementRecord[] = [
      {
        id: 'set-1',
        representative_id: 'rep-1',
        batch_id: 'b1',
        collection_period_start: '2026-12-01',
        collection_period_end: '2026-12-15',
        amount_paise: 300000,
        transfer_method: 'bank_transfer',
        transfer_reference: 'IMPS123',
        destination_account: 'BASEU Mess Account',
        transfer_date: '2026-12-15',
        proof_storage_path: null,
        remarks: null,
        reconciliation_status: 'verified',
        recorded_by: 'admin-1',
        verified_by: 'admin-1',
        verified_at: '2026-12-15T13:00:00Z',
        verification_note: null,
        created_at: '2026-12-15T12:00:00Z',
        updated_at: '2026-12-15T13:00:00Z',
      },
      {
        id: 'set-2',
        representative_id: 'rep-1',
        batch_id: 'b1',
        collection_period_start: '2026-12-15',
        collection_period_end: '2026-12-20',
        amount_paise: 100000,
        transfer_method: 'upi_transfer',
        transfer_reference: 'UPI456',
        destination_account: 'BASEU Mess Account',
        transfer_date: '2026-12-20',
        proof_storage_path: null,
        remarks: null,
        reconciliation_status: 'recorded',
        recorded_by: 'admin-1',
        verified_by: null,
        verified_at: null,
        verification_note: null,
        created_at: '2026-12-20T12:00:00Z',
        updated_at: '2026-12-20T12:00:00Z',
      },
    ];

    const summary = computeRepresentativeSettlementSummary({
      representatives: reps,
      batches,
      payments,
      settlements,
    });
    expect(summary).toHaveLength(1);
    expect(summary[0].verifiedCollectedPaise).toBe(470000);
    expect(summary[0].pendingCollectedPaise).toBe(170000);
    expect(summary[0].settledVerifiedPaise).toBe(300000);
    expect(summary[0].settledPendingVerificationPaise).toBe(100000);
    expect(summary[0].remainingBalancePaise).toBe(170000);
  });

  it('computes expanded admin financial dashboard metrics (gross, corrections, refunds, net, collection %)', () => {
    const accounts: MonthlyAccountRecord[] = [
      {
        id: 'a1',
        student_id: 's1',
        billing_month: '2026-12-01',
        fixed_charge_paise: 170000,
        base_food_wallet_paise: 300000,
        total_monthly_fee_paise: 470000,
        reduction_credit_paise: 0,
        total_food_wallet_paise: 300000,
        amount_payable_paise: 470000,
        fixed_payment_status: 'paid',
        wallet_payment_status: 'paid',
        fixed_paid_paise: 170000,
        wallet_paid_paise: 300000,
        payment_status: 'paid',
        paid_at: '2026-12-05T10:00:00Z',
        due_date: null,
        created_at: '',
        updated_at: '',
      },
      {
        id: 'a2',
        student_id: 's2',
        billing_month: '2026-12-01',
        fixed_charge_paise: 170000,
        base_food_wallet_paise: 300000,
        total_monthly_fee_paise: 470000,
        reduction_credit_paise: 0,
        total_food_wallet_paise: 300000,
        amount_payable_paise: 470000,
        fixed_payment_status: 'paid',
        wallet_payment_status: 'unpaid',
        fixed_paid_paise: 170000,
        wallet_paid_paise: 0,
        payment_status: 'partially_paid',
        paid_at: null,
        due_date: null,
        created_at: '',
        updated_at: '',
      },
    ];
    const payments: PaymentRecord[] = [
      makePayment({
        id: 'p1',
        student_id: 's1',
        monthly_account_id: 'a1',
        amount_paise: 470000,
        payment_method: 'rep_qr',
        payment_status: 'verified',
        paid_at: '2026-12-05T10:00:00Z',
        created_at: '2026-12-05T10:00:00Z',
      }),
      makePayment({
        id: 'p2',
        student_id: 's2',
        monthly_account_id: 'a2',
        amount_paise: 170000,
        effective_amount_paise: 170000,
        payment_method: 'bank_qr',
        payment_status: 'partially_refunded',
        paid_at: '2026-12-06T10:00:00Z',
        created_at: '2026-12-06T10:00:00Z',
      }),
    ];
    const refunds = [
      {
        payment_id: 'p2',
        monthly_account_id: 'a2',
        refund_amount_paise: 50000,
        refund_status: 'successful',
      },
    ];

    const overview = computeExpandedFinancialOverview({
      billingMonth: '2026-12-01',
      accounts,
      payments,
      refunds,
    });
    expect(overview.grossVerifiedPaise).toBe(640000);
    expect(overview.refundsTotalPaise).toBe(50000);
    expect(overview.netVerifiedPaise).toBe(590000);
    expect(overview.paidStudentsCount).toBe(1);
    expect(overview.partiallyPaidStudentsCount).toBe(1);
    expect(overview.unpaidStudentsCount).toBe(0);
    expect(overview.dailyTrend).toHaveLength(2);
    expect(overview.monthlyTrend).toHaveLength(1);
  });

  it('enforces flexible payment component non-custom rules (Option A, B, C)', () => {
    const partialAcct: MonthlyAccountRecord = {
      id: 'a2',
      student_id: 's2',
      billing_month: '2026-12-01',
      fixed_charge_paise: 170000,
      base_food_wallet_paise: 300000,
      total_monthly_fee_paise: 470000,
      reduction_credit_paise: 0,
      total_food_wallet_paise: 300000,
      amount_payable_paise: 470000,
      fixed_payment_status: 'paid',
      wallet_payment_status: 'unpaid',
      fixed_paid_paise: 170000,
      wallet_paid_paise: 0,
      fixed_payable_paise: 0,
      wallet_payable_paise: 300000,
      payment_status: 'partially_paid',
      paid_at: null,
      due_date: null,
      created_at: '',
      updated_at: '',
    };
    const opts = computeFlexiblePaymentOptions(partialAcct);
    expect(opts.find((o) => o.component === 'fixed_only')?.eligible).toBe(false);
    expect(opts.find((o) => o.component === 'wallet_only')?.eligible).toBe(true);
    expect(opts.find((o) => o.component === 'wallet_only')?.amountPaise).toBe(300000);
    expect(opts.find((o) => o.component === 'both')?.eligible).toBe(false);
  });

  it('ensures Migration 0018 defines strict database protections without dropping tables', () => {
    expect(migration0018Sql).not.toMatch(/DROP TABLE/i);
    expect(migration0018Sql).toContain('representative_settlements');
    expect(migration0018Sql).toContain('payment_representative_history');
    expect(migration0018Sql).toContain('uq_payments_student_idempotency');
    expect(migration0018Sql).toContain('chk_payments_correction_requires_note');
    expect(migration0018Sql).toContain('admin_request_payment_correction');
    expect(migration0018Sql).toContain('student_resubmit_corrected_payment');
    expect(migration0018Sql).toContain('admin_record_representative_settlement');
    expect(migration0018Sql).toContain('admin_verify_representative_settlement');
    expect(migration0018Sql).toContain('public_verify_mess_receipt');
    expect(migration0018Sql).toContain('get_my_representative_collections');
    expect(migration0018Sql).toContain('SECURITY DEFINER');
    expect(migration0018Sql).toContain('SET search_path = public');
    expect(migration0018Sql).toContain('GRANT EXECUTE ON FUNCTION public.public_verify_mess_receipt(TEXT) TO anon');
    expect(migration0018Sql).toContain('REVOKE ALL ON FUNCTION public.admin_record_representative_settlement');
  });
});
