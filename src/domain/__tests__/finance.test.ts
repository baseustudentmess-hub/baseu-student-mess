import { describe, expect, it } from 'vitest';
import {
  BASE_FOOD_WALLET_PAISE,
  MONTHLY_FIXED_CHARGES_PAISE,
  REDUCTION_CREDIT_PER_DAY_PAISE,
  calculateReductionCreditPaise,
  calculateStudentMessSummary,
  formatINR,
  getCurrentIstDateString,
  isDateEligibleForReduction,
  isValidUniversityEmail,
  resolveCreditDestinationMonth,
} from '../finance';

describe('BASE University financial rules (integer paise)', () => {
  it('enforces ₹1,700 fixed charges, ₹3,000 base wallet, and ₹4,700 total fee', () => {
    const summary = calculateStudentMessSummary({
      monthlyFixedChargesPaise: MONTHLY_FIXED_CHARGES_PAISE,
      baseFoodWalletPaise: BASE_FOOD_WALLET_PAISE,
      carriedForwardCreditsPaise: 50_000, // ₹500 from 5 approved reductions
      approvedReductionDays: 5,
      pendingReductionDays: 2,
      spentFromWalletPaise: 0,
    });

    expect(summary.fixedChargesPaise).toBe(170_000);
    expect(summary.baseFoodWalletPaise).toBe(300_000);
    expect(summary.totalMonthlyFeePaise).toBe(470_000);
    expect(summary.carriedForwardCreditsPaise).toBe(50_000);
    expect(summary.totalAvailableWalletPaise).toBe(300_000);
    expect(summary.netFoodWalletChargePaise).toBe(250_000);
    expect(summary.potentialNextCycleCreditPaise).toBe(20_000);
    expect(formatINR(summary.totalAvailableWalletPaise)).toBe('₹3,000');
  });

  it('calculates ₹100 per approved day and never reduces fixed charges', () => {
    expect(calculateReductionCreditPaise(1)).toBe(REDUCTION_CREDIT_PER_DAY_PAISE);
    expect(calculateReductionCreditPaise(5)).toBe(50_000);
    expect(calculateReductionCreditPaise(-3)).toBe(0);
  });

  it('allocates reduction credits to the month immediately following requested_date', () => {
    expect(resolveCreditDestinationMonth('2026-01-01')).toBe('2026-02-01');
    expect(resolveCreditDestinationMonth('2026-01-31')).toBe('2026-02-01');
    expect(resolveCreditDestinationMonth('2026-12-31')).toBe('2027-01-01');
  });
});

describe('University email domain validation', () => {
  it('enforces configured domains when provided and allows any valid email when unconfirmed/empty', () => {
    expect(isValidUniversityEmail('ananya.deshmukh@base.ac.in', ['base.ac.in'])).toBe(true);
    expect(isValidUniversityEmail('  Student.01@BASE.AC.IN  ', ['base.ac.in'])).toBe(true);
    expect(isValidUniversityEmail('student@gmail.com', ['base.ac.in'])).toBe(false);
    expect(isValidUniversityEmail('student@baseuniversity.edu.in', ['base.ac.in'])).toBe(false);
    expect(isValidUniversityEmail('bad-email', ['base.ac.in'])).toBe(false);

    // When official university domain list is empty/unconfirmed, accept any syntactically valid email
    expect(isValidUniversityEmail('student@gmail.com', [])).toBe(true);
    expect(isValidUniversityEmail('bad-email', [])).toBe(false);
  });

  it('supports configurable domain lists', () => {
    expect(
      isValidUniversityEmail('student@custom.edu.in', ['custom.edu.in'])
    ).toBe(true);
  });
});

describe('Asia/Kolkata (IST) 11:59 PM preceding-day deadline', () => {
  it('treats 23:59:00 IST on 2026-12-12 (18:29:00Z) as eligible for 2026-12-13', () => {
    const beforeMidnightIst = new Date('2026-12-12T18:29:00.000Z'); // 23:59:00 IST
    expect(getCurrentIstDateString(beforeMidnightIst)).toBe('2026-12-12');
    expect(isDateEligibleForReduction('2026-12-13', beforeMidnightIst)).toBe(
      true
    );
    expect(isDateEligibleForReduction('2026-12-12', beforeMidnightIst)).toBe(
      false
    );
  });

  it('rejects 2026-12-13 as soon as clock reaches 00:00:01 IST (18:30:01Z)', () => {
    const afterMidnightIst = new Date('2026-12-12T18:30:01.000Z'); // 2026-12-13 00:00:01 IST
    expect(getCurrentIstDateString(afterMidnightIst)).toBe('2026-12-13');
    expect(isDateEligibleForReduction('2026-12-13', afterMidnightIst)).toBe(
      false
    );
    expect(isDateEligibleForReduction('2026-12-14', afterMidnightIst)).toBe(
      true
    );
  });
});
