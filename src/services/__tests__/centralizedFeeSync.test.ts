import { describe, expect, it } from 'vitest';
import {
  calculateRepresentativeBenefitPaise,
  calculateStudentMessSummary,
  computeFlexiblePaymentOptions,
  groupDatesByCreditDestination,
  resolveFeeConfigurationForMonth,
  resolveUpcomingFeeConfigurations,
} from '../../domain/finance';
import type { MessFeeConfigurationRecord, MonthlyAccountRecord } from '../../types/portal';

const DEC_BASE: MessFeeConfigurationRecord = {
  id: 'cfg-dec-base',
  fixed_charge_paise: 170_000,
  monthly_meal_allocation_paise: 300_000,
  daily_meal_price_paise: 10_000,
  total_monthly_fee_paise: 470_000,
  previous_fixed_charge_paise: null,
  previous_monthly_meal_allocation_paise: null,
  previous_daily_meal_price_paise: null,
  previous_total_monthly_fee_paise: null,
  effective_from: '2026-01-01',
  effective_to: '2026-12-31',
  application_scope: 'future_month',
  is_active_version: false,
  created_by: null,
  change_reason: 'Baseline tariff',
  created_at: '2026-01-01T00:00:00Z',
};

const DEC_REVISED_CURRENT: MessFeeConfigurationRecord = {
  id: 'cfg-dec-rev',
  fixed_charge_paise: 180_000,
  monthly_meal_allocation_paise: 320_000,
  daily_meal_price_paise: 12_000,
  total_monthly_fee_paise: 500_000,
  previous_fixed_charge_paise: 170_000,
  previous_monthly_meal_allocation_paise: 300_000,
  previous_daily_meal_price_paise: 10_000,
  previous_total_monthly_fee_paise: 470_000,
  effective_from: '2026-12-01',
  effective_to: null,
  application_scope: 'current_month',
  is_active_version: true,
  fixed_diff_paise: 10_000,
  meal_diff_paise: 20_000,
  daily_diff_paise: 2_000,
  total_diff_paise: 30_000,
  created_by: 'admin-1',
  change_reason: 'Immediate current-month revision',
  created_at: '2026-12-10T09:00:00Z',
};

const JAN_FUTURE: MessFeeConfigurationRecord = {
  id: 'cfg-jan-future',
  fixed_charge_paise: 190_000,
  monthly_meal_allocation_paise: 330_000,
  daily_meal_price_paise: 12_500,
  total_monthly_fee_paise: 520_000,
  previous_fixed_charge_paise: 180_000,
  previous_monthly_meal_allocation_paise: 320_000,
  previous_daily_meal_price_paise: 12_000,
  previous_total_monthly_fee_paise: 500_000,
  effective_from: '2027-01-01',
  effective_to: null,
  application_scope: 'future_month',
  is_active_version: true,
  created_by: 'admin-1',
  change_reason: 'Scheduled Q1 2027 revision',
  created_at: '2026-12-12T10:00:00Z',
};

