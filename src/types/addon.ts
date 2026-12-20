export type AddonMealCategory = 'breakfast' | 'lunch' | 'snacks' | 'dinner';
export type AddonDietaryCategory = 'veg' | 'non_veg' | 'egg';
export type AddonListingStatus = 'draft' | 'published' | 'unpublished' | 'cancelled';
export type AddonAvailabilityLabel = 'Available' | 'Limited' | 'Sold Out';
export type AddonCustomerCategory = 'baseu_student' | 'baseu_teacher' | 'external';
export type AddonOrderSource = 'portal' | 'public_page' | 'admin_manual';
export type AddonIdentityMatchStatus = 'verified_account' | 'flagged_review' | 'external_guest';

export type AddonReservationStatus =
  | 'pending_payment'
  | 'confirmed'
  | 'collected'
  | 'expired'
  | 'cancelled'
  | 'payment_conflict';

export type AddonPaymentStatus =
  | 'initiated'
  | 'pending'
  | 'verified'
  | 'failed'
  | 'late_conflict'
  | 'refunded'
  | 'partially_refunded';

export type AddonTicketStatus =
  | 'active'
  | 'collected'
  | 'invalidated'
  | 'expired'
  | 'cancelled';

export type AddonTransferStatus =
  | 'pending'
  | 'accepted'
  | 'rejected'
  | 'withdrawn'
  | 'expired';

