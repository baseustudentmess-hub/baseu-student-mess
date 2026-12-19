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
      ? [
          (err as { message?: unknown }).message,
          (err as { details?: unknown }).details,
        ]
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .join(' — ')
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
