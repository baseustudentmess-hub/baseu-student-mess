import { describe, expect, it } from 'vitest';
import {
  BASE_FOOD_WALLET_PAISE,
  MONTHLY_FIXED_CHARGES_PAISE,
  calculateCombinedBenefitAllocation,
  calculateReductionCreditPaise,
  calculateRepresentativeBenefitPaise,
  calculateStudentMessSummary,
  computeExpandedFinancialOverview,
  computeFlexiblePaymentOptions,
  computeMonthlyReconciliation,
  expandDateRangeInclusive,
  getCurrentIstDateString,
  groupDatesByCreditDestination,
  isDateCancellableForStudent,
  isDateEligibleForReduction,
  resolveCreditDestinationMonth,
  sanitizeCsvCell,
} from '../../domain/finance';
import type { MonthlyAccountRecord, PaymentRecord } from '../../types/portal';

function makeAcct(overrides: Partial<MonthlyAccountRecord> = {}): MonthlyAccountRecord {
  return {
    id: 'acct-p3',
    student_id: 'stu-p3',
    billing_month: '2027-02-01',
    fixed_charge_paise: MONTHLY_FIXED_CHARGES_PAISE,
    base_food_wallet_paise: BASE_FOOD_WALLET_PAISE,
    reduction_credit_paise: 0,
    gross_reduction_credit_paise: 0,
    representative_benefit_paise: 0,
    gross_representative_benefit_paise: 0,
    applied_combined_benefit_paise: 0,
    excess_benefit_forfeited_paise: 0,
    net_food_wallet_charge_paise: BASE_FOOD_WALLET_PAISE,
    admin_fixed_adjustment_paise: 0,
    admin_wallet_adjustment_paise: 0,
    fixed_payable_paise: MONTHLY_FIXED_CHARGES_PAISE,
    wallet_payable_paise: BASE_FOOD_WALLET_PAISE,
    fixed_paid_paise: 0,
    wallet_paid_paise: 0,
    fixed_payment_status: 'unpaid',
    wallet_payment_status: 'unpaid',
    total_food_wallet_paise: BASE_FOOD_WALLET_PAISE,
    total_monthly_fee_paise: MONTHLY_FIXED_CHARGES_PAISE + BASE_FOOD_WALLET_PAISE,
    amount_payable_paise: MONTHLY_FIXED_CHARGES_PAISE + BASE_FOOD_WALLET_PAISE,
    payment_status: 'pending',
    due_date: null,
    paid_at: null,
    created_at: '2027-02-01T00:00:00Z',
    updated_at: '2027-02-01T00:00:00Z',
    ...overrides,
  };
}

