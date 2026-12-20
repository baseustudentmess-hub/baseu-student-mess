import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Camera,
  CheckCircle2,
  ChefHat,
  Copy,
  Download,
  Maximize2,
  Minimize2,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Share2,
  UserCheck,
  UtensilsCrossed,
  XCircle,
} from 'lucide-react';
import { Button, Input, Select, StatusBadge, useToast } from '../design-system';
import { COMMITTEE_NAME, formatINR } from '../domain/finance';
import { formatDietaryLabel, formatMealCategoryLabel } from '../domain/addon';
import { generateQrDataUrl, generateQrSvgString } from '../utils/qrCode';
import jsQR from 'jsqr';
import {
  archiveAddonDishAdmin,
  collectAddonTicketStaff,
  fetchAddonDishesAdmin,
  fetchAddonKitchenSummaryStaff,
  fetchApprovedFacultyAdmin,
  resolveAddonPaymentExceptionAdmin,
  updateAddonPaymentSettingsAdmin,
  upsertAddonDishAdmin,
  upsertApprovedFacultyAdmin,
  verifyManualUpiAddonPaymentAdmin,
} from '../services/addonService';
import type {
  AddonDishRecord,
  AddonKitchenSummaryDish,
  AddonPaymentMode,
  AddonPaymentRecord,
  ApprovedFacultyRecord,
} from '../types/addon';

export const PERMANENT_PRODUCTION_ADDON_URL = 'https://baseu-student-mess.vercel.app/addons';

interface DishLibraryPanelProps {
  onSelectDishForListing?: (dish: AddonDishRecord) => void;
}

