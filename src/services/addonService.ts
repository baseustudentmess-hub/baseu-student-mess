import { requireSupabase } from '../lib/supabase';
import type {
  AddonAuditLogRecord,
  AddonCartItemRecord,
  AddonCartRecord,
  AddonCustomerCategory,
  AddonListingRecord,
  AddonPaymentRecord,
  AddonQrTicketRecord,
  AddonReceiptRecord,
  AddonRefundRecord,
  AddonReservationRecord,
  AddonTransferRecord,
  PublicAddonCatalogPayload,
  PublicOrderLookupResponse,
} from '../types/addon';
import type { PortalSettingsRecord, ProfileRecord } from '../types/portal';

function normalizeAddonErr(err: unknown): string {
  const msg =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object'
      ? Array.from(
          new Set(
            [
              (err as { message?: unknown }).message,
              (err as { details?: unknown }).details,
            ]
              .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
              .map((v) => v.trim())
          )
        ).join(' — ')
      : String(err ?? '');
  return msg || 'Add-on operation failed.';
}

async function invokeAddonEdgeFunction<T>(
  functionName: 'addon-create-order' | 'addon-public-lookup' | 'addon-verify-payment',
  body: Record<string, unknown>,
  fallbackMessage: string
): Promise<T> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.functions.invoke(functionName, {
    body,
  });

  if (error) {
    let detailedMessage = error.message || fallbackMessage;
    const context = (error as { context?: Response }).context;
    if (context && typeof context.json === 'function') {
      try {
        const errBody = (await context.json()) as { error?: string };
        if (errBody?.error) {
          detailedMessage = errBody.error;
        }
      } catch {
        // Ignore non-JSON error body
      }
    }

    if (
      detailedMessage.includes('Failed to send a request to the Edge Function') ||
      detailedMessage.includes('FunctionsFetchError')
    ) {
      throw new Error(
        `Backend service "${functionName}" is not reachable yet. Please ensure the Supabase Edge Functions are deployed and your internet connection is active.`
      );
    }

    throw new Error(detailedMessage);
  }

  if (data && typeof data === 'object' && 'error' in data && data.error) {
    throw new Error(String((data as { error: unknown }).error));
  }

  return data as T;
}

export interface StudentAddonPortalData {
  listings: AddonListingRecord[];
  cart: AddonCartRecord | null;
  cartItems: AddonCartItemRecord[];
  reservations: AddonReservationRecord[];
  payments: AddonPaymentRecord[];
  receipts: AddonReceiptRecord[];
  tickets: AddonQrTicketRecord[];
  transfers: AddonTransferRecord[];
  refunds: AddonRefundRecord[];
  settings: PortalSettingsRecord | null;
}

export interface AdminAddonPortalData {
  listings: AddonListingRecord[];
  reservations: AddonReservationRecord[];
  payments: AddonPaymentRecord[];
  receipts: AddonReceiptRecord[];
  tickets: AddonQrTicketRecord[];
  transfers: AddonTransferRecord[];
  refunds: AddonRefundRecord[];
  auditLogs: AddonAuditLogRecord[];
  eligibleMembers: ProfileRecord[];
  settings: PortalSettingsRecord | null;
}