export interface AddonListingRecord {
  id: string;
  dish_name: string;
  description: string;
  ingredients: string;
  allergens: string;
  portion_size: string;
  dietary_category: AddonDietaryCategory;
  meal_category: AddonMealCategory;
  serving_date: string; // YYYY-MM-DD
  image_url: string | null;
  price_paise: number;
  total_stock: number;
  confirmed_qty: number;
  held_qty: number;
  limited_threshold: number | null;
  booking_opens_at: string;
  booking_closes_at: string;
  collection_starts_at: string;
  collection_ends_at: string;
  status: AddonListingStatus;
  version: number;
  cancellation_reason: string | null;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AddonCartRecord {
  id: string;
  user_id: string;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface AddonCartItemRecord {
  id: string;
  cart_id: string;
  user_id: string;
  listing_id: string;
  quantity: number;
  snapshot_version: number;
  snapshot_price_paise: number;
  snapshot_dish_name: string;
  snapshot_serving_date: string;
  snapshot_meal_category: AddonMealCategory;
  snapshot_collection_starts_at: string;
  snapshot_collection_ends_at: string;
  created_at: string;
  updated_at: string;
}

export interface AddonPaymentRecord {
  id: string;
  user_id: string | null;
  amount_paise: number;
  currency: string;
  gateway_provider: 'razorpay' | 'cashfree' | 'payu' | 'complimentary';
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  payment_status: AddonPaymentStatus;
  is_complimentary: boolean;
  customer_category?: AddonCustomerCategory;
  customer_name?: string | null;
  customer_reg_no?: string | null;
  order_source?: AddonOrderSource;
  override_reason: string | null;
  payment_channel?: 'gateway' | 'manual_upi' | 'complimentary';
  upi_utr?: string | null;
  proof_storage_path?: string | null;
  payment_destination_id?: string | null;
  payment_destination_label?: string | null;
  rejection_reason?: string | null;
  exception_type?: 'late_no_stock' | 'amount_mismatch' | 'duplicate_utr' | 'fulfilment_failure' | null;
  exception_status?: 'none' | 'open' | 'resolved_fulfilled' | 'resolved_refunded' | 'resolved_dismissed';
  exception_note?: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AddonReceiptItemSnapshot {
  listing_id: string;
  dish_name: string;
  meal_category: AddonMealCategory;
  portion_size: string;
  quantity: number;
  unit_price_paise: number;
  subtotal_paise: number;
}

export interface AddonReceiptRecord {
  id: string;
  receipt_number: string; // ADD-YYYYMMDD-001
  committee_name: string;
  reservation_id: string;
  payment_id: string;
  user_id: string | null;
  holder_name: string;
  holder_roll_no: string;
  total_amount_paise: number;
  payment_reference: string;
  serving_date: string;
  collection_window: string;
  items_snapshot: AddonReceiptItemSnapshot[];
  issued_at: string;
}

export interface AddonReservationItemRecord {
  id: string;
  reservation_id: string;
  listing_id: string | null;
  dish_name: string;
  meal_category: AddonMealCategory;
  portion_size: string;
  dietary_category: AddonDietaryCategory;
  quantity: number;
  unit_price_paise: number;
  subtotal_paise: number;
  transferred_qty: number;
}

export interface AddonReservationRecord {
  id: string;
  reservation_code: string;
  user_id: string | null;
  payment_id: string | null;
  serving_date: string;
  collection_starts_at: string;
  collection_ends_at: string;
  total_amount_paise: number;
  status: AddonReservationStatus;
  booking_type: 'standard' | 'late_admin' | 'complimentary';
  customer_category?: AddonCustomerCategory;
  order_source?: AddonOrderSource;
  customer_name?: string | null;
  customer_reg_no?: string | null;
  identity_match_status?: AddonIdentityMatchStatus;
  identity_flag_reason?: string | null;
  admin_reason: string | null;
  created_by_admin: string | null;
  proposed_serving_date: string | null;
  date_change_status: 'none' | 'proposed' | 'accepted' | 'rejected';
  date_change_reason: string | null;
  created_at: string;
  updated_at: string;
  items?: AddonReservationItemRecord[];
  holder?: {
    id: string;
    full_name: string;
    student_roll_no: string | null;
    university_email: string;
    role: string;
  } | null;
}

export interface AddonQrTicketRecord {
  id: string;
  ticket_code: string;
  qr_token: string; // opaque random token (no PII inside QR)
  reservation_id: string;
  original_reservation_id: string;
  owner_id: string | null;
  holder_name_snapshot?: string | null;
  holder_reg_no_snapshot?: string | null;
  is_transferred_portion: boolean;
  items_summary: AddonReceiptItemSnapshot[];
  serving_date: string;
  collection_starts_at: string;
  collection_ends_at: string;
  status: AddonTicketStatus;
  collected_at: string | null;
  collected_by: string | null;
  collection_mode: 'qr_scan' | 'manual_search' | 'offline_sync' | null;
  collection_device_id: string | null;
  reversed_at: string | null;
  reversal_reason: string | null;
  created_at: string;
  holder?: {
    id: string;
    full_name: string;
    student_roll_no: string | null;
    university_email?: string;
    role: string;
  } | null;
}

export interface AddonTransferRecord {
  id: string;
  original_reservation_id: string;
  source_ticket_id: string;
  sender_id: string;
  recipient_id: string;
  recipient_reg_no: string;
  quantity_transferred: number;
  sender_remaining_qty: number;
  listing_id: string | null;
  dish_name: string;
  status: AddonTransferStatus;
  new_sender_ticket_id: string | null;
  new_recipient_ticket_id: string | null;
  expires_at: string;
  responded_at: string | null;
  created_at: string;
  sender?: {
    full_name: string;
    student_roll_no: string | null;
  } | null;
  recipient?: {
    full_name: string;
    student_roll_no: string | null;
  } | null;
}

export interface AddonCollectionLogRecord {
  id: string;
  ticket_id: string;
  reservation_id: string;
  action_type: 'collected' | 'offline_conflict' | 'admin_reversed' | 'duplicate_scan_blocked';
  mode: 'qr_scan' | 'manual_search' | 'offline_sync' | 'admin_reversal';
  actor_id: string;
  device_id: string | null;
  client_recorded_at: string | null;
  reason: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AddonRefundRecord {
  id: string;
  payment_id: string;
  reservation_id: string;
  user_id: string;
  resolution_type: 'automatic_refund' | 'manual_refund' | 'alternative_item';
  refund_amount_paise: number;
  alternative_description: string | null;
  reason: string;
  status: 'initiated' | 'processing' | 'completed' | 'failed' | 'cancelled';
  reference_no: string | null;
  created_at: string;
}

export interface AddonAuditLogRecord {
  id: string;
  actor_id: string;
  action: string;
  target_table: string;
  related_id: string | null;
  reason: string | null;
  previous_value: Record<string, unknown>;
  new_value: Record<string, unknown>;
  created_at: string;
  actor?: {
    full_name: string;
    university_email: string;
  } | null;
}

export interface OfflineCollectionPendingItem {
  localId: string;
  ticketLookup: string;
  ticketCode: string;
  holderName: string;
  deviceId: string;
  recordedAt: string;
  synced: boolean;
  syncError?: string;
}

export interface PublicAddonCatalogPayload {
  public_ordering_enabled: boolean;
  limited_threshold: number;
  addon_payment_mode?: AddonPaymentMode;
  addon_payment_destination_id?: string;
  addon_upi_recipient_name?: string | null;
  addon_upi_id?: string | null;
  addon_upi_qr_storage_path?: string | null;
  addon_payment_instructions?: string | null;
  listings: AddonListingRecord[];
}

export interface PublicOrderLookupResponse {
  reservation: AddonReservationRecord;
  receipt: AddonReceiptRecord | null;
  tickets: AddonQrTicketRecord[];
}

export type AddonPaymentMode = 'gateway_only' | 'manual_upi_only' | 'both' | 'neither';

export interface AddonDishRecord {
  id: string;
  dish_name: string;
  description: string;
  ingredients: string;
  allergens: string;
  portion_size: string;
  unit_of_sale: string;
  dietary_category: AddonDietaryCategory;
  default_price_paise: number;
  image_url: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ApprovedFacultyRecord {
  id: string;
  full_name: string;
  faculty_code: string;
  department: string;
  university_email: string | null;
  is_active: boolean;
  created_at: string;
}

export interface AddonKitchenSummaryDish {
  listing_id: string;
  dish_name: string;
  meal_category: AddonMealCategory;
  dietary_category: AddonDietaryCategory;
  portion_size: string;
  total_stock: number;
  confirmed_qty: number;
  held_qty: number;
  remaining_stock: number;
  collected_qty: number;
  collection_starts_at: string;
  collection_ends_at: string;
}

export interface AddonServingListRow {
  reservation_code: string;
  customer_name: string;
  dish_name: string;
  quantity: number;
  meal_category: AddonMealCategory;
  order_status: AddonReservationStatus;
  payment_status: string;
  is_guaranteed_fulfilment: boolean;
  is_collected: boolean;
  collection_starts_at: string;
  collection_ends_at: string;
}

export interface AddonCollectionScanResult {
  ticket: AddonQrTicketRecord;
  reservation: AddonReservationRecord;
  holder?: {
    full_name?: string;
    student_roll_no?: string;
    role?: string;
  };
}
