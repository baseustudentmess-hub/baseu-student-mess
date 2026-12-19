import { describe, expect, it } from 'vitest';
import {
  BASE_FOOD_WALLET_PAISE,
  MONTHLY_FIXED_CHARGES_PAISE,
  computeFlexiblePaymentOptions,
  computeFullMonthOptOutAdjustment,
  isFullCalendarMonthRange,
} from '../../domain/finance';
import { parseEsslAttendanceExport } from '../attendanceService';
import type { MonthlyAccountRecord } from '../../types/portal';

function makeAccount(
  overrides: Partial<MonthlyAccountRecord> = {}
): MonthlyAccountRecord {
  return {
    id: 'acct-1',
    student_id: 'stu-1',
    billing_month: '2027-01-01',
    fixed_charge_paise: MONTHLY_FIXED_CHARGES_PAISE,
    base_food_wallet_paise: BASE_FOOD_WALLET_PAISE,
    reduction_credit_paise: 0,
    representative_benefit_paise: 0,
    is_full_month_opt_out: false,
    reduction_credit_adjusted_paise: 0,
    carried_in_excess_credit_paise: 0,
    carried_out_excess_credit_paise: 0,
    fixed_payable_paise: MONTHLY_FIXED_CHARGES_PAISE,
    signed_fixed_balance_paise: MONTHLY_FIXED_CHARGES_PAISE,
    fixed_payment_status: 'unpaid',
    wallet_payment_status: 'unpaid',
    total_food_wallet_paise: BASE_FOOD_WALLET_PAISE,
    total_monthly_fee_paise: MONTHLY_FIXED_CHARGES_PAISE + BASE_FOOD_WALLET_PAISE,
    amount_payable_paise: MONTHLY_FIXED_CHARGES_PAISE + BASE_FOOD_WALLET_PAISE,
    payment_status: 'pending',
    due_date: null,
    paid_at: null,
    created_at: '2027-01-01T00:00:00Z',
    updated_at: '2027-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('Flexible monthly fee component payment options (Scenarios 1–4)', () => {
  it('offers exact ₹1,700 Fixed, ₹3,000 Wallet, and ₹4,700 Both options when unpaid', () => {
    const opts = computeFlexiblePaymentOptions(makeAccount());
    expect(opts).toHaveLength(3);
    expect(opts.map((o) => [o.component, o.amountPaise, o.eligible])).toEqual([
      ['fixed_only', 170_000, true],
      ['wallet_only', 300_000, true],
      ['both', 470_000, true],
    ]);
  });

  it('keeps Food Wallet independently payable when Fixed Charges are paid or pending verification', () => {
    const fixedPaidOpts = computeFlexiblePaymentOptions(
      makeAccount({
        fixed_payment_status: 'paid',
        payment_status: 'partially_paid',
      })
    );
    expect(fixedPaidOpts.find((o) => o.component === 'fixed_only')?.eligible).toBe(false);
    expect(fixedPaidOpts.find((o) => o.component === 'wallet_only')?.eligible).toBe(true);
    expect(fixedPaidOpts.find((o) => o.component === 'both')?.eligible).toBe(false);

    const fixedPendingOpts = computeFlexiblePaymentOptions(
      makeAccount({
        fixed_payment_status: 'pending_verification',
        payment_status: 'pending_verification',
      })
    );
    expect(fixedPendingOpts.find((o) => o.component === 'fixed_only')?.eligible).toBe(false);
    expect(fixedPendingOpts.find((o) => o.component === 'wallet_only')?.eligible).toBe(true);
  });

  it('keeps Fixed Charges independently payable when Food Wallet is paid first', () => {
    const walletPaidOpts = computeFlexiblePaymentOptions(
      makeAccount({
        wallet_payment_status: 'paid',
        payment_status: 'partially_paid',
      })
    );
    expect(walletPaidOpts.find((o) => o.component === 'fixed_only')?.eligible).toBe(true);
    expect(walletPaidOpts.find((o) => o.component === 'wallet_only')?.eligible).toBe(false);
    expect(walletPaidOpts.find((o) => o.component === 'both')?.eligible).toBe(false);
  });
});

describe('Full-month food opt-out & indefinite excess carry-forward (Scenarios 6, 8–12)', () => {
  it('detects full calendar month ranges accurately vs partial ranges', () => {
    expect(isFullCalendarMonthRange('2027-01-01', '2027-01-31')).toBe(true);
    expect(isFullCalendarMonthRange('2027-02-01', '2027-02-28')).toBe(true);
    expect(isFullCalendarMonthRange('2027-01-01', '2027-01-20')).toBe(false);
    expect(isFullCalendarMonthRange('2027-01-02', '2027-01-31')).toBe(false);
  });

  it('matches all official financial adjustment examples against ₹1,700 fixed charge', () => {
    const cases: Array<[number, number, number, number]> = [
      [50_000, 120_000, 120_000, 0],
      [100_000, 70_000, 70_000, 0],
      [170_000, 0, 0, 0],
      [200_000, 0, -30_000, 30_000],
      [250_000, 0, -80_000, 80_000],
    ];

    for (const [credit, rem, signed, excess] of cases) {
      const res = computeFullMonthOptOutAdjustment({
        fixedChargePaise: 170_000,
        eligibleReductionCreditPaise: credit,
      });
      expect(res.fixedRemainingPaise).toBe(rem);
      expect(res.signedFixedBalancePaise).toBe(signed);
      expect(res.excessCreditCarriedForwardPaise).toBe(excess);
    }
  });

  it('carries excess credit forward across multiple months until fully consumed', () => {
    const m1 = computeFullMonthOptOutAdjustment({
      fixedChargePaise: 170_000,
      eligibleReductionCreditPaise: 400_000, // ₹4,000 credit -> -₹2,300 excess
    });
    expect(m1.excessCreditCarriedForwardPaise).toBe(230_000);

    const m2 = computeFullMonthOptOutAdjustment({
      fixedChargePaise: 170_000,
      eligibleReductionCreditPaise: 0,
      carriedInExcessCreditPaise: m1.excessCreditCarriedForwardPaise,
    });
    expect(m2.fixedRemainingPaise).toBe(0);
    expect(m2.excessCreditCarriedForwardPaise).toBe(60_000); // ₹600 still left!

    const m3 = computeFullMonthOptOutAdjustment({
      fixedChargePaise: 170_000,
      eligibleReductionCreditPaise: 0,
      carriedInExcessCreditPaise: m2.excessCreditCarriedForwardPaise,
    });
    expect(m3.fixedRemainingPaise).toBe(110_000); // ₹1,700 - ₹600 = ₹1,100 remaining
    expect(m3.excessCreditCarriedForwardPaise).toBe(0);
  });
});

describe('eSSL K21 Pro ATTLOG & CSV export parser (Scenarios 13–14)', () => {
  it('parses both tab-separated ATTLOG and comma-separated CSV device exports cleanly', () => {
    const sample = [
      'UserID,DateTime,Mode,State',
      '252PGF001\t2027-01-15 08:30:00\tFingerprint\t0',
      '252PGF002,2027-01-15 13:10:00,Fingerprint,1',
      'malformed-row-without-timestamp',
    ].join('\n');

    const parsed = parseEsslAttendanceExport(sample);
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.invalidLines).toBe(1);
    expect(parsed.entries[0]).toEqual({
      device_user_id: '252PGF001',
      punch_timestamp: '2027-01-15T08:30:00+05:30',
      verification_mode: 'Fingerprint',
      punch_state: '0',
    });
  });
});
