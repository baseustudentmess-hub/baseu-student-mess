import { requireSupabase } from '../lib/supabase';
import type {
  HistoryTransactionCategory,
  MessHistoryCreditRow,
  MessHistoryMonthSummary,
  MessHistoryTransactionItem,
  PersonalMessHistoryPayload,
} from '../types/portal';

export interface HistoryTransactionFilter {
  month: string; // 'all' | YYYY-MM-01
  category: 'all' | HistoryTransactionCategory;
  status: string; // 'all' | status string
}

export function filterMessHistoryTransactions(
  transactions: MessHistoryTransactionItem[],
  filter: HistoryTransactionFilter
): MessHistoryTransactionItem[] {
  return transactions.filter((tx) => {
    if (filter.month !== 'all' && tx.billing_month !== filter.month) {
      return false;
    }
    if (filter.category !== 'all' && tx.category !== filter.category) {
      return false;
    }
    if (
      filter.status !== 'all' &&
      tx.status.toLowerCase() !== filter.status.toLowerCase()
    ) {
      return false;
    }
    return true;
  });
}

export function validateReductionCreditRowIntegrity(
  row: MessHistoryCreditRow,
  creditPerDayPaise: number
): boolean {
  return (
    row.approved_days >= 0 &&
    row.credit_earned_paise === row.approved_days * creditPerDayPaise &&
    row.applied_month > row.reduction_month
  );
}

export function formatTransactionCategoryLabel(
  category: HistoryTransactionCategory
): string {
  switch (category) {
    case 'wallet_allocation':
      return 'Monthly Wallet Allocation';
    case 'reduction_credit':
      return 'Approved Reduction Credit';
    case 'representative_benefit':
      return 'Mess Representative Benefit';
    case 'payment_received':
      return 'Payment Received';
    case 'payment_refund':
      return 'Payment Refund';
    case 'fixed_charge':
      return 'Compulsory Fixed Charge';
    case 'adjustment':
      return 'Authorized Adjustment';
    default:
      return category;
  }
}

export function getMonthSummaryOrFallback(
  payload: PersonalMessHistoryPayload,
  selectedMonth: string
): MessHistoryMonthSummary | null {
  return (
    payload.months.find((m) => m.billing_month === selectedMonth) ??
    payload.months[0] ??
    null
  );
}

export async function fetchPersonalMessHistory(
  billingMonth?: string
): Promise<PersonalMessHistoryPayload> {
  const supabase = requireSupabase();

  const { data, error } = await supabase.rpc('get_my_mess_history', {
    p_billing_month: billingMonth ?? null,
  });

  if (error || !data) {
    const rawMsg = error?.message ?? 'Unable to load personal mess history.';
    if (
      rawMsg.toLowerCase().includes('does not exist') ||
      rawMsg.toLowerCase().includes('get_my_mess_history')
    ) {
      throw new Error(
        'Personal Mess History RPC is not yet deployed. Apply Supabase migration 0006 first.'
      );
    }
    throw new Error(rawMsg);
  }

  return data as PersonalMessHistoryPayload;
}