describe('Phase 3 Confirmed Mess Policies — Caps, Benefits & Examples 1–3', () => {
  it('Example 1 (Ordinary student): ₹1,700 fixed + ₹3,000 wallet - ₹500 reduction = ₹4,200 payable', () => {
    const alloc = calculateCombinedBenefitAllocation({
      baseFoodWalletPaise: 300_000,
      grossRepBenefitPaise: 0,
      grossReductionCreditPaise: 50_000,
    });
    expect(alloc.appliedReductionCreditPaise).toBe(50_000);
    expect(alloc.netFoodWalletChargePaise).toBe(250_000);
    expect(170_000 + alloc.netFoodWalletChargePaise).toBe(420_000);

    const opts = computeFlexiblePaymentOptions(
      makeAcct({
        reduction_credit_paise: 50_000,
        wallet_payable_paise: 250_000,
        amount_payable_paise: 420_000,
      })
    );
    expect(opts.map((o) => [o.component, o.amountPaise, o.eligible])).toEqual([
      ['fixed_only', 170_000, true],
      ['wallet_only', 250_000, true],
      ['both', 420_000, true],
    ]);
  });

  it('Example 2 (Representative): ₹1,700 fixed + ₹3,000 wallet - (₹1,000 rep + ₹1,500 red) = ₹2,200 payable', () => {
    const alloc = calculateCombinedBenefitAllocation({
      baseFoodWalletPaise: 300_000,
      grossRepBenefitPaise: calculateRepresentativeBenefitPaise(10_000),
      grossReductionCreditPaise: 150_000,
    });
    expect(alloc.appliedCombinedBenefitPaise).toBe(250_000);
    expect(alloc.forfeitedExcessPaise).toBe(0);
    expect(alloc.netFoodWalletChargePaise).toBe(50_000);
    expect(170_000 + alloc.netFoodWalletChargePaise).toBe(220_000);
  });

  it('Example 3 (Combined cap): ₹1,000 rep + ₹2,500 red caps at ₹3,000; ₹500 excess does not carry forward; ₹1,700 remains payable', () => {
    const alloc = calculateCombinedBenefitAllocation({
      baseFoodWalletPaise: 300_000,
      grossRepBenefitPaise: 100_000,
      grossReductionCreditPaise: 250_000,
    });
    expect(alloc.appliedRepBenefitPaise).toBe(100_000);
    expect(alloc.appliedReductionCreditPaise).toBe(200_000);
    expect(alloc.appliedCombinedBenefitPaise).toBe(300_000);
    expect(alloc.forfeitedExcessPaise).toBe(50_000);
    expect(alloc.netFoodWalletChargePaise).toBe(0);

    const opts = computeFlexiblePaymentOptions(
      makeAcct({
        representative_benefit_paise: 100_000,
        reduction_credit_paise: 200_000,
        applied_combined_benefit_paise: 300_000,
        excess_benefit_forfeited_paise: 50_000,
        net_food_wallet_charge_paise: 0,
        wallet_payable_paise: 0,
        wallet_payment_status: 'paid',
        amount_payable_paise: 170_000,
      })
    );
    expect(opts.find((o) => o.component === 'fixed_only')?.eligible).toBe(true);
    expect(opts.find((o) => o.component === 'fixed_only')?.amountPaise).toBe(170_000);
    expect(opts.find((o) => o.component === 'wallet_only')?.eligible).toBe(false);
    expect(opts.find((o) => o.component === 'both')?.eligible).toBe(false);
  });

  it('Dynamic wallet cap adjusts automatically when food wallet changes from ₹3,000 to ₹3,500 or ₹3,100 in a 31-day month', () => {
    const cap3000 = calculateCombinedBenefitAllocation({
      baseFoodWalletPaise: 300_000,
      grossRepBenefitPaise: 0,
      grossReductionCreditPaise: calculateReductionCreditPaise(31, 10_000),
    });
    expect(cap3000.appliedReductionCreditPaise).toBe(300_000);
    expect(cap3000.forfeitedExcessPaise).toBe(10_000);

    const cap3500 = calculateCombinedBenefitAllocation({
      baseFoodWalletPaise: 350_000,
      grossRepBenefitPaise: 0,
      grossReductionCreditPaise: calculateReductionCreditPaise(31, 10_000),
    });
    expect(cap3500.appliedReductionCreditPaise).toBe(310_000);
    expect(cap3500.forfeitedExcessPaise).toBe(0);
    expect(cap3500.netFoodWalletChargePaise).toBe(40_000);
  });
});