export async function fetchStudentAddonPortalData(
  userId: string
): Promise<StudentAddonPortalData> {
  const supabase = requireSupabase();
  try {
    await supabase.rpc('addon_release_expired_holds');
  } catch {
    // Non-blocking if migration 0012 not applied yet
  }

  const [
    listingsRes,
    cartRes,
    cartItemsRes,
    resRes,
    resItemsRes,
    payRes,
    rcptRes,
    tktRes,
    trRes,
    refRes,
    setRes,
  ] = await Promise.all([
    supabase
      .from('addon_listings')
      .select('*')
      .order('serving_date', { ascending: true })
      .order('meal_category', { ascending: true }),
    supabase
      .from('addon_carts')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle(),
    supabase
      .from('addon_cart_items')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true }),
    supabase
      .from('addon_reservations')
      .select('*')
      .order('serving_date', { ascending: false }),
    supabase.from('addon_reservation_items').select('*'),
    supabase
      .from('addon_payments')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    supabase
      .from('addon_receipts')
      .select('*')
      .order('issued_at', { ascending: false }),
    supabase
      .from('addon_qr_tickets')
      .select('*')
      .eq('owner_id', userId)
      .order('serving_date', { ascending: false }),
    supabase
      .from('addon_transfers')
      .select(
        `
          *,
          sender:profiles!addon_transfers_sender_id_fkey(full_name, student_roll_no),
          recipient:profiles!addon_transfers_recipient_id_fkey(full_name, student_roll_no)
        `
      )
      .or(`sender_id.eq.${userId},recipient_id.eq.${userId}`)
      .order('created_at', { ascending: false }),
    supabase
      .from('addon_refunds')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    supabase.from('portal_settings').select('*').eq('id', 1).maybeSingle(),
  ]);

  const itemsByRes = new Map<string, AddonReservationRecord['items']>();
  for (const item of resItemsRes.data ?? []) {
    const arr = itemsByRes.get(item.reservation_id) ?? [];
    arr!.push(item);
    itemsByRes.set(item.reservation_id, arr);
  }

  const ticketList = (tktRes.error ? [] : tktRes.data ?? []) as AddonQrTicketRecord[];
  const ownedTicketResIds = new Set(ticketList.map((t) => t.reservation_id));

  const reservations = ((resRes.data ?? []) as AddonReservationRecord[])
    .filter((r) => r.user_id === userId || ownedTicketResIds.has(r.id))
    .map((r) => ({ ...r, items: itemsByRes.get(r.id) ?? [] }));

  return {
    listings: (listingsRes.error ? [] : listingsRes.data ?? []) as AddonListingRecord[],
    cart: (cartRes.error ? null : cartRes.data) as AddonCartRecord | null,
    cartItems: (cartItemsRes.error ? [] : cartItemsRes.data ?? []) as AddonCartItemRecord[],
    reservations,
    payments: (payRes.error ? [] : payRes.data ?? []) as AddonPaymentRecord[],
    receipts: (rcptRes.error ? [] : rcptRes.data ?? []) as AddonReceiptRecord[],
    tickets: ticketList,
    transfers: (trRes.error ? [] : trRes.data ?? []) as AddonTransferRecord[],
    refunds: (refRes.error ? [] : refRes.data ?? []) as AddonRefundRecord[],
    settings: (setRes.data as PortalSettingsRecord | null) ?? null,
  };
}

