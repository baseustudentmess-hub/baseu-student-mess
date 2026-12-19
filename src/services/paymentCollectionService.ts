import { requireSupabase } from '../lib/supabase';
import { validatePaymentProofFile } from '../domain/finance';
import type {
  BatchRecord,
  CentralCollectionAccountRecord,
  ComponentMethodRules,
  PaymentGatewayMode,
  PaymentRepresentativeHistoryRecord,
  PaymentRepresentativeRecord,
  PaymentStorageUsageSummary,
  PortalSettingsRecord,
  ProfileRecord,
  RepresentativeSettlementRecord,
  RepresentativeSettlementStatus,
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
  studentProfileId?: string | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  qrDecodedUpi?: string | null;
  destinationVerifiedByAdmin?: boolean;
  changeReason?: string | null;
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
    p_student_profile_id: params.studentProfileId ?? null,
    p_effective_from: params.effectiveFrom ?? null,
    p_effective_to: params.effectiveTo ?? null,
    p_qr_decoded_upi: params.qrDecodedUpi?.trim() || null,
    p_destination_verified_by_admin: params.destinationVerifiedByAdmin ?? false,
    p_change_reason: params.changeReason?.trim() || null,
  });
  if (error || !data) throw new Error(normErr(error));
  return data as PaymentRepresentativeRecord;
}

export async function fetchPaymentRepresentativeHistoryAdmin(): Promise<
  PaymentRepresentativeHistoryRecord[]
> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('payment_representative_history')
    .select('*')
    .order('changed_at', { ascending: false })
    .limit(100);
  if (error || !data) return [];
  return data as PaymentRepresentativeHistoryRecord[];
}

export async function fetchRepresentativeSettlementsAdmin(): Promise<
  RepresentativeSettlementRecord[]
> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('representative_settlements')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error || !data) return [];
  return data as RepresentativeSettlementRecord[];
}

export async function uploadSettlementProofAsset(
  repId: string,
  file: File
): Promise<string> {
  const fileErr = validatePaymentProofFile(file);
  if (fileErr) {
    throw new Error(fileErr);
  }
  const supabase = requireSupabase();
  const prepared = await preparePaymentImageUpload(file);
  const ext = prepared.name.split('.').pop()?.toLowerCase() ?? 'jpg';
  const safeExt = ['png', 'jpg', 'jpeg', 'webp'].includes(ext) ? ext : 'jpg';
  const objectPath = `settlements/${repId}-${Date.now()}.${safeExt}`;

  const { error } = await supabase.storage
    .from('payment-proofs')
    .upload(objectPath, prepared, {
      cacheControl: '3600',
      upsert: false,
    });

  if (error) {
    throw new Error(`Could not upload settlement proof: ${error.message}`);
  }
  return objectPath;
}

export async function recordRepresentativeSettlementAdmin(params: {
  representativeId: string;
  periodStart: string;
  periodEnd: string;
  amountPaise: number;
  transferMethod: 'upi_transfer' | 'bank_transfer' | 'cash' | 'other';
  transferReference: string;
  destinationAccount: string;
  transferDate: string;
  proofFile?: File | null;
  proofStoragePath?: string | null;
  remarks?: string | null;
}): Promise<RepresentativeSettlementRecord> {
  const supabase = requireSupabase();
  let finalProofPath = params.proofStoragePath ?? null;
  if (params.proofFile) {
    finalProofPath = await uploadSettlementProofAsset(
      params.representativeId,
      params.proofFile
    );
  }
  const { data, error } = await supabase.rpc('admin_record_representative_settlement', {
    p_representative_id: params.representativeId,
    p_collection_period_start: params.periodStart,
    p_collection_period_end: params.periodEnd,
    p_amount_paise: params.amountPaise,
    p_transfer_date: params.transferDate,
    p_transfer_reference: params.transferReference,
    p_destination_account: params.destinationAccount,
    p_transfer_method: params.transferMethod,
    p_proof_storage_path: finalProofPath,
    p_remarks: params.remarks?.trim() || null,
  });
  if (error || !data) throw new Error(normErr(error));
  return data as RepresentativeSettlementRecord;
}

export async function verifyRepresentativeSettlementAdmin(params: {
  settlementId: string;
  status: Extract<RepresentativeSettlementStatus, 'verified' | 'disputed'>;
  remarks?: string | null;
}): Promise<RepresentativeSettlementRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_verify_representative_settlement', {
    p_settlement_id: params.settlementId,
    p_status: params.status,
    p_remarks: params.remarks?.trim() || null,
  });
  if (error || !data) throw new Error(normErr(error));
  return data as RepresentativeSettlementRecord;
}

/**
 * Progressive enhancement using browser BarcodeDetector (Chromium/Edge/Android) to extract
 * a UPI payload from an uploaded QR image for mismatch warnings before admin confirmation.
 */
export async function decodeQrTextFromImageFile(file: File): Promise<string | null> {
  try {
    const g = globalThis as unknown as {
      BarcodeDetector?: new (opts?: { formats?: string[] }) => {
        detect: (src: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
      };
      createImageBitmap?: (blob: Blob) => Promise<ImageBitmap>;
    };
    if (!g.BarcodeDetector || !g.createImageBitmap) return null;
    const detector = new g.BarcodeDetector({ formats: ['qr_code'] });
    const bitmap = await g.createImageBitmap(file);
    try {
      const codes = await detector.detect(bitmap);
      return codes.find((c) => c.rawValue)?.rawValue ?? null;
    } finally {
      bitmap.close?.();
    }
  } catch {
    return null;
  }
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
