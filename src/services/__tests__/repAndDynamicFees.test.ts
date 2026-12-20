import { describe, expect, it } from 'vitest';
import {
  BASE_FOOD_WALLET_PAISE,
  MONTHLY_FIXED_CHARGES_PAISE,
  REPRESENTATIVE_BENEFIT_DAYS,
  calculateRepresentativeBenefitPaise,
  calculateStudentMessSummary,
  resolveFeeConfigurationForMonth,
  resolveUpcomingFeeConfigurations,
} from '../../domain/finance';
import type { MessFeeConfigurationRecord } from '../../types/portal';

const SAMPLE_CONFIGS: MessFeeConfigurationRecord[] = [
  {
    id: 'cfg-jan-2027',
    fixed_charge_paise: 180_000, // ₹1,800
    monthly_meal_allocation_paise: 320_000, // ₹3,200
    daily_meal_price_paise: 12_000, // ₹120/day
    total_monthly_fee_paise: 500_000, // ₹5,000
    previous_fixed_charge_paise: 170_000,
    previous_monthly_meal_allocation_paise: 300_000,
    previous_daily_meal_price_paise: 10_000,
    previous_total_monthly_fee_paise: 470_000,
    effective_from: '2027-01-01',
    effective_to: null,
    created_by: null,
    change_reason: 'Spring 2027 revision',
    created_at: '2026-12-14T10:00:00Z',
  },
  {
    id: 'cfg-dec-2026',
    fixed_charge_paise: 170_000, // ₹1,700
    monthly_meal_allocation_paise: 300_000, // ₹3,000
    daily_meal_price_paise: 10_000, // ₹100/day
    total_monthly_fee_paise: 470_000, // ₹4,700
    previous_fixed_charge_paise: null,
    previous_monthly_meal_allocation_paise: null,
    previous_daily_meal_price_paise: null,
    previous_total_monthly_fee_paise: null,
    effective_from: '2026-01-01',
    effective_to: '2026-12-31',
    created_by: null,
    change_reason: 'Initial approved tariff',
    created_at: '2026-01-01T00:00:00Z',
  },
];

describe('Mess Representative benefit calculation & Food Wallet isolation', () => {
  it('computes 10 × daily meal rate dynamically (₹100->₹1,000, ₹110->₹1,100, ₹120->₹1,200)', () => {
    expect(REPRESENTATIVE_BENEFIT_DAYS).toBe(10);
    expect(calculateRepresentativeBenefitPaise(10_000)).toBe(100_000);
    expect(calculateRepresentativeBenefitPaise(11_000)).toBe(110_000);
    expect(calculateRepresentativeBenefitPaise(12_000)).toBe(120_000);
  });

  it('adds representative benefit strictly to Food Wallet and never reduces Fixed Charges or Monthly Fee Payable', () => {
    const summary = calculateStudentMessSummary({
      monthlyFixedChargesPaise: MONTHLY_FIXED_CHARGES_PAISE,
      baseFoodWalletPaise: BASE_FOOD_WALLET_PAISE,
      carriedForwardCreditsPaise: 50_000, // ₹500 reduction credits
      representativeBenefitsPaise: calculateRepresentativeBenefitPaise(10_000), // ₹1,000
      approvedReductionDays: 5,
      pendingReductionDays: 0,
      spentFromWalletPaise: 0,
    });

    expect(summary.fixedChargesPaise).toBe(170_000);
    expect(summary.totalMonthlyFeePaise).toBe(470_000);
    expect(summary.representativeBenefitsPaise).toBe(100_000);
    expect(summary.totalAvailableWalletPaise).toBe(300_000); // Wallet allocation remains ₹3,000
    expect(summary.netFoodWalletChargePaise).toBe(150_000); // ₹3,000 - ₹500 red - ₹1,000 rep
  });

  it('preserves historical snapshot value even after future daily meal price rises to ₹120', () => {
    const decBenefitSnapshot = calculateRepresentativeBenefitPaise(10_000);
    const janBenefitSnapshot = calculateRepresentativeBenefitPaise(12_000);

    expect(decBenefitSnapshot).toBe(100_000);
    expect(janBenefitSnapshot).toBe(120_000);
    // Changing Jan rate never mutates Dec ₹1,000 snapshot
    expect(decBenefitSnapshot).not.toBe(janBenefitSnapshot);
  });
});

describe('Dynamic Mess Fee effective-month resolution', () => {
  it('resolves December 2026 to ₹4,700 (₹100/day) and January 2027 to ₹5,000 (₹120/day) without retroactive drift', () => {
    const dec = resolveFeeConfigurationForMonth(SAMPLE_CONFIGS, '2026-12-01');
    const jan = resolveFeeConfigurationForMonth(SAMPLE_CONFIGS, '2027-01-01');

    expect(dec).not.toBeNull();
    expect(jan).not.toBeNull();
    expect(dec!.total_monthly_fee_paise).toBe(470_000);
    expect(dec!.fixed_charge_paise).toBe(170_000);
    expect(dec!.monthly_meal_allocation_paise).toBe(300_000);
    expect(dec!.daily_meal_price_paise).toBe(10_000);

    expect(jan!.total_monthly_fee_paise).toBe(500_000);
    expect(jan!.fixed_charge_paise).toBe(180_000);
    expect(jan!.monthly_meal_allocation_paise).toBe(320_000);
    expect(jan!.daily_meal_price_paise).toBe(12_000);
  });

  it('returns null cleanly when no fee configurations are loaded yet', () => {
    const fallback = resolveFeeConfigurationForMonth([], '2026-12-01');
    expect(fallback).toBeNull();
  });

  it('lists strictly upcoming fee changes relative to the reference billing month', () => {
    const upcomingFromDec = resolveUpcomingFeeConfigurations(
      SAMPLE_CONFIGS,
      '2026-12-01'
    );
    expect(upcomingFromDec).toHaveLength(1);
    expect(upcomingFromDec[0].effective_from).toBe('2027-01-01');

    const upcomingFromJan = resolveUpcomingFeeConfigurations(
      SAMPLE_CONFIGS,
      '2027-01-01'
    );
    expect(upcomingFromJan).toHaveLength(0);
  });
});
