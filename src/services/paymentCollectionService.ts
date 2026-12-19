import { requireSupabase } from '../lib/supabase';
import type {
  BatchRecord,
  CentralCollectionAccountRecord,
  ComponentMethodRules,
  PaymentGatewayMode,
  PaymentRepresentativeRecord,
  PaymentStorageUsageSummary,
  PortalSettingsRecord,
  ProfileRecord,
} from '../types/portal';
import { preparePaymentImageUpload } from '../utils/imageCompression';

function normErr(err: unknown): string {
  const msg =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object'
      ? [
          (err as { message?: unknown }).message,
          (err as { details?: unknown }).details,
        ]
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .join(' — ')
      : String(err ?? '');
  return msg || 'Payment Collection operation failed.';
}

export interface PaymentCollectionMetadata {
  batches: BatchRecord[];
  representatives: PaymentRepresentativeRecord[];
  centralAccounts: CentralCollectionAccountRecord[];
  myBatchId: string | null;
}

export async function fetchPaymentCollectionMetadata(
  userId?: string
): Promise<PaymentCollectionMetadata> {
  const supabase = requireSupabase();
  const [batchesRes, repsRes, ccRes, profRes] = await Promise.all([
    supabase
      .from('batches')
      .select('*')
      .order('code', { ascending: true }),
    supabase
      .from('payment_representatives')
      .select('*')
      .order('slot_number', { ascending: true }),
    supabase
      .from('central_collection_accounts')
      .select('*')
      .order('display_order', { ascending: true })
      .order('slot_number', { ascending: true }),
    userId
      ? supabase
          .from('profiles')
          .select('batch_id')
          .eq('id', userId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  return {
    batches: (batchesRes.error ? [] : batchesRes.data ?? []) as BatchRecord[],
    representatives: (repsRes.error
      ? []
      : repsRes.data ?? []) as PaymentRepresentativeRecord[],
    centralAccounts: (ccRes.error
      ? []
      : ccRes.data ?? []) as CentralCollectionAccountRecord[],
    myBatchId:
      (profRes.data as { batch_id?: string | null } | null)?.batch_id ?? null,
  };
}

export async function uploadPaymentQrAsset(
  folder: 'bank' | 'representatives' | 'central-collection',
  entityKey: string,
  file: File
): Promise<string> {
  const supabase = requireSupabase();
  const prepared = await preparePaymentImageUpload(file);
  const ext = prepared.name.split('.').pop()?.toLowerCase() ?? 'png';
  const safeExt = ['png', 'jpg', 'jpeg', 'webp'].includes(ext) ? ext : 'png';
  const objectPath = `${folder}/${entityKey}-${Date.now()}.${safeExt}`;

  const { error } = await supabase.storage
    .from('payment-qr-assets')
    .upload(objectPath, prepared, {
      cacheControl: '3600',
      upsert: false,
    });

  if (error) {
    throw new Error(`Could not upload QR image: ${error.message}`);
  }
  return objectPath;
}

export async function getSignedQrAssetUrl(
  storagePath?: string | null
): Promise<string | null> {
  if (!storagePath) return null;
  if (/^https?:\/\//i.test(storagePath)) return storagePath;
  const supabase = requireSupabase();
  const { data, error } = await supabase.storage
    .from('payment-qr-assets')
    .createSignedUrl(storagePath, 1800);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

export async function updatePaymentSettingsV2Admin(params: {
  gatewayEnabled: boolean;
  bankQrEnabled: boolean;
  repQrEnabled: boolean;
  gatewayMode: Extract<PaymentGatewayMode, 'unconfigured' | 'sandbox'>;
  gatewayProvider: 'razorpay' | 'cashfree' | 'payu';
  gatewaySupportedMethods: string[];
  officialUpiId: string | null;
  officialUpiPayeeName: string;
  officialUpiQrUrl: string | null;
  bankQrStoragePath?: string | null;
  bankAccountName?: string | null;
  bankAccountNumberMasked?: string | null;
  bankIfscCode?: string | null;
  bankNameBranch?: string | null;
  paymentInstructions: string;
  defaultDueDay: number | null;
  componentMethodRules?: ComponentMethodRules;
}): Promise<PortalSettingsRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_update_payment_settings_v2', {
    p_gateway_enabled: params.gatewayEnabled,
    p_bank_qr_enabled: params.bankQrEnabled,
    p_rep_qr_enabled: params.repQrEnabled,
    p_gateway_mode: params.gatewayMode,
    p_gateway_provider: params.gatewayProvider,
    p_gateway_supported_methods: params.gatewaySupportedMethods,
    p_official_upi_id: params.officialUpiId,
    p_official_upi_payee_name: params.officialUpiPayeeName,
    p_official_upi_qr_url: params.officialUpiQrUrl,
    p_bank_qr_storage_path: params.bankQrStoragePath ?? null,
    p_bank_account_name: params.bankAccountName ?? null,
    p_bank_account_number_masked: params.bankAccountNumberMasked ?? null,
    p_bank_ifsc_code: params.bankIfscCode ?? null,
    p_bank_name_branch: params.bankNameBranch ?? null,
    p_payment_instructions: params.paymentInstructions,
    p_default_due_day: params.defaultDueDay,
    p_component_method_rules: params.componentMethodRules ?? null,
  });

  if (error || !data) throw new Error(normErr(error));
  return data as PortalSettingsRecord;
}

export async function upsertBatchAdmin(params: {
  batchId?: string | null;
  code: string;
  name: string;
  rollPrefix?: string | null;
  academicYear?: string | null;
  isActive: boolean;
}): Promise<BatchRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_upsert_batch', {
    p_batch_id: params.batchId ?? null,
    p_code: params.code,
    p_name: params.name,
    p_roll_prefix: params.rollPrefix ?? null,
    p_academic_year: params.academicYear ?? null,
    p_is_active: params.isActive,
  });
  if (error || !data) throw new Error(normErr(error));
  return data as BatchRecord;
}