export async function fetchAdminAddonPortalData(): Promise<AdminAddonPortalData> {
  const supabase = requireSupabase();
  try {
    await supabase.rpc('addon_release_expired_holds');
  } catch {
    // Non-blocking
  }

  const [
    listingsRes,
    resRes,
    resItemsRes,
    payRes,
    rcptRes,
    tktRes,
    trRes,
    refRes,
    auditRes,
    membersRes,
    setRes,
  ] = await Promise.all([
    supabase
      .from('addon_listings')
      .select('*')
      .order('serving_date', { ascending: false }),
    supabase
      .from('addon_reservations')
      .select(
        `
          *,
          holder:profiles!addon_reservations_user_id_fkey(id, full_name, student_roll_no, university_email, role)
        `
      )
      .order('created_at', { ascending: false })
      .limit(400),
    supabase.from('addon_reservation_items').select('*'),
    supabase
      .from('addon_payments')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(400),
    supabase
      .from('addon_receipts')
      .select('*')
      .order('issued_at', { ascending: false })
      .limit(400),
    supabase
      .from('addon_qr_tickets')
      .select(
        `
          *,
          holder:profiles!addon_qr_tickets_owner_id_fkey(id, full_name, student_roll_no, university_email, role)
        `
      )
      .order('serving_date', { ascending: false })
      .limit(400),
    supabase
      .from('addon_transfers')
      .select(
        `
          *,
          sender:profiles!addon_transfers_sender_id_fkey(full_name, student_roll_no),
          recipient:profiles!addon_transfers_recipient_id_fkey(full_name, student_roll_no)
        `
      )
      .order('created_at', { ascending: false })
      .limit(200),
    supabase
      .from('addon_refunds')
      .select('*')
      .order('created_at', { ascending: false }),
    supabase
      .from('addon_audit_logs')
      .select(
        `
          *,
          actor:profiles!addon_audit_logs_actor_id_fkey(full_name, university_email)
        `
      )
      .order('created_at', { ascending: false })
      .limit(150),
    supabase
      .from('profiles')
      .select('*')
      .in('role', ['student', 'teacher'])
      .eq('account_status', 'active')
      .order('full_name', { ascending: true }),
    supabase.from('portal_settings').select('*').eq('id', 1).maybeSingle(),
  ]);

  const itemsByRes = new Map<string, AddonReservationRecord['items']>();
  for (const it of resItemsRes.data ?? []) {
    const arr = itemsByRes.get(it.reservation_id) ?? [];
    arr!.push(it);
    itemsByRes.set(it.reservation_id, arr);
  }

  return {
    listings: (listingsRes.error ? [] : listingsRes.data ?? []) as AddonListingRecord[],
    reservations: ((resRes.error ? [] : resRes.data ?? []) as AddonReservationRecord[]).map(
      (r) => ({ ...r, items: itemsByRes.get(r.id) ?? [] })
    ),
    payments: (payRes.error ? [] : payRes.data ?? []) as AddonPaymentRecord[],
    receipts: (rcptRes.error ? [] : rcptRes.data ?? []) as AddonReceiptRecord[],
    tickets: (tktRes.error ? [] : tktRes.data ?? []) as AddonQrTicketRecord[],
    transfers: (trRes.error ? [] : trRes.data ?? []) as AddonTransferRecord[],
    refunds: (refRes.error ? [] : refRes.data ?? []) as AddonRefundRecord[],
    auditLogs: (auditRes.error ? [] : auditRes.data ?? []) as AddonAuditLogRecord[],
    eligibleMembers: (membersRes.error ? [] : membersRes.data ?? []) as ProfileRecord[],
    settings: (setRes.data as PortalSettingsRecord | null) ?? null,
  };
}

export async function uploadAddonImageFile(file: File): Promise<string> {
  const supabase = requireSupabase();
  const ext = file.name.split('.').pop()?.toLowerCase() ?? 'jpg';
  const safeExt = ['png', 'jpg', 'jpeg', 'webp'].includes(ext) ? ext : 'jpg';
  const path = `dishes/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${safeExt}`;

  const { error } = await supabase.storage
    .from('addon-images')
    .upload(path, file, { cacheControl: '3600', upsert: false });
  if (error) throw new Error(`Image upload failed: ${error.message}`);

  const { data } = supabase.storage.from('addon-images').getPublicUrl(path);
  return data.publicUrl;
}

export async function upsertAddonListingsBulkAdmin(
  listings: Array<Record<string, unknown>>
): Promise<AddonListingRecord[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_admin_upsert_listings_bulk', {
    p_listings: listings,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return (data.listings ?? []) as AddonListingRecord[];
}

export async function adjustAddonStockAdmin(params: {
  listingId: string;
  newTotalStock: number;
  reason: string;
}): Promise<AddonListingRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_admin_adjust_stock', {
    p_listing_id: params.listingId,
    p_new_total_stock: params.newTotalStock,
    p_reason: params.reason,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as AddonListingRecord;
}

