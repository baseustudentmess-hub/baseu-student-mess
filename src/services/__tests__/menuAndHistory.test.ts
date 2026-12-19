import { describe, expect, it } from 'vitest';
import {
  BASEU_4_WEEK_CYCLE,
  BASEU_MENU_FOOTER_NOTE,
} from '../../domain/baseuProposedMenu';
import {
  filterVisibleMenuWeeksForRole,
  getDayMealsForDateFromMenu,
  getWeekBoundsFromIso,
  parseMultiFoodItems,
  resolveCycleWeekAndVariant,
  resolveVisibleMenusForRole,
  shiftWeekStartIso,
} from '../menuService';
import {
  filterMessHistoryTransactions,
  validateReductionCreditRowIntegrity,
} from '../messHistoryService';
import type {
  MenuWeekRecord,
  MessHistoryTransactionItem,
  MessMenuRecord,
} from '../../types/portal';

describe('Digital Mess Menu Logic', () => {
  it('computes Monday–Sunday bounds cleanly across week navigation', () => {
    // 2026-12-13 is a Sunday -> week must be Mon 2026-12-07 to Sun 2026-12-13
    const current = getWeekBoundsFromIso('2026-12-13');
    expect(current).toEqual({
      weekStart: '2026-12-07',
      weekEnd: '2026-12-13',
    });

    const next = shiftWeekStartIso(current.weekStart, 1);
    expect(next).toEqual({
      weekStart: '2026-12-14',
      weekEnd: '2026-12-20',
    });

    const prev = shiftWeekStartIso(current.weekStart, -1);
    expect(prev).toEqual({
      weekStart: '2026-11-30',
      weekEnd: '2026-12-06',
    });
  });

  it('parses comma or newline separated food items cleanly', () => {
    expect(parseMultiFoodItems('Idli, Sambar\nCoconut Chutney ,  Filter Coffee')).toEqual([
      'Idli',
      'Sambar',
      'Coconut Chutney',
      'Filter Coffee',
    ]);
  });

  it('hides draft menus from students while allowing admins to view drafts', () => {
    const mockWeeks: MenuWeekRecord[] = [
      {
        id: 'wk-draft',
        week_start_date: '2026-12-14',
        week_end_date: '2026-12-20',
        title: 'Next Week',
        status: 'draft',
        published_at: null,
        published_by: null,
        is_modified_after_publish: false,
        created_by: 'admin-1',
        updated_by: 'admin-1',
        created_at: '2026-12-13T08:00:00Z',
        updated_at: '2026-12-13T08:00:00Z',
        days: [],
      },
      {
        id: 'wk-pub',
        week_start_date: '2026-12-07',
        week_end_date: '2026-12-13',
        title: 'Current Week',
        status: 'published',
        published_at: '2026-12-06T12:00:00Z',
        published_by: 'admin-1',
        is_modified_after_publish: true,
        created_by: 'admin-1',
        updated_by: 'admin-1',
        created_at: '2026-12-06T10:00:00Z',
        updated_at: '2026-12-08T10:00:00Z',
        days: [],
      },
    ];

    const studentVisible = filterVisibleMenuWeeksForRole(mockWeeks, 'student');
    expect(studentVisible).toHaveLength(1);
    expect(studentVisible[0].id).toBe('wk-pub');

    const adminVisible = filterVisibleMenuWeeksForRole(mockWeeks, 'admin');
    expect(adminVisible).toHaveLength(2);
  });

  it('encodes the complete 4-week BASEU proposed menu with alternating breakfast cycles', () => {
    expect(BASEU_4_WEEK_CYCLE).toHaveLength(4);
    for (const week of BASEU_4_WEEK_CYCLE) {
      expect(week.days).toHaveLength(7);
      for (const day of week.days) {
        expect(day.meals.breakfast.items.length).toBeGreaterThanOrEqual(4);
        expect(day.meals.lunch.items.length).toBeGreaterThanOrEqual(6);
        expect(day.meals.evening_snacks.items.length).toBe(2);
        expect(day.meals.dinner.items.length).toBeGreaterThanOrEqual(5);
        expect(day.meals.dinner.notes).toBe(BASEU_MENU_FOOTER_NOTE);
      }
    }

    // Verify Week 1 & 3 vs Week 2 & 4 Wednesday Breakfast alternation
    const wedW1 = BASEU_4_WEEK_CYCLE[0].days[2];
    const wedW2 = BASEU_4_WEEK_CYCLE[1].days[2];
    const wedW3 = BASEU_4_WEEK_CYCLE[2].days[2];
    const wedW4 = BASEU_4_WEEK_CYCLE[3].days[2];
    expect(wedW1.meals.breakfast.items[0]).toBe('Plain dosa');
    expect(wedW3.meals.breakfast.items[0]).toBe('Plain dosa');
    expect(wedW2.meals.breakfast.items[0]).toBe('Ragi dosa');
    expect(wedW4.meals.breakfast.items[0]).toBe('Ragi dosa');
  });

  it('resolves 4-week alternating breakfast schedules and hides drafts from students', () => {
    const effectiveMonday = '2026-12-07';
    expect(resolveCycleWeekAndVariant('2026-12-09', effectiveMonday)).toEqual({
      cycleWeek: 1,
      breakfastVariant: 'week_1_3',
      breakfastScheduleLabel: 'Week 1 & 3 Breakfast Schedule',
    });
    expect(resolveCycleWeekAndVariant('2026-12-16', effectiveMonday)).toEqual({
      cycleWeek: 2,
      breakfastVariant: 'week_2_4',
      breakfastScheduleLabel: 'Week 2 & 4 Breakfast Schedule',
    });
    expect(resolveCycleWeekAndVariant('2026-12-23', effectiveMonday)).toEqual({
      cycleWeek: 3,
      breakfastVariant: 'week_1_3',
      breakfastScheduleLabel: 'Week 1 & 3 Breakfast Schedule',
    });
    expect(resolveCycleWeekAndVariant('2026-12-30', effectiveMonday)).toEqual({
      cycleWeek: 4,
      breakfastVariant: 'week_2_4',
      breakfastScheduleLabel: 'Week 2 & 4 Breakfast Schedule',
    });

    const sampleMenu: MessMenuRecord = {
      id: 'menu-1',
      title: 'BASEU Student-Run Mess — Official Menu',
      effective_from: effectiveMonday,
      effective_to: null,
      status: 'published',
      version_number: 1,
      footer_note: 'Subject to changes across the entire menu.',
      published_at: '2026-12-07T06:00:00Z',
      published_by: 'admin-1',
      created_by: 'admin-1',
      updated_by: 'admin-1',
      created_at: '2026-12-07T05:00:00Z',
      updated_at: '2026-12-07T06:00:00Z',
      entries: [
        {
          id: 'e-b1',
          menu_id: 'menu-1',
          day_of_week: 3,
          day_name: 'Wednesday',
          meal_category: 'breakfast',
          schedule_variant: 'week_1_3',
          items: ['Plain dosa', 'Aloo palya'],
          notes: null,
          is_changed_after_publish: false,
          change_note: null,
          last_changed_at: null,
          updated_by: 'admin-1',
          created_at: '2026-12-07T05:00:00Z',
          updated_at: '2026-12-07T05:00:00Z',
        },
        {
          id: 'e-b2',
          menu_id: 'menu-1',
          day_of_week: 3,
          day_name: 'Wednesday',
          meal_category: 'breakfast',
          schedule_variant: 'week_2_4',
          items: ['Ragi dosa', 'Tomato gojju'],
          notes: null,
          is_changed_after_publish: false,
          change_note: null,
          last_changed_at: null,
          updated_by: 'admin-1',
          created_at: '2026-12-07T05:00:00Z',
          updated_at: '2026-12-07T05:00:00Z',
        },
      ],
    };

    const draftMenu: MessMenuRecord = {
      ...sampleMenu,
      id: 'menu-draft',
      status: 'draft',
    };

    expect(
      resolveVisibleMenusForRole([sampleMenu, draftMenu], 'student')
    ).toHaveLength(1);
    expect(
      resolveVisibleMenusForRole([sampleMenu, draftMenu], 'admin')
    ).toHaveLength(2);

    const w1Wed = getDayMealsForDateFromMenu(sampleMenu, '2026-12-09');
    const w2Wed = getDayMealsForDateFromMenu(sampleMenu, '2026-12-16');
    expect(w1Wed.meals.breakfast?.items[0]).toBe('Plain dosa');
    expect(w2Wed.meals.breakfast?.items[0]).toBe('Ragi dosa');
  });
});