export const AddonDishLibraryPanel: React.FC<DishLibraryPanelProps> = () => {
  const { showToast } = useToast();
  const [dishes, setDishes] = useState<AddonDishRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dishName, setDishName] = useState('');
  const [description, setDescription] = useState('');
  const [allergens, setAllergens] = useState('');
  const [portionSize, setPortionSize] = useState('1 plate');
  const [unitOfSale, setUnitOfSale] = useState('plate');
  const [dietary, setDietary] = useState<'veg' | 'non_veg' | 'egg'>('veg');
  const [priceRupees, setPriceRupees] = useState('80');

  const [faculty, setFaculty] = useState<ApprovedFacultyRecord[]>([]);
  const [facName, setFacName] = useState('');
  const [facCode, setFacCode] = useState('');
  const [facDept, setFacDept] = useState('');
  const [facEmail, setFacEmail] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [d, f] = await Promise.all([fetchAddonDishesAdmin(), fetchApprovedFacultyAdmin()]);
      setDishes(d);
      setFaculty(f);
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Unable to load library',
        description: err instanceof Error ? err.message : 'Ensure migration 0021 is applied.',
      });
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveDish = async (e: React.FormEvent) => {
    e.preventDefault();
    const paise = Math.round(Number(priceRupees) * 100);
    if (!dishName.trim() || !Number.isFinite(paise) || paise <= 0) {
      showToast({ tone: 'warning', title: 'Invalid dish details', description: 'Enter dish name and positive price.' });
      return;
    }
    setSaving(true);
    try {
      await upsertAddonDishAdmin({
        dishName,
        description,
        allergens,
        portionSize,
        unitOfSale,
        dietaryCategory: dietary,
        defaultPricePaise: paise,
      });
      setDishName('');
      setDescription('');
      setAllergens('');
      showToast({ tone: 'success', title: 'Dish saved to library' });
      await loadAll();
    } catch (err) {
      showToast({ tone: 'warning', title: 'Could not save dish', description: err instanceof Error ? err.message : 'Retry.' });
    } finally {
      setSaving(false);
    }
  };

  const handleArchiveToggle = async (d: AddonDishRecord) => {
    try {
      await archiveAddonDishAdmin(d.id, d.is_active);
      showToast({ tone: 'info', title: d.is_active ? 'Dish archived' : 'Dish restored' });
      await loadAll();
    } catch (err) {
      showToast({ tone: 'warning', title: 'Action failed', description: err instanceof Error ? err.message : 'Retry.' });
    }
  };

  const handleSaveFaculty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!facName.trim() || !facCode.trim()) return;
    setSaving(true);
    try {
      await upsertApprovedFacultyAdmin({
        fullName: facName,
        facultyCode: facCode,
        department: facDept,
        universityEmail: facEmail,
        isActive: true,
      });
      setFacName('');
      setFacCode('');
      setFacDept('');
      setFacEmail('');
      showToast({ tone: 'success', title: 'Faculty member added to verified directory' });
      await loadAll();
    } catch (err) {
      showToast({ tone: 'warning', title: 'Could not save faculty', description: err instanceof Error ? err.message : 'Retry.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-[#142238]/10 rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#142238] flex items-center gap-2">
              <UtensilsCrossed className="w-4 h-4" />
              Reusable Dish Library
            </h3>
            <p className="text-xs text-[#5F6B78]">
              Create reusable dish templates once and schedule them across any future serving date.
            </p>
          </div>
          <Button variant="secondary" size="sm" loading={loading} onClick={() => void loadAll()} leftIcon={<RefreshCw className="w-3.5 h-3.5" />}>
            Refresh
          </Button>
        </div>

        <form onSubmit={handleSaveDish} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-[#F7F7F3] p-4 rounded-xl border border-[#142238]/8">
          <Input label="Dish Name" value={dishName} onChange={(e) => setDishName(e.target.value)} placeholder="e.g., Paneer Butter Masala" />
          <Select label="Dietary" value={dietary} onChange={(e) => setDietary(e.target.value as 'veg' | 'non_veg' | 'egg')}>
            <option value="veg">Vegetarian</option>
            <option value="egg">Egg</option>
            <option value="non_veg">Non-Vegetarian</option>
          </Select>
          <Input label="Default Price (₹)" type="number" min="1" step="1" value={priceRupees} onChange={(e) => setPriceRupees(e.target.value)} />
          <Input label="Portion Size" value={portionSize} onChange={(e) => setPortionSize(e.target.value)} placeholder="1 plate / 250 ml" />
          <Input label="Unit of Sale" value={unitOfSale} onChange={(e) => setUnitOfSale(e.target.value)} placeholder="plate" />
          <Input label="Allergens (optional)" value={allergens} onChange={(e) => setAllergens(e.target.value)} placeholder="Dairy, nuts..." />
          <div className="sm:col-span-2">
            <Input label="Description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Short customer-facing description" />
          </div>
          <div className="sm:col-span-2 lg:col-span-4 flex justify-end">
            <Button type="submit" variant="primary" size="sm" loading={saving} leftIcon={<Plus className="w-3.5 h-3.5" />}>
              Add Dish to Library
            </Button>
          </div>
        </form>

        <div className="rounded-xl border border-[#142238]/10 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#F7F7F3] text-[#5F6B78]">
              <tr>
                <th className="px-3.5 py-2">Dish</th>
                <th className="px-3.5 py-2">Dietary</th>
                <th className="px-3.5 py-2">Portion</th>
                <th className="px-3.5 py-2 text-right">Default Price</th>
                <th className="px-3.5 py-2">Status</th>
                <th className="px-3.5 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#142238]/8">
              {dishes.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3.5 py-6 text-center text-[#5F6B78]">
                    No library dishes created yet.
                  </td>
                </tr>
              ) : (
                dishes.map((d) => (
                  <tr key={d.id}>
                    <td className="px-3.5 py-2">
                      <div className="font-medium text-[#142238]">{d.dish_name}</div>
                      {d.allergens && <div className="text-[10px] text-[#8A6D3B]">Allergens: {d.allergens}</div>}
                    </td>
                    <td className="px-3.5 py-2">{formatDietaryLabel(d.dietary_category)}</td>
                    <td className="px-3.5 py-2 text-[#5F6B78]">{d.portion_size} ({d.unit_of_sale})</td>
                    <td className="px-3.5 py-2 text-right tabular-nums font-medium">{formatINR(d.default_price_paise)}</td>
                    <td className="px-3.5 py-2">
                      <StatusBadge tone={d.is_active ? 'approved' : 'rejected'} label={d.is_active ? 'Active' : 'Archived'} />
                    </td>
                    <td className="px-3.5 py-2 text-right">
                      <Button variant="secondary" size="sm" onClick={() => void handleArchiveToggle(d)} leftIcon={<Archive className="w-3 h-3" />}>
                        {d.is_active ? 'Archive' : 'Restore'}
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Approved Faculty Directory */}
      <div className="bg-white border border-[#142238]/10 rounded-2xl p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-[#142238] flex items-center gap-2">
            <UserCheck className="w-4 h-4" />
            Approved Faculty Directory (Public Teacher Verification)
          </h3>
          <p className="text-xs text-[#5F6B78]">
            Unauthenticated visitors selecting &ldquo;Teacher&rdquo; must match an active faculty identifier here. This directory is never publicly searchable.
          </p>
        </div>
        <form onSubmit={handleSaveFaculty} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-[#F7F7F3] p-4 rounded-xl border border-[#142238]/8">
          <Input label="Full Name" value={facName} onChange={(e) => setFacName(e.target.value)} placeholder="Dr. Full Name" />
          <Input label="Faculty Code" value={facCode} onChange={(e) => setFacCode(e.target.value)} placeholder="FAC-ECON-01" />
          <Input label="Department" value={facDept} onChange={(e) => setFacDept(e.target.value)} placeholder="Economics" />
          <Input label="Email (optional)" value={facEmail} onChange={(e) => setFacEmail(e.target.value)} placeholder="faculty@university" />
          <div className="sm:col-span-2 lg:col-span-4 flex justify-end">
            <Button type="submit" variant="primary" size="sm" loading={saving}>Add Verified Faculty</Button>
          </div>
        </form>
        <div className="rounded-xl border border-[#142238]/10 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#F7F7F3] text-[#5F6B78]">
              <tr>
                <th className="px-3.5 py-2">Faculty Code</th>
                <th className="px-3.5 py-2">Name</th>
                <th className="px-3.5 py-2">Department</th>
                <th className="px-3.5 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#142238]/8">
              {faculty.length === 0 ? (
                <tr><td colSpan={4} className="px-3.5 py-5 text-center text-[#5F6B78]">No approved faculty entries yet.</td></tr>
              ) : (
                faculty.map((f) => (
                  <tr key={f.id}>
                    <td className="px-3.5 py-2 font-mono text-[#142238]">{f.faculty_code}</td>
                    <td className="px-3.5 py-2 font-medium">{f.full_name}</td>
                    <td className="px-3.5 py-2 text-[#5F6B78]">{f.department || '—'}</td>
                    <td className="px-3.5 py-2">
                      <StatusBadge tone={f.is_active ? 'approved' : 'rejected'} label={f.is_active ? 'Active' : 'Inactive'} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

interface PaymentVerificationPanelProps {
  payments: AddonPaymentRecord[];
  onRefresh: () => Promise<void>;
}

export const AddonPaymentVerificationPanel: React.FC<PaymentVerificationPanelProps> = ({ payments, onRefresh }) => {
  const { showToast } = useToast();
  const [paymentMode, setPaymentMode] = useState<AddonPaymentMode>('neither');
  const [recipientName, setRecipientName] = useState('');
  const [upiId, setUpiId] = useState('');
  const [instructions, setInstructions] = useState('');
  const [bookingCloseIst, setBookingCloseIst] = useState('19:30:00');
  const [rejectReason, setRejectReason] = useState('');
  const [exceptionNote, setExceptionNote] = useState('');
  const [refundRef, setRefundRef] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const pendingOrException = payments.filter((p) => {
    const s = String(p.payment_status);
    return s === 'pending_verification' || s === 'late_conflict' || p.exception_status === 'open';
  });

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      await updateAddonPaymentSettingsAdmin({
        paymentMode,
        upiRecipientName: recipientName,
        upiId,
        paymentInstructions: instructions,
        defaultBookingCloseIst: bookingCloseIst,
      });
      showToast({ tone: 'success', title: 'Add-on payment settings updated' });
      await onRefresh();
    } catch (err) {
      showToast({ tone: 'warning', title: 'Update failed', description: err instanceof Error ? err.message : 'Retry.' });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleVerify = async (p: AddonPaymentRecord, decision: 'verify' | 'reject') => {
    if (decision === 'reject' && rejectReason.trim().length < 3) {
      showToast({ tone: 'warning', title: 'Reason required', description: 'Enter at least 3 characters in Rejection Reason.' });
      return;
    }
    setBusyId(p.id);
    try {
      const res = await verifyManualUpiAddonPaymentAdmin({
        paymentId: p.id,
        decision,
        receivedAmountPaise: p.amount_paise,
        rejectionReason: decision === 'reject' ? rejectReason : undefined,
      });
      if (res.status === 'exception') {
        showToast({
          tone: 'warning',
          title: `Payment exception flagged (${res.exception_type})`,
          description: 'Evidence preserved; no QR ticket issued until resolved.',
        });
      } else {
        showToast({
          tone: 'success',
          title: decision === 'verify' ? 'Payment verified & QR issued' : 'Payment rejected',
          description: res.ticket_code ? `Ticket: ${res.ticket_code}` : undefined,
        });
      }
      setRejectReason('');
      await onRefresh();
    } catch (err) {
      showToast({ tone: 'warning', title: 'Verification failed', description: err instanceof Error ? err.message : 'Retry.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleResolveException = async (
    p: AddonPaymentRecord,
    resolution: 'increase_stock_and_fulfil' | 'mark_refund_completed' | 'dismiss_with_note'
  ) => {
    if (exceptionNote.trim().length < 5) {
      showToast({ tone: 'warning', title: 'Resolution note required', description: 'Enter at least 5 characters before resolving an exception.' });
      return;
    }
    setBusyId(p.id);
    try {
      const res = await resolveAddonPaymentExceptionAdmin({
        paymentId: p.id,
        resolution,
        note: exceptionNote,
        refundRef: resolution === 'mark_refund_completed' ? refundRef : undefined,
      });
      showToast({
        tone: 'success',
        title: `Exception resolved (${res.status.replace(/_/g, ' ')})`,
        description: res.ticket_code ? `Issued QR ticket ${res.ticket_code}` : undefined,
      });
      setExceptionNote('');
      setRefundRef('');
      await onRefresh();
    } catch (err) {
      showToast({ tone: 'warning', title: 'Resolution failed', description: err instanceof Error ? err.message : 'Retry.' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-[#142238]/10 rounded-2xl p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-[#142238]">Admin-Controlled Add-on Payment Modes</h3>
          <p className="text-xs text-[#5F6B78]">
            Choose whether ordering uses Gateway Only, Manual UPI QR Only, Both, or Neither. Gateways remain inactive until explicitly configured.
          </p>
        </div>
        <form onSubmit={handleSaveSettings} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <Select label="Active Payment Mode" value={paymentMode} onChange={(e) => setPaymentMode(e.target.value as AddonPaymentMode)}>
            <option value="neither">Neither (Temporarily Disabled)</option>
            <option value="manual_upi_only">Manual UPI QR Only</option>
            <option value="gateway_only">Online Payment Gateway Only</option>
            <option value="both">Both Gateway &amp; Manual UPI</option>
          </Select>
          <Input label="Approved UPI Recipient Name" value={recipientName} onChange={(e) => setRecipientName(e.target.value)} placeholder="BASEU Mess Add-ons" />
          <Input label="Approved Add-on UPI ID" value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="account@bank" />
          <Input label="Default Booking Close (IST)" value={bookingCloseIst} onChange={(e) => setBookingCloseIst(e.target.value)} placeholder="19:30:00" />
          <div className="sm:col-span-2">
            <Input label="Manual UPI Instructions" value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Pay exact amount and enter UTR. Submission is not confirmation." />
          </div>
          <div className="sm:col-span-2 lg:col-span-3 flex justify-end">
            <Button type="submit" variant="primary" size="sm" loading={savingSettings}>Save Payment Settings</Button>
          </div>
        </form>
      </div>

      <div className="bg-white border border-[#142238]/10 rounded-2xl p-5 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <Input label="Rejection Reason (for pending)" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Required when rejecting" />
          <Input label="Exception Resolution Note (min 5 chars)" value={exceptionNote} onChange={(e) => setExceptionNote(e.target.value)} placeholder="Audit note for fulfil / refund / dismiss" />
          <Input label="Refund Reference (optional)" value={refundRef} onChange={(e) => setRefundRef(e.target.value)} placeholder="Bank/UPI refund ref" />
        </div>
        {pendingOrException.length === 0 ? (
          <p className="text-xs text-[#5F6B78] py-4 text-center">No pending manual UPI payments or late-payment exceptions.</p>
        ) : (
          <div className="rounded-xl border border-[#142238]/10 overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#F7F7F3] text-[#5F6B78]">
                <tr>
                  <th className="px-3.5 py-2">Payment / UTR</th>
                  <th className="px-3.5 py-2">Status / Exception</th>
                  <th className="px-3.5 py-2 text-right">Amount</th>
                  <th className="px-3.5 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#142238]/8">
                {pendingOrException.map((p) => (
                  <tr key={p.id}>
                    <td className="px-3.5 py-2">
                      <div className="font-mono text-[11px]">{p.id.slice(0, 8)}</div>
                      {p.upi_utr && <div className="text-[10px] text-[#5F6B78] font-mono">UTR: {p.upi_utr}</div>}
                    </td>
                    <td className="px-3.5 py-2 space-y-0.5">
                      <StatusBadge tone={p.payment_status === 'late_conflict' ? 'rejected' : 'pending'} label={p.payment_status.replace(/_/g, ' ')} />
                      {p.exception_status === 'open' && (
                        <div className="text-[10px] text-[#8C2D2D]">{p.exception_type?.replace(/_/g, ' ')}{p.exception_note ? ` — ${p.exception_note}` : ''}</div>
                      )}
                    </td>
                    <td className="px-3.5 py-2 text-right tabular-nums font-medium">{formatINR(p.amount_paise)}</td>
                    <td className="px-3.5 py-2 text-right space-x-1.5 whitespace-nowrap">
                      {p.exception_status === 'open' ? (
                        <>
                          <Button size="sm" variant="primary" loading={busyId === p.id} onClick={() => void handleResolveException(p, 'increase_stock_and_fulfil')}>
                            Add Stock &amp; Fulfil
                          </Button>
                          <Button size="sm" variant="secondary" loading={busyId === p.id} onClick={() => void handleResolveException(p, 'mark_refund_completed')}>
                            Mark Refunded
                          </Button>
                          <Button size="sm" variant="reject" loading={busyId === p.id} onClick={() => void handleResolveException(p, 'dismiss_with_note')}>
                            Dismiss
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button size="sm" variant="primary" loading={busyId === p.id} onClick={() => void handleVerify(p, 'verify')}>
                            Verify &amp; Issue QR
                          </Button>
                          <Button size="sm" variant="reject" loading={busyId === p.id} onClick={() => void handleVerify(p, 'reject')}>
                            Reject
                          </Button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export const AddonQrCollectionScannerPanel: React.FC = () => {
  const { showToast } = useToast();
  const [tokenInput, setTokenInput] = useState('');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraNote, setCameraNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanState, setScanState] = useState<{
    tone: 'green' | 'red' | 'amber';
    title: string;
    detail: string;
  } | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const inFlightRef = useRef(false);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => () => stopCamera(), [stopCamera]);

  const handleRedeem = useCallback(
    async (lookup: string, mode: 'qr_scan' | 'manual_search') => {
      const cleaned = lookup.trim();
      if (!cleaned || inFlightRef.current) return;
      inFlightRef.current = true;
      setBusy(true);
      try {
        const res = await collectAddonTicketStaff({ ticketLookup: cleaned, mode });
        const summaryItems = (res.ticket.items_summary ?? [])
          .map((it) => `${it.quantity}× ${it.dish_name}`)
          .join(', ');
        setScanState({
          tone: 'green',
          title: 'VALID COLLECTION RECORDED',
          detail: `${res.holder?.full_name ?? 'Resident'} — ${summaryItems || res.ticket.ticket_code} (${res.ticket.ticket_code})`,
        });
        setTokenInput('');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to redeem ticket.';
        const isWindow = /window/i.test(msg);
        setScanState({
          tone: isWindow ? 'amber' : 'red',
          title: /already collected/i.test(msg)
            ? 'ALREADY COLLECTED — REJECTED'
            : isWindow
            ? 'OUTSIDE COLLECTION WINDOW'
            : 'INVALID OR REJECTED TICKET',
          detail: msg,
        });
      } finally {
        setBusy(false);
        inFlightRef.current = false;
      }
    },
    []
  );

  const handleImageFileDecode = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(imageData.data, imageData.width, imageData.height);
        if (code?.data) {
          void handleRedeem(code.data, 'qr_scan');
        } else {
          setCameraNote('Could not decode a QR code from that image. Try a clearer photo or paste the token.');
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const startCamera = async () => {
    setCameraNote(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraNote('Camera API unavailable in this browser. Upload a QR screenshot, use a USB scanner, or paste the token.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
      const tick = () => {
        if (!streamRef.current || !videoRef.current || !canvasRef.current) return;
        const video = videoRef.current;
        if (video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth > 0) {
          const canvas = canvasRef.current;
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const hit = jsQR(imgData.data, imgData.width, imgData.height);
            if (hit?.data && !inFlightRef.current) {
              stopCamera();
              void handleRedeem(hit.data, 'qr_scan');
              return;
            }
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    } catch {
      setCameraNote('Camera permission denied or unavailable. Use QR image upload, USB scanner, or manual token lookup.');
      showToast({ tone: 'info', title: 'Camera unavailable', description: 'Use image upload or manual lookup fallback.' });
    }
  };

  return (
    <div className="bg-white border border-[#142238]/10 rounded-2xl p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-[#142238] flex items-center gap-2">
            <QrCode className="w-4 h-4" />
            Atomic QR Collection Scanner
          </h3>
          <p className="text-xs text-[#5F6B78]">
            Valid scans automatically record collection atomically (no separate &ldquo;Delivered&rdquo; button). Duplicate scans are blocked immediately.
          </p>
        </div>
        <Button
          variant={cameraActive ? 'secondary' : 'primary'}
          size="sm"
          onClick={() => (cameraActive ? stopCamera() : void startCamera())}
          leftIcon={<Camera className="w-3.5 h-3.5" />}
        >
          {cameraActive ? 'Stop Camera' : 'Start Camera'}
        </Button>
      </div>

      <canvas ref={canvasRef} className="hidden" />
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[#142238]/15 bg-[#F7F7F3] text-[#142238] cursor-pointer hover:bg-white">
          <span>Decode QR Image (Fallback)</span>
          <input type="file" accept="image/*" onChange={handleImageFileDecode} className="sr-only" />
        </label>
        <span className="text-[11px] text-[#5F6B78]">Cross-browser decoding powered by client-side jsQR (Android Chrome, iOS Safari, Firefox, Desktop).</span>
      </div>
      {cameraActive && (
        <div className="rounded-xl overflow-hidden border border-[#142238]/15 bg-[#142238] max-w-md">
          <video ref={videoRef} playsInline muted className="w-full h-64 object-cover" />
        </div>
      )}

      {cameraNote && (
        <div className="rounded-xl bg-[#FBF7EE] border border-[#C8AD7F]/50 p-3 text-xs text-[#6B5427]">
          {cameraNote}
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleRedeem(tokenInput, 'manual_search');
        }}
        className="flex flex-col sm:flex-row sm:items-end gap-3"
      >
        <div className="flex-1">
          <Input
            label="QR Token / Ticket Code / Order Reference (USB Scanner or Fallback)"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="Scan or paste TKT-XXXXXX / opaque QR token..."
          />
        </div>
        <Button type="submit" variant="primary" size="sm" loading={busy}>
          Scan &amp; Record Collection
        </Button>
      </form>

      {scanState && (
        <div
          role="status"
          className={`rounded-2xl p-5 border flex items-start gap-3 ${
            scanState.tone === 'green'
              ? 'bg-[#EEF4EF] border-[#9DBBA5] text-[#1D4A2E]'
              : scanState.tone === 'amber'
              ? 'bg-[#FBF7EE] border-[#C8AD7F] text-[#6B5427]'
              : 'bg-[#FDF2F2] border-[#D98282] text-[#8C2D2D]'
          }`}
        >
          {scanState.tone === 'green' ? (
            <CheckCircle2 className="w-6 h-6 shrink-0" />
          ) : scanState.tone === 'amber' ? (
            <AlertTriangle className="w-6 h-6 shrink-0" />
          ) : (
            <XCircle className="w-6 h-6 shrink-0" />
          )}
          <div>
            <div className="text-sm font-bold tracking-wide">{scanState.title}</div>
            <div className="text-xs mt-1">{scanState.detail}</div>
          </div>
        </div>
      )}
    </div>
  );
};

export const AddonKitchenPrepPanel: React.FC = () => {
  const { showToast } = useToast();
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dishes, setDishes] = useState<AddonKitchenSummaryDish[]>([]);
  const [fullscreen, setFullscreen] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (d: string) => {
    setLoading(true);
    try {
      const res = await fetchAddonKitchenSummaryStaff(d);
      setDishes(res.dishes ?? []);
    } catch (err) {
      showToast({ tone: 'warning', title: 'Could not load kitchen summary', description: err instanceof Error ? err.message : 'Retry.' });
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load(date);
  }, [date, load]);

  return (
    <div className={fullscreen ? 'fixed inset-0 z-50 bg-[#F7F7F3] p-6 overflow-y-auto space-y-5' : 'bg-white border border-[#142238]/10 rounded-2xl p-5 space-y-4'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className={`font-semibold text-[#142238] flex items-center gap-2 ${fullscreen ? 'text-2xl' : 'text-sm'}`}>
            <ChefHat className={fullscreen ? 'w-6 h-6' : 'w-4 h-4'} />
            Kitchen Preparation Mode
          </h3>
          <p className="text-xs text-[#5F6B78]">Operational quantities only — zero payment screenshots or financial PII exposed.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-40">
            <Input label="Serving Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <Button variant="secondary" size="sm" loading={loading} onClick={() => void load(date)} leftIcon={<RefreshCw className="w-3.5 h-3.5" />}>
            Refresh
          </Button>
          <Button variant="primary" size="sm" onClick={() => setFullscreen((v) => !v)} leftIcon={fullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}>
            {fullscreen ? 'Exit Full Screen' : 'Full Screen'}
          </Button>
        </div>
      </div>

      {dishes.length === 0 ? (
        <p className="text-sm text-[#5F6B78] py-8 text-center">No active add-on dishes scheduled for {date}.</p>
      ) : (
        <div className={`grid gap-4 ${fullscreen ? 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3' : 'grid-cols-1 sm:grid-cols-2'}`}>
          {dishes.map((d) => (
            <div key={d.listing_id} className="rounded-2xl bg-[#F7F7F3] border border-[#142238]/12 p-5 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h4 className={`font-semibold text-[#142238] ${fullscreen ? 'text-xl' : 'text-base'}`}>{d.dish_name}</h4>
                  <p className="text-xs text-[#5F6B78]">{formatMealCategoryLabel(d.meal_category)} · {d.portion_size}</p>
                </div>
                <StatusBadge tone="approved" label={formatDietaryLabel(d.dietary_category)} />
              </div>
              <div className="grid grid-cols-2 gap-2 text-center">
                <div className="rounded-xl bg-white p-2.5 border border-[#142238]/8">
                  <div className="text-[10px] text-[#5F6B78]">Required Prep</div>
                  <div className={`font-bold tabular-nums text-[#142238] ${fullscreen ? 'text-3xl' : 'text-xl'}`}>{d.confirmed_qty}</div>
                </div>
                <div className="rounded-xl bg-white p-2.5 border border-[#142238]/8">
                  <div className="text-[10px] text-[#5F6B78]">Collected</div>
                  <div className={`font-bold tabular-nums text-[#245235] ${fullscreen ? 'text-3xl' : 'text-xl'}`}>{d.collected_qty}</div>
                </div>
                <div className="rounded-xl bg-white p-2.5 border border-[#142238]/8">
                  <div className="text-[10px] text-[#5F6B78]">Uncollected</div>
                  <div className={`font-bold tabular-nums text-[#8A6D3B] ${fullscreen ? 'text-2xl' : 'text-lg'}`}>{Math.max(0, d.confirmed_qty - d.collected_qty)}</div>
                </div>
                <div className="rounded-xl bg-white p-2.5 border border-[#142238]/8">
                  <div className="text-[10px] text-[#5F6B78]">Held / Left</div>
                  <div className={`font-bold tabular-nums text-[#34465D] ${fullscreen ? 'text-2xl' : 'text-lg'}`}>{d.held_qty} / {d.remaining_stock}</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const AddonReceptionQrPosterPanel: React.FC = () => {
  const { showToast } = useToast();
  const qrDataUrl = generateQrDataUrl(PERMANENT_PRODUCTION_ADDON_URL, 320);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(PERMANENT_PRODUCTION_ADDON_URL);
      showToast({ tone: 'success', title: 'Permanent URL copied' });
    } catch {
      showToast({ tone: 'info', title: 'Copy URL manually', description: PERMANENT_PRODUCTION_ADDON_URL });
    }
  };

  const handleShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `${COMMITTEE_NAME} — Add-ons`,
          text: 'Order special mess add-ons using the permanent BASEU link:',
          url: PERMANENT_PRODUCTION_ADDON_URL,
        });
      } catch {
        // cancelled
      }
    } else {
      await handleCopy();
    }
  };

  const handleDownloadSvg = () => {
    const svg = generateQrSvgString(PERMANENT_PRODUCTION_ADDON_URL, 512);
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'baseu-addons-reception-qr.svg';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadPng = () => {
    const svg = generateQrSvgString(PERMANENT_PRODUCTION_ADDON_URL, 1024);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1024;
      canvas.height = 1024;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, 1024, 1024);
      ctx.drawImage(img, 0, 0, 1024, 1024);
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = 'baseu-addons-reception-qr.png';
      a.click();
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  };

  const handlePrintPoster = () => {
    const win = window.open('', '_blank', 'width=840,height=1120');
    if (!win) return;
    win.document.write(`<!doctype html><html><head><title>BASEU Reception Poster</title><style>
      @page { size: A4; margin: 16mm; }
      body { font-family: Inter, system-ui, sans-serif; color: #142238; background: #F7F7F3; margin: 0; padding: 36px; text-align: center; }
      .sheet { background: #fff; border: 2px solid #142238; border-radius: 24px; padding: 48px 36px; max-width: 680px; margin: auto; }
      .eyebrow { letter-spacing: 0.16em; text-transform: uppercase; font-size: 13px; color: #8A6D3B; font-weight: 600; }
      h1 { font-family: Georgia, serif; font-size: 46px; margin: 16px 0 12px; letter-spacing: 0.04em; }
      p { color: #5F6B78; font-size: 16px; line-height: 1.5; max-width: 500px; margin: 0 auto 28px; }
      .qr { display: inline-block; padding: 18px; border: 2px solid #142238; border-radius: 20px; background: #fff; }
      .url { margin-top: 22px; font-family: monospace; font-size: 15px; color: #142238; font-weight: 600; }
      .steps { margin-top: 28px; display: flex; justify-content: space-around; font-size: 13px; color: #34465D; border-top: 1px solid #e5e7eb; padding-top: 18px; }
    </style></head><body><div class="sheet">
      <div class="eyebrow">${COMMITTEE_NAME}</div>
      <h1>SCAN. ORDER. COLLECT.</h1>
      <p>Scan to explore today's special mess add-ons, place your order and collect your meal using your digital order QR.</p>
      <div class="qr"><img src="${qrDataUrl}" width="320" height="320" alt="BASEU Add-ons Reception QR"/></div>
      <div class="url">${PERMANENT_PRODUCTION_ADDON_URL}</div>
      <div class="steps"><div>1. Scan QR</div><div>2. Pick Dishes &amp; Pay</div><div>3. Show Digital QR Ticket</div></div>
    </div><script>window.onload=()=>window.print()</script></body></html>`);
    win.document.close();
  };

  return (
    <div className="bg-white border border-[#142238]/10 rounded-2xl p-6 flex flex-col md:flex-row items-center gap-6">
      <div className="p-4 bg-[#F7F7F3] border border-[#142238]/15 rounded-2xl shrink-0">
        <img src={qrDataUrl} alt="Permanent Reception Ordering QR" className="w-52 h-52" />
      </div>
      <div className="space-y-3 text-center md:text-left flex-1">
        <div className="text-[11px] uppercase tracking-[0.14em] text-[#8A6D3B] font-semibold">{COMMITTEE_NAME}</div>
        <h3 className="text-2xl font-editorial text-[#142238]">SCAN. ORDER. COLLECT.</h3>
        <p className="text-xs text-[#5F6B78] max-w-lg">
          This permanent reception QR never needs regeneration when dishes, prices, or dates change. Always points to the live public storefront.
        </p>
        <div className="font-mono text-xs bg-[#F7F7F3] px-3 py-2 rounded-lg border border-[#142238]/10 break-all">
          {PERMANENT_PRODUCTION_ADDON_URL}
        </div>
        <div className="flex flex-wrap justify-center md:justify-start gap-2 pt-1">
          <Button variant="primary" size="sm" onClick={handlePrintPoster} leftIcon={<Printer className="w-3.5 h-3.5" />}>
            Printable A4 Poster
          </Button>
          <Button variant="secondary" size="sm" onClick={handleDownloadPng} leftIcon={<Download className="w-3.5 h-3.5" />}>
            PNG
          </Button>
          <Button variant="secondary" size="sm" onClick={handleDownloadSvg} leftIcon={<Download className="w-3.5 h-3.5" />}>
            SVG
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void handleCopy()} leftIcon={<Copy className="w-3.5 h-3.5" />}>
            Copy Link
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void handleShare()} leftIcon={<Share2 className="w-3.5 h-3.5" />}>
            Share
          </Button>
        </div>
      </div>
    </div>
  );
};