export async function cancelAddonListingAdmin(params: {
  listingId: string;
  reason: string;
  resolutionType: 'automatic_refund' | 'manual_refund' | 'alternative_item';
  alternativeNote?: string;
}): Promise<{ affected_reservations: number }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_admin_cancel_listing', {
    p_listing_id: params.listingId,
    p_reason: params.reason,
    p_resolution_type: params.resolutionType,
    p_alternative_note: params.alternativeNote?.trim() || null,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as { affected_reservations: number };
}

export async function deleteAddonListingAdmin(params: {
  listingId: string;
}): Promise<{
  deleted: boolean;
  listing_id: string;
  dish_name: string;
  preserved_historical_orders: number;
}> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_admin_delete_listing', {
    p_listing_id: params.listingId,
  });
  if (error || !data) {
    const msg = normalizeAddonErr(error);
    if (msg.includes('addon_admin_delete_listing')) {
      throw new Error(
        'Database migration 202612190014_addon_delete_listing.sql must be applied in Supabase before deleting add-on listings.'
      );
    }
    throw new Error(msg);
  }
  return data as {
    deleted: boolean;
    listing_id: string;
    dish_name: string;
    preserved_historical_orders: number;
  };
}

export async function updateAddonSettingsAdmin(params: {
  visibilityDays: number;
  cartExpiryMinutes: number;
  limitedThreshold: number;
  bookingReminderMinutes: number;
  collectionReminderMinutes: number;
  notificationsInApp: boolean;
  notificationsEmail: boolean;
  publicOrderingEnabled?: boolean;
}): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('addon_admin_update_settings', {
    p_visibility_days: params.visibilityDays,
    p_cart_expiry_minutes: params.cartExpiryMinutes,
    p_limited_threshold: params.limitedThreshold,
    p_booking_reminder_minutes: params.bookingReminderMinutes,
    p_collection_reminder_minutes: params.collectionReminderMinutes,
    p_notifications_in_app: params.notificationsInApp,
    p_notifications_email: params.notificationsEmail,
    p_public_ordering_enabled: params.publicOrderingEnabled ?? true,
  });
  if (error) throw new Error(normalizeAddonErr(error));
}

export async function upsertAddonCartItem(params: {
  listingId: string;
  quantity: number;
}): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('addon_upsert_cart_item', {
    p_listing_id: params.listingId,
    p_quantity: params.quantity,
  });
  if (error) throw new Error(normalizeAddonErr(error));
}

export async function acceptAddonCartChanges(): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('addon_accept_cart_changes');
  if (error) throw new Error(normalizeAddonErr(error));
}

export async function createAddonPaymentOrder(params: {
  orderSource?: 'portal' | 'public_page';
  bookingType?: 'standard' | 'late_admin';
  recipientRegNo?: string;
  adminReason?: string;
  customerCategory?: AddonCustomerCategory;
  customerName?: string;
  customerRegNo?: string;
  items?: Array<{ listing_id: string; quantity: number }>;
}): Promise<{
  orderId: string;
  amountPaise: number;
  currency: string;
  keyId: string;
  provider: string;
  reservationId: string;
  reservationCode: string;
  holdExpiresAt: string;
  identityMatchStatus?: string;
  publicCancelToken?: string;
  prefill: { name: string; email: string };
}> {
  return invokeAddonEdgeFunction(
    'addon-create-order',
    params as Record<string, unknown>,
    'Could not initiate add-on order.'
  );
}

export async function fetchPublicPublishedAddons(): Promise<PublicAddonCatalogPayload> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('public_list_published_addons');
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as PublicAddonCatalogPayload;
}

export async function lookupPublicAddonOrder(params: {
  orderId: string;
  accessCode: string;
}): Promise<PublicOrderLookupResponse> {
  return invokeAddonEdgeFunction<PublicOrderLookupResponse>(
    'addon-public-lookup',
    params as Record<string, unknown>,
    'Could not retrieve order.'
  );
}