describe('Phase 3 IST Deadline, Cross-Month/Cross-Year, Leap Year & Cancellation Rules', () => {
  it('enforces 11:59 PM IST preceding-day boundary strictly', () => {
    // 2027-01-19 18:29:59 UTC = 2027-01-19 23:59:59 IST -> Jan 20 eligible
    const beforeMidnight = new Date('2027-01-19T18:29:59Z');
    expect(getCurrentIstDateString(beforeMidnight)).toBe('2027-01-19');
    expect(isDateEligibleForReduction('2027-01-20', beforeMidnight)).toBe(true);
    expect(isDateEligibleForReduction('2027-01-19', beforeMidnight)).toBe(false);

    // 2027-01-19 18:30:01 UTC = 2027-01-20 00:00:01 IST -> Jan 20 NO LONGER eligible
    const afterMidnight = new Date('2027-01-19T18:30:01Z');
    expect(getCurrentIstDateString(afterMidnight)).toBe('2027-01-20');
    expect(isDateEligibleForReduction('2027-01-20', afterMidnight)).toBe(false);
    expect(isDateEligibleForReduction('2027-01-21', afterMidnight)).toBe(true);
  });

  it('handles cross-month, cross-year & leap-year February ranges cleanly', () => {
    const crossMonth = expandDateRangeInclusive('2027-01-25', '2027-02-05');
    expect(crossMonth).toHaveLength(12);
    const allocs = groupDatesByCreditDestination(crossMonth, 10_000);
    expect(allocs).toEqual([
      { destinationMonth: '2027-02-01', dayCount: 7, creditPaise: 70_000 },
      { destinationMonth: '2027-03-01', dayCount: 5, creditPaise: 50_000 },
    ]);

    const crossYear = expandDateRangeInclusive('2027-12-30', '2028-01-02');
    expect(crossYear).toHaveLength(4);
    expect(resolveCreditDestinationMonth('2027-12-31')).toBe('2028-01-01');
    expect(resolveCreditDestinationMonth('2028-01-02')).toBe('2028-02-01');

    // Leap year February 2028 has 29 days
    const leapFeb = expandDateRangeInclusive('2028-02-01', '2028-02-29');
    expect(leapFeb).toHaveLength(29);
  });

  it('permits student cancellation for future pending/approved non-applied dates only', () => {
    const now = new Date('2027-01-15T06:00:00Z'); // 2027-01-15 IST
    expect(isDateCancellableForStudent('approved', '2027-01-16', 'provisional', now)).toBe(true);
    expect(isDateCancellableForStudent('pending', '2027-01-16', 'pending_approval', now)).toBe(true);
    expect(isDateCancellableForStudent('approved', '2027-01-15', 'provisional', now)).toBe(false);
    expect(isDateCancellableForStudent('approved', '2027-01-14', 'provisional', now)).toBe(false);
    expect(isDateCancellableForStudent('approved', '2027-01-16', 'applied', now)).toBe(false);
  });
});

describe('Phase 3 Financial Dashboard Accuracy, Summary & CSV Sanitization', () => {
  it('reconciles collection rate against net billed total and prevents CSV injection', () => {
    const acct = makeAcct({
      reduction_credit_paise: 50_000,
      net_food_wallet_charge_paise: 250_000,
      fixed_paid_paise: 170_000,
      wallet_paid_paise: 250_000,
      amount_payable_paise: 0,
      payment_status: 'paid',
    });
    const pay: PaymentRecord = {
      id: 'pay-p3-1',
      student_id: 'stu-p3',
      monthly_account_id: acct.id,
      amount_paise: 420_000,
      payment_method: 'rep_qr',
      payment_reference: 'REF123',
      payment_status: 'verified',
      gateway_provider: null,
      gateway_order_id: null,
      gateway_payment_id: null,
      upi_utr: 'UTR99999999',
      proof_storage_path: null,
      verified_by: 'adm-1',
      verified_at: '2027-02-05T10:00:00Z',
      rejection_reason: null,
      receipt_number: 'BASE-202702-0001',
      paid_at: '2027-02-05T10:00:00Z',
      created_at: '2027-02-05T10:00:00Z',
    };

    const rec = computeMonthlyReconciliation('2027-02-01', [acct], [pay]);
    expect(rec.expectedCollectionPaise).toBe(420_000);
    expect(rec.actualVerifiedCollectionPaise).toBe(420_000);
    expect(rec.outstandingCollectionPaise).toBe(0);

    const overview = computeExpandedFinancialOverview({
      billingMonth: '2027-02-01',
      accounts: [acct],
      payments: [pay],
    });
    expect(overview.collectionRatePct).toBe(100);

    const summary = calculateStudentMessSummary({
      monthlyFixedChargesPaise: 170_000,
      baseFoodWalletPaise: 300_000,
      carriedForwardCreditsPaise: 50_000,
      representativeBenefitsPaise: 100_000,
      approvedReductionDays: 5,
      pendingReductionDays: 2,
      spentFromWalletPaise: 0,
    });
    expect(summary.netFoodWalletChargePaise).toBe(150_000);
    expect(sanitizeCsvCell('=CMD|calc')).toBe(`"'=CMD|calc"`);
  });
});
