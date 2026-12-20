import { getCurrentIstBillingMonth } from '../domain/finance';
import { requireSupabase } from '../lib/supabase';
import type {
  FeeImpactPreviewPayload,
  MessFeeConfigurationRecord,
  MessRepresentativeRecord,
  RepresentativeBenefitFrequency,
  RepresentativeBenefitTransactionRecord,
} from '../types/portal';

function normalizeRepFeeError(err: unknown): string {
  const msg =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object'
      ? [
          (err as { code?: unknown }).code,
          (err as { message?: unknown }).message,
          (err as { details?: unknown }).details,
        ]
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .join(' — ')
      : typeof err === 'string'
      ? err
      : '';
  const lower = msg.toLowerCase();

  if (lower.includes('42501') || lower.includes('unauthorized')) {
    return 'Unauthorized: active administrator privileges are required.';
  }
  if (lower.includes('already holds an active')) {
    return 'This student already holds an active Mess Representative designation.';
  }
  if (lower.includes('future calendar month')) {
    return 'Fee changes must start from a strictly future calendar month (current and past cycles cannot be altered retroactively).';
  }
  if (lower.includes('billing records already exist')) {
    return 'Billing records or monthly accounts already exist for the chosen month. Choose a later unassigned month.';
  }
  if (
    lower.includes('does not exist') ||
    lower.includes('could not find the table') ||
    lower.includes('42p01') ||
    lower.includes('pgrst205')
  ) {
    return 'Mess Representative & Dynamic Fee tables are not yet deployed. Apply Supabase migration 0008 first.';
  }
  if (lower.includes('23505')) {
    return 'Duplicate benefit credit prevented: this benefit period has already been credited.';
  }
  return msg || 'Operation could not be completed.';
}

export async function fetchFeeConfigurations(): Promise<
  MessFeeConfigurationRecord[]
> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('mess_fee_configurations')
    .select(
      `
      *,
      creator:profiles!mess_fee_configurations_created_by_fkey (
        full_name,
        university_email
      )
    `
    )
    .order('effective_from', { ascending: false })
    .order('created_at', { ascending: false });

  if (error) {
    const msg = normalizeRepFeeError(error);
    if (msg.includes('migration 0008')) {
      return [];
    }
    throw new Error(msg);
  }

  return (data ?? []) as MessFeeConfigurationRecord[];
}

export interface ApplyFeeConfigurationResult {
  configuration: MessFeeConfigurationRecord;
  accounts_synchronized: number;
  already_paid_accounts: number;
  pending_verification_accounts: number;
  unpaid_accounts: number;
}

export async function fetchPublicActiveFeeSummary(): Promise<{
  fixed_charge_paise: number;
  monthly_meal_allocation_paise: number;
  daily_meal_price_paise: number;
  total_monthly_fee_paise: number;
  effective_from: string;
} | null> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc(
    'get_public_active_fee_configuration'
  );
  if (error || !data) return null;
  return data as {
    fixed_charge_paise: number;
    monthly_meal_allocation_paise: number;
    daily_meal_price_paise: number;
    total_monthly_fee_paise: number;
    effective_from: string;
  };
}

export async function applyMessFeeConfigurationAdmin(params: {
  fixedChargePaise: number;
  monthlyMealAllocationPaise: number;
  dailyMealPricePaise: number;
  applyMode: 'current_month' | 'future_month';
  effectiveFromMonth?: string; // YYYY-MM-01 when future_month
  changeReason?: string;
}): Promise<ApplyFeeConfigurationResult> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc(
    'admin_apply_mess_fee_configuration',
    {
      p_fixed_charge_paise: params.fixedChargePaise,
      p_monthly_meal_allocation_paise: params.monthlyMealAllocationPaise,
      p_daily_meal_price_paise: params.dailyMealPricePaise,
      p_apply_mode: params.applyMode,
      p_effective_from_month:
        params.applyMode === 'future_month'
          ? params.effectiveFromMonth ?? null
          : null,
      p_change_reason: params.changeReason?.trim() || null,
    }
  );

  if (error || !data) {
    throw new Error(normalizeRepFeeError(error));
  }

  const raw = data as Record<string, unknown>;
  return {
    configuration: raw.configuration as MessFeeConfigurationRecord,
    accounts_synchronized: Number(raw.accounts_synchronized ?? raw.accounts_updated ?? 0),
    already_paid_accounts: Number(raw.already_paid_accounts ?? raw.already_paid_count ?? 0),
    pending_verification_accounts: Number(
      raw.pending_verification_accounts ?? raw.pending_verification_count ?? 0
    ),
    unpaid_accounts: Number(raw.unpaid_accounts ?? raw.unpaid_count ?? 0),
  };
}

