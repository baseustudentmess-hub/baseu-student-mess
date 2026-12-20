import { describe, expect, it } from 'vitest';
import {
  expandDateRangeInclusive,
  getTomorrowIstDateString,
  groupDatesByCreditDestination,
  isDateEligibleForReduction,
  isDateRangeCancellable,
} from '../../domain/finance';

describe('Date-Range Mess Reduction & Advance Notice IST Rules', () => {
  it('expands inclusive calendar ranges cleanly across months and blocks inverted ranges', () => {
    const dates = expandDateRangeInclusive('2027-01-15', '2027-01-20');
    expect(dates).toEqual([
      '2027-01-15',
      '2027-01-16',
      '2027-01-17',
      '2027-01-18',
      '2027-01-19',
      '2027-01-20',
    ]);
    expect(dates).toHaveLength(6);

    // Inverted range rejected
    expect(expandDateRangeInclusive('2027-01-20', '2027-01-15')).toEqual([]);
  });

  it('groups cross-month reduction dates into correct next-calendar-month wallets', () => {
    const crossMonthDates = expandDateRangeInclusive('2027-01-29', '2027-02-02');
    expect(crossMonthDates).toHaveLength(5);

    const allocations = groupDatesByCreditDestination(crossMonthDates);
    expect(allocations).toEqual([
      { destinationMonth: '2027-02-01', dayCount: 3, creditPaise: 30_000 },
      { destinationMonth: '2027-03-01', dayCount: 2, creditPaise: 20_000 },
    ]);
  });

  it('enforces 11:59 PM IST preceding-day cutoff across midnight UTC/IST boundaries', () => {
    // 2027-01-14 22:00 IST = 2027-01-14T16:30:00Z -> Jan 15 is eligible
    const jan14NightIst = new Date('2027-01-14T16:30:00Z');
    expect(getTomorrowIstDateString(jan14NightIst)).toBe('2027-01-15');
    expect(isDateEligibleForReduction('2027-01-15', jan14NightIst)).toBe(true);

    // 2027-01-15 00:05 IST = 2027-01-14T18:35:00Z -> Jan 15 is NOT eligible; Jan 16 IS eligible
    const jan15JustAfterMidnightIst = new Date('2027-01-14T18:35:00Z');
    expect(getTomorrowIstDateString(jan15JustAfterMidnightIst)).toBe(
      '2027-01-16'
    );
    expect(
      isDateEligibleForReduction('2027-01-15', jan15JustAfterMidnightIst)
    ).toBe(false);
    expect(
      isDateEligibleForReduction('2027-01-16', jan15JustAfterMidnightIst)
    ).toBe(true);
  });

  it('permits student cancellation for future pending or approved date ranges only', () => {
    const now = new Date('2027-01-14T10:00:00Z'); // IST Jan 14
    expect(isDateRangeCancellable('pending', '2027-01-16', now)).toBe(true);
    expect(isDateRangeCancellable('pending', '2027-01-14', now)).toBe(false);
    expect(isDateRangeCancellable('approved', '2027-01-20', now)).toBe(true);
    expect(isDateRangeCancellable('rejected', '2027-01-20', now)).toBe(false);
  });
});
