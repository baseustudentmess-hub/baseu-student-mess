import { describe, expect, it } from 'vitest';
import {
  REQUIRED_EXPORT_HEADERS,
  buildPaymentReportCsv,
  buildPaymentReportRows,
  computeBatchCollectionsSummary,
  computeCollectionCentreMetrics,
  computeRepresentativeCollectionsTable,
  detectDuplicateUtrs,
  resolveStudentPaymentVisibility,
} from '../../domain/paymentCollection';
import { validatePaymentImageFile } from '../../utils/imageCompression';
import { buildZipArchiveBytes } from '../../utils/zipExport';
import type {
  AdminPaymentView,
  BatchRecord,
  CentralCollectionAccountRecord,
  MonthlyAccountRecord,
  PaymentRepresentativeRecord,
  PortalSettingsRecord,
  ProfileRecord,
} from '../../types/portal';

function makeSettings(overrides: Partial<PortalSettingsRecord> = {}): PortalSettingsRecord {
  return {
    id: 1,
    approved_email_domains: ['base.ac.in'],
    credit_destination_mode: 'next_month_from_requested_date',
    active_rules_version: '2026.1',
    rules_summary: 'Rules',
    payment_gateway_mode: 'sandbox',
    payment_gateway_provider: 'razorpay',
    official_upi_id: 'baseu@sbi',
    official_upi_payee_name: 'Student-Run Mess Committee, BASEU',
    official_upi_qr_url: null,
    payment_instructions: 'Pay exact fee.',
    default_due_day_of_month: 10,
    gateway_enabled: true,
    bank_qr_enabled: true,
    rep_qr_enabled: true,
    updated_at: '2026-12-19T00:00:00Z',
    ...overrides,
  };
}

const batches: BatchRecord[] = [
  {
    id: 'b1',
    code: '235PGE',
    name: 'Batch 235PGE',
    roll_prefix: '235PGE',
    academic_year: '2023-28',
    is_active: true,
    created_at: '2026-12-19T00:00:00Z',
    updated_at: '2026-12-19T00:00:00Z',
  },
  {
    id: 'b2',
    code: '255PGE',
    name: 'Batch 255PGE',
    roll_prefix: '255PGE',
    academic_year: '2025-30',
    is_active: true,
    created_at: '2026-12-19T00:00:00Z',
    updated_at: '2026-12-19T00:00:00Z',
  },
];

const reps: PaymentRepresentativeRecord[] = [
  {
    id: 'rep-b1-1',
    batch_id: 'b1',
    slot_number: 1,
    full_name: 'Rep Alpha B1',
    reg_no: '235PGE010',
    upi_id: 'alpha@sbi',
    qr_storage_path: 'representatives/b1-1.png',
    is_active: true,
    created_at: '2026-12-19T00:00:00Z',
    updated_at: '2026-12-19T00:00:00Z',
  },
  {
    id: 'rep-b1-2',
    batch_id: 'b1',
    slot_number: 2,
    full_name: 'Rep Beta B1',
    reg_no: '235PGE011',
    upi_id: 'beta@sbi',
    qr_storage_path: 'representatives/b1-2.png',
    is_active: true,
    created_at: '2026-12-19T00:00:00Z',
    updated_at: '2026-12-19T00:00:00Z',
  },
  {
    id: 'rep-b2-1',
    batch_id: 'b2',
    slot_number: 1,
    full_name: 'Rep Gamma B2',
    reg_no: '255PGE001',
    upi_id: 'gamma@sbi',
    qr_storage_path: 'representatives/b2-1.png',
    is_active: true,
    created_at: '2026-12-19T00:00:00Z',
    updated_at: '2026-12-19T00:00:00Z',
  },
];

const ccAccounts: CentralCollectionAccountRecord[] = [
  {
    id: 'cc-1',
    slot_number: 1,
    display_name: 'CC Primary Account',
    upi_id: 'cc1@sbi',
    qr_storage_path: 'central-collection/cc1.png',
    description: 'Central primary',
    is_active: true,
    display_order: 1,
    created_at: '2026-12-19T00:00:00Z',
    updated_at: '2026-12-19T00:00:00Z',
  },
  {
    id: 'cc-2',
    slot_number: 2,
    display_name: 'CC Disabled Account',
    upi_id: 'cc2@sbi',
    qr_storage_path: 'central-collection/cc2.png',
    description: 'Disabled central',
    is_active: false,
    display_order: 2,
    created_at: '2026-12-19T00:00:00Z',
    updated_at: '2026-12-19T00:00:00Z',
  },
];