describe('Centralized Mess Fee Synchronization', () => {
  it('ignores superseded inactive fee versions and resolves active version for target month', () => {
    const decResolved = resolveFeeConfigurationForMonth(
      [DEC_BASE, DEC_REVISED_CURRENT, JAN_FUTURE],
      '2026-12-01'
    );
    expect(decResolved?.id).toBe('cfg-dec-rev');
    expect(decResolved?.total_monthly_fee_paise).toBe(500_000);

    const janResolved = resolveFeeConfigurationForMonth(
      [DEC_BASE, DEC_REVISED_CURRENT, JAN_FUTURE],
      '2027-01-01'
    );
    expect(janResolved?.id).toBe('cfg-jan-future');
    expect(janResolved?.daily_meal_price_paise).toBe(12_500);
  });

  it('lists only active future-effective configurations in upcoming schedule', () => {
    const upcoming = resolveUpcomingFeeConfigurations(
      [DEC_BASE, DEC_REVISED_CURRENT, JAN_FUTURE],
      '2026-12-01'
    );
    expect(upcoming.map((c) => c.id)).toEqual(['cfg-jan-future']);
  });

  it('computes dynamic flexible payment options (₹1,800 / ₹3,200 / ₹5,000) from active config fallback', () => {
    const opts = computeFlexiblePaymentOptions(null, DEC_REVISED_CURRENT);
    expect(opts.find((o) => o.component === 'fixed_only')?.amountPaise).toBe(180_000);
    expect(opts.find((o) => o.component === 'wallet_only')?.amountPaise).toBe(320_000);
    expect(opts.find((o) => o.component === 'both')?.amountPaise).toBe(500_000);
  });

  it('preserves verified payment amounts while surfacing exact unpaid delta after current-month fee increase', () => {
    const paidBeforeIncreaseAccount: MonthlyAccountRecord = {
      id: 'acct-1',
      student_id: 'stu-1',
      billing_month: '2026-12-01',
      fee_configuration_id: 'cfg-dec-rev',
      fixed_charge_paise: 180_000,
      base_food_wallet_paise: 320_000,
      reduction_credit_paise: 0,
      fixed_payable_paise: 10_000, // 180_000 revised - 170_000 already paid
      wallet_payable_paise: 20_000, // 320_000 revised - 300_000 already paid
      fixed_paid_paise: 170_000,
      wallet_paid_paise: 300_000,
      fixed_payment_status: 'unpaid',
      wallet_payment_status: 'unpaid',
      total_food_wallet_paise: 320_000,
      total_monthly_fee_paise: 500_000,
      amount_payable_paise: 30_000,
      payment_status: 'partially_paid',
      due_date: null,
      paid_at: null,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-10T09:05:00Z',
    };

    const opts = computeFlexiblePaymentOptions(
      paidBeforeIncreaseAccount,
      DEC_REVISED_CURRENT
    );
    expect(opts.find((o) => o.component === 'fixed_only')?.amountPaise).toBe(10_000);
    expect(opts.find((o) => o.component === 'wallet_only')?.amountPaise).toBe(20_000);
    expect(opts.find((o) => o.component === 'both')?.amountPaise).toBe(30_000);
    expect(opts.every((o) => o.eligible)).toBe(true);
  });

  it('uses per-date dynamic daily meal rate in reduction credit estimates across month boundaries', () => {
    const resolver = (dateIso: string) =>
      dateIso.startsWith('2026-12') ? 10_000 : 12_500;

    const grouped = groupDatesByCreditDestination(
      ['2026-12-30', '2026-12-31', '2027-01-01'],
      resolver
    );

    expect(grouped).toEqual([
      { destinationMonth: '2027-01-01', dayCount: 2, creditPaise: 20_000 },
      { destinationMonth: '2027-02-01', dayCount: 1, creditPaise: 12_500 },
    ]);
  });

  it('computes dynamic pending reduction forecast and 10x representative benefit from configured daily rate', () => {
    const summary = calculateStudentMessSummary({
      monthlyFixedChargesPaise: 180_000,
      baseFoodWalletPaise: 320_000,
      carriedForwardCreditsPaise: 40_000,
      representativeBenefitsPaise: calculateRepresentativeBenefitPaise(12_000),
      approvedReductionDays: 4,
      pendingReductionDays: 3,
      dailyCreditPerDayPaise: 12_000,
      spentFromWalletPaise: 0,
    });

    expect(summary.fixedChargesPaise).toBe(180_000);
    expect(summary.representativeBenefitsPaise).toBe(120_000); // 10 × ₹120 = ₹1,200
    expect(summary.totalAvailableWalletPaise).toBe(320_000); // Capped food wallet entitlement
    expect(summary.netFoodWalletChargePaise).toBe(160_000); // ₹3,200 - (₹400 + ₹1,200)
    expect(summary.potentialNextCycleCreditPaise).toBe(36_000); // 3 × ₹120 = ₹360
  });
});