export async function associatePublicAddonOrderAdmin(params: {
  reservationId: string;
  profileId: string;
  reason: string;
}): Promise<AddonReservationRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_admin_associate_public_order', {
    p_reservation_id: params.reservationId,
    p_profile_id: params.profileId,
    p_reason: params.reason,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as AddonReservationRecord;
}

export async function verifyAddonPaymentCallback(params: {
  orderId?: string;
  paymentId?: string;
  signature?: string;
  outcome: 'verify' | 'failed' | 'cancelled' | 'reconcile' | 'reconcile_all_pending';
  failureReason?: string;
  publicOrderContext?: boolean;
  publicCancelToken?: string;
}): Promise<Record<string, unknown>> {
  return invokeAddonEdgeFunction<Record<string, unknown>>(
    'addon-verify-payment',
    params as Record<string, unknown>,
    'Verification failed.'
  );
}

export async function createComplimentaryAddonBookingAdmin(params: {
  recipientRegNo: string;
  listingId: string;
  quantity: number;
  reason: string;
}): Promise<Record<string, unknown>> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc(
    'addon_admin_create_complimentary_booking',
    {
      p_recipient_reg_no: params.recipientRegNo,
      p_listing_id: params.listingId,
      p_quantity: params.quantity,
      p_reason: params.reason,
    }
  );
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as Record<string, unknown>;
}

export async function initiateAddonTransfer(params: {
  ticketId: string;
  recipientRegNo: string;
  quantity: number;
}): Promise<AddonTransferRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_initiate_transfer', {
    p_ticket_id: params.ticketId,
    p_recipient_reg_no: params.recipientRegNo,
    p_quantity: params.quantity,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as AddonTransferRecord;
}

export async function respondAddonTransfer(params: {
  transferId: string;
  action: 'accept' | 'reject' | 'withdraw';
}): Promise<AddonTransferRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_respond_transfer', {
    p_transfer_id: params.transferId,
    p_action: params.action,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as AddonTransferRecord;
}

export async function proposeAddonDateChangeAdmin(params: {
  listingId: string;
  newServingDate: string;
  reason: string;
}): Promise<number> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_admin_propose_date_change', {
    p_listing_id: params.listingId,
    p_new_serving_date: params.newServingDate,
    p_reason: params.reason,
  });
  if (error) throw new Error(normalizeAddonErr(error));
  return Number(data ?? 0);
}

export async function respondAddonDateChangeStudent(params: {
  reservationId: string;
  accept: boolean;
}): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('addon_student_respond_date_change', {
    p_reservation_id: params.reservationId,
    p_accept: params.accept,
  });
  if (error) throw new Error(normalizeAddonErr(error));
}

export async function resolveAddonPaymentOverrideAdmin(params: {
  paymentId: string;
  action: 'confirm_override' | 'issue_refund';
  reason: string;
  reference?: string;
}): Promise<Record<string, unknown>> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_admin_resolve_payment_override', {
    p_payment_id: params.paymentId,
    p_action: params.action,
    p_reason: params.reason,
    p_reference: params.reference ?? null,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as Record<string, unknown>;
}

export async function dispatchAddonRemindersAdmin(): Promise<number> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_dispatch_due_reminders');
  if (error) throw new Error(normalizeAddonErr(error));
  return Number(data ?? 0);
}

// ============================================================================
// Phase 4: Dish Library, Faculty Directory, Manual UPI, QR Collection & Kitchen
// ============================================================================

export async function fetchAddonDishesAdmin(): Promise<import('../types/addon').AddonDishRecord[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('addon_dishes')
    .select('*')
    .order('is_active', { ascending: false })
    .order('dish_name', { ascending: true });
  if (error) throw new Error(normalizeAddonErr(error));
  return (data ?? []) as import('../types/addon').AddonDishRecord[];
}