describe('BASEU Payment Collection Centre & CC — Central Collection', () => {
  it('respects all Super Admin payment switches and fee-component overrides simultaneously', () => {
    // Only Gateway
    const onlyGw = resolveStudentPaymentVisibility({
      settings: makeSettings({ gateway_enabled: true, bank_qr_enabled: false, rep_qr_enabled: false }),
      component: 'both',
      studentBatchId: 'b1',
      representatives: reps,
      centralAccounts: ccAccounts,
    });
    expect(onlyGw.gatewayVisible).toBe(true);
    expect(onlyGw.bankQrVisible).toBe(false);
    expect(onlyGw.repQrSectionVisible).toBe(false);

    // Only Bank QR
    const onlyBank = resolveStudentPaymentVisibility({
      settings: makeSettings({ gateway_enabled: false, bank_qr_enabled: true, rep_qr_enabled: false }),
      component: 'both',
      studentBatchId: 'b1',
      representatives: reps,
      centralAccounts: ccAccounts,
    });
    expect(onlyBank.gatewayVisible).toBe(false);
    expect(onlyBank.bankQrVisible).toBe(true);
    expect(onlyBank.repQrSectionVisible).toBe(false);

    // All three enabled, plus per-component rule disabling gateway on wallet_only
    const allWithRule = resolveStudentPaymentVisibility({
      settings: makeSettings({
        component_method_rules: {
          fixed_only: { gateway: true, bank_qr: true, rep_qr: true },
          wallet_only: { gateway: false, bank_qr: true, rep_qr: true },
          both: { gateway: true, bank_qr: true, rep_qr: true },
        },
      }),
      component: 'wallet_only',
      studentBatchId: 'b1',
      representatives: reps,
      centralAccounts: ccAccounts,
    });
    expect(allWithRule.gatewayVisible).toBe(false);
    expect(allWithRule.bankQrVisible).toBe(true);
    expect(allWithRule.repQrSectionVisible).toBe(true);
  });

  it('isolates batch representatives by batch while keeping active CC accounts visible across all batches', () => {
    const b1Vis = resolveStudentPaymentVisibility({
      settings: makeSettings(),
      component: 'both',
      studentBatchId: 'b1',
      representatives: reps,
      centralAccounts: ccAccounts,
    });
    expect(b1Vis.batchRepresentatives.map((r) => r.id)).toEqual(['rep-b1-1', 'rep-b1-2']);
    expect(b1Vis.centralAccounts.map((c) => c.id)).toEqual(['cc-1']);

    const b2Vis = resolveStudentPaymentVisibility({
      settings: makeSettings(),
      component: 'both',
      studentBatchId: 'b2',
      representatives: reps,
      centralAccounts: ccAccounts,
    });
    expect(b2Vis.batchRepresentatives.map((r) => r.id)).toEqual(['rep-b2-1']);
    expect(b2Vis.centralAccounts.map((c) => c.id)).toEqual(['cc-1']);
  });

  it('computes dashboard metrics, duplicate UTR detection, rep collections, CC breakdown, exports, and ZIP proof archive', () => {
    const students: ProfileRecord[] = [
      {
        id: 's1',
        full_name: 'Aarav Nair',
        student_roll_no: '235PGE001',
        university_email: '235pge001@base.ac.in',
        hostel_block: 'A',
        program: 'MSc Econ',
        academic_year: '2023-28',
        mobile_number: null,
        batch_id: 'b1',
        role: 'student',
        account_status: 'active',
        last_login_at: null,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 's2',
        full_name: 'Diya Sen',
        student_roll_no: '255PGE002',
        university_email: '255pge002@base.ac.in',
        hostel_block: 'B',
        program: 'MSc Econ',
        academic_year: '2025-30',
        mobile_number: null,
        batch_id: 'b2',
        role: 'student',
        account_status: 'active',
        last_login_at: null,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
    ];

    const accounts: MonthlyAccountRecord[] = [
      {
        id: 'a1',
        student_id: 's1',
        billing_month: '2026-12-01',
        fixed_charge_paise: 170000,
        base_food_wallet_paise: 300000,
        reduction_credit_paise: 0,
        fixed_paid_paise: 170000,
        wallet_paid_paise: 300000,
        total_food_wallet_paise: 300000,
        total_monthly_fee_paise: 470000,
        amount_payable_paise: 470000,
        payment_status: 'paid',
        due_date: '2026-12-10',
        paid_at: '2026-12-05T10:00:00Z',
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-05T10:00:00Z',
      },
      {
        id: 'a2',
        student_id: 's2',
        billing_month: '2026-12-01',
        fixed_charge_paise: 170000,
        base_food_wallet_paise: 300000,
        reduction_credit_paise: 0,
        fixed_paid_paise: 0,
        wallet_paid_paise: 0,
        total_food_wallet_paise: 300000,
        total_monthly_fee_paise: 470000,
        amount_payable_paise: 470000,
        payment_status: 'pending_verification',
        due_date: '2026-12-10',
        paid_at: null,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-05T10:00:00Z',
      },
    ];

    const payments: AdminPaymentView[] = [
      {
        id: 'pay-rep-1',
        student_id: 's1',
        monthly_account_id: 'a1',
        amount_paise: 470000,
        payment_component: 'both',
        fixed_component_paise: 170000,
        wallet_component_paise: 300000,
        payment_method: 'rep_qr',
        payment_channel_method: 'rep_qr',
        payment_source_label: 'Batch Representative QR',
        representative_id: 'rep-b1-1',
        central_account_id: null,
        payment_reference: 'UTR-UTR11112222',
        payment_status: 'verified',
        gateway_provider: null,
        gateway_order_id: null,
        gateway_payment_id: null,
        upi_utr: 'UTR11112222',
        proof_storage_path: 's1/proof1.jpg',
        verified_by: 'admin-1',
        verified_at: '2026-12-05T11:00:00Z',
        rejection_reason: null,
        receipt_number: 'BASEU-202612-00001',
        paid_at: '2026-12-05T10:00:00Z',
        created_at: '2026-12-05T10:00:00Z',
        student: {
          id: 's1',
          full_name: 'Aarav Nair',
          student_roll_no: '235PGE001',
          university_email: '235pge001@base.ac.in',
          hostel_block: 'A',
        },
        monthly_account: { id: 'a1', billing_month: '2026-12-01', payment_status: 'paid' },
      },
      {
        id: 'pay-cc-pending',
        student_id: 's2',
        monthly_account_id: 'a2',
        amount_paise: 470000,
        payment_component: 'both',
        fixed_component_paise: 170000,
        wallet_component_paise: 300000,
        payment_method: 'cc_qr',
        payment_channel_method: 'cc_qr',
        payment_source_label: 'CC — Central Collection',
        representative_id: null,
        central_account_id: 'cc-1',
        payment_reference: 'UTR-UTR11112222',
        payment_status: 'pending_verification',
        gateway_provider: null,
        gateway_order_id: null,
        gateway_payment_id: null,
        upi_utr: 'UTR11112222',
        proof_storage_path: 's2/proof2.png',
        verified_by: null,
        verified_at: null,
        rejection_reason: null,
        receipt_number: null,
        paid_at: null,
        created_at: '2026-12-06T10:00:00Z',
        student: {
          id: 's2',
          full_name: 'Diya Sen',
          student_roll_no: '255PGE002',
          university_email: '255pge002@base.ac.in',
          hostel_block: 'B',
        },
        monthly_account: { id: 'a2', billing_month: '2026-12-01', payment_status: 'pending_verification' },
      },
    ];

    const dupes = detectDuplicateUtrs(payments);
    expect(dupes.has('utr11112222')).toBe(true);

    const metrics = computeCollectionCentreMetrics({
      payments,
      monthlyAccounts: accounts,
      centralAccounts: ccAccounts,
      selectedMonth: '2026-12-01',
    });
    expect(metrics.totalExpectedPaise).toBe(940000);
    expect(metrics.totalReceivedPaise).toBe(470000);
    expect(metrics.repCollectionsPaise).toBe(470000);
    expect(metrics.pendingVerificationPaise).toBe(470000);
    expect(metrics.ccTotalSubmissions).toBe(1);
    expect(metrics.ccPendingCount).toBe(1);
    expect(metrics.outstandingFeesPaise).toBe(470000);

    const repTable = computeRepresentativeCollectionsTable({
      representatives: reps,
      batches,
      payments,
    });
    expect(repTable[0]?.approvedPaise).toBe(470000);

    const batchRows = computeBatchCollectionsSummary({
      batches,
      students,
      monthlyAccounts: accounts,
      payments,
      selectedMonth: '2026-12-01',
    });
    expect(batchRows).toHaveLength(2);

    const exportRows = buildPaymentReportRows({
      payments,
      students,
      batches,
      representatives: reps,
      centralAccounts: ccAccounts,
    });
    const csv = buildPaymentReportCsv({ title: 'All Payments', rows: exportRows });
    for (const col of REQUIRED_EXPORT_HEADERS) {
      expect(csv).toContain(col);
    }
    expect(csv).toContain('CC — Central Collection');
    expect(csv).toContain('Rep Alpha B1');

    // Proof file validation & ZIP packaging check
    expect(validatePaymentImageFile(new File(['a'], 'proof.pdf', { type: 'application/pdf' }))).toContain('JPEG, PNG, and WebP');
    expect(validatePaymentImageFile(new File(['a'], 'proof.webp', { type: 'image/webp' }))).toBeNull();
    const zipBytes = buildZipArchiveBytes([{ name: 'pay-rep-1_235PGE001_UTR11112222.jpg', data: new Uint8Array([1, 2, 3]) }]);
    expect(zipBytes[0]).toBe(0x50); // 'P'
    expect(zipBytes[1]).toBe(0x4b); // 'K'
  });
});