describe('Personal Mess History Filtering & Credit Integrity', () => {
  const sampleTx: MessHistoryTransactionItem[] = [
    {
      id: 'wt-1',
      transaction_date: '2026-12-01T09:00:00Z',
      billing_month: '2026-12-01',
      description: 'Monthly base food wallet allocation',
      category: 'wallet_allocation',
      direction: 'credit',
      amount_paise: 300000,
      reference_number: null,
      status: 'posted',
      source_table: 'wallet_transactions',
    },
    {
      id: 'wt-2',
      transaction_date: '2026-12-02T10:00:00Z',
      billing_month: '2026-12-01',
      description: 'Approved reduction credit (+₹100)',
      category: 'reduction_credit',
      direction: 'credit',
      amount_paise: 10000,
      reference_number: 'req-123',
      status: 'posted',
      source_table: 'wallet_transactions',
    },
    {
      id: 'pay-1',
      transaction_date: '2026-12-05T11:00:00Z',
      billing_month: '2026-12-01',
      description: 'Monthly mess payment (upi qr)',
      category: 'payment_received',
      direction: 'credit',
      amount_paise: 470000,
      reference_number: '412345678901',
      status: 'verified',
      source_table: 'payments',
    },
    {
      id: 'pay-2',
      transaction_date: '2026-11-04T11:00:00Z',
      billing_month: '2026-11-01',
      description: 'Monthly mess payment (razorpay online)',
      category: 'payment_received',
      direction: 'credit',
      amount_paise: 470000,
      reference_number: 'pay_ABC123',
      status: 'failed',
      source_table: 'payments',
    },
  ];

  it('filters transactions by month, transaction type, and status accurately', () => {
    expect(
      filterMessHistoryTransactions(sampleTx, {
        month: '2026-12-01',
        category: 'all',
        status: 'all',
      })
    ).toHaveLength(3);

    expect(
      filterMessHistoryTransactions(sampleTx, {
        month: 'all',
        category: 'reduction_credit',
        status: 'all',
      })
    ).toHaveLength(1);

    expect(
      filterMessHistoryTransactions(sampleTx, {
        month: '2026-11-01',
        category: 'payment_received',
        status: 'failed',
      })
    ).toHaveLength(1);
  });

  it('validates ₹100 next-calendar-month reduction credit consistency', () => {
    expect(
      validateReductionCreditRowIntegrity(
        {
          reduction_month: '2026-01-01',
          approved_days: 5,
          credit_earned_paise: 50000,
          applied_month: '2026-02-01',
          applied_in_wallet_paise: 50000,
        },
        10000
      )
    ).toBe(true);

    // Reject same-month application or incorrect arithmetic
    expect(
      validateReductionCreditRowIntegrity(
        {
          reduction_month: '2026-01-01',
          approved_days: 5,
          credit_earned_paise: 50000,
          applied_month: '2026-01-01',
          applied_in_wallet_paise: 50000,
        },
        10000
      )
    ).toBe(false);

    expect(
      validateReductionCreditRowIntegrity(
        {
          reduction_month: '2026-01-01',
          approved_days: 5,
          credit_earned_paise: 60000,
          applied_month: '2026-02-01',
          applied_in_wallet_paise: 50000,
        },
        10000
      )
    ).toBe(false);
  });
});