export async function previewMessFeeImpactAdmin(params: {
  fixedChargePaise: number;
  monthlyMealAllocationPaise: number;
  dailyMealPricePaise: number;
  applyMode: 'current_month' | 'future_month';
  effectiveFromMonth?: string;
}): Promise<FeeImpactPreviewPayload> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_preview_mess_fee_impact', {
    p_fixed_charge_paise: params.fixedChargePaise,
    p_monthly_meal_allocation_paise: params.monthlyMealAllocationPaise,
    p_daily_meal_price_paise: params.dailyMealPricePaise,
    p_apply_mode: params.applyMode,
    p_effective_from_month:
      params.applyMode === 'future_month' ? params.effectiveFromMonth ?? null : null,
  });

  if (error || !data) {
    throw new Error(normalizeRepFeeError(error));
  }
  return data as FeeImpactPreviewPayload;
}

export async function scheduleMessFeeChangeAdmin(params: {
  fixedChargePaise: number;
  monthlyMealAllocationPaise: number;
  dailyMealPricePaise: number;
  effectiveFromMonth: string; // YYYY-MM-01
  changeReason?: string;
}): Promise<MessFeeConfigurationRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_schedule_mess_fee_change', {
    p_fixed_charge_paise: params.fixedChargePaise,
    p_monthly_meal_allocation_paise: params.monthlyMealAllocationPaise,
    p_daily_meal_price_paise: params.dailyMealPricePaise,
    p_effective_from_month: params.effectiveFromMonth,
    p_change_reason: params.changeReason?.trim() || null,
  });

  if (error || !data) {
    throw new Error(normalizeRepFeeError(error));
  }

  return data as MessFeeConfigurationRecord;
}

export async function fetchAllMessRepresentativesAdmin(): Promise<{
  representatives: MessRepresentativeRecord[];
  benefits: RepresentativeBenefitTransactionRecord[];
}> {
  const supabase = requireSupabase();
  const [repsRes, benRes] = await Promise.all([
    supabase
      .from('mess_representatives')
      .select('*')
      .order('assigned_at', { ascending: false }),
    supabase
      .from('representative_benefit_transactions')
      .select('*')
      .order('created_at', { ascending: false }),
  ]);

  if (repsRes.error || benRes.error) {
    const errMsg = normalizeRepFeeError(repsRes.error ?? benRes.error);
    if (errMsg.includes('migration 0008')) {
      return { representatives: [], benefits: [] };
    }
    throw new Error(errMsg);
  }

  return {
    representatives: (repsRes.data ?? []) as MessRepresentativeRecord[],
    benefits: (benRes.data ?? []) as RepresentativeBenefitTransactionRecord[],
  };
}

export async function fetchStudentRepresentativeOverview(
  studentId: string
): Promise<{
  designations: MessRepresentativeRecord[];
  benefits: RepresentativeBenefitTransactionRecord[];
}> {
  const supabase = requireSupabase();
  const [repRes, benRes] = await Promise.all([
    supabase
      .from('mess_representatives')
      .select('*')
      .eq('student_id', studentId)
      .order('assigned_at', { ascending: false }),
    supabase
      .from('representative_benefit_transactions')
      .select('*')
      .eq('student_id', studentId)
      .order('created_at', { ascending: false }),
  ]);

  if (repRes.error) throw new Error(normalizeRepFeeError(repRes.error));
  if (benRes.error) throw new Error(normalizeRepFeeError(benRes.error));

  return {
    designations: (repRes.data ?? []) as MessRepresentativeRecord[],
    benefits: (benRes.data ?? []) as RepresentativeBenefitTransactionRecord[],
  };
}

export async function assignMessRepresentativeAdmin(params: {
  studentId: string;
  benefitFrequency: RepresentativeBenefitFrequency;
  issueInitialBenefit?: boolean;
}): Promise<{
  representative: MessRepresentativeRecord;
  initial_benefit: RepresentativeBenefitTransactionRecord | null;
}> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc(
    'admin_assign_mess_representative',
    {
      p_student_id: params.studentId,
      p_benefit_frequency: params.benefitFrequency,
      p_issue_initial_benefit: params.issueInitialBenefit ?? true,
    }
  );

  if (error || !data) {
    throw new Error(normalizeRepFeeError(error));
  }

  return data as {
    representative: MessRepresentativeRecord;
    initial_benefit: RepresentativeBenefitTransactionRecord | null;
  };
}

export async function issueMonthlyRepBenefitAdmin(params: {
  representativeId: string;
  billingMonth?: string;
}): Promise<RepresentativeBenefitTransactionRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc(
    'admin_issue_monthly_rep_benefit',
    {
      p_representative_id: params.representativeId,
      p_billing_month: params.billingMonth ?? getCurrentIstBillingMonth(),
    }
  );

  if (error || !data) {
    throw new Error(normalizeRepFeeError(error));
  }

  return data as RepresentativeBenefitTransactionRecord;
}

export async function revokeMessRepresentativeAdmin(params: {
  representativeId: string;
  revocationReason?: string;
}): Promise<MessRepresentativeRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc(
    'admin_revoke_mess_representative',
    {
      p_representative_id: params.representativeId,
      p_revocation_reason: params.revocationReason?.trim() || null,
    }
  );

  if (error || !data) {
    throw new Error(normalizeRepFeeError(error));
  }

  return data as MessRepresentativeRecord;
}
