import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CalendarPlus,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  FileSpreadsheet,
  Gift,
  Link2,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Settings,
  ShieldAlert,
  Trash2,
  TrendingUp,
  Upload,
} from 'lucide-react';
import {
  AnimatedMoneyCounter,
  Button,
  EmptyState,
  Input,
  Modal,
  Select,
  StatusBadge,
  useToast,
} from '../design-system';
import {
  buildAddonCsvReport,
  buildServingListCsv,
  buildServingListSummary,
  computeAddonAnalytics,
  computeAddonStockState,
  evaluateAddonListingDeletion,
  formatCustomerCategoryLabel,
  formatDietaryLabel,
  formatMealCategoryLabel,
  formatOrderSourceLabel,
  isAddonOrderSuccessfullyPaid,
} from '../domain/addon';
import { generateQrDataUrl } from '../utils/qrCode';
import {
  AddonDishLibraryPanel,
  AddonKitchenPrepPanel,
  AddonPaymentVerificationPanel,
  AddonQrCollectionScannerPanel,
  AddonReceptionQrPosterPanel,
} from './AdminAddonOperationsSuite';
import { COMMITTEE_NAME, formatINR, formatShortDate } from '../domain/finance';
import {
  adjustAddonStockAdmin,
  associatePublicAddonOrderAdmin,
  cancelAddonListingAdmin,
  createAddonPaymentOrder,
  createComplimentaryAddonBookingAdmin,
  deleteAddonListingAdmin,
  dispatchAddonRemindersAdmin,
  proposeAddonDateChangeAdmin,
  resolveAddonPaymentOverrideAdmin,
  updateAddonSettingsAdmin,
  uploadAddonImageFile,
  upsertAddonListingsBulkAdmin,
  verifyAddonPaymentCallback,
  type AdminAddonPortalData,
} from '../services/addonService';
import type {
  AddonCustomerCategory,
  AddonDietaryCategory,
  AddonListingRecord,
  AddonListingStatus,
  AddonMealCategory,
  AddonPaymentRecord,
  AddonReceiptRecord,
  AddonReservationRecord,
} from '../types/addon';
import { downloadXlsxWorkbook } from '../utils/excelExport';
import { AddonReceiptModal } from './AddonTicketAndReceiptModal';

interface AdminAddonManagementViewProps {
  data: AdminAddonPortalData | null;
  onRefresh: () => Promise<void>;
}