export async function upsertAddonDishAdmin(params: {
  dishId?: string | null;
  dishName: string;
  description?: string;
  ingredients?: string;
  allergens?: string;
  portionSize?: string;
  unitOfSale?: string;
  dietaryCategory: 'veg' | 'non_veg' | 'egg';
  defaultPricePaise: number;
  imageUrl?: string | null;
}): Promise<import('../types/addon').AddonDishRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_admin_upsert_dish', {
    p_dish_id: params.dishId ?? null,
    p_dish_name: params.dishName.trim(),
    p_description: params.description ?? '',
    p_ingredients: params.ingredients ?? '',
    p_allergens: params.allergens ?? '',
    p_portion_size: params.portionSize ?? '1 plate',
    p_unit_of_sale: params.unitOfSale ?? 'plate',
    p_dietary_category: params.dietaryCategory,
    p_default_price_paise: Math.round(params.defaultPricePaise),
    p_image_url: params.imageUrl ?? null,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as import('../types/addon').AddonDishRecord;
}

export async function archiveAddonDishAdmin(dishId: string, archive: boolean): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('addon_admin_archive_dish', {
    p_dish_id: dishId,
    p_archive: archive,
  });
  if (error) throw new Error(normalizeAddonErr(error));
}

export async function fetchApprovedFacultyAdmin(): Promise<import('../types/addon').ApprovedFacultyRecord[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('approved_faculty_directory')
    .select('*')
    .order('is_active', { ascending: false })
    .order('full_name', { ascending: true });
  if (error) throw new Error(normalizeAddonErr(error));
  return (data ?? []) as import('../types/addon').ApprovedFacultyRecord[];
}

export async function upsertApprovedFacultyAdmin(params: {
  facultyId?: string | null;
  fullName: string;
  facultyCode: string;
  department?: string;
  universityEmail?: string;
  isActive?: boolean;
}): Promise<import('../types/addon').ApprovedFacultyRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_admin_upsert_faculty', {
    p_faculty_id: params.facultyId ?? null,
    p_full_name: params.fullName.trim(),
    p_faculty_code: params.facultyCode.trim().toUpperCase(),
    p_department: params.department ?? '',
    p_university_email: params.universityEmail?.trim() || null,
    p_is_active: params.isActive ?? true,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as import('../types/addon').ApprovedFacultyRecord;
}

export async function updateAddonPaymentSettingsAdmin(params: {
  paymentMode: import('../types/addon').AddonPaymentMode;
  upiRecipientName?: string;
  upiId?: string;
  upiQrStoragePath?: string;
  paymentInstructions?: string;
  defaultBookingCloseIst?: string;
}): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc('addon_admin_update_payment_settings', {
    p_payment_mode: params.paymentMode,
    p_upi_recipient_name: params.upiRecipientName?.trim() || null,
    p_upi_id: params.upiId?.trim() || null,
    p_upi_qr_storage_path: params.upiQrStoragePath?.trim() || null,
    p_payment_instructions: params.paymentInstructions?.trim() || null,
    p_default_booking_close_ist: params.defaultBookingCloseIst || '19:30:00',
  });
  if (error) throw new Error(normalizeAddonErr(error));
}

export async function duplicateAddonListingAdmin(
  listingId: string,
  newServingDate: string
): Promise<AddonListingRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_admin_duplicate_listing', {
    p_listing_id: listingId,
    p_new_serving_date: newServingDate,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as AddonListingRecord;
}

export async function verifyManualUpiAddonPaymentAdmin(params: {
  paymentId: string;
  decision: 'verify' | 'reject';
  receivedAmountPaise?: number;
  rejectionReason?: string;
  adminNote?: string;
}): Promise<{ status: string; exception_type?: string; qr_issued?: boolean; ticket_code?: string; receipt_number?: string }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_admin_verify_manual_payment', {
    p_payment_id: params.paymentId,
    p_decision: params.decision,
    p_received_amount_paise: params.receivedAmountPaise ?? null,
    p_rejection_reason: params.rejectionReason ?? null,
    p_admin_note: params.adminNote ?? null,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as { status: string; exception_type?: string; qr_issued?: boolean; ticket_code?: string; receipt_number?: string };
}