export async function assignStudentBatchAdmin(params: {
  studentId: string;
  batchId: string | null;
}): Promise<ProfileRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_assign_student_batch', {
    p_student_id: params.studentId,
    p_batch_id: params.batchId,
  });
  if (error || !data) throw new Error(normErr(error));
  return data as ProfileRecord;
}

export async function upsertPaymentRepresentativeAdmin(params: {
  batchId: string;
  slotNumber: 1 | 2;
  fullName: string;
  regNo: string;
  upiId: string;
  qrStoragePath?: string | null;
  isActive: boolean;
}): Promise<PaymentRepresentativeRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_upsert_payment_representative', {
    p_batch_id: params.batchId,
    p_slot_number: params.slotNumber,
    p_full_name: params.fullName,
    p_reg_no: params.regNo,
    p_upi_id: params.upiId,
    p_qr_storage_path: params.qrStoragePath ?? null,
    p_is_active: params.isActive,
  });
  if (error || !data) throw new Error(normErr(error));
  return data as PaymentRepresentativeRecord;
}

export async function upsertCentralCollectionAccountAdmin(params: {
  slotNumber: 1 | 2;
  displayName: string;
  upiId?: string | null;
  qrStoragePath?: string | null;
  description: string;
  isActive: boolean;
  displayOrder: number;
}): Promise<CentralCollectionAccountRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_upsert_central_collection_account', {
    p_slot_number: params.slotNumber,
    p_display_name: params.displayName,
    p_upi_id: params.upiId ?? null,
    p_qr_storage_path: params.qrStoragePath ?? null,
    p_description: params.description,
    p_is_active: params.isActive,
    p_display_order: params.displayOrder,
  });
  if (error || !data) throw new Error(normErr(error));
  return data as CentralCollectionAccountRecord;
}

export async function fetchPaymentStorageUsageAdmin(): Promise<PaymentStorageUsageSummary | null> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_get_payment_storage_usage');
  if (error || !data) return null;
  return data as PaymentStorageUsageSummary;
}
