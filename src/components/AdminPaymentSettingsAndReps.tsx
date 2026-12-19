import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Globe,
  HardDrive,
  QrCode,
  ShieldCheck,
  Sliders,
  Upload,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  Select,
  StatusBadge,
  Textarea,
  useToast,
} from '../design-system';
import {
  COMMITTEE_NAME,
  formatINR,
  formatShortDate,
  isValidUpiId,
} from '../domain/finance';
import {
  DEFAULT_COMPONENT_METHOD_RULES,
  buildPaymentReportCsv,
  buildPaymentReportRows,
  computeCollectionCentreMetrics,
  REQUIRED_EXPORT_HEADERS,
} from '../domain/paymentCollection';
import {
  assignStudentBatchAdmin,
  decodeQrTextFromImageFile,
  fetchPaymentRepresentativeHistoryAdmin,
  getSignedQrAssetUrl,
  updatePaymentSettingsV2Admin,
  uploadPaymentQrAsset,
  upsertBatchAdmin,
  upsertCentralCollectionAccountAdmin,
  upsertPaymentRepresentativeAdmin,
} from '../services/paymentCollectionService';
import type {
  AdminPaymentView,
  BatchRecord,
  CentralCollectionAccountRecord,
  ComponentMethodRules,
  MonthlyAccountRecord,
  PaymentComponent,
  PaymentGatewayMode,
  PaymentRepresentativeHistoryRecord,
  PaymentRepresentativeRecord,
  PaymentStorageUsageSummary,
  PortalSettingsRecord,
  ProfileRecord,
} from '../types/portal';
import { downloadXlsxWorkbook } from '../utils/excelExport';

interface AdminPaymentSettingsSectionProps {
  portalSettings: PortalSettingsRecord | null;
  storageUsage: PaymentStorageUsageSummary | null;
  onRefresh: () => Promise<void>;
}

export const AdminPaymentSettingsSection: React.FC<
  AdminPaymentSettingsSectionProps