function toLocalDateTimeInput(iso?: string | null, fallbackDate?: string, fallbackTime = '12:00'): string {
  if (iso) {
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) {
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
        d.getHours()
      )}:${pad(d.getMinutes())}`;
    }
  }
  const base = fallbackDate || new Date().toISOString().slice(0, 10);
  return `${base}T${fallbackTime}`;
}

function enumerateDatesInclusive(fromDate: string, toDate: string): string[] {
  if (!fromDate) return [];
  const endStr = toDate && toDate >= fromDate ? toDate : fromDate;
  const result: string[] = [];
  let cursor = new Date(`${fromDate}T00:00:00Z`);
  const end = new Date(`${endStr}T00:00:00Z`);
  let guard = 0;
  while (cursor <= end && guard < 31) {
    result.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    guard += 1;
  }
  return result;
}

export const AdminAddonManagementView: React.FC<AdminAddonManagementViewProps> = ({
  data,
  onRefresh,
}) => {
  const { showToast } = useToast();
  const pushToast = ({
    tone,
    title,
    description,
  }: {
    tone: 'success' | 'info' | 'error' | 'warning';
    title: string;
    description?: string;
  }) =>
    showToast({
      tone: tone === 'error' ? 'warning' : tone,
      title,
      description,
    });
  const [tab, setTab] = useState<'calendar' | 'dish_library' | 'bookings' | 'payments' | 'collection' | 'kitchen' | 'reception_qr' | 'analytics' | 'settings'>('calendar');
  const [selectedReceipt, setSelectedReceipt] = useState<AddonReceiptRecord | null>(null);

  // Calendar navigation & date filter
  const [monthCursor, setMonthCursor] = useState<string>(() =>
    new Date().toISOString().slice(0, 7)
  );
  const [selectedDateFilter, setSelectedDateFilter] = useState<string>('all');

  // Create/Edit Dish Modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [dishName, setDishName] = useState('');
  const [description, setDescription] = useState('');
  const [ingredients, setIngredients] = useState('');
  const [allergens, setAllergens] = useState('None');
  const [portionSize, setPortionSize] = useState('1 Plate');
  const [dietaryCategory, setDietaryCategory] = useState<AddonDietaryCategory>('veg');
  const [mealCategory, setMealCategory] = useState<AddonMealCategory>('lunch');
  const [fromServingDate, setFromServingDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [toServingDate, setToServingDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [priceRupees, setPriceRupees] = useState('120');
  const [totalStockInput, setTotalStockInput] = useState('50');
  const [limitedThresholdInput, setLimitedThresholdInput] = useState('10');
  const [bookingOpensTime, setBookingOpensTime] = useState('08:00');
  const [bookingClosesTime, setBookingClosesTime] = useState('11:00');
  const [collectionStartsTime, setCollectionStartsTime] = useState('12:30');
  const [collectionEndsTime, setCollectionEndsTime] = useState('14:15');
  const [listingStatus, setListingStatus] = useState<AddonListingStatus>('published');
  const [imageUrl, setImageUrl] = useState<string>('');
  const [uploadingImage, setUploadingImage] = useState(false);
  const [changeNote, setChangeNote] = useState('');
  const [savingDish, setSavingDish] = useState(false);

  // Stock Adjust modal
  const [stockModalListing, setStockModalListing] = useState<AddonListingRecord | null>(null);
  const [newStockValue, setNewStockValue] = useState('');
  const [stockReason, setStockReason] = useState('');

  // Cancel Listing modal
  const [cancelModalListing, setCancelModalListing] = useState<AddonListingRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelResolution, setCancelResolution] = useState<
    'automatic_refund' | 'manual_refund' | 'alternative_item'
  >('automatic_refund');
  const [cancelAltNote, setCancelAltNote] = useState('');

  // Date change proposal modal
  const [dateChangeListing, setDateChangeListing] = useState<AddonListingRecord | null>(null);
  const [proposedDate, setProposedDate] = useState('');
  const [dateChangeReason, setDateChangeReason] = useState('');

  // Safe Delete Listing modal (2-step confirmation)
  const [deleteModalListing, setDeleteModalListing] = useState<AddonListingRecord | null>(null);
  const [deleteAckChecked, setDeleteAckChecked] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingListing, setDeletingListing] = useState(false);

  // Manual Bookings (Complimentary & Late Paid)
  const [compRegNo, setCompRegNo] = useState('');
  const [compListingId, setCompListingId] = useState('');
  const [compQty, setCompQty] = useState('1');
  const [compReason, setCompReason] = useState('');

  const [lateRegNo, setLateRegNo] = useState('');
  const [lateListingId, setLateListingId] = useState('');
  const [lateQty, setLateQty] = useState('1');
  const [lateReason, setLateReason] = useState('');
  const [pendingLateOrder, setPendingLateOrder] = useState<{
    orderId: string;
    reservationCode: string;
    amountPaise: number;
  } | null>(null);

  // Payment override modal
  const [overridePayment, setOverridePayment] = useState<AddonPaymentRecord | null>(null);
  const [overrideAction, setOverrideAction] = useState<'confirm_override' | 'issue_refund'>(
    'confirm_override'
  );
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideRef, setOverrideRef] = useState('');
  const [reconciling, setReconciling] = useState(false);

  // Settings form
  const [visDays, setVisDays] = useState(() =>
    String(data?.settings?.addon_visibility_days ?? 7)
  );
  const [cartExpMin, setCartExpMin] = useState(() =>
    String(data?.settings?.addon_cart_expiry_minutes ?? 30)
  );
  const [limThresh, setLimThresh] = useState(() =>
    String(data?.settings?.addon_limited_stock_threshold ?? 10)
  );
  const [bookRemMin, setBookRemMin] = useState(() =>
    String(data?.settings?.addon_booking_reminder_minutes ?? 30)
  );
  const [colRemMin, setColRemMin] = useState(() =>
    String(data?.settings?.addon_collection_reminder_minutes ?? 30)
  );
  const [notifInApp, setNotifInApp] = useState(
    () => data?.settings?.addon_notifications_in_app ?? true
  );
  const [notifEmail, setNotifEmail] = useState(
    () => data?.settings?.addon_notifications_email ?? false
  );
  const [publicOrderingEnabled, setPublicOrderingEnabled] = useState(
    () => data?.settings?.addon_public_ordering_enabled ?? true
  );
  const [savingSettings, setSavingSettings] = useState(false);

  // Unified Orders & Serving List filters
  const [resCategoryFilter, setResCategoryFilter] = useState<'all' | AddonCustomerCategory>('all');
  const [resDateFilter, setResDateFilter] = useState('');
  const [resDishFilter, setResDishFilter] = useState('all');
  const [resPaymentFilter, setResPaymentFilter] = useState('all');

  // Dedicated Serving List Download Modal
  const [servingModalOpen, setServingModalOpen] = useState(false);
  const [servingExportDate, setServingExportDate] = useState('');
  const [servingExportDish, setServingExportDish] = useState('all');

  // Account association modal for flagged student/teacher public orders
  const [associateRes, setAssociateRes] = useState<AddonReservationRecord | null>(null);
  const [associateProfileId, setAssociateProfileId] = useState('');
  const [associateReason, setAssociateReason] = useState('');

  const listings = data?.listings ?? [];
  const reservations = data?.reservations ?? [];
  const payments = data?.payments ?? [];
  const receipts = data?.receipts ?? [];
  const transfers = data?.transfers ?? [];
  const refunds = data?.refunds ?? [];
  const auditLogs = data?.auditLogs ?? [];
  const members = data?.eligibleMembers ?? [];

  const analytics = useMemo(
    () =>
      computeAddonAnalytics({
        listings,
        reservations,
        payments,
        transfers,
        refunds,
      }),
    [listings, reservations, payments, transfers, refunds]
  );

  const receiptByReservationId = useMemo(() => {
    const map = new Map<string, AddonReceiptRecord>();
    for (const r of receipts) {
      map.set(r.reservation_id, r);
    }
    return map;
  }, [receipts]);

  const calendarDays = useMemo(() => {
    const [yrStr, moStr] = monthCursor.split('-');
    const year = Number(yrStr);
    const monthIdx = Number(moStr) - 1;
    const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
    const firstWeekday = new Date(year, monthIdx, 1).getDay();

    const byDate = new Map<string, AddonListingRecord[]>();
    for (const l of listings) {
      const arr = byDate.get(l.serving_date) ?? [];
      arr.push(l);
      byDate.set(l.serving_date, arr);
    }

    const cells: Array<{
      date: string | null;
      dayNum?: number;
      items: AddonListingRecord[];
    }> = [];
    for (let i = 0; i < firstWeekday; i++) {
      cells.push({ date: null, items: [] });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${yrStr}-${moStr}-${String(d).padStart(2, '0')}`;
      cells.push({
        date: iso,
        dayNum: d,
        items: byDate.get(iso) ?? [],
      });
    }
    return cells;
  }, [monthCursor, listings]);

  const filteredListings = useMemo(() => {
    if (selectedDateFilter === 'all') return listings;
    return listings.filter((l) => l.serving_date === selectedDateFilter);
  }, [listings, selectedDateFilter]);

  const openNewDishModal = (presetDate?: string) => {
    const targetDate = presetDate || new Date().toISOString().slice(0, 10);
    setEditingId(null);
    setDishName('');
    setDescription('');
    setIngredients('');
    setAllergens('None');
    setPortionSize('1 Plate');
    setDietaryCategory('veg');
    setMealCategory('lunch');
    setFromServingDate(targetDate);
    setToServingDate(targetDate);
    setPriceRupees('100');
    setTotalStockInput('50');
    setLimitedThresholdInput(String(data?.settings?.addon_limited_stock_threshold ?? 10));
    setBookingOpensTime('08:00');
    setBookingClosesTime('11:30');
    setCollectionStartsTime('12:30');
    setCollectionEndsTime('14:15');
    setListingStatus('published');
    setImageUrl('');
    setChangeNote('');
    setEditorOpen(true);
  };

  const openEditDishModal = (l: AddonListingRecord) => {
    setEditingId(l.id);
    setDishName(l.dish_name);
    setDescription(l.description);
    setIngredients(l.ingredients);
    setAllergens(l.allergens);
    setPortionSize(l.portion_size);
    setDietaryCategory(l.dietary_category);
    setMealCategory(l.meal_category);
    setFromServingDate(l.serving_date);
    setToServingDate(l.serving_date);
    setPriceRupees((l.price_paise / 100).toFixed(0));
    setTotalStockInput(String(l.total_stock));
    setLimitedThresholdInput(String(l.limited_threshold ?? 10));
    setBookingOpensTime(toLocalDateTimeInput(l.booking_opens_at, l.serving_date).slice(11, 16));
    setBookingClosesTime(toLocalDateTimeInput(l.booking_closes_at, l.serving_date).slice(11, 16));
    setCollectionStartsTime(
      toLocalDateTimeInput(l.collection_starts_at, l.serving_date).slice(11, 16)
    );
    setCollectionEndsTime(
      toLocalDateTimeInput(l.collection_ends_at, l.serving_date).slice(11, 16)
    );
    setListingStatus(l.status);
    setImageUrl(l.image_url ?? '');
    setChangeNote('');
    setEditorOpen(true);
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingImage(true);
    try {
      const publicUrl = await uploadAddonImageFile(file);
      setImageUrl(publicUrl);
      pushToast({
        tone: 'success',
        title: 'Food image uploaded',
        description: 'Stored securely in Supabase add-on media storage.',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Upload failed',
        description: err instanceof Error ? err.message : 'Unable to upload dish photo.',
      });
    } finally {
      setUploadingImage(false);
    }
  };

  const handleSaveDish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dishName.trim()) {
      pushToast({ tone: 'error', title: 'Dish name required', description: 'Enter a dish title.' });
      return;
    }
    const pricePaise = Math.round(Number(priceRupees) * 100);
    const stock = Number(totalStockInput);
    const lim = limitedThresholdInput.trim() ? Number(limitedThresholdInput) : null;
    if (!Number.isFinite(pricePaise) || pricePaise < 0 || !Number.isFinite(stock) || stock < 0) {
      pushToast({
        tone: 'error',
        title: 'Invalid price or stock',
        description: 'Enter non-negative numeric values.',
      });
      return;
    }

    const dates = editingId
      ? [fromServingDate]
      : enumerateDatesInclusive(fromServingDate, toServingDate);
    if (dates.length === 0) {
      pushToast({ tone: 'error', title: 'Invalid serving date', description: 'Select valid dates.' });
      return;
    }
    if (bookingClosesTime <= bookingOpensTime) {
      pushToast({
        tone: 'error',
        title: 'Invalid booking window',
        description: 'Booking closing time must be strictly after booking opening time.',
      });
      return;
    }
    if (collectionEndsTime <= collectionStartsTime) {
      pushToast({
        tone: 'error',
        title: 'Invalid serving window',
        description: 'Serving end time must be strictly after serving start time.',
      });
      return;
    }

    const payload = dates.map((d) => ({
      ...(editingId ? { id: editingId } : {}),
      dish_name: dishName.trim(),
      description: description.trim(),
      ingredients: ingredients.trim(),
      allergens: allergens.trim() || 'None',
      portion_size: portionSize.trim() || '1 Plate',
      dietary_category: dietaryCategory,
      meal_category: mealCategory,
      serving_date: d,
      image_url: imageUrl.trim() || null,
      price_paise: pricePaise,
      total_stock: stock,
      limited_threshold: lim,
      booking_opens_at: `${d}T${bookingOpensTime}:00+05:30`,
      booking_closes_at: `${d}T${bookingClosesTime}:00+05:30`,
      collection_starts_at: `${d}T${collectionStartsTime}:00+05:30`,
      collection_ends_at: `${d}T${collectionEndsTime}:00+05:30`,
      status: listingStatus,
      change_note: changeNote.trim() || undefined,
    }));

    setSavingDish(true);
    try {
      const saved = await upsertAddonListingsBulkAdmin(payload);
      pushToast({
        tone: 'success',
        title: editingId ? 'Dish updated' : 'Add-ons saved',
        description: `${saved.length} listing(s) saved (${listingStatus}).`,
      });
      setEditorOpen(false);
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Save failed',
        description: err instanceof Error ? err.message : 'Unable to save dish listing.',
      });
    } finally {
      setSavingDish(false);
    }
  };

  const handleTogglePublish = async (l: AddonListingRecord) => {
    const nextStatus: AddonListingStatus =
      l.status === 'published' ? 'unpublished' : 'published';
    try {
      await upsertAddonListingsBulkAdmin([
        {
          id: l.id,
          dish_name: l.dish_name,
          description: l.description,
          ingredients: l.ingredients,
          allergens: l.allergens,
          portion_size: l.portion_size,
          dietary_category: l.dietary_category,
          meal_category: l.meal_category,
          serving_date: l.serving_date,
          image_url: l.image_url,
          price_paise: l.price_paise,
          total_stock: l.total_stock,
          limited_threshold: l.limited_threshold,
          booking_opens_at: l.booking_opens_at,
          booking_closes_at: l.booking_closes_at,
          collection_starts_at: l.collection_starts_at,
          collection_ends_at: l.collection_ends_at,
          status: nextStatus,
          change_note: `Status toggled to ${nextStatus}`,
        },
      ]);
      pushToast({
        tone: 'success',
        title: nextStatus === 'published' ? 'Dish published' : 'Dish unpublished',
        description: `${l.dish_name} is now ${nextStatus}.`,
      });
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Status toggle failed',
        description: err instanceof Error ? err.message : 'Unable to update status.',
      });
    }
  };

  const handleStockAdjustment = async () => {
    if (!stockModalListing) return;
    const target = Number(newStockValue);
    if (!Number.isFinite(target) || target < 0 || stockReason.trim().length < 3) {
      pushToast({
        tone: 'error',
        title: 'Invalid stock adjustment',
        description: 'Provide a non-negative quantity and a reason.',
      });
      return;
    }
    try {
      await adjustAddonStockAdmin({
        listingId: stockModalListing.id,
        newTotalStock: target,
        reason: stockReason.trim(),
      });
      pushToast({
        tone: 'success',
        title: 'Stock updated',
        description: `${stockModalListing.dish_name} stock set to ${target} plates.`,
      });
      setStockModalListing(null);
      setStockReason('');
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Stock change blocked',
        description: err instanceof Error ? err.message : 'Unable to adjust stock.',
      });
    }
  };

  const handleCancelListing = async () => {
    if (!cancelModalListing || cancelReason.trim().length < 5) {
      pushToast({
        tone: 'error',
        title: 'Cancellation reason required',
        description: 'Provide at least 5 characters explaining the cancellation.',
      });
      return;
    }
    try {
      const res = await cancelAddonListingAdmin({
        listingId: cancelModalListing.id,
        reason: cancelReason.trim(),
        resolutionType: cancelResolution,
        alternativeNote: cancelAltNote.trim() || undefined,
      });
      pushToast({
        tone: 'success',
        title: 'Dish cancelled',
        description: `${res.affected_reservations} confirmed reservation(s) logged for ${cancelResolution.replace(
          '_',
          ' '
        )}.`,
      });
      setCancelModalListing(null);
      setCancelReason('');
      setCancelAltNote('');
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Cancellation failed',
        description: err instanceof Error ? err.message : 'Unable to cancel listing.',
      });
    }
  };

  const deleteCheck = useMemo(
    () =>
      deleteModalListing
        ? evaluateAddonListingDeletion(deleteModalListing, reservations, payments)
        : null,
    [deleteModalListing, reservations, payments]
  );

  const openDeleteModal = (listing: AddonListingRecord) => {
    setDeleteAckChecked(false);
    setDeleteConfirmText('');
    setDeleteModalListing(listing);
  };

  const handleConfirmDeleteListing = async () => {
    if (!deleteModalListing || !deleteCheck?.canDelete) return;
    if (!deleteAckChecked || deleteConfirmText.trim().toUpperCase() !== 'DELETE') {
      pushToast({
        tone: 'error',
        title: 'Second confirmation required',
        description: 'Check the acknowledgement box and type DELETE to permanently remove this listing.',
      });
      return;
    }
    setDeletingListing(true);
    try {
      const res = await deleteAddonListingAdmin({ listingId: deleteModalListing.id });
      pushToast({
        tone: 'success',
        title: 'Add-on listing deleted',
        description:
          res.preserved_historical_orders > 0
            ? `${res.dish_name} was permanently removed. ${res.preserved_historical_orders} resolved historical order record(s) and audit logs were preserved.`
            : `${res.dish_name} was permanently removed and logged in the audit trail.`,
      });
      setDeleteModalListing(null);
      setDeleteAckChecked(false);
      setDeleteConfirmText('');
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Deletion blocked or failed',
        description:
          err instanceof Error ? err.message : 'Unable to permanently delete listing.',
      });
    } finally {
      setDeletingListing(false);
    }
  };

  const handleProposeDateChange = async () => {
    if (!dateChangeListing || !proposedDate || dateChangeReason.trim().length < 5) {
      pushToast({
        tone: 'error',
        title: 'Missing fields',
        description: 'Enter the proposed serving date and reason.',
      });
      return;
    }
    try {
      const count = await proposeAddonDateChangeAdmin({
        listingId: dateChangeListing.id,
        newServingDate: proposedDate,
        reason: dateChangeReason.trim(),
      });
      pushToast({
        tone: 'success',
        title: 'Date change proposal sent',
        description: `${count} reservation holder(s) notified to accept or request refund.`,
      });
      setDateChangeListing(null);
      setProposedDate('');
      setDateChangeReason('');
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Proposal failed',
        description: err instanceof Error ? err.message : 'Unable to propose date change.',
      });
    }
  };

  const handleCreateComplimentaryBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!compRegNo || !compListingId || Number(compQty) <= 0 || compReason.trim().length < 5) {
      pushToast({
        tone: 'error',
        title: 'Complete required fields',
        description: 'Select member, dish, quantity, and mandatory administrative reason.',
      });
      return;
    }
    try {
      await createComplimentaryAddonBookingAdmin({
        recipientRegNo: compRegNo,
        listingId: compListingId,
        quantity: Number(compQty),
        reason: compReason.trim(),
      });
      pushToast({
        tone: 'success',
        title: 'Complimentary reservation issued',
        description: `Issued ₹0 complimentary ticket & receipt to ${compRegNo}.`,
      });
      setCompReason('');
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Booking failed',
        description: err instanceof Error ? err.message : 'Unable to create booking.',
      });
    }
  };

  const handleCreateLatePaidBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lateRegNo || !lateListingId || Number(lateQty) <= 0 || lateReason.trim().length < 5) {
      pushToast({
        tone: 'error',
        title: 'Complete required fields',
        description: 'Select member, dish, quantity, and reason for late admin booking.',
      });
      return;
    }
    try {
      const order = await createAddonPaymentOrder({
        bookingType: 'late_admin',
        recipientRegNo: lateRegNo,
        adminReason: lateReason.trim(),
        items: [{ listing_id: lateListingId, quantity: Number(lateQty) }],
      });
      setPendingLateOrder({
        orderId: order.orderId,
        reservationCode: order.reservationCode,
        amountPaise: order.amountPaise,
      });
      pushToast({
        tone: 'info',
        title: 'Late booking order & 5-min hold created',
        description: `Order ${order.orderId} held for ${formatINR(order.amountPaise)}. Complete gateway verification below.`,
      });
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Late booking failed',
        description: err instanceof Error ? err.message : 'Unable to initiate late booking.',
      });
    }
  };

  const handleVerifyLateOrder = async (outcome: 'verify' | 'failed') => {
    if (!pendingLateOrder) return;
    try {
      await verifyAddonPaymentCallback({
        orderId: pendingLateOrder.orderId,
        outcome,
        paymentId: outcome === 'verify' ? `ADMIN_LATE_${Date.now()}` : undefined,
      });
      pushToast({
        tone: outcome === 'verify' ? 'success' : 'info',
        title: outcome === 'verify' ? 'Late booking verified & issued' : 'Hold released',
        description: `Order ${pendingLateOrder.orderId} processed.`,
      });
      setPendingLateOrder(null);
      setLateReason('');
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Verification failed',
        description: err instanceof Error ? err.message : 'Unable to verify late booking.',
      });
    }
  };

  const handleReconcilePending = async () => {
    setReconciling(true);
    try {
      const res = await verifyAddonPaymentCallback({ outcome: 'reconcile_all_pending' });
      pushToast({
        tone: 'success',
        title: 'Payment reconciliation complete',
        description: `Checked pending gateway orders: ${JSON.stringify(res).slice(0, 120)}`,
      });
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Reconciliation failed',
        description: err instanceof Error ? err.message : 'Unable to reconcile pending orders.',
      });
    } finally {
      setReconciling(false);
    }
  };

  const handleSubmitOverride = async () => {
    if (!overridePayment || overrideReason.trim().length < 5) {
      pushToast({
        tone: 'error',
        title: 'Reason required',
        description: 'Mandatory override reason (min 5 chars) must be recorded.',
      });
      return;
    }
    try {
      await resolveAddonPaymentOverrideAdmin({
        paymentId: overridePayment.id,
        action: overrideAction,
        reason: overrideReason.trim(),
        reference: overrideRef.trim() || undefined,
      });
      pushToast({
        tone: 'success',
        title: 'Payment override recorded',
        description: `Payment ${overridePayment.id.slice(0, 8)} updated with permanent audit entry.`,
      });
      setOverridePayment(null);
      setOverrideReason('');
      setOverrideRef('');
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Override failed',
        description: err instanceof Error ? err.message : 'Unable to apply payment override.',
      });
    }
  };

  const handleExportCsv = () => {
    const csv = buildAddonCsvReport({ reservations, payments });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `BASEU-Addons-Report-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportExcel = () => {
    downloadXlsxWorkbook(`BASEU-Addons-Report-${new Date().toISOString().slice(0, 10)}.xlsx`, [
      {
        name: 'Reservations',
        headers: ['Reservation Code', 'Holder', 'Reg No', 'Serving Date', 'Status', 'Type', 'Amount (INR)'],
        rows: reservations.map((r) => [
          r.reservation_code,
          r.holder?.full_name ?? 'Member',
          r.holder?.student_roll_no ?? '',
          r.serving_date,
          r.status,
          r.booking_type,
          Number((r.total_amount_paise / 100).toFixed(2)),
        ]),
      },
      {
        name: 'Item Demand',
        headers: ['Dish Name', 'Meal Category', 'Confirmed Plates', 'Revenue (INR)', 'Remaining Stock'],
        rows: analytics.itemDemand.map((it) => [
          it.dishName,
          formatMealCategoryLabel(it.mealCategory as AddonMealCategory),
          it.totalPlates,
          Number((it.revenuePaise / 100).toFixed(2)),
          it.remainingStock,
        ]),
      },
      {
        name: 'Daily Revenue',
        headers: ['Serving Date', 'Reservations', 'Revenue (INR)'],
        rows: analytics.dailyRevenue.map((d) => [
          d.date,
          d.reservations,
          Number((d.revenuePaise / 100).toFixed(2)),
        ]),
      },
    ]);
  };

  const handleDownloadServingListCsv = () => {
    const csv = buildServingListCsv(servingListSummary);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateSlug = servingExportDate || 'all-dates';
    a.href = url;
    a.download = `BASEU-Serving-List-${dateSlug}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadServingListExcel = () => {
    const dateSlug = servingExportDate || 'all-dates';
    const generatedLabel = formatShortDate(servingListSummary.generatedAtIso);
    const detailRows: Array<Array<string | number>> = [
      ...servingListSummary.rows.map((r) => [
        r.studentName,
        r.registrationNumber,
        r.dish,
        r.quantity,
      ]),
      ['', '', '', ''],
      ['Summary Metric', 'Value', 'Serving Date', 'Generated Date'],
      [
        'Total Paid Orders',
        servingListSummary.totalOrders,
        servingListSummary.selectedServingDate,
        generatedLabel,
      ],
      ...servingListSummary.dishTotals.map((dt) => [
        `Total Required — ${dt.dish}`,
        dt.totalQuantity,
        servingListSummary.selectedServingDate,
        generatedLabel,
      ]),
      [
        'Grand Total Plates',
        servingListSummary.grandTotalQuantity,
        servingListSummary.selectedServingDate,
        generatedLabel,
      ],
    ];

    downloadXlsxWorkbook(`BASEU-Serving-List-${dateSlug}.xlsx`, [
      {
        name: 'Serving List',
        headers: ['Student Name', 'Registration Number', 'Dish', 'Quantity'],
        rows: detailRows,
      },
      {
        name: 'Dish Preparation Summary',
        headers: [
          'Dish',
          'Total Quantity Required',
          'Selected Serving Date',
          'Total Orders',
          'Generated Date',
        ],
        rows: servingListSummary.dishTotals.map((dt) => [
          dt.dish,
          dt.totalQuantity,
          servingListSummary.selectedServingDate,
          servingListSummary.totalOrders,
          generatedLabel,
        ]),
      },
    ]);
  };

  const escHtml = (val: unknown) =>
    String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const handlePrintPdfSummary = () => {
    const win = window.open('', '_blank', 'noopener,noreferrer');
    if (!win) return;
    win.document.write(`<!doctype html><html><head><title>Add-on Analytics Summary</title>
      <style>body{font-family:system-ui,sans-serif;padding:32px;color:#142238}table{width:100%;border-collapse:collapse;margin-top:16px;font-size:13px}th,td{padding:8px;border-bottom:1px solid #ddd;text-align:left}</style></head>
      <body><h1>${escHtml(COMMITTEE_NAME)} — Add-on Financial Summary</h1>
      <p>Generated: ${escHtml(new Date().toLocaleString('en-IN'))}</p>
      <p><strong>Total Verified Revenue:</strong> ${escHtml(formatINR(analytics.totalRevenuePaise))} | <strong>Confirmed Paid Orders:</strong> ${analytics.confirmedOrders} | <strong>Refunds Issued:</strong> ${escHtml(formatINR(analytics.refundsTotalPaise))}</p>
      <table><thead><tr><th>Dish</th><th>Plates Confirmed</th><th>Revenue</th></tr></thead><tbody>
      ${analytics.itemDemand
        .map(
          (i) =>
            `<tr><td>${escHtml(i.dishName)}</td><td>${Number(i.totalPlates)}</td><td>${escHtml(formatINR(i.revenuePaise))}</td></tr>`
        )
        .join('')}
      </tbody></table></body></html>`);
    win.document.close();
    win.print();
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      await updateAddonSettingsAdmin({
        visibilityDays: Number(visDays) || 7,
        cartExpiryMinutes: Number(cartExpMin) || 30,
        limitedThreshold: Number(limThresh) || 10,
        bookingReminderMinutes: Number(bookRemMin) || 30,
        collectionReminderMinutes: Number(colRemMin) || 30,
        notificationsInApp: notifInApp,
        notificationsEmail: notifEmail,
        publicOrderingEnabled,
      });
      pushToast({
        tone: 'success',
        title: 'Add-on settings saved',
        description: 'Visibility window, cart expiry, limited threshold & reminders updated.',
      });
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Settings error',
        description: err instanceof Error ? err.message : 'Unable to save settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleDispatchReminders = async () => {
    try {
      const sent = await dispatchAddonRemindersAdmin();
      pushToast({
        tone: 'success',
        title: 'Reminders dispatched',
        description: `${sent} booking/serving deadline notification(s) sent.`,
      });
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Dispatch failed',
        description: err instanceof Error ? err.message : 'Unable to dispatch reminders.',
      });
    }
  };

  const publishedListings = useMemo(
    () => listings.filter((l) => l.status === 'published'),
    [listings]
  );

  const permanentOrderingUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/addons`
      : '/addons';
  const permanentReceptionQrUrl = useMemo(
    () => generateQrDataUrl(permanentOrderingUrl, 220),
    [permanentOrderingUrl]
  );

  const paymentById = useMemo(() => {
    const map = new Map<string, AddonPaymentRecord>();
    for (const p of payments) map.set(p.id, p);
    return map;
  }, [payments]);

  const uniqueOrderedDishes = useMemo(
    () =>
      Array.from(
        new Set([
          ...listings.map((l) => l.dish_name),
          ...reservations.flatMap((r) => (r.items ?? []).map((it) => it.dish_name)),
        ])
      ).sort(),
    [listings, reservations]
  );

  const servingListSummary = useMemo(
    () =>
      buildServingListSummary({
        reservations,
        payments,
        servingDate: servingExportDate,
        dishName: servingExportDish,
      }),
    [reservations, payments, servingExportDate, servingExportDish]
  );

  const openServingListModal = (presetDate?: string, presetDish?: string) => {
    setServingExportDate(presetDate ?? resDateFilter ?? '');
    setServingExportDish(presetDish ?? resDishFilter ?? 'all');
    setServingModalOpen(true);
  };

  const filteredReservations = useMemo(() => {
    return reservations.filter((r) => {
      if (
        resCategoryFilter !== 'all' &&
        (r.customer_category ?? 'baseu_student') !== resCategoryFilter
      ) {
        return false;
      }
      if (resDateFilter && r.serving_date !== resDateFilter) return false;
      if (
        resDishFilter !== 'all' &&
        !(r.items ?? []).some((it) => it.dish_name === resDishFilter)
      ) {
        return false;
      }
      const pay = r.payment_id ? paymentById.get(r.payment_id) : undefined;
      const payStatus =
        pay?.payment_status ??
        (r.booking_type === 'complimentary' ? 'verified' : 'initiated');
      if (resPaymentFilter === 'paid_only') {
        return isAddonOrderSuccessfullyPaid(r, pay);
      }
      if (resPaymentFilter !== 'all' && payStatus !== resPaymentFilter) return false;
      return true;
    });
  }, [
    reservations,
    resCategoryFilter,
    resDateFilter,
    resDishFilter,
    resPaymentFilter,
    paymentById,
  ]);

  const handleCopyPermanentUrl = async () => {
    try {
      await navigator.clipboard.writeText(permanentOrderingUrl);
      pushToast({
        tone: 'success',
        title: 'Permanent /addons URL copied',
        description: permanentOrderingUrl,
      });
    } catch {
      pushToast({
        tone: 'info',
        title: 'Permanent Ordering URL',
        description: permanentOrderingUrl,
      });
    }
  };

  const handleDownloadReceptionQrPoster = () => {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>BASEU Reception Add-on QR</title>
      <style>body{font-family:system-ui,sans-serif;background:#F7F7F3;margin:0;padding:40px;color:#142238}
      .poster{max-width:520px;margin:0 auto;background:#fff;border:2px solid #142238;border-radius:20px;padding:36px;text-align:center}
      .sub{font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:#5F6B78;font-weight:700}
      h1{font-family:Georgia,serif;font-size:28px;margin:8px 0}
      .qr{margin:20px auto;padding:14px;border:1px solid rgba(20,34,56,.15);border-radius:16px;display:inline-block;background:#fff}
      .url{font-family:monospace;font-size:13px;background:#F7F7F3;padding:8px 12px;border-radius:8px;display:inline-block;margin-top:8px}
      </style></head><body><div class="poster">
      <p class="sub">${escHtml(COMMITTEE_NAME)}</p>
      <h1>Scan to Order Extra Mess Add-ons</h1>
      <p style="font-size:14px;color:#5F6B78;">Permanent Reception Ordering QR · Works for all published dates &amp; dishes</p>
      <div class="qr"><img src="${permanentReceptionQrUrl}" width="260" height="260" alt="Permanent Reception QR"/></div>
      <div><span class="url">${escHtml(permanentOrderingUrl)}</span></div>
      <p style="font-size:12px;color:#5F6B78;margin-top:16px;">Students, Faculty &amp; External Guests · Select serving date &amp; dishes online</p>
      </div></body></html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'BASEU-Permanent-Reception-Addons-QR.html';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleAssociateFlaggedOrder = async () => {
    if (!associateRes || !associateProfileId || associateReason.trim().length < 5) {
      pushToast({
        tone: 'error',
        title: 'Incomplete selection',
        description: 'Select an active student/faculty account and enter a reason (min 5 chars).',
      });
      return;
    }
    try {
      await associatePublicAddonOrderAdmin({
        reservationId: associateRes.id,
        profileId: associateProfileId,
        reason: associateReason.trim(),
      });
      pushToast({
        tone: 'success',
        title: 'Account associated',
        description: `Order ${associateRes.reservation_code} linked to verified portal history.`,
      });
      setAssociateRes(null);
      setAssociateProfileId('');
      setAssociateReason('');
      await onRefresh();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Association failed',
        description: err instanceof Error ? err.message : 'Unable to link order.',
      });
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="bg-white border border-[#142238]/10 rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5F6B78]">
            {COMMITTEE_NAME} • Add-on Operations
          </span>
          <h2 className="font-editorial text-2xl text-[#142238] mt-1">
            Add-on Reservation &amp; Pre-Booking Administration
          </h2>
          <p className="text-xs text-[#5F6B78] mt-0.5">
            Schedule dishes across multiple dates, adjust stock safely, issue complimentary/late orders, reconcile payments, and export reports.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={onRefresh}>
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
            Refresh
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openServingListModal()}
          >
            <Download className="w-3.5 h-3.5 mr-1.5" />
            Download Serving List
          </Button>
          <Button size="sm" onClick={() => openNewDishModal()}>
            <Plus className="w-3.5 h-3.5 mr-1.5" />
            Add / Multi-Date Publish
          </Button>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[#142238]/10 pb-3">
        {[
          { id: 'calendar', label: 'Calendar & Listings', icon: <Calendar className="w-3.5 h-3.5" /> },
          { id: 'dish_library', label: 'Dish Library & Faculty', icon: <Plus className="w-3.5 h-3.5" /> },
          { id: 'bookings', label: 'Orders & Serving List', icon: <Gift className="w-3.5 h-3.5" /> },
          { id: 'payments', label: 'Payment Verification', icon: <ShieldAlert className="w-3.5 h-3.5" /> },
          { id: 'collection', label: 'QR Collection', icon: <QrCode className="w-3.5 h-3.5" /> },
          { id: 'kitchen', label: 'Kitchen Prep', icon: <RefreshCw className="w-3.5 h-3.5" /> },
          { id: 'reception_qr', label: 'Reception QR', icon: <Printer className="w-3.5 h-3.5" /> },
          { id: 'analytics', label: 'Analytics & Reports', icon: <TrendingUp className="w-3.5 h-3.5" /> },
          { id: 'settings', label: 'Settings & Audit', icon: <Settings className="w-3.5 h-3.5" /> },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as typeof tab)}
            className={[
              'inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-medium cursor-pointer transition-colors',
              tab === t.id
                ? 'bg-[#142238] text-white'
                : 'bg-white text-[#5F6B78] border border-[#142238]/10 hover:text-[#142238]',
            ].join(' ')}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: CALENDAR & DISHES */}
      {tab === 'calendar' && (
        <div className="space-y-6">
          {/* Month Calendar */}
          <div className="bg-white border border-[#142238]/10 rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#142238]">
                  Serving Calendar
                </h3>
                <p className="text-xs text-[#5F6B78]">
                  Click a date to filter dishes or click &ldquo;All Dates&rdquo; to view everything.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="month"
                  value={monthCursor}
                  onChange={(e) => setMonthCursor(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-[#142238]/15 text-xs text-[#142238] bg-[#F7F7F3]"
                />
                {selectedDateFilter !== 'all' && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setSelectedDateFilter('all')}
                  >
                    Show All Dates
                  </Button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-7 gap-1.5 text-center text-[10px] font-semibold uppercase text-[#5F6B78]">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                <div key={d} className="py-1">
                  {d}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1.5">
              {calendarDays.map((cell, idx) => {
                if (!cell.date) {
                  return <div key={idx} className="h-16 rounded-xl bg-[#F7F7F3]/40" />;
                }
                const selected = selectedDateFilter === cell.date;
                return (
                  <button
                    key={cell.date}
                    type="button"
                    onClick={() =>
                      setSelectedDateFilter((prev) =>
                        prev === cell.date ? 'all' : cell.date!
                      )
                    }
                    className={[
                      'h-16 p-1.5 rounded-xl border text-left flex flex-col justify-between transition-colors cursor-pointer',
                      selected
                        ? 'bg-[#142238] text-white border-[#142238]'
                        : cell.items.length > 0
                        ? 'bg-[#EEF4EF]/60 border-[#9DBBA5]/60 hover:border-[#142238]/40'
                        : 'bg-white border-[#142238]/8 hover:bg-[#F7F7F3]',
                    ].join(' ')}
                  >
                    <span className="text-[11px] font-semibold tabular-nums">
                      {cell.dayNum}
                    </span>
                    {cell.items.length > 0 && (
                      <span
                        className={[
                          'text-[10px] font-medium truncate px-1.5 py-0.5 rounded-full',
                          selected
                            ? 'bg-white/20 text-white'
                            : 'bg-[#142238]/8 text-[#142238]',
                        ].join(' ')}
                      >
                        {cell.items.length} dish{cell.items.length > 1 ? 'es' : ''}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Dishes Table */}
          <div className="bg-white border border-[#142238]/10 rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#142238]">
                {selectedDateFilter === 'all'
                  ? `All Add-on Listings (${filteredListings.length})`
                  : `Listings for ${formatShortDate(selectedDateFilter)} (${filteredListings.length})`}
              </h3>
              {selectedDateFilter !== 'all' && (
                <Button
                  size="sm"
                  onClick={() => openNewDishModal(selectedDateFilter)}
                >
                  <Plus className="w-3.5 h-3.5 mr-1" />
                  Add Dish on {formatShortDate(selectedDateFilter)}
                </Button>
              )}
            </div>

            {filteredListings.length === 0 ? (
              <EmptyState
                icon={<Calendar className="w-5 h-5" />}
                title="No add-on dishes configured"
                description="Use Add / Multi-Date Publish to schedule dishes across one or multiple serving dates."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                      <th className="py-3 px-3">Dish &amp; Dietary</th>
                      <th className="py-3 px-3">Date &amp; Meal</th>
                      <th className="py-3 px-3">Price</th>
                      <th className="py-3 px-3">Stock (Conf / Held / Total)</th>
                      <th className="py-3 px-3">Status</th>
                      <th className="py-3 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#142238]/8">
                    {filteredListings.map((l) => {
                      const stockState = computeAddonStockState(
                        l,
                        data?.settings?.addon_limited_stock_threshold ?? 10
                      );
                      return (
                        <tr key={l.id} className="hover:bg-[#F7F7F3]/50">
                          <td className="py-3 px-3">
                            <div className="font-semibold text-[#142238]">{l.dish_name}</div>
                            <div className="text-[11px] text-[#5F6B78]">
                              {formatDietaryLabel(l.dietary_category)} • {l.portion_size} • v{l.version}
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <div className="tabular-nums font-medium text-[#142238]">
                              {formatShortDate(l.serving_date)}
                            </div>
                            <div className="text-[11px] text-[#5F6B78]">
                              {formatMealCategoryLabel(l.meal_category)}
                            </div>
                          </td>
                          <td className="py-3 px-3 tabular-nums font-semibold text-[#142238]">
                            {formatINR(l.price_paise)}
                          </td>
                          <td className="py-3 px-3 tabular-nums">
                            <div className="text-[#142238] font-medium">
                              {l.confirmed_qty} / {l.held_qty} / {l.total_stock}
                            </div>
                            <div className="text-[11px] text-[#5F6B78]">
                              {stockState.remaining} remaining ({stockState.label})
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <StatusBadge
                              tone={
                                l.status === 'published'
                                  ? 'approved'
                                  : l.status === 'cancelled'
                                  ? 'rejected'
                                  : 'pending'
                              }
                              label={l.status}
                            />
                          </td>
                          <td className="py-3 px-3">
                            <div className="flex flex-wrap justify-end gap-1.5">
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => openEditDishModal(l)}
                              >
                                <Edit3 className="w-3 h-3 mr-1" />
                                Edit
                              </Button>
                              {l.status !== 'cancelled' && (
                                <>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => handleTogglePublish(l)}
                                  >
                                    {l.status === 'published' ? 'Unpublish' : 'Publish'}
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => {
                                      setStockModalListing(l);
                                      setNewStockValue(String(l.total_stock));
                                      setStockReason('');
                                    }}
                                  >
                                    Stock
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => {
                                      setDateChangeListing(l);
                                      setProposedDate(l.serving_date);
                                      setDateChangeReason('');
                                    }}
                                  >
                                    Date Change
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="reject"
                                    onClick={() => {
                                      setCancelModalListing(l);
                                      setCancelReason('');
                                    }}
                                  >
                                    Cancel
                                  </Button>
                                </>
                              )}
                              <Button
                                size="sm"
                                variant="reject"
                                onClick={() => openDeleteModal(l)}
                              >
                                <Trash2 className="w-3 h-3 mr-1" />
                                Delete
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: ORDERS, SERVING LIST & MANUAL BOOKINGS */}
      {tab === 'bookings' && (
        <div className="space-y-6">
          {/* Unified Orders & Paid Serving List Table */}
          <div className="bg-white border border-[#142238]/10 rounded-2xl p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#142238]">
                  Add-on Orders &amp; Serving Preparation ({filteredReservations.length})
                </h3>
                <p className="text-xs text-[#5F6B78]">
                  Filter orders by date, dish, or payment status. Only successfully paid orders are included in the downloaded serving list.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  onClick={() => openServingListModal()}
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 mr-1.5" />
                  Download Serving List
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  aria-label="Filter by serving date"
                  value={resDateFilter}
                  onChange={(e) => setResDateFilter(e.target.value)}
                  className="h-9 flex-1 px-2.5 rounded-lg bg-white text-[#202A36] border border-[#142238]/14 text-xs"
                />
                {resDateFilter && (
                  <button
                    type="button"
                    onClick={() => setResDateFilter('')}
                    className="px-2 h-9 rounded-lg border border-[#142238]/14 text-[#5F6B78] hover:text-[#142238] cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <Select
                compact
                aria-label="Filter by dish"
                value={resDishFilter}
                onChange={(e) => setResDishFilter(e.target.value)}
              >
                <option value="all">All Dishes</option>
                {uniqueOrderedDishes.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </Select>
              <Select
                compact
                aria-label="Filter by payment status"
                value={resPaymentFilter}
                onChange={(e) => setResPaymentFilter(e.target.value)}
              >
                <option value="all">All Payment Statuses</option>
                <option value="paid_only">Paid Only (Serving List Eligible)</option>
                <option value="verified">Paid (Verified)</option>
                <option value="pending">Pending Verification</option>
                <option value="initiated">Initiated (Unpaid)</option>
                <option value="late_conflict">Late Conflict</option>
                <option value="refunded">Refunded</option>
                <option value="failed">Failed</option>
              </Select>
              <Select
                compact
                aria-label="Filter by customer category"
                value={resCategoryFilter}
                onChange={(e) =>
                  setResCategoryFilter(e.target.value as 'all' | AddonCustomerCategory)
                }
              >
                <option value="all">All Customer Categories</option>
                <option value="baseu_student">BASEU Student</option>
                <option value="baseu_teacher">BASEU Teacher</option>
                <option value="external">External Customer</option>
              </Select>
            </div>

            {filteredReservations.length === 0 ? (
              <EmptyState
                icon={<Gift className="w-5 h-5" />}
                title="No matching add-on orders"
                description="Student, teacher, public (/addons), complimentary, and late orders appear here."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                      <th className="py-2.5 px-3">Order ID</th>
                      <th className="py-2.5 px-3">Student / Customer</th>
                      <th className="py-2.5 px-3">Registration No.</th>
                      <th className="py-2.5 px-3">Dish &amp; Quantity</th>
                      <th className="py-2.5 px-3">Order &amp; Serving Date</th>
                      <th className="py-2.5 px-3">Payment Status</th>
                      <th className="py-2.5 px-3 text-right">Receipt / Link</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#142238]/8">
                    {filteredReservations.map((r) => {
                      const rcpt = receiptByReservationId.get(r.id);
                      const pay = r.payment_id ? paymentById.get(r.payment_id) : undefined;
                      const isPaid = isAddonOrderSuccessfullyPaid(r, pay);
                      const payLabel = isPaid
                        ? r.booking_type === 'complimentary'
                          ? 'Complimentary'
                          : 'Paid'
                        : pay?.payment_status ?? r.status;
                      return (
                        <tr key={r.id}>
                          <td className="py-2.5 px-3 font-mono font-semibold text-[#142238]">
                            {r.reservation_code}
                            <div className="text-[10px] font-sans font-normal text-[#5F6B78]">
                              {formatOrderSourceLabel(r.order_source)}
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-medium text-[#142238]">
                              {r.holder?.full_name ?? r.customer_name ?? 'Customer'}
                            </div>
                            <div className="text-[11px] text-[#5F6B78]">
                              {formatCustomerCategoryLabel(r.customer_category)}
                            </div>
                            {r.identity_match_status === 'flagged_review' && (
                              <span className="inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#F9F3E6] text-[#6F5524] border border-[#C8AD7F]/60">
                                Identity Flagged
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 tabular-nums font-mono text-[#142238]">
                            {r.holder?.student_roll_no ?? r.customer_reg_no ?? '—'}
                          </td>
                          <td className="py-2.5 px-3">
                            {(r.items ?? []).map((it) => (
                              <div key={it.id} className="font-medium text-[#142238]">
                                {it.dish_name} × <span className="tabular-nums">{it.quantity}</span>
                              </div>
                            ))}
                          </td>
                          <td className="py-2.5 px-3 tabular-nums text-[#5F6B78]">
                            <div className="text-[#142238] font-medium">
                              {formatShortDate(r.created_at)}
                            </div>
                            <div className="text-[11px]">
                              Serving: {formatShortDate(r.serving_date)}
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-1.5">
                              <StatusBadge
                                tone={
                                  isPaid
                                    ? 'approved'
                                    : pay?.payment_status === 'failed' ||
                                      pay?.payment_status === 'late_conflict' ||
                                      r.status === 'cancelled' ||
                                      r.status === 'expired'
                                    ? 'rejected'
                                    : 'pending'
                                }
                                label={payLabel}
                              />
                              <span className="tabular-nums font-semibold text-[#142238]">
                                {formatINR(r.total_amount_paise)}
                              </span>
                            </div>
                            {pay?.gateway_payment_id && (
                              <div className="text-[10px] font-mono text-[#5F6B78] mt-0.5">
                                {pay.gateway_payment_id}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right space-x-1.5 whitespace-nowrap">
                            {rcpt && (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => setSelectedReceipt(rcpt)}
                              >
                                {rcpt.receipt_number}
                              </Button>
                            )}
                            {r.identity_match_status === 'flagged_review' && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setAssociateRes(r);
                                  setAssociateProfileId('');
                                  setAssociateReason('');
                                }}
                              >
                                <Link2 className="w-3.5 h-3.5 mr-1" />
                                Link Account
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Complimentary ₹0 Booking */}
            <form
              onSubmit={handleCreateComplimentaryBooking}
              className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-4"
            >
              <div>
                <h3 className="text-sm font-semibold text-[#142238]">
                  Complimentary Reservation (₹0)
                </h3>
                <p className="text-xs text-[#5F6B78] mt-0.5">
                  Consumes stock cleanly, records ₹0 payment &amp; receipt, and audits admin reason.
                </p>
              </div>
              <Select
                label="Eligible Student or Teacher"
                value={compRegNo}
                onChange={(e) => setCompRegNo(e.target.value)}
              >
                <option value="">Select student or faculty…</option>
                {members.map((m) => (
                  <option key={m.id} value={m.student_roll_no || m.university_email}>
                    {m.full_name} ({m.student_roll_no || m.university_email}) • {m.role}
                  </option>
                ))}
              </Select>
              <Select
                label="Published Dish"
                value={compListingId}
                onChange={(e) => setCompListingId(e.target.value)}
              >
                <option value="">Select published dish…</option>
                {publishedListings.map((l) => {
                  const { remaining } = computeAddonStockState(l);
                  return (
                    <option key={l.id} value={l.id}>
                      {l.dish_name} ({formatShortDate(l.serving_date)}) — {remaining} left
                    </option>
                  );
                })}
              </Select>
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Quantity"
                  type="number"
                  min={1}
                  value={compQty}
                  onChange={(e) => setCompQty(e.target.value)}
                />
                <Input
                  label="Mandatory Admin Reason"
                  placeholder="Guest hospitality / committee approval"
                  value={compReason}
                  onChange={(e) => setCompReason(e.target.value)}
                />
              </div>
              <Button type="submit">Issue ₹0 Complimentary Booking</Button>
            </form>

            {/* Late Paid Booking */}
            <form
              onSubmit={handleCreateLatePaidBooking}
              className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-4"
            >
              <div>
                <h3 className="text-sm font-semibold text-[#142238]">
                  Late Online Booking (Admin-Initiated)
                </h3>
                <p className="text-xs text-[#5F6B78] mt-0.5">
                  Allows paid reservation after booking cutoff if stock remains and serving has not ended.
                </p>
              </div>
              <Select
                label="Eligible Student or Teacher"
                value={lateRegNo}
                onChange={(e) => setLateRegNo(e.target.value)}
              >
                <option value="">Select student or faculty…</option>
                {members.map((m) => (
                  <option key={m.id} value={m.student_roll_no || m.university_email}>
                    {m.full_name} ({m.student_roll_no || m.university_email}) • {m.role}
                  </option>
                ))}
              </Select>
              <Select
                label="Add-on Dish"
                value={lateListingId}
                onChange={(e) => setLateListingId(e.target.value)}
              >
                <option value="">Select dish…</option>
                {publishedListings.map((l) => {
                  const { remaining } = computeAddonStockState(l);
                  return (
                    <option key={l.id} value={l.id}>
                      {l.dish_name} ({formatShortDate(l.serving_date)}) • {formatINR(l.price_paise)} ({remaining} left)
                    </option>
                  );
                })}
              </Select>
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Quantity"
                  type="number"
                  min={1}
                  value={lateQty}
                  onChange={(e) => setLateQty(e.target.value)}
                />
                <Input
                  label="Mandatory Admin Reason"
                  placeholder="Late approval before service end"
                  value={lateReason}
                  onChange={(e) => setLateReason(e.target.value)}
                />
              </div>
              <Button type="submit">Create Late Paid Order (5-min Hold)</Button>

              {pendingLateOrder && (
                <div className="p-3.5 rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/50 space-y-2 text-xs">
                  <p className="font-semibold text-[#6F5524]">
                    Pending Hold: {pendingLateOrder.reservationCode} •{' '}
                    {formatINR(pendingLateOrder.amountPaise)}
                  </p>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      type="button"
                      onClick={() => handleVerifyLateOrder('verify')}
                    >
                      Confirm Gateway Verification
                    </Button>
                    <Button
                      size="sm"
                      type="button"
                      variant="secondary"
                      onClick={() => handleVerifyLateOrder('failed')}
                    >
                      Cancel &amp; Release Hold
                    </Button>
                  </div>
                </div>
              )}
            </form>
          </div>
        </div>
      )}

      {/* TAB 3: ANALYTICS, PAYMENTS & REPORTS */}
      {tab === 'analytics' && (
        <div className="space-y-6">
          {/* KPI Grid */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-[#142238]/10 rounded-2xl p-4">
              <p className="text-[11px] uppercase tracking-wider text-[#5F6B78]">
                Verified Add-on Revenue
              </p>
              <p className="font-editorial text-2xl text-[#142238] mt-1">
                <AnimatedMoneyCounter paise={analytics.totalRevenuePaise} />
              </p>
              <p className="text-[11px] text-[#5F6B78] mt-1">
                {analytics.successfulPayments} verified payment(s)
              </p>
            </div>
            <div className="bg-white border border-[#142238]/10 rounded-2xl p-4">
              <p className="text-[11px] uppercase tracking-wider text-[#5F6B78]">
                Confirmed Paid Orders
              </p>
              <p className="font-editorial text-2xl text-[#142238] mt-1 tabular-nums">
                {analytics.confirmedOrders}
              </p>
              <p className="text-[11px] text-[#5F6B78] mt-1">
                {analytics.totalReservations} total • {analytics.cancelledOrExpiredOrders} expired/cancelled
              </p>
            </div>
            <div className="bg-white border border-[#142238]/10 rounded-2xl p-4">
              <p className="text-[11px] uppercase tracking-wider text-[#5F6B78]">
                Payment Exceptions
              </p>
              <p className="font-editorial text-2xl text-[#142238] mt-1 tabular-nums">
                {analytics.pendingPayments + analytics.failedPayments}
              </p>
              <p className="text-[11px] text-[#5F6B78] mt-1">
                {analytics.pendingPayments} pending • {analytics.failedPayments} failed/conflict
              </p>
            </div>
            <div className="bg-white border border-[#142238]/10 rounded-2xl p-4">
              <p className="text-[11px] uppercase tracking-wider text-[#5F6B78]">
                Transfers &amp; Refunds
              </p>
              <p className="font-editorial text-2xl text-[#142238] mt-1 tabular-nums">
                {analytics.acceptedTransfers} / {analytics.pendingTransfers}
              </p>
              <p className="text-[11px] text-[#5F6B78] mt-1">
                Refunds: {formatINR(analytics.refundsTotalPaise)}
              </p>
            </div>
          </div>

          {/* Export Actions & Reconciliation */}
          <div className="bg-white border border-[#142238]/10 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={handleExportCsv}>
                <Download className="w-3.5 h-3.5 mr-1.5" />
                Export CSV
              </Button>
              <Button size="sm" variant="secondary" onClick={handleExportExcel}>
                <FileSpreadsheet className="w-3.5 h-3.5 mr-1.5" />
                Export Excel (.xlsx)
              </Button>
              <Button size="sm" variant="secondary" onClick={handlePrintPdfSummary}>
                <Printer className="w-3.5 h-3.5 mr-1.5" />
                Print PDF Summary
              </Button>
            </div>

            <Button size="sm" onClick={handleReconcilePending} disabled={reconciling}>
              <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
              {reconciling ? 'Reconciling…' : 'Reconcile Pending Payments'}
            </Button>
          </div>

          {/* Item-wise Demand */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-[#142238]/10 rounded-2xl p-5">
              <h3 className="text-sm font-semibold text-[#142238] mb-3">
                Item-wise Demand &amp; Revenue
              </h3>
              {analytics.itemDemand.length === 0 ? (
                <EmptyState icon={<TrendingUp className="w-5 h-5" />} title="No demand metrics yet" description="Metrics populate as dishes are confirmed." />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                        <th className="py-2 px-2">Dish</th>
                        <th className="py-2 px-2">Confirmed</th>
                        <th className="py-2 px-2">Remaining</th>
                        <th className="py-2 px-2 text-right">Revenue</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#142238]/8">
                      {analytics.itemDemand.map((it, i) => (
                        <tr key={i}>
                          <td className="py-2 px-2 font-medium text-[#142238]">
                            {it.dishName}
                          </td>
                          <td className="py-2 px-2 tabular-nums">{it.totalPlates}</td>
                          <td className="py-2 px-2 tabular-nums text-[#5F6B78]">
                            {it.remainingStock}
                          </td>
                          <td className="py-2 px-2 text-right tabular-nums font-semibold">
                            {formatINR(it.revenuePaise)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="bg-white border border-[#142238]/10 rounded-2xl p-5">
              <h3 className="text-sm font-semibold text-[#142238] mb-3">
                Daily Revenue Trend
              </h3>
              {analytics.dailyRevenue.length === 0 ? (
                <EmptyState icon={<Calendar className="w-5 h-5" />} title="No daily revenue yet" description="Confirmed reservations appear grouped by serving date." />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                        <th className="py-2 px-2">Serving Date</th>
                        <th className="py-2 px-2">Orders</th>
                        <th className="py-2 px-2 text-right">Revenue</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#142238]/8">
                      {analytics.dailyRevenue.map((d) => (
                        <tr key={d.date}>
                          <td className="py-2 px-2 tabular-nums font-medium">
                            {formatShortDate(d.date)}
                          </td>
                          <td className="py-2 px-2 tabular-nums">{d.reservations}</td>
                          <td className="py-2 px-2 text-right tabular-nums font-semibold">
                            {formatINR(d.revenuePaise)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Payment Ledger & Overrides */}
          <div className="bg-white border border-[#142238]/10 rounded-2xl p-5">
            <h3 className="text-sm font-semibold text-[#142238] mb-3">
              Add-on Payment Transactions &amp; Conflict Overrides
            </h3>
            {payments.length === 0 ? (
              <EmptyState icon={<ShieldAlert className="w-5 h-5" />} title="No payment transactions yet" description="Gateway orders, complimentary issuances, and conflicts appear here." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                      <th className="py-2.5 px-3">Date</th>
                      <th className="py-2.5 px-3">Order / Ref</th>
                      <th className="py-2.5 px-3">Provider</th>
                      <th className="py-2.5 px-3">Amount</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3 text-right">Admin Resolution</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#142238]/8">
                    {payments.map((p) => (
                      <tr key={p.id}>
                        <td className="py-2.5 px-3 tabular-nums text-[#5F6B78]">
                          {formatShortDate(p.created_at)}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-[#142238]">
                          <div>
                            {p.payment_channel === 'manual_upi' && p.upi_utr
                              ? `UTR: ${p.upi_utr}`
                              : p.gateway_order_id ?? (p.is_complimentary ? 'COMPLIMENTARY' : 'PENDING')}
                          </div>
                          {p.gateway_payment_id && (
                            <div className="text-[#5F6B78]">{p.gateway_payment_id}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 capitalize">{p.gateway_provider}</td>
                        <td className="py-2.5 px-3 tabular-nums font-semibold">
                          {formatINR(p.amount_paise)}
                        </td>
                        <td className="py-2.5 px-3">
                          <StatusBadge
                            tone={
                              p.payment_status === 'verified'
                                ? 'approved'
                                : p.payment_status === 'late_conflict' || p.payment_status === 'failed'
                                ? 'rejected'
                                : 'pending'
                            }
                            label={p.payment_status}
                          />
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {['pending', 'initiated', 'late_conflict'].includes(p.payment_status) ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                setOverridePayment(p);
                                setOverrideAction(
                                  p.payment_status === 'late_conflict'
                                    ? 'issue_refund'
                                    : 'confirm_override'
                                );
                                setOverrideReason('');
                                setOverrideRef('');
                              }}
                            >
                              <ShieldAlert className="w-3.5 h-3.5 mr-1" />
                              Resolve / Override
                            </Button>
                          ) : (
                            <span className="text-[11px] text-[#5F6B78]">
                              {p.override_reason ? `Override: ${p.override_reason}` : 'Settled'}
                            </span>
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
      )}

      {/* TAB 4: SETTINGS & AUDIT */}
      {tab === 'dish_library' && <AddonDishLibraryPanel />}
      {tab === 'payments' && (
        <AddonPaymentVerificationPanel payments={payments} onRefresh={onRefresh} />
      )}
      {tab === 'collection' && <AddonQrCollectionScannerPanel />}
      {tab === 'kitchen' && <AddonKitchenPrepPanel />}
      {tab === 'reception_qr' && <AddonReceptionQrPosterPanel />}

      {tab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form
            onSubmit={handleSaveSettings}
            className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-[#142238]">
                  Add-on Portal Policy Settings
                </h3>
                <p className="text-xs text-[#5F6B78] mt-0.5">
                  Configure visibility window, cart expiry, stock warnings &amp; reminders.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={handleDispatchReminders}
              >
                Dispatch Due Reminders
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Visible Advance Days"
                type="number"
                min={1}
                value={visDays}
                onChange={(e) => setVisDays(e.target.value)}
              />
              <Input
                label="Unpaid Cart Expiry (minutes)"
                type="number"
                min={5}
                value={cartExpMin}
                onChange={(e) => setCartExpMin(e.target.value)}
              />
              <Input
                label="Default Limited Stock Threshold"
                type="number"
                min={1}
                value={limThresh}
                onChange={(e) => setLimThresh(e.target.value)}
              />
              <Input
                label="Booking Closing Reminder (min)"
                type="number"
                min={5}
                value={bookRemMin}
                onChange={(e) => setBookRemMin(e.target.value)}
              />
              <Input
                label="Serving Window Reminder (min)"
                type="number"
                min={5}
                value={colRemMin}
                onChange={(e) => setColRemMin(e.target.value)}
              />
            </div>

            <div className="space-y-2 pt-1 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifInApp}
                  onChange={(e) => setNotifInApp(e.target.checked)}
                />
                <span className="text-[#142238] font-medium">
                  Enable In-App Add-on Notifications
                </span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifEmail}
                  onChange={(e) => setNotifEmail(e.target.checked)}
                />
                <span className="text-[#142238] font-medium">
                  Enable Add-on Email Dispatches
                </span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={publicOrderingEnabled}
                  onChange={(e) => setPublicOrderingEnabled(e.target.checked)}
                />
                <span className="text-[#142238] font-medium">
                  Enable Permanent Public Ordering Page (/addons)
                </span>
              </label>
            </div>

            <Button type="submit" disabled={savingSettings}>
              {savingSettings ? 'Saving…' : 'Save Add-on Configuration'}
            </Button>
          </form>

          {/* Permanent Reception QR Station */}
          <div className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#142238]">
                  Permanent Mess Reception Ordering QR
                </h3>
                <p className="text-xs text-[#5F6B78] mt-0.5">
                  Print once for mess reception. Always points to <code>/addons</code> and dynamically loads all published dates &amp; dishes. Students receive an order QR confirmation ticket after payment.
                </p>
              </div>
              <StatusBadge
                tone={publicOrderingEnabled ? 'approved' : 'rejected'}
                label={publicOrderingEnabled ? 'Active' : 'Paused'}
              />
            </div>

            <div className="flex flex-col sm:flex-row items-center gap-5 p-4 rounded-2xl bg-[#F7F7F3] border border-[#142238]/10">
              <img
                src={permanentReceptionQrUrl}
                alt="Permanent Reception Ordering QR for /addons"
                className="w-36 h-36 rounded-xl bg-white p-2 border border-[#142238]/12 shrink-0"
              />
              <div className="space-y-2.5 min-w-0 flex-1 text-xs">
                <p className="font-mono text-[#142238] bg-white px-3 py-2 rounded-lg border border-[#142238]/10 break-all">
                  {permanentOrderingUrl}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={handleCopyPermanentUrl}
                  >
                    <Copy className="w-3.5 h-3.5 mr-1.5" />
                    Copy Permanent URL
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={handleDownloadReceptionQrPoster}
                  >
                    <QrCode className="w-3.5 h-3.5 mr-1.5" />
                    Download Printable QR Poster
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => window.open('/addons', '_blank', 'noopener,noreferrer')}
                  >
                    <ExternalLink className="w-3.5 h-3.5 mr-1.5" />
                    Test /addons
                  </Button>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white border border-[#142238]/10 rounded-2xl p-6 space-y-3 lg:col-span-2">
            <h3 className="text-sm font-semibold text-[#142238]">
              Immutable Add-on Audit Log ({auditLogs.length})
            </h3>
            {auditLogs.length === 0 ? (
              <EmptyState icon={<Settings className="w-5 h-5" />} title="No audit events yet" description="Stock changes, overrides, cancellations & settings edits log here." />
            ) : (
              <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
                {auditLogs.map((a) => (
                  <div
                    key={a.id}
                    className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/8 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#142238]">{a.action}</span>
                      <span className="text-[11px] text-[#5F6B78] tabular-nums">
                        {new Date(a.created_at).toLocaleString('en-IN')}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#5F6B78]">
                      By {a.actor?.full_name ?? a.actor_id} • {a.target_table}
                    </p>
                    {a.reason && (
                      <p className="text-[11px] text-[#202A36]">Reason: {a.reason}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Create / Multi-Date / Edit Dish Modal */}
      <Modal
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={editingId ? 'Edit Add-on Dish' : 'Create / Multi-Date Publish Add-on'}
        subtitle="Prices are stored securely in paise; editing increments dish version for active carts."
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setEditorOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleSaveDish} disabled={savingDish}>
              {savingDish ? 'Saving…' : editingId ? 'Save Changes' : 'Save & Publish Dates'}
            </Button>
          </div>
        }
      >
        <form onSubmit={handleSaveDish} className="space-y-3 max-h-[68vh] overflow-y-auto pr-1">
          <Input
            label="Dish Name"
            placeholder="e.g. Pepper Chicken Plate"
            value={dishName}
            onChange={(e) => setDishName(e.target.value)}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Meal Category"
              value={mealCategory}
              onChange={(e) => setMealCategory(e.target.value as AddonMealCategory)}
            >
              <option value="breakfast">Breakfast</option>
              <option value="lunch">Lunch</option>
              <option value="snacks">Evening Snacks</option>
              <option value="dinner">Dinner</option>
            </Select>
            <Select
              label="Dietary Category"
              value={dietaryCategory}
              onChange={(e) => setDietaryCategory(e.target.value as AddonDietaryCategory)}
            >
              <option value="veg">Vegetarian</option>
              <option value="non_veg">Non-Vegetarian</option>
              <option value="egg">Egg</option>
            </Select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label={editingId ? 'Serving Date' : 'From Serving Date'}
              type="date"
              value={fromServingDate}
              onChange={(e) => setFromServingDate(e.target.value)}
            />
            {!editingId && (
              <Input
                label="To Serving Date (inclusive, up to 31 days)"
                type="date"
                value={toServingDate}
                onChange={(e) => setToServingDate(e.target.value)}
              />
            )}
          </div>

          <div className="grid grid-cols-3 gap-3">
            <Input
              label="Price / Plate (₹)"
              type="number"
              min={0}
              value={priceRupees}
              onChange={(e) => setPriceRupees(e.target.value)}
            />
            <Input
              label="Total Stock"
              type="number"
              min={0}
              value={totalStockInput}
              onChange={(e) => setTotalStockInput(e.target.value)}
            />
            <Input
              label="Limited Threshold"
              type="number"
              min={1}
              value={limitedThresholdInput}
              onChange={(e) => setLimitedThresholdInput(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Portion Size"
              value={portionSize}
              onChange={(e) => setPortionSize(e.target.value)}
            />
            <Input
              label="Allergens"
              value={allergens}
              onChange={(e) => setAllergens(e.target.value)}
            />
          </div>

          <Input
            label="Ingredients"
            placeholder="Chicken, black pepper, curry leaves..."
            value={ingredients}
            onChange={(e) => setIngredients(e.target.value)}
          />
          <Input
            label="Description"
            placeholder="Freshly prepared hot add-on plate served at Mess Counter"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Input
              label="Booking Opens"
              type="time"
              value={bookingOpensTime}
              onChange={(e) => setBookingOpensTime(e.target.value)}
            />
            <Input
              label="Booking Closes"
              type="time"
              value={bookingClosesTime}
              onChange={(e) => setBookingClosesTime(e.target.value)}
            />
            <Input
              label="Serving Starts"
              type="time"
              value={collectionStartsTime}
              onChange={(e) => setCollectionStartsTime(e.target.value)}
            />
            <Input
              label="Serving Ends"
              type="time"
              value={collectionEndsTime}
              onChange={(e) => setCollectionEndsTime(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
            <Select
              label="Publish Status"
              value={listingStatus}
              onChange={(e) => setListingStatus(e.target.value as AddonListingStatus)}
            >
              <option value="published">Published</option>
              <option value="draft">Draft</option>
              <option value="unpublished">Unpublished</option>
            </Select>
            <label className="block text-xs">
              <span className="block font-medium text-[#142238] mb-1">
                Food Photo (optional)
              </span>
              <div className="flex items-center gap-2">
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleImageUpload}
                  className="text-xs file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-[#142238]/15 file:bg-[#F7F7F3] file:text-xs"
                />
                {uploadingImage && <Upload className="w-4 h-4 animate-pulse text-[#142238]" />}
              </div>
            </label>
          </div>

          {editingId && (
            <Input
              label="Admin Change Note"
              placeholder="Updated price / timings / portion details"
              value={changeNote}
              onChange={(e) => setChangeNote(e.target.value)}
            />
          )}
        </form>
      </Modal>

      {/* Adjust Stock Modal */}
      <Modal
        open={Boolean(stockModalListing)}
        onClose={() => setStockModalListing(null)}
        title="Adjust Dish Stock Pool"
        subtitle="Cannot reduce below confirmed reservations + active 5-minute checkout holds."
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setStockModalListing(null)}>
              Cancel
            </Button>
            <Button onClick={handleStockAdjustment}>Update Stock</Button>
          </div>
        }
      >
        {stockModalListing && (
          <div className="space-y-3 text-xs">
            <p className="text-[#5F6B78]">
              Confirmed: <strong>{stockModalListing.confirmed_qty}</strong> • Active holds:{' '}
              <strong>{stockModalListing.held_qty}</strong> • Minimum allowed:{' '}
              <strong>
                {stockModalListing.confirmed_qty + stockModalListing.held_qty}
              </strong>
            </p>
            <Input
              label="New Total Stock Quantity"
              type="number"
              min={stockModalListing.confirmed_qty + stockModalListing.held_qty}
              value={newStockValue}
              onChange={(e) => setNewStockValue(e.target.value)}
            />
            <Input
              label="Mandatory Audit Reason"
              placeholder="Added second batch in kitchen"
              value={stockReason}
              onChange={(e) => setStockReason(e.target.value)}
            />
          </div>
        )}
      </Modal>

      {/* Cancel Listing Modal */}
      <Modal
        open={Boolean(cancelModalListing)}
        onClose={() => setCancelModalListing(null)}
        title="Cancel Add-on Dish"
        subtitle="Creates refund or alternative resolution entries for all confirmed holders."
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCancelModalListing(null)}>
              Back
            </Button>
            <Button variant="reject" onClick={handleCancelListing}>
              Confirm Dish Cancellation
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="p-3 rounded-xl bg-[#FDF2F1] border border-[#9E342D]/20 text-xs text-[#9E342D] flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Cancelling <strong>{cancelModalListing?.dish_name}</strong> invalidates active QR tickets and initiates member resolution.
            </span>
          </div>
          <Select
            label="Resolution Mode"
            value={cancelResolution}
            onChange={(e) =>
              setCancelResolution(
                e.target.value as 'automatic_refund' | 'manual_refund' | 'alternative_item'
              )
            }
          >
            <option value="automatic_refund">Automatic Gateway Refund</option>
            <option value="manual_refund">Manual Bank/Cash Refund</option>
            <option value="alternative_item">Offer Alternative Dish</option>
          </Select>
          {cancelResolution === 'alternative_item' && (
            <Input
              label="Alternative Item Description"
              placeholder="Substitute Paneer Tikka Plate"
              value={cancelAltNote}
              onChange={(e) => setCancelAltNote(e.target.value)}
            />
          )}
          <Input
            label="Mandatory Cancellation Reason"
            placeholder="Kitchen supply unavailable..."
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
          />
        </div>
      </Modal>

      {/* Date Change Proposal Modal */}
      <Modal
        open={Boolean(dateChangeListing)}
        onClose={() => setDateChangeListing(null)}
        title="Propose Serving Date Change"
        subtitle="Existing confirmed holders keep their spot or may reject & request a refund."
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDateChangeListing(null)}>
              Cancel
            </Button>
            <Button onClick={handleProposeDateChange}>
              <CalendarPlus className="w-3.5 h-3.5 mr-1.5" />
              Send Date Change Proposal
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <Input
            label="New Proposed Serving Date"
            type="date"
            value={proposedDate}
            onChange={(e) => setProposedDate(e.target.value)}
          />
          <Input
            label="Reason for Schedule Change"
            placeholder="Special menu shifted to Sunday dinner"
            value={dateChangeReason}
            onChange={(e) => setDateChangeReason(e.target.value)}
          />
        </div>
      </Modal>

      {/* Safe Delete Listing Confirmation Modal */}
      <Modal
        open={Boolean(deleteModalListing)}
        onClose={() => !deletingListing && setDeleteModalListing(null)}
        title="Delete Add-on Listing"
        subtitle="Permanent removal with paid-order & financial record safety checks."
        footer={
          deleteModalListing && deleteCheck && (
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="secondary"
                disabled={deletingListing}
                onClick={() => setDeleteModalListing(null)}
              >
                Back
              </Button>
              {!deleteCheck.canDelete ? (
                <Button
                  variant="reject"
                  onClick={() => {
                    const target = deleteModalListing;
                    setDeleteModalListing(null);
                    setCancelModalListing(target);
                    setCancelReason('');
                  }}
                >
                  Cancel &amp; Resolve Orders First
                </Button>
              ) : (
                <Button
                  variant="reject"
                  loading={deletingListing}
                  disabled={
                    deletingListing ||
                    !deleteAckChecked ||
                    deleteConfirmText.trim().toUpperCase() !== 'DELETE'
                  }
                  onClick={handleConfirmDeleteListing}
                >
                  <Trash2 className="w-3.5 h-3.5 mr-1.5" />
                  Permanently Delete Listing
                </Button>
              )}
            </div>
          )
        }
      >
        {deleteModalListing && deleteCheck && (
          <div className="space-y-4 text-xs">
            {/* Dish Schedule Details */}
            <div className="p-4 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 space-y-1.5">
              <div className="flex justify-between gap-3">
                <span className="text-[#5F6B78]">Dish Name</span>
                <strong className="text-[#142238]">{deleteModalListing.dish_name}</strong>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[#5F6B78]">Scheduled Date</span>
                <strong className="text-[#142238] tabular-nums">
                  {formatShortDate(deleteModalListing.serving_date)}
                </strong>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[#5F6B78]">Meal Category</span>
                <strong className="text-[#142238]">
                  {formatMealCategoryLabel(deleteModalListing.meal_category)}
                </strong>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[#5F6B78]">Current Status &amp; Price</span>
                <strong className="text-[#142238] tabular-nums capitalize">
                  {deleteModalListing.status} · {formatINR(deleteModalListing.price_paise)}
                </strong>
              </div>
            </div>

            {!deleteCheck.canDelete ? (
              <div className="p-3.5 rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 text-[#9E342D] space-y-2">
                <div className="flex items-start gap-2 font-semibold">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>Cannot Delete While Paid or Active Orders Exist</span>
                </div>
                <p>{deleteCheck.blockingReason}</p>
                <p className="text-[#202A36]">
                  Student purchase history, payment records, and QR tickets are protected and will{' '}
                  <strong>not</strong> be silently deleted. Cancel and resolve existing orders first using{' '}
                  <strong>Cancel &amp; Resolve Orders First</strong> below, then delete the listing.
                </p>
              </div>
            ) : (
              <>
                <div className="p-3.5 rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 text-[#9E342D] flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    <strong>Permanent deletion cannot be undone.</strong> This listing will be removed immediately from the active serving calendar and student ordering page. Financial audit records{deleteCheck.resolvedHistoricalCount > 0 ? ` and ${deleteCheck.resolvedHistoricalCount} resolved historical order record(s)` : ''} remain preserved.
                  </span>
                </div>

                {/* Second Confirmation Step */}
                <div className="space-y-3 pt-1">
                  <label className="flex items-start gap-2.5 p-3 rounded-xl border border-[#142238]/12 bg-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={deleteAckChecked}
                      onChange={(e) => setDeleteAckChecked(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span className="text-[#142238] font-medium leading-snug">
                      I confirm permanent deletion of <strong>{deleteModalListing.dish_name}</strong> ({formatShortDate(deleteModalListing.serving_date)} · {formatMealCategoryLabel(deleteModalListing.meal_category)}) and understand this action cannot be undone.
                    </span>
                  </label>

                  <Input
                    label="Type DELETE to confirm permanent removal"
                    placeholder="DELETE"
                    value={deleteConfirmText}
                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                  />
                </div>
              </>
            )}
          </div>
        )}
      </Modal>

      {/* Payment Override Modal */}
      <Modal
        open={Boolean(overridePayment)}
        onClose={() => setOverridePayment(null)}
        title="Admin Payment Conflict Resolution"
        subtitle="Mandatory reason & immutable audit entry enforced."
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOverridePayment(null)}>
              Cancel
            </Button>
            <Button onClick={handleSubmitOverride}>Apply Override</Button>
          </div>
        }
      >
        <div className="space-y-3">
          <Select
            label="Resolution Action"
            value={overrideAction}
            onChange={(e) =>
              setOverrideAction(e.target.value as 'confirm_override' | 'issue_refund')
            }
          >
            <option value="confirm_override">Confirm Override &amp; Issue Ticket (if stock allows)</option>
            <option value="issue_refund">Issue Refund for Late / Conflicted Payment</option>
          </Select>
          <Input
            label="Gateway / Bank Settlement Ref (optional)"
            placeholder="UTR or RRN"
            value={overrideRef}
            onChange={(e) => setOverrideRef(e.target.value)}
          />
          <Input
            label="Mandatory Override Reason"
            placeholder="Verified bank statement settlement..."
            value={overrideReason}
            onChange={(e) => setOverrideReason(e.target.value)}
          />
        </div>
      </Modal>

      {/* Receipt Modal */}
      <AddonReceiptModal
        receipt={selectedReceipt}
        onClose={() => setSelectedReceipt(null)}
      />

      {/* Associate Flagged Public Order Modal */}
      <Modal
        open={Boolean(associateRes)}
        onClose={() => setAssociateRes(null)}
        title="Associate Flagged Public Order"
        subtitle="Verify university records before linking a flagged /addons order to a BASEU portal account."
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAssociateRes(null)}>
              Cancel
            </Button>
            <Button onClick={handleAssociateFlaggedOrder}>
              Link to Portal History
            </Button>
          </div>
        }
      >
        {associateRes && (
          <div className="space-y-3 text-xs">
            <div className="p-3 rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/50 text-[#6F5524] space-y-1">
              <p>
                <strong>Submitted Name:</strong> {associateRes.customer_name} •{' '}
                <strong>Submitted Reg No:</strong> {associateRes.customer_reg_no ?? '—'}
              </p>
              {associateRes.identity_flag_reason && (
                <p>{associateRes.identity_flag_reason}</p>
              )}
            </div>
            <Select
              label="Verified BASEU Student / Teacher Profile"
              value={associateProfileId}
              onChange={(e) => setAssociateProfileId(e.target.value)}
            >
              <option value="">Select verified account…</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.full_name} ({m.student_roll_no || m.university_email}) • {m.role}
                </option>
              ))}
            </Select>
            <Input
              label="Mandatory Verification Note"
              placeholder="Confirmed against ID card / university register..."
              value={associateReason}
              onChange={(e) => setAssociateReason(e.target.value)}
            />
          </div>
        )}
      </Modal>

      {/* Download Paid Serving List Modal */}
      <Modal
        open={servingModalOpen}
        onClose={() => setServingModalOpen(false)}
        title="Download Paid Serving List"
        subtitle="Verified paid add-on orders sorted by Dish and Student Name for serving staff."
        maxWidthClass="max-w-3xl"
        footer={
          <div className="flex flex-wrap justify-between items-center gap-2 w-full">
            <span className="text-[11px] text-[#5F6B78]">
              Generated: {formatShortDate(servingListSummary.generatedAtIso)}
            </span>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setServingModalOpen(false)}>
                Close
              </Button>
              <Button
                variant="secondary"
                disabled={servingListSummary.rows.length === 0}
                onClick={handleDownloadServingListCsv}
              >
                <Download className="w-3.5 h-3.5 mr-1.5" />
                Download CSV
              </Button>
              <Button
                disabled={servingListSummary.rows.length === 0}
                onClick={handleDownloadServingListExcel}
              >
                <FileSpreadsheet className="w-3.5 h-3.5 mr-1.5" />
                Download Excel (.xlsx)
              </Button>
            </div>
          </div>
        }
      >
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-[#5F6B78] mb-1">
                Serving Date
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  aria-label="Serving List Date"
                  value={servingExportDate}
                  onChange={(e) => setServingExportDate(e.target.value)}
                  className="h-10 flex-1 px-3 rounded-xl bg-white text-[#202A36] border border-[#142238]/14 text-xs"
                />
                {servingExportDate && (
                  <Button
                    size="sm"
                    variant="secondary"
                    type="button"
                    onClick={() => setServingExportDate('')}
                  >
                    All Dates
                  </Button>
                )}
              </div>
            </div>

            <Select
              label="Dish Filter"
              value={servingExportDish}
              onChange={(e) => setServingExportDish(e.target.value)}
            >
              <option value="all">All Dishes</option>
              {uniqueOrderedDishes.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </Select>
          </div>

          <div className="p-3 rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/55 text-[#245235]">
            Only <strong>successfully paid orders</strong> are included. Unpaid, pending, failed, and cancelled orders are automatically excluded.
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10">
              <span className="text-[10px] uppercase text-[#5F6B78] block">
                Selected Serving Date
              </span>
              <strong className="text-sm text-[#142238]">
                {servingExportDate ? formatShortDate(servingExportDate) : 'All Dates'}
              </strong>
            </div>
            <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10">
              <span className="text-[10px] uppercase text-[#5F6B78] block">
                Total Paid Orders
              </span>
              <strong className="text-sm text-[#142238] tabular-nums">
                {servingListSummary.totalOrders}
              </strong>
            </div>
            <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 col-span-2 sm:col-span-1">
              <span className="text-[10px] uppercase text-[#5F6B78] block">
                Total Plates Required
              </span>
              <strong className="text-sm text-[#142238] tabular-nums">
                {servingListSummary.grandTotalQuantity}
              </strong>
            </div>
          </div>

          {servingListSummary.dishTotals.length > 0 && (
            <div className="rounded-xl border border-[#142238]/10 p-3 space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5F6B78]">
                Preparation Quantity by Dish
              </p>
              <div className="flex flex-wrap gap-2">
                {servingListSummary.dishTotals.map((dt) => (
                  <span
                    key={dt.dish}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F7F7F3] border border-[#142238]/10 text-[#142238] font-medium"
                  >
                    <span>{dt.dish}:</span>
                    <strong className="tabular-nums">{dt.totalQuantity}</strong>
                  </span>
                ))}
              </div>
            </div>
          )}

          {servingListSummary.rows.length === 0 ? (
            <EmptyState
              icon={<FileSpreadsheet className="w-5 h-5" />}
              title="No paid orders for this selection"
              description="Adjust the serving date or select All Dishes / All Dates to inspect verified paid orders."
            />
          ) : (
            <div className="max-h-64 overflow-y-auto rounded-xl border border-[#142238]/10">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-[#F7F7F3] border-b border-[#142238]/10 text-[11px] uppercase text-[#5F6B78]">
                  <tr>
                    <th className="py-2 px-3">Student Name</th>
                    <th className="py-2 px-3">Registration Number</th>
                    <th className="py-2 px-3">Dish</th>
                    <th className="py-2 px-3 text-right">Quantity</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#142238]/8">
                  {servingListSummary.rows.map((row, i) => (
                    <tr key={`${row.orderId}-${row.dish}-${i}`}>
                      <td className="py-2 px-3 font-medium text-[#142238]">
                        {row.studentName}
                      </td>
                      <td className="py-2 px-3 font-mono text-[#5F6B78] tabular-nums">
                        {row.registrationNumber}
                      </td>
                      <td className="py-2 px-3 text-[#142238]">{row.dish}</td>
                      <td className="py-2 px-3 text-right font-semibold tabular-nums text-[#142238]">
                        {row.quantity}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
};