export async function collectAddonTicketStaff(params: {
  ticketLookup: string;
  mode?: 'qr_scan' | 'manual_search';
  deviceId?: string;
}): Promise<import('../types/addon').AddonCollectionScanResult> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_collect_ticket', {
    p_ticket_lookup: params.ticketLookup.trim(),
    p_mode: params.mode ?? 'qr_scan',
    p_device_id: params.deviceId ?? 'web-scanner',
    p_client_recorded_at: null,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as import('../types/addon').AddonCollectionScanResult;
}

export async function fetchAddonKitchenSummaryStaff(
  servingDate?: string
): Promise<{ serving_date: string; dishes: import('../types/addon').AddonKitchenSummaryDish[] }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_staff_get_kitchen_summary', {
    p_serving_date: servingDate || null,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as { serving_date: string; dishes: import('../types/addon').AddonKitchenSummaryDish[] };
}

export async function fetchAddonServingListAdmin(
  servingDate?: string,
  includePending = false
): Promise<{ serving_date: string; include_pending: boolean; rows: import('../types/addon').AddonServingListRow[] }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_admin_get_serving_list', {
    p_serving_date: servingDate || null,
    p_include_pending: includePending,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as { serving_date: string; include_pending: boolean; rows: import('../types/addon').AddonServingListRow[] };
}

export async function submitManualUpiAddonPayment(params: {
  lines: Array<{ listing_id: string; quantity: number }>;
  customerCategory: 'baseu_student' | 'baseu_teacher';
  customerName: string;
  identifier: string;
  upiUtr: string;
  proofStoragePath?: string | null;
}): Promise<{
  payment_id: string;
  reservation_id: string;
  reservation_code: string;
  total_amount_paise: number;
  payment_status: string;
  hold_expires_at: string;
  recovery_token: string;
  notice: string;
}> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_submit_manual_upi_payment', {
    p_lines: params.lines,
    p_customer_category: params.customerCategory,
    p_customer_name: params.customerName.trim(),
    p_identifier: params.identifier.trim().toUpperCase(),
    p_upi_utr: params.upiUtr.trim(),
    p_proof_storage_path: params.proofStoragePath ?? null,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as {
    payment_id: string;
    reservation_id: string;
    reservation_code: string;
    total_amount_paise: number;
    payment_status: string;
    hold_expires_at: string;
    recovery_token: string;
    notice: string;
  };
}

export async function resolveAddonPaymentExceptionAdmin(params: {
  paymentId: string;
  resolution: 'increase_stock_and_fulfil' | 'mark_refund_completed' | 'dismiss_with_note';
  note: string;
  refundRef?: string;
}): Promise<{ status: string; qr_issued?: boolean; ticket_code?: string; receipt_number?: string }> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('addon_admin_resolve_payment_exception', {
    p_payment_id: params.paymentId,
    p_resolution: params.resolution,
    p_note: params.note.trim(),
    p_refund_ref: params.refundRef?.trim() || null,
  });
  if (error || !data) throw new Error(normalizeAddonErr(error));
  return data as { status: string; qr_issued?: boolean; ticket_code?: string; receipt_number?: string };
}

export async function uploadAddonPaymentProof(
  userId: string,
  file: File
): Promise<string> {
  const supabase = requireSupabase();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Only JPG, PNG, or WebP payment screenshots are allowed.');
  }
  if (file.size > 2 * 1024 * 1024) {
    throw new Error('Payment screenshot must be 2 MB or smaller.');
  }
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-60);
  const path = `${userId}/addon_${Date.now()}_${safeName}`;
  const { error } = await supabase.storage
    .from('payment-proofs')
    .upload(path, file, { contentType: file.type, upsert: false });
  if (error) {
    throw new Error(`Screenshot upload failed: ${error.message}`);
  }
  return path;
}