> = ({ portalSettings, storageUsage, onRefresh }) => {
  const { showToast } = useToast();

  const [gatewayEnabled, setGatewayEnabled] = useState(
    () =>
      portalSettings?.gateway_enabled ??
      (portalSettings?.payment_gateway_mode !== undefined &&
        portalSettings.payment_gateway_mode !== 'unconfigured')
  );
  const [bankQrEnabled, setBankQrEnabled] = useState(
    () =>
      portalSettings?.bank_qr_enabled ??
      Boolean(
        portalSettings?.official_upi_id ||
          portalSettings?.official_upi_qr_url ||
          portalSettings?.bank_qr_storage_path
      )
  );
  const [repQrEnabled, setRepQrEnabled] = useState(
    () => portalSettings?.rep_qr_enabled ?? true
  );

  const [gatewayMode, setGatewayMode] = useState<
    Extract<PaymentGatewayMode, 'unconfigured' | 'sandbox'>
  >(() =>
    portalSettings?.payment_gateway_mode === 'sandbox'
      ? 'sandbox'
      : 'unconfigured'
  );
  const [gatewayProvider, setGatewayProvider] = useState<
    'razorpay' | 'cashfree' | 'payu'
  >(
    () =>
      (portalSettings?.payment_gateway_provider as
        | 'razorpay'
        | 'cashfree'
        | 'payu') ?? 'razorpay'
  );
  const [supportedMethods, setSupportedMethods] = useState<string[]>(
    () => portalSettings?.gateway_supported_methods ?? ['upi', 'card', 'netbanking']
  );

  const [officialUpiId, setOfficialUpiId] = useState(
    () => portalSettings?.official_upi_id ?? ''
  );
  const [officialPayeeName, setOfficialPayeeName] = useState(
    () => portalSettings?.official_upi_payee_name ?? COMMITTEE_NAME
  );
  const [bankAccountName, setBankAccountName] = useState(
    () => portalSettings?.bank_account_name ?? COMMITTEE_NAME
  );
  const [bankAccountMasked, setBankAccountMasked] = useState(
    () => portalSettings?.bank_account_number_masked ?? ''
  );
  const [bankIfsc, setBankIfsc] = useState(
    () => portalSettings?.bank_ifsc_code ?? ''
  );
  const [bankBranch, setBankBranch] = useState(
    () => portalSettings?.bank_name_branch ?? ''
  );
  const [bankQrPath, setBankQrPath] = useState(
    () => portalSettings?.bank_qr_storage_path ?? ''
  );
  const [bankQrPreviewUrl, setBankQrPreviewUrl] = useState<string | null>(null);
  const [uploadingBankQr, setUploadingBankQr] = useState(false);
  const [instructions, setInstructions] = useState(
    () => portalSettings?.payment_instructions ?? ''
  );
  const [dueDay, setDueDay] = useState(
    () =>
      portalSettings?.default_due_day_of_month
        ? String(portalSettings.default_due_day_of_month)
        : ''
  );
  const [componentRules, setComponentRules] = useState<ComponentMethodRules>(
    () => portalSettings?.component_method_rules ?? DEFAULT_COMPONENT_METHOD_RULES
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    const path = bankQrPath || portalSettings?.official_upi_qr_url;
    if (!path) {
      setBankQrPreviewUrl(null);
      return;
    }
    getSignedQrAssetUrl(path).then((url) => {
      if (active) setBankQrPreviewUrl(url);
    });
    return () => {
      active = false;
    };
  }, [bankQrPath, portalSettings?.official_upi_qr_url]);

  const handleToggleGatewaySupported = (methodKey: string) => {
    setSupportedMethods((prev) =>
      prev.includes(methodKey)
        ? prev.filter((m) => m !== methodKey)
        : [...prev, methodKey]
    );
  };

  const handleToggleComponentRule = (
    comp: PaymentComponent,
    channel: 'gateway' | 'bank_qr' | 'rep_qr'
  ) => {
    setComponentRules((prev) => ({
      ...prev,
      [comp]: {
        ...prev[comp],
        [channel]: !prev[comp]?.[channel],
      },
    }));
  };

  const handleUploadBankQr = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingBankQr(true);
    try {
      const path = await uploadPaymentQrAsset('bank', 'official-bank-qr', file);
      setBankQrPath(path);
      showToast({
        tone: 'success',
        title: 'Bank QR uploaded',
        description: 'Click Save Payment Settings to activate this QR image.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'QR upload failed',
        description: err instanceof Error ? err.message : 'Unable to upload image.',
      });
    } finally {
      setUploadingBankQr(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const parsedDue = dueDay.trim() ? Number(dueDay) : null;
      await updatePaymentSettingsV2Admin({
        gatewayEnabled,
        bankQrEnabled,
        repQrEnabled,
        gatewayMode: gatewayEnabled
          ? gatewayMode === 'unconfigured'
            ? 'sandbox'
            : gatewayMode
          : 'unconfigured',
        gatewayProvider,
        gatewaySupportedMethods:
          supportedMethods.length > 0 ? supportedMethods : ['upi'],
        officialUpiId: officialUpiId.trim() || null,
        officialUpiPayeeName: officialPayeeName.trim() || COMMITTEE_NAME,
        officialUpiQrUrl: portalSettings?.official_upi_qr_url ?? null,
        bankQrStoragePath: bankQrPath || null,
        bankAccountName: bankAccountName.trim() || null,
        bankAccountNumberMasked: bankAccountMasked.trim() || null,
        bankIfscCode: bankIfsc.trim() || null,
        bankNameBranch: bankBranch.trim() || null,
        paymentInstructions: instructions.trim(),
        defaultDueDay: parsedDue,
        componentMethodRules: componentRules,
      });
      await onRefresh();
      showToast({
        tone: 'success',
        title: 'Payment settings updated',
        description:
          'Student portal visibility and audit trail updated immediately.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Unable to save settings',
        description: err instanceof Error ? err.message : 'Save failed.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="space-y-6">
      {/* Storage Consumption Monitor */}
      {storageUsage && (
        <div
          className={[
            'rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs',
            storageUsage.approaching_limit
              ? 'bg-[#FDF2F1] border-[#9E342D]/30 text-[#9E342D]'
              : 'bg-white border-[#142238]/10 text-[#202A36]',
          ].join(' ')}
        >
          <div className="flex items-start gap-2.5">
            <HardDrive className="w-4 h-4 shrink-0 mt-0.5 text-[#142238]" />
            <div>
              <p className="font-semibold text-[#142238]">
                Private Proof &amp; QR Storage Monitor ({storageUsage.usage_pct}% used)
              </p>
              <p className="text-[#5F6B78]">
                Proofs: {storageUsage.proof_count} files (
                {(storageUsage.proof_bytes / 1024 / 1024).toFixed(2)} MB) · QR Assets:{' '}
                {storageUsage.qr_count} files (
                {(storageUsage.qr_bytes / 1024 / 1024).toFixed(2)} MB) · Max upload 2 MB (JPEG/PNG/WebP).
              </p>
            </div>
          </div>
          {storageUsage.approaching_limit && (
            <StatusBadge tone="rejected" label="Storage >= 80% Limit Warning" />
          )}
        </div>
      )}

      {/* Three Independent ON/OFF Switches */}
      <section className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="font-editorial text-xl text-[#142238]">
              Super Admin Payment Method Control
            </h3>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Enable any single payment method or multiple methods simultaneously. Disabled methods disappear from the student Pay Mess Fee screen immediately without affecting existing pending or verified records.
            </p>
          </div>
          <Sliders className="w-5 h-5 text-[#34465D] shrink-0" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[
            {
              key: 'gateway' as const,
              title: '1. Payment Gateway',
              desc: 'Online checkout with server webhook signature verification.',
              checked: gatewayEnabled,
              toggle: () => setGatewayEnabled((v) => !v),
            },
            {
              key: 'bank_qr' as const,
              title: '2. Direct Bank QR',
              desc: 'Official bank QR display with manual admin verification.',
              checked: bankQrEnabled,
              toggle: () => setBankQrEnabled((v) => !v),
            },
            {
              key: 'rep_qr' as const,
              title: '3. Batch Rep & CC QR',
              desc: 'Assigned batch Rep A/B + global CC accounts with UTR & proof.',
              checked: repQrEnabled,
              toggle: () => setRepQrEnabled((v) => !v),
            },
          ].map((sw) => (
            <label
              key={sw.key}
              className={[
                'rounded-xl border p-4 cursor-pointer transition-colors flex flex-col justify-between gap-3',
                sw.checked
                  ? 'border-[#142238] bg-[#F7F7F3]'
                  : 'border-[#142238]/12 bg-white opacity-80',
              ].join(' ')}
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm font-semibold text-[#142238]">
                  {sw.title}
                </span>
                <input
                  type="checkbox"
                  checked={sw.checked}
                  onChange={sw.toggle}
                  className="w-4 h-4 accent-[#142238] mt-0.5 cursor-pointer"
                />
              </div>
              <p className="text-xs text-[#5F6B78]">{sw.desc}</p>
              <div>
                <StatusBadge
                  tone={sw.checked ? 'approved' : 'rejected'}
                  label={sw.checked ? 'ENABLED' : 'DISABLED'}
                />
              </div>
            </label>
          ))}
        </div>

        {/* Fee Category Availability Matrix */}
        <div className="rounded-xl border border-[#142238]/10 p-4 space-y-3">
          <p className="text-xs font-semibold text-[#142238]">
            Fee Category Availability Rules (Per Fee Option)
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                  <th className="py-2 pr-4">Fee Category</th>
                  <th className="py-2 px-3">Payment Gateway</th>
                  <th className="py-2 px-3">Direct Bank QR</th>
                  <th className="py-2 px-3">Representative / CC QR</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#142238]/8">
                {(
                  [
                    { id: 'fixed_only', label: 'Fixed Charges Only' },
                    { id: 'wallet_only', label: 'Meal Wallet Only' },
                    { id: 'both', label: 'Both Together' },
                  ] as const
                ).map((row) => (
                  <tr key={row.id}>
                    <td className="py-2 pr-4 font-medium text-[#142238]">
                      {row.label}
                    </td>
                    {(['gateway', 'bank_qr', 'rep_qr'] as const).map((ch) => (
                      <td key={ch} className="py-2 px-3">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={componentRules[row.id]?.[ch] !== false}
                            onChange={() => handleToggleComponentRule(row.id, ch)}
                          />
                          <span className="text-[#5F6B78]">Allowed</span>
                        </label>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Method 1: Gateway Configuration & Method 2: Direct Bank QR */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-4">
          <div>
            <h4 className="text-sm font-semibold text-[#142238]">
              Method 1 — Payment Gateway Settings
            </h4>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Gateway secret keys are configured solely in Supabase Edge Function secrets (never stored or exposed in frontend code).
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Supported Provider"
              value={gatewayProvider}
              onChange={(e) => {
                const next = e.target.value as 'razorpay' | 'cashfree' | 'payu';
                if (next === 'razorpay') setGatewayProvider(next);
              }}
            >
              <option value="razorpay">Razorpay (Test / Sandbox Supported)</option>
              <option value="cashfree" disabled>
                Cashfree (Disabled — Frontend Checkout Pending)
              </option>
              <option value="payu" disabled>
                PayU (Disabled — Full Verification Pending)
              </option>
            </Select>
            <Select
              label="Gateway Environment Mode"
              value={gatewayMode}
              onChange={(e) =>
                setGatewayMode(
                  e.target.value as Extract<
                    PaymentGatewayMode,
                    'unconfigured' | 'sandbox'
                  >
                )
              }
            >
              <option value="unconfigured">Disabled / Unconfigured</option>
              <option value="sandbox">Sandbox Mode (Test)</option>
            </Select>
          </div>

          <div className="space-y-2 text-xs">
            <p className="font-medium text-[#142238]">
              Supported Checkout Methods
            </p>
            <div className="flex flex-wrap gap-3">
              {['upi', 'card', 'netbanking'].map((m) => (
                <label key={m} className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={supportedMethods.includes(m)}
                    onChange={() => handleToggleGatewaySupported(m)}
                  />
                  <span className="uppercase">{m}</span>
                </label>
              ))}
            </div>
          </div>

          <Input
            label="Default Monthly Due Day (1–28)"
            type="number"
            min={1}
            max={28}
            placeholder="Unset"
            value={dueDay}
            onChange={(e) => setDueDay(e.target.value)}
          />
        </section>

        <section className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-[#142238]">
                Method 2 — Direct Bank QR &amp; Account Details
              </h4>
              <p className="text-xs text-[#5F6B78] mt-0.5">
                Static bank QR requires manual admin verification via UTR &amp; screenshot (no unverified auto-confirmation).
              </p>
            </div>
            <Building2 className="w-4 h-4 text-[#34465D] shrink-0" />
          </div>

          <div className="p-3 rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 text-[11px] text-[#6F5524] flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Bank reconciliation API status: <strong>Manual Admin Verification Required</strong>. Static QR payments enter the Approval Queue and never auto-credit.
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Bank Account Display Name"
              value={bankAccountName}
              onChange={(e) => setBankAccountName(e.target.value)}
            />
            <Input
              label="Official UPI ID (Optional)"
              placeholder="baseu.mess@sbi"
              value={officialUpiId}
              onChange={(e) => setOfficialUpiId(e.target.value)}
            />
            <Input
              label="Payee Display Name"
              value={officialPayeeName}
              onChange={(e) => setOfficialPayeeName(e.target.value)}
            />
            <Input
              label="Masked Account Number"
              placeholder="XXXX-XXXX-4821"
              value={bankAccountMasked}
              onChange={(e) => setBankAccountMasked(e.target.value)}
            />
            <Input
              label="IFSC Code"
              placeholder="SBIN0004123"
              value={bankIfsc}
              onChange={(e) => setBankIfsc(e.target.value)}
            />
            <Input
              label="Bank &amp; Branch"
              placeholder="SBI Bengaluru Campus Branch"
              value={bankBranch}
              onChange={(e) => setBankBranch(e.target.value)}
            />
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10">
            {bankQrPreviewUrl ? (
              <img
                src={bankQrPreviewUrl}
                alt="Official Bank QR"
                className="w-20 h-20 rounded-xl bg-white object-contain border border-[#142238]/15 p-1"
              />
            ) : (
              <div className="w-20 h-20 rounded-xl bg-white border border-dashed border-[#142238]/20 flex items-center justify-center text-[10px] text-[#5F6B78] text-center p-2">
                No Bank QR
              </div>
            )}
            <div className="space-y-2 text-xs">
              <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-white border border-[#142238]/15 font-medium text-[#142238] hover:bg-[#F7F7F3] cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>{uploadingBankQr ? 'Uploading…' : 'Upload Official Bank QR'}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleUploadBankQr}
                  className="hidden"
                />
              </label>
              <p className="text-[11px] text-[#5F6B78]">
                JPEG, PNG, or WebP up to 2 MB stored in private authenticated storage.
              </p>
            </div>
          </div>

          <Textarea
            id="payment-instructions-v2"
            label="Student Payment Instructions"
            rows={2}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
          />
        </section>
      </div>

      <div className="flex justify-end">
        <Button type="submit" loading={saving}>
          <CheckCircle2 className="w-4 h-4 mr-1.5" />
          Save Super Admin Payment Settings
        </Button>
      </div>
    </form>
  );
};

// ---------------------------------------------------------------------------
// Batches & Two Representatives Per Batch Management
// ---------------------------------------------------------------------------
interface AdminBatchesAndRepsSectionProps {
  batches: BatchRecord[];
  representatives: PaymentRepresentativeRecord[];
  students: ProfileRecord[];
  payments: AdminPaymentView[];
  onRefresh: () => Promise<void>;
}

export const AdminBatchesAndRepsSection: React.FC<
  AdminBatchesAndRepsSectionProps
> = ({ batches, representatives, students, payments, onRefresh }) => {
  const { showToast } = useToast();
  const [selectedBatchId, setSelectedBatchId] = useState<string>(
    () => batches[0]?.id ?? ''
  );

  // Batch modal
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [batchCode, setBatchCode] = useState('');
  const [batchName, setBatchName] = useState('');
  const [batchPrefix, setBatchPrefix] = useState('');
  const [batchYear, setBatchYear] = useState('');
  const [savingBatch, setSavingBatch] = useState(false);

  // Rep editor modal
  const [repModal, setRepModal] = useState<{
    batchId: string;
    slotNumber: 1 | 2;
    existing: PaymentRepresentativeRecord | null;
  } | null>(null);
  const [repStudentProfileId, setRepStudentProfileId] = useState('');
  const [repName, setRepName] = useState('');
  const [repRegNo, setRepRegNo] = useState('');
  const [repUpiId, setRepUpiId] = useState('');
  const [repQrPath, setRepQrPath] = useState('');
  const [repEffectiveFrom, setRepEffectiveFrom] = useState('');
  const [repEffectiveTo, setRepEffectiveTo] = useState('');
  const [repConfirmedDestination, setRepConfirmedDestination] = useState(false);
  const [repChangeReason, setRepChangeReason] = useState('');
  const [repDecodedQrUpi, setRepDecodedQrUpi] = useState<string | null>(null);
  const [repActive, setRepActive] = useState(true);
  const [uploadingRepQr, setUploadingRepQr] = useState(false);
  const [savingRep, setSavingRep] = useState(false);
  const [repHistory, setRepHistory] = useState<PaymentRepresentativeHistoryRecord[]>([]);

  // Student batch assignment
  const [assignStudentId, setAssignStudentId] = useState('');
  const [assignBatchId, setAssignBatchId] = useState('');

  // Signed QR URLs cache for representative previews
  const [qrUrls, setQrUrls] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!selectedBatchId && batches[0]?.id) {
      setSelectedBatchId(batches[0].id);
    }
  }, [batches, selectedBatchId]);

  useEffect(() => {
    let active = true;
    fetchPaymentRepresentativeHistoryAdmin().then((rows) => {
      if (active) setRepHistory(rows);
    });
    return () => {
      active = false;
    };
  }, [representatives]);

  useEffect(() => {
    let active = true;
    Promise.all(
      representatives
        .filter((r) => Boolean(r.qr_storage_path))
        .map(async (r) => {
          const url = await getSignedQrAssetUrl(r.qr_storage_path);
          return [r.id, url] as const;
        })
    ).then((entries) => {
      if (!active) return;
      const next: Record<string, string> = {};
      for (const [id, url] of entries) {
        if (url) next[id] = url;
      }
      setQrUrls(next);
    });
    return () => {
      active = false;
    };
  }, [representatives]);

  const activeStudentsOnly = useMemo(
    () => students.filter((s) => s.role === 'student'),
    [students]
  );

  const selectedBatch =
    batches.find((b) => b.id === selectedBatchId) ?? batches[0] ?? null;

  const repStatsById = useMemo(() => {
    const map = new Map<string, { approvedPaise: number; pendingPaise: number; count: number }>();
    for (const p of payments) {
      if (!p.representative_id) continue;
      const prev = map.get(p.representative_id) ?? {
        approvedPaise: 0,
        pendingPaise: 0,
        count: 0,
      };
      if (p.payment_status === 'verified' || p.payment_status === 'partially_refunded') {
        prev.approvedPaise += p.amount_paise - (p.refunded_paise ?? 0);
        prev.count += 1;
      } else if (p.payment_status === 'pending_verification') {
        prev.pendingPaise += p.amount_paise;
      }
      map.set(p.representative_id, prev);
    }
    return map;
  }, [payments]);

  const openRepEditor = (
    batchId: string,
    slotNumber: 1 | 2,
    existing: PaymentRepresentativeRecord | null
  ) => {
    setRepModal({ batchId, slotNumber, existing });
    setRepStudentProfileId(existing?.student_profile_id ?? '');
    setRepName(existing?.full_name ?? '');
    setRepRegNo(existing?.reg_no ?? '');
    setRepUpiId(existing?.upi_id ?? '');
    setRepQrPath(existing?.qr_storage_path ?? '');
    setRepEffectiveFrom(existing?.effective_from ?? new Date().toISOString().slice(0, 10));
    setRepEffectiveTo(existing?.effective_to ?? '');
    setRepConfirmedDestination(Boolean(existing?.destination_verified_by_admin));
    setRepChangeReason('');
    setRepDecodedQrUpi(null);
    setRepActive(existing ? existing.is_active : false);
  };

  const handleUploadRepQr = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !repModal) return;
    setUploadingRepQr(true);
    try {
      const [decoded, path] = await Promise.all([
        decodeQrTextFromImageFile(file),
        uploadPaymentQrAsset(
          'representatives',
          `${repModal.batchId}-slot${repModal.slotNumber}`,
          file
        ),
      ]);
      setRepQrPath(path);
      if (decoded) {
        const paMatch = /[?&]pa=([^&]+)/i.exec(decoded);
        const extractedUpi = paMatch ? decodeURIComponent(paMatch[1]).trim() : null;
        setRepDecodedQrUpi(extractedUpi);
      } else {
        setRepDecodedQrUpi(null);
      }
      showToast({ tone: 'success', title: 'Representative QR uploaded' });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Upload failed',
        description: err instanceof Error ? err.message : 'Unable to upload QR.',
      });
    } finally {
      setUploadingRepQr(false);
    }
  };

  const handleSaveRep = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repModal) return;
    if (!isValidUpiId(repUpiId)) {
      showToast({
        tone: 'warning',
        title: 'Invalid UPI ID format',
        description: 'Enter a valid UPI VPA such as repname@okicici or 9876543210@ybl.',
      });
      return;
    }
    if (repEffectiveFrom && repEffectiveTo && repEffectiveTo < repEffectiveFrom) {
      showToast({
        tone: 'warning',
        title: 'Invalid effective dates',
        description: 'Effective End Date cannot be earlier than Effective Start Date.',
      });
      return;
    }
    if (repActive && !repConfirmedDestination) {
      showToast({
        tone: 'warning',
        title: 'Confirmation required before activation',
        description: 'Verify and check the destination confirmation box before marking this representative Active.',
      });
      return;
    }
    setSavingRep(true);
    try {
      await upsertPaymentRepresentativeAdmin({
        batchId: repModal.batchId,
        slotNumber: repModal.slotNumber,
        fullName: repName,
        regNo: repRegNo,
        upiId: repUpiId,
        qrStoragePath: repQrPath || null,
        isActive: repActive,
        studentProfileId: repStudentProfileId || null,
        effectiveFrom: repEffectiveFrom || null,
        effectiveTo: repEffectiveTo || null,
        qrDecodedUpi: repDecodedQrUpi || null,
        destinationVerifiedByAdmin: repConfirmedDestination,
        changeReason: repChangeReason || null,
      });
      await onRefresh();
      setRepModal(null);
      showToast({
        tone: 'success',
        title: `Representative ${repModal.slotNumber === 1 ? 'A' : 'B'} saved`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Failed to save representative',
        description: err instanceof Error ? err.message : 'Error.',
      });
    } finally {
      setSavingRep(false);
    }
  };

  const handleCreateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingBatch(true);
    try {
      const created = await upsertBatchAdmin({
        code: batchCode,
        name: batchName,
        rollPrefix: batchPrefix || null,
        academicYear: batchYear || null,
        isActive: true,
      });
      await onRefresh();
      setSelectedBatchId(created.id);
      setBatchModalOpen(false);
      setBatchCode('');
      setBatchName('');
      setBatchPrefix('');
      setBatchYear('');
      showToast({ tone: 'success', title: `Batch ${created.name} saved` });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Batch error',
        description: err instanceof Error ? err.message : 'Unable to save batch.',
      });
    } finally {
      setSavingBatch(false);
    }
  };

  const handleAssignStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignStudentId || !assignBatchId) return;
    try {
      await assignStudentBatchAdmin({
        studentId: assignStudentId,
        batchId: assignBatchId,
      });
      await onRefresh();
      showToast({ tone: 'success', title: 'Student assigned to batch' });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Assignment failed',
        description: err instanceof Error ? err.message : 'Error.',
      });
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="font-editorial text-xl text-[#142238]">
              Batch Payment Representatives (2 Slots Per Batch)
            </h3>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Each student batch has Representative A and Representative B. Students only see active representatives assigned to their own batch.
            </p>
          </div>
          <Button size="sm" onClick={() => setBatchModalOpen(true)}>
            Create New Batch
          </Button>
        </div>

        {/* Batch Selector Strip */}
        <div className="flex flex-wrap gap-2">
          {batches.map((b) => {
            const count = activeStudentsOnly.filter((s) => s.batch_id === b.id).length;
            const active = selectedBatch?.id === b.id;
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => setSelectedBatchId(b.id)}
                className={[
                  'px-3.5 py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer',
                  active
                    ? 'bg-[#142238] text-white border-[#142238]'
                    : 'bg-[#F7F7F3] text-[#142238] border-[#142238]/12 hover:bg-white',
                ].join(' ')}
              >
                {b.name} ({count})
              </button>
            );
          })}
        </div>

        {!selectedBatch ? (
          <EmptyState
            icon={<Users className="w-5 h-5" />}
            title="No batches configured"
            description="Create a batch first or run Migration 0015 to auto-discover student batches."
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {([1, 2] as const).map((slot) => {
              const rep =
                representatives.find(
                  (r) => r.batch_id === selectedBatch.id && r.slot_number === slot
                ) ?? null;
              const stats = rep
                ? repStatsById.get(rep.id) ?? {
                    approvedPaise: 0,
                    pendingPaise: 0,
                    count: 0,
                  }
                : { approvedPaise: 0, pendingPaise: 0, count: 0 };

              return (
                <div
                  key={slot}
                  className="rounded-2xl border border-[#142238]/12 bg-[#F7F7F3]/70 p-5 space-y-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[#5F6B78]">
                        {selectedBatch.name} · Slot {slot}
                      </span>
                      <h4 className="text-base font-semibold text-[#142238]">
                        {rep
                          ? rep.full_name
                          : `Representative ${slot === 1 ? 'A' : 'B'} (Unassigned)`}
                      </h4>
                      {rep && (
                        <div className="space-y-0.5">
                          <p className="text-xs text-[#5F6B78] tabular-nums">
                            {rep.reg_no} · UPI: <span className="font-mono">{rep.upi_id}</span>
                          </p>
                          {(rep.effective_from || rep.effective_to || rep.destination_verified_by_admin) && (
                            <p className="text-[11px] text-[#5F6B78] tabular-nums">
                              {rep.effective_from ? `From ${formatShortDate(rep.effective_from)}` : ''}
                              {rep.effective_to ? ` to ${formatShortDate(rep.effective_to)}` : ''}
                              {rep.destination_verified_by_admin ? ' · Verified Destination' : ' · Unverified'}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                    <StatusBadge
                      tone={rep?.is_active ? 'approved' : 'pending'}
                      label={rep ? (rep.is_active ? 'Active' : 'Inactive') : 'Empty'}
                    />
                  </div>

                  {rep && (
                    <div className="flex items-center gap-4">
                      {qrUrls[rep.id] ? (
                        <img
                          src={qrUrls[rep.id]}
                          alt={`${rep.full_name} UPI QR`}
                          className="w-24 h-24 rounded-xl bg-white object-contain p-1.5 border border-[#142238]/15"
                        />
                      ) : (
                        <div className="w-24 h-24 rounded-xl bg-white border border-dashed border-[#142238]/20 flex items-center justify-center text-[10px] text-[#5F6B78] text-center p-2">
                          No QR Uploaded
                        </div>
                      )}
                      <div className="text-xs space-y-1">
                        <p className="text-[#5F6B78]">
                          Approved Verified:{' '}
                          <strong className="text-[#245235] tabular-nums">
                            {formatINR(stats.approvedPaise)}
                          </strong>
                        </p>
                        <p className="text-[#5F6B78]">
                          Pending Verification:{' '}
                          <strong className="text-[#6F5524] tabular-nums">
                            {formatINR(stats.pendingPaise)}
                          </strong>
                        </p>
                        <p className="text-[#5F6B78] tabular-nums">
                          Verified Count: {stats.count}
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant={rep ? 'secondary' : 'primary'}
                      onClick={() => openRepEditor(selectedBatch.id, slot, rep)}
                    >
                      <QrCode className="w-3.5 h-3.5 mr-1.5" />
                      {rep
                        ? 'Edit Profile / Update QR'
                        : `Assign Representative ${slot === 1 ? 'A' : 'B'}`}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Assign Student to Batch Utility */}
      <form
        onSubmit={handleAssignStudent}
        className="bg-white border border-[#142238]/10 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-end gap-3"
      >
        <div className="flex-1">
          <Select
            label="Manual Student Batch Assignment"
            value={assignStudentId}
            onChange={(e) => setAssignStudentId(e.target.value)}
          >
            <option value="">Select student…</option>
            {activeStudentsOnly.map((s) => (
              <option key={s.id} value={s.id}>
                {s.full_name} ({s.student_roll_no ?? s.university_email})
              </option>
            ))}
          </Select>
        </div>
        <div className="sm:w-56">
          <Select
            label="Target Batch"
            value={assignBatchId}
            onChange={(e) => setAssignBatchId(e.target.value)}
          >
            <option value="">Select batch…</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit" size="sm">
          Assign Batch
        </Button>
      </form>

      {/* Representative Assignment Audit History */}
      <div className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-3">
        <div>
          <h4 className="text-sm font-semibold text-[#142238]">
            Representative Assignment Audit History
          </h4>
          <p className="text-xs text-[#5F6B78]">
            Immutable log of all batch payment representative assignments, replacements, and revocations.
          </p>
        </div>
        {repHistory.length === 0 ? (
          <p className="text-xs text-[#5F6B78]">No historical representative changes recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                  <th className="py-2 px-3">Date</th>
                  <th className="py-2 px-3">Batch</th>
                  <th className="py-2 px-3">Slot</th>
                  <th className="py-2 px-3">Representative</th>
                  <th className="py-2 px-3">UPI ID</th>
                  <th className="py-2 px-3">Action</th>
                  <th className="py-2 px-3">Effective Period</th>
                  <th className="py-2 px-3">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#142238]/8">
                {repHistory.slice(0, 20).map((h) => {
                  const batchName = batches.find((b) => b.id === h.batch_id)?.name ?? 'Batch';
                  return (
                    <tr key={h.id}>
                      <td className="py-2 px-3 text-[#5F6B78] tabular-nums">{formatShortDate(h.changed_at)}</td>
                      <td className="py-2 px-3 text-[#142238]">{batchName}</td>
                      <td className="py-2 px-3">Slot {h.slot_number}</td>
                      <td className="py-2 px-3">
                        <div className="font-medium text-[#142238]">{h.full_name}</div>
                        <div className="text-[11px] font-mono text-[#5F6B78]">{h.reg_no}</div>
                      </td>
                      <td className="py-2 px-3 font-mono">{h.upi_id}</td>
                      <td className="py-2 px-3 capitalize">{h.change_action}</td>
                      <td className="py-2 px-3 text-[#5F6B78] tabular-nums">
                        {h.effective_from ? formatShortDate(h.effective_from) : '—'}
                        {h.effective_to ? ` → ${formatShortDate(h.effective_to)}` : ''}
                      </td>
                      <td className="py-2 px-3 text-[#5F6B78]">{h.change_reason ?? '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Batch Modal */}
      <Modal
        open={batchModalOpen}
        onClose={() => setBatchModalOpen(false)}
        title="Create Student Batch"
        subtitle="Students whose roll numbers match the prefix are auto-mapped if unassigned."
      >
        <form onSubmit={handleCreateBatch} className="space-y-3">
          <Input
            label="Batch Code"
            placeholder="245PGE"
            value={batchCode}
            onChange={(e) => setBatchCode(e.target.value)}
            required
          />
          <Input
            label="Batch Display Name"
            placeholder="2024 Integrated M.Sc. Economics"
            value={batchName}
            onChange={(e) => setBatchName(e.target.value)}
            required
          />
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Roll No Prefix (Optional)"
              placeholder="245PGE"
              value={batchPrefix}
              onChange={(e) => setBatchPrefix(e.target.value)}
            />
            <Input
              label="Academic Year (Optional)"
              placeholder="2024-2029"
              value={batchYear}
              onChange={(e) => setBatchYear(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" type="button" onClick={() => setBatchModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={savingBatch}>
              Save Batch
            </Button>
          </div>
        </form>
      </Modal>

      {/* Representative Editor Modal */}
      <Modal
        open={Boolean(repModal)}
        onClose={() => !savingRep && setRepModal(null)}
        title={
          repModal
            ? `Representative ${repModal.slotNumber === 1 ? 'A' : 'B'} Profile & QR`
            : 'Representative Profile'
        }
        subtitle="Each batch representative has an independent UPI ID and uploaded QR code."
      >
        {repModal && (
          <form onSubmit={handleSaveRep} className="space-y-3.5 text-xs">
            <Select
              label="Link Existing Student Account (Recommended)"
              value={repStudentProfileId}
              onChange={(e) => {
                const pid = e.target.value;
                setRepStudentProfileId(pid);
                const st = activeStudentsOnly.find((s) => s.id === pid);
                if (st) {
                  setRepName(st.full_name);
                  setRepRegNo(st.student_roll_no ?? '');
                }
              }}
            >
              <option value="">Manual entry / external lookup…</option>
              {activeStudentsOnly
                .filter((s) => !s.batch_id || s.batch_id === repModal.batchId)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.full_name} ({s.student_roll_no ?? s.university_email})
                  </option>
                ))}
            </Select>
            <Input
              label="Representative Full Name"
              value={repName}
              onChange={(e) => setRepName(e.target.value)}
              required
            />
            <Input
              label="Registration Number / Identifier"
              placeholder="235PGE043"
              value={repRegNo}
              onChange={(e) => setRepRegNo(e.target.value)}
              required
            />
            <Input
              label="UPI ID (VPA)"
              placeholder="repname@okicici"
              value={repUpiId}
              onChange={(e) => setRepUpiId(e.target.value)}
              required
            />
            <div className="grid grid-cols-2 gap-3">
              <Input
                label="Effective From"
                type="date"
                value={repEffectiveFrom}
                onChange={(e) => setRepEffectiveFrom(e.target.value)}
              />
              <Input
                label="Effective End Date (Optional)"
                type="date"
                value={repEffectiveTo}
                onChange={(e) => setRepEffectiveTo(e.target.value)}
              />
            </div>
            <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 space-y-2">
              <p className="font-medium text-[#142238]">Representative UPI QR Code</p>
              <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-white border border-[#142238]/15 font-medium text-[#142238] cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>{uploadingRepQr ? 'Uploading…' : 'Upload / Replace QR Image'}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleUploadRepQr}
                  className="hidden"
                />
              </label>
              {repQrPath && (
                <p className="text-[11px] text-[#245235]">QR image stored securely ({repQrPath.split('/').pop()}).</p>
              )}
              {repDecodedQrUpi && repUpiId.trim() && (
                <div
                  className={[
                    'p-2 rounded-lg border text-[11px]',
                    repDecodedQrUpi.toLowerCase() === repUpiId.trim().toLowerCase()
                      ? 'bg-[#EEF4EF] border-[#9DBBA5]/60 text-[#245235]'
                      : 'bg-[#F9F3E6] border-[#C8AD7F] text-[#6F5524]',
                  ].join(' ')}
                >
                  {repDecodedQrUpi.toLowerCase() === repUpiId.trim().toLowerCase() ? (
                    <>QR check: Decoded UPI ID ({repDecodedQrUpi}) matches entered UPI ID.</>
                  ) : (
                    <>
                      Mismatch warning: Decoded QR UPI ID (<strong>{repDecodedQrUpi}</strong>) differs from entered UPI ID (<strong>{repUpiId.trim()}</strong>). Verify before saving.
                    </>
                  )}
                </div>
              )}
            </div>
            <Input
              label="Change / Assignment Reason (Optional)"
              placeholder="e.g., Term rotation verified by Mess Treasurer"
              value={repChangeReason}
              onChange={(e) => setRepChangeReason(e.target.value)}
            />
            <label className="flex items-start gap-2 cursor-pointer pt-1 p-2.5 rounded-xl bg-[#F7F7F3] border border-[#142238]/12">
              <input
                type="checkbox"
                checked={repConfirmedDestination}
                onChange={(e) => setRepConfirmedDestination(e.target.checked)}
                className="mt-0.5"
              />
              <span className="font-medium text-[#142238] leading-snug">
                I have manually verified this representative&apos;s UPI ID and QR destination before enabling collections.
              </span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={repActive}
                onChange={(e) => setRepActive(e.target.checked)}
              />
              <span className="font-medium text-[#142238]">
                Active (visible to batch students on Pay Mess Fee)
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" type="button" onClick={() => setRepModal(null)}>
                Cancel
              </Button>
              <Button type="submit" loading={savingRep}>
                Save Representative
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};

// ---------------------------------------------------------------------------
// CC — Central Collection Accounts (2 Global Slots) + Dedicated CC Reporting
// ---------------------------------------------------------------------------
interface AdminCentralCollectionSectionProps {
  centralAccounts: CentralCollectionAccountRecord[];
  payments: AdminPaymentView[];
  students: ProfileRecord[];
  batches: BatchRecord[];
  representatives: PaymentRepresentativeRecord[];
  monthlyAccounts: MonthlyAccountRecord[];
  onRefresh: () => Promise<void>;
}

export const AdminCentralCollectionSection: React.FC<
  AdminCentralCollectionSectionProps
> = ({
  centralAccounts,
  payments,
  students,
  batches,
  representatives,
  monthlyAccounts,
  onRefresh,
}) => {
  const { showToast } = useToast();
  const [editingSlot, setEditingSlot] = useState<1 | 2 | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [upiId, setUpiId] = useState('');
  const [description, setDescription] = useState('');
  const [qrPath, setQrPath] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [displayOrder, setDisplayOrder] = useState('1');
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [ccQrUrls, setCcQrUrls] = useState<Record<number, string>>({});

  const [ccConfirmVerified, setCcConfirmVerified] = useState(false);

  // Separate CC Report filters
  const [ccDateFilter, setCcDateFilter] = useState('');
  const [ccBatchFilter, setCcBatchFilter] = useState('all');
  const [ccAccountFilter, setCcAccountFilter] = useState('all');
  const [ccStudentQuery, setCcStudentQuery] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all(
      centralAccounts
        .filter((a) => Boolean(a.qr_storage_path))
        .map(async (a) => [a.slot_number, await getSignedQrAssetUrl(a.qr_storage_path)] as const)
    ).then((entries) => {
      if (!active) return;
      const next: Record<number, string> = {};
      for (const [slot, url] of entries) {
        if (url) next[slot] = url;
      }
      setCcQrUrls(next);
    });
    return () => {
      active = false;
    };
  }, [centralAccounts]);

  const metrics = useMemo(
    () =>
      computeCollectionCentreMetrics({
        payments,
        monthlyAccounts,
        centralAccounts,
      }),
    [payments, monthlyAccounts, centralAccounts]
  );

  const ccReportRows = useMemo(() => {
    const allRows = buildPaymentReportRows({
      payments: payments.filter((p) => p.payment_channel_method === 'cc_qr' || p.payment_method === 'cc_qr' || Boolean(p.central_account_id)),
      students,
      batches,
      representatives,
      centralAccounts,
    });
    const q = ccStudentQuery.trim().toLowerCase();
    return allRows.filter((r) => {
      if (ccDateFilter && r.paymentDate !== formatShortDate(ccDateFilter) && !payments.find((p) => p.id === r.paymentId)?.created_at.startsWith(ccDateFilter)) {
        return false;
      }
      if (ccBatchFilter !== 'all' && r.batchId !== ccBatchFilter) return false;
      if (ccAccountFilter !== 'all' && r.centralAccountId !== ccAccountFilter) return false;
      if (
        q &&
        !r.studentName.toLowerCase().includes(q) &&
        !r.registrationNumber.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [payments, students, batches, representatives, centralAccounts, ccDateFilter, ccBatchFilter, ccAccountFilter, ccStudentQuery]);

  const openSlotEditor = (slot: 1 | 2) => {
    const existing = centralAccounts.find((c) => c.slot_number === slot);
    setEditingSlot(slot);
    setDisplayName(existing?.display_name ?? `CC Central Account ${slot}`);
    setUpiId(existing?.upi_id ?? '');
    setDescription(existing?.description ?? '');
    setQrPath(existing?.qr_storage_path ?? '');
    setIsActive(existing?.is_active ?? false);
    setDisplayOrder(String(existing?.display_order ?? slot));
    setCcConfirmVerified(Boolean(existing?.is_active));
  };

  const handleUploadCcQr = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !editingSlot) return;
    setUploading(true);
    try {
      const path = await uploadPaymentQrAsset(
        'central-collection',
        `cc-slot-${editingSlot}`,
        file
      );
      setQrPath(path);
      showToast({ tone: 'success', title: `CC Account ${editingSlot} QR uploaded` });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'QR upload failed',
        description: err instanceof Error ? err.message : 'Upload failed.',
      });
    } finally {
      setUploading(false);
    }
  };

  const handleSaveSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSlot) return;
    if (upiId.trim() && !isValidUpiId(upiId)) {
      showToast({
        tone: 'warning',
        title: 'Invalid CC UPI ID',
        description: 'Enter a valid UPI VPA such as mess.central@sbi or leave blank.',
      });
      return;
    }
    if (isActive && !ccConfirmVerified) {
      showToast({
        tone: 'warning',
        title: 'Confirmation required',
        description: 'Confirm the Central Collection destination before enabling it for all students.',
      });
      return;
    }
    setSaving(true);
    try {
      await upsertCentralCollectionAccountAdmin({
        slotNumber: editingSlot,
        displayName,
        upiId: upiId.trim() || null,
        qrStoragePath: qrPath || null,
        description,
        isActive,
        displayOrder: Number(displayOrder) || editingSlot,
      });
      await onRefresh();
      setEditingSlot(null);
      showToast({
        tone: 'success',
        title: `Central Collection Account ${editingSlot} updated`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Failed to save CC account',
        description: err instanceof Error ? err.message : 'Error.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleExportCcCsv = () => {
    const csv = buildPaymentReportCsv({
      title: 'CC — Central Collection Report',
      rows: ccReportRows,
    });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `BASEU-CC-Collections-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportCcExcel = () => {
    downloadXlsxWorkbook(
      `BASEU-CC-Collections-${new Date().toISOString().slice(0, 10)}.xlsx`,
      [
        {
          name: 'CC Summary',
          headers: ['Metric', 'Value'],
          rows: [
            ['Central Account 1 Approved', formatINR(metrics.ccAccount1Paise)],
            ['Central Account 2 Approved', formatINR(metrics.ccAccount2Paise)],
            ['Total CC Approved', formatINR(metrics.ccCollectionsPaise)],
            ['Total CC Submissions', metrics.ccTotalSubmissions],
            ['Approved CC Count', metrics.ccApprovedCount],
            ['Pending CC Count', metrics.ccPendingCount],
            ['Rejected CC Count', metrics.ccRejectedCount],
          ],
        },
        {
          name: 'CC Payment Records',
          headers: REQUIRED_EXPORT_HEADERS,
          rows: ccReportRows.map((r) => [
            r.studentName,
            r.registrationNumber,
            r.batch,
            r.feeCategory,
            r.amountInr,
            r.paymentMethod,
            r.representativeName,
            r.representativeUpiId,
            r.utrNumber,
            r.gatewayTransactionId,
            r.paymentDate,
            r.verificationStatus,
            r.verifiedBy,
            r.verificationDate,
          ]),
        },
      ]
    );
  };

  return (
    <div className="space-y-6">
      {/* Two Central Account Configuration Cards */}
      <div className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="font-editorial text-xl text-[#142238]">
              CC — Central Collection Accounts (Available to Everyone)
            </h3>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Configure strictly TWO global Central Collection QR accounts visible across all batches under &ldquo;Central Collection — Available to Everyone&rdquo;. Disabling an account hides it from new submissions while preserving all history.
            </p>
          </div>
          <Globe className="w-5 h-5 text-[#34465D] shrink-0" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {([1, 2] as const).map((slot) => {
            const acc = centralAccounts.find((c) => c.slot_number === slot);
            const approvedTotal =
              slot === 1 ? metrics.ccAccount1Paise : metrics.ccAccount2Paise;
            return (
              <div
                key={slot}
                className="rounded-2xl border border-[#142238]/12 bg-[#F7F7F3]/75 p-5 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[#5F6B78]">
                      Central Slot {slot} · Order #{acc?.display_order ?? slot}
                    </span>
                    <h4 className="text-base font-semibold text-[#142238]">
                      {acc?.display_name ?? `CC Central Account ${slot}`}
                    </h4>
                    {acc?.upi_id && (
                      <p className="text-xs font-mono text-[#5F6B78]">{acc.upi_id}</p>
                    )}
                  </div>
                  <StatusBadge
                    tone={acc?.is_active ? 'approved' : 'rejected'}
                    label={acc?.is_active ? 'Active' : 'Inactive'}
                  />
                </div>

                <div className="flex items-center gap-4">
                  {ccQrUrls[slot] ? (
                    <img
                      src={ccQrUrls[slot]}
                      alt={`CC Central Account ${slot} QR`}
                      className="w-24 h-24 rounded-xl bg-white object-contain p-1.5 border border-[#142238]/15"
                    />
                  ) : (
                    <div className="w-24 h-24 rounded-xl bg-white border border-dashed border-[#142238]/20 flex items-center justify-center text-[10px] text-[#5F6B78] text-center p-2">
                      No CC QR Uploaded
                    </div>
                  )}
                  <div className="text-xs space-y-1 flex-1">
                    <p className="text-[#5F6B78]">{acc?.description || 'Central Mess Committee QR account.'}</p>
                    <p className="font-medium text-[#245235] tabular-nums pt-1">
                      Approved Collected: {formatINR(approvedTotal)}
                    </p>
                  </div>
                </div>

                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => openSlotEditor(slot)}
                >
                  <ShieldCheck className="w-3.5 h-3.5 mr-1.5" />
                  Configure CC Account {slot}
                </Button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Dedicated CC Collections Report */}
      <div className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h4 className="text-base font-semibold text-[#142238]">
              CC — Central Collection Report
            </h4>
            <p className="text-xs text-[#5F6B78]">
              Separate audit &amp; financial breakdown for CC Central Account 1 &amp; Account 2 submissions (distinct from Batch Representative collections).
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={handleExportCcCsv}>
              <Download className="w-3.5 h-3.5 mr-1.5" />
              Export CC CSV
            </Button>
            <Button size="sm" variant="secondary" onClick={handleExportCcExcel}>
              <FileSpreadsheet className="w-3.5 h-3.5 mr-1.5" />
              Export CC Excel
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3 text-xs">
          <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10">
            <span className="text-[#5F6B78] block">Account 1 Approved</span>
            <strong className="font-editorial text-lg text-[#142238] tabular-nums">
              {formatINR(metrics.ccAccount1Paise)}
            </strong>
          </div>
          <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10">
            <span className="text-[#5F6B78] block">Account 2 Approved</span>
            <strong className="font-editorial text-lg text-[#142238] tabular-nums">
              {formatINR(metrics.ccAccount2Paise)}
            </strong>
          </div>
          <div className="p-3 rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/60">
            <span className="text-[#245235] block">Approved CC Total</span>
            <strong className="font-editorial text-lg text-[#245235] tabular-nums">
              {formatINR(metrics.ccCollectionsPaise)}
            </strong>
          </div>
          <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10">
            <span className="text-[#5F6B78] block">Total CC Submissions</span>
            <strong className="font-editorial text-lg text-[#142238] tabular-nums">
              {metrics.ccTotalSubmissions}
            </strong>
          </div>
          <div className="p-3 rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60">
            <span className="text-[#6F5524] block">Pending Verification</span>
            <strong className="font-editorial text-lg text-[#6F5524] tabular-nums">
              {metrics.ccPendingCount}
            </strong>
          </div>
          <div className="p-3 rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25">
            <span className="text-[#9E342D] block">Rejected</span>
            <strong className="font-editorial text-lg text-[#9E342D] tabular-nums">
              {metrics.ccRejectedCount}
            </strong>
          </div>
        </div>

        {/* CC Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs">
          <input
            type="date"
            aria-label="Filter CC by date"
            value={ccDateFilter}
            onChange={(e) => setCcDateFilter(e.target.value)}
            className="h-9 px-3 rounded-lg bg-white border border-[#142238]/14 text-[#202A36]"
          />
          <Select
            compact
            value={ccBatchFilter}
            onChange={(e) => setCcBatchFilter(e.target.value)}
          >
            <option value="all">All Batches</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
          <Select
            compact
            value={ccAccountFilter}
            onChange={(e) => setCcAccountFilter(e.target.value)}
          >
            <option value="all">All CC Accounts</option>
            {centralAccounts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.display_name} (Slot {c.slot_number})
              </option>
            ))}
          </Select>
          <input
            type="text"
            aria-label="Search student or registration number"
            placeholder="Search student or reg no..."
            value={ccStudentQuery}
            onChange={(e) => setCcStudentQuery(e.target.value)}
            className="h-9 px-3 rounded-lg bg-white border border-[#142238]/14 text-xs text-[#202A36] placeholder:text-[#5F6B78]/70 focus:outline-none focus:ring-2 focus:ring-[#142238]/20"
          />
        </div>

        {ccReportRows.length === 0 ? (
          <EmptyState
            icon={<UserCheck className="w-5 h-5" />}
            title="No CC — Central Collection submissions"
            description="Student submissions paid via Central Account 1 or Central Account 2 appear here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                  <th className="py-2 px-3">Student &amp; Reg No</th>
                  <th className="py-2 px-3">Batch</th>
                  <th className="py-2 px-3">CC Account</th>
                  <th className="py-2 px-3">Fee Category</th>
                  <th className="py-2 px-3">Amount</th>
                  <th className="py-2 px-3">UTR Number</th>
                  <th className="py-2 px-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#142238]/8">
                {ccReportRows.map((r) => (
                  <tr key={r.paymentId}>
                    <td className="py-2 px-3">
                      <div className="font-medium text-[#142238]">{r.studentName}</div>
                      <div className="text-[11px] font-mono text-[#5F6B78]">{r.registrationNumber}</div>
                    </td>
                    <td className="py-2 px-3 text-[#5F6B78]">{r.batch}</td>
                    <td className="py-2 px-3 text-[#142238] font-medium">{r.representativeName}</td>
                    <td className="py-2 px-3">{r.feeCategory}</td>
                    <td className="py-2 px-3 font-semibold tabular-nums text-[#142238]">
                      {formatINR(r.amountPaise)}
                    </td>
                    <td className="py-2 px-3 font-mono">{r.utrNumber}</td>
                    <td className="py-2 px-3">
                      <StatusBadge
                        tone={
                          r.rawStatus === 'verified'
                            ? 'approved'
                            : r.rawStatus === 'rejected'
                            ? 'rejected'
                            : 'pending'
                        }
                        label={r.verificationStatus}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* CC Account Editor Modal */}
      <Modal
        open={editingSlot !== null}
        onClose={() => !saving && setEditingSlot(null)}
        title={`Configure CC Central Account ${editingSlot ?? ''}`}
        subtitle="Visible across all batches when active."
      >
        {editingSlot !== null && (
          <form onSubmit={handleSaveSlot} className="space-y-3.5 text-xs">
            <Input
              label="Account Display Name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              required
            />
            <Input
              label="UPI ID (Optional)"
              placeholder="mess.central@sbi"
              value={upiId}
              onChange={(e) => setUpiId(e.target.value)}
            />
            <Textarea
              id="cc-account-desc"
              label="Account Description"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
              <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 space-y-1.5">
                <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-[#142238]/15 font-medium text-[#142238] cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{uploading ? 'Uploading…' : 'Upload CC QR Code'}</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleUploadCcQr}
                    className="hidden"
                  />
                </label>
                {qrPath && (
                  <p className="text-[11px] text-[#245235]">Uploaded: {qrPath.split('/').pop()}</p>
                )}
              </div>
              <Input
                label="Display Order"
                type="number"
                min={1}
                max={10}
                value={displayOrder}
                onChange={(e) => setDisplayOrder(e.target.value)}
              />
            </div>
            <label className="flex items-start gap-2 cursor-pointer p-2.5 rounded-xl bg-[#F7F7F3] border border-[#142238]/12">
              <input
                type="checkbox"
                checked={ccConfirmVerified}
                onChange={(e) => setCcConfirmVerified(e.target.checked)}
                className="mt-0.5"
              />
              <span className="font-medium text-[#142238] leading-snug">
                I confirm this CC Central Collection UPI ID and QR belong to an authorized committee account.
              </span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
              />
              <span className="font-medium text-[#142238]">
                Active (visible under Central Collection — Available to Everyone)
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" type="button" onClick={() => setEditingSlot(null)}>
                Cancel
              </Button>
              <Button type="submit" loading={saving}>
                Save Central Account
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};
