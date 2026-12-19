import type {
  AddonAvailabilityLabel,
  AddonCartItemRecord,
  AddonCustomerCategory,
  AddonDietaryCategory,
  AddonListingRecord,
  AddonMealCategory,
  AddonOrderSource,
  AddonPaymentRecord,
  AddonReceiptRecord,
  AddonRefundRecord,
  AddonReservationRecord,
  AddonTransferRecord,
} from '../types/addon';
import { COMMITTEE_NAME, formatINR, formatShortDate } from './finance';

export function isReceptionOrderingQr(rawValue: string): boolean {
  const cleaned = rawValue.trim().toLowerCase();
  if (!cleaned) return false;
  return /^https?:\/\//.test(cleaned) || cleaned.includes('/addons');
}

export function formatCustomerCategoryLabel(cat?: AddonCustomerCategory): string {
  switch (cat) {
    case 'baseu_teacher':
      return 'BASEU Teacher';
    case 'external':
      return 'External Customer';
    case 'baseu_student':
    default:
      return 'BASEU Student';
  }
}

export function formatOrderSourceLabel(src?: AddonOrderSource): string {
  switch (src) {
    case 'public_page':
      return 'Public Ordering Page';
    case 'admin_manual':
      return 'Admin Manual';
    case 'portal':
    default:
      return 'Portal';
  }
}

export function computeAddonStockState(
  listing: Pick<
    AddonListingRecord,
    'total_stock' | 'confirmed_qty' | 'held_qty' | 'limited_threshold' | 'status'
  >,
  defaultLimitedThreshold = 10
): {
  remaining: number;
  label: AddonAvailabilityLabel;
  isSoldOut: boolean;
} {
  const remaining = Math.max(
    0,
    listing.total_stock - listing.confirmed_qty - listing.held_qty
  );
  const threshold = listing.limited_threshold ?? defaultLimitedThreshold;
  if (listing.status === 'cancelled' || remaining === 0) {
    return { remaining: 0, label: 'Sold Out', isSoldOut: true };
  }
  if (remaining <= threshold) {
    return { remaining, label: 'Limited', isSoldOut: false };
  }
  return { remaining, label: 'Available', isSoldOut: false };
}

export function formatDietaryLabel(d: AddonDietaryCategory): string {
  switch (d) {
    case 'veg':
      return 'Vegetarian';
    case 'egg':
      return 'Egg';
    case 'non_veg':
      return 'Non-Vegetarian';
  }
}

export function formatMealCategoryLabel(m: AddonMealCategory): string {
  switch (m) {
    case 'breakfast':
      return 'Breakfast';
    case 'lunch':
      return 'Lunch';
    case 'snacks':
      return 'Evening Snacks';
    case 'dinner':
      return 'Dinner';
  }
}

export interface CartListingConflict {
  cartItem: AddonCartItemRecord;
  liveListing: AddonListingRecord | null;
  issueType: 'removed_or_unpublished' | 'sold_out' | 'insufficient_stock' | 'changed_details';
  message: string;
}

export function evaluateCartItemsAgainstListings(
  cartItems: AddonCartItemRecord[],
  listings: AddonListingRecord[],
  now: Date = new Date()
): {
  conflicts: CartListingConflict[];
  requiresReviewAcceptance: boolean;
  blockingCheckout: boolean;
  grandTotalPaise: number;
} {
  const byId = new Map(listings.map((l) => [l.id, l]));
  const conflicts: CartListingConflict[] = [];
  let requiresReviewAcceptance = false;
  let blockingCheckout = false;
  let grandTotalPaise = 0;

  for (const item of cartItems) {
    const live = byId.get(item.listing_id) ?? null;
    if (!live || live.status !== 'published') {
      blockingCheckout = true;
      conflicts.push({
        cartItem: item,
        liveListing: live,
        issueType: 'removed_or_unpublished',
        message: `${item.snapshot_dish_name} is no longer published or was cancelled. Remove it from your cart.`,
      });
      continue;
    }

    const { remaining } = computeAddonStockState(live);
    if (remaining === 0) {
      blockingCheckout = true;
      conflicts.push({
        cartItem: item,
        liveListing: live,
        issueType: 'sold_out',
        message: `${live.dish_name} is SOLD OUT (0 plates remaining). Remove it to proceed.`,
      });
      continue;
    }

    if (item.quantity > remaining) {
      blockingCheckout = true;
      conflicts.push({
        cartItem: item,
        liveListing: live,
        issueType: 'insufficient_stock',
        message: `Only ${remaining} plate(s) left for ${live.dish_name} (you requested ${item.quantity}).`,
      });
      continue;
    }

    if (now.getTime() > new Date(live.booking_closes_at).getTime()) {
      blockingCheckout = true;
      conflicts.push({
        cartItem: item,
        liveListing: live,
        issueType: 'removed_or_unpublished',
        message: `Booking deadline passed for ${live.dish_name}. Remove it to proceed.`,
      });
      continue;
    }

    if (
      live.version !== item.snapshot_version ||
      live.price_paise !== item.snapshot_price_paise ||
      live.serving_date !== item.snapshot_serving_date
    ) {
      requiresReviewAcceptance = true;
      conflicts.push({
        cartItem: item,
        liveListing: live,
        issueType: 'changed_details',
        message: `Updated by committee: ${live.dish_name} is now ${formatINR(
          live.price_paise
        )} (${live.serving_date}). Review & accept before checkout.`,
      });
    }

    grandTotalPaise += live.price_paise * item.quantity;
  }

  const distinctServingDates = new Set(
    cartItems.map((i) => byId.get(i.listing_id)?.serving_date ?? i.snapshot_serving_date)
  );
  if (distinctServingDates.size > 1) {
    blockingCheckout = true;
    const first = cartItems[0];
    if (first) {
      conflicts.push({
        cartItem: first,
        liveListing: byId.get(first.listing_id) ?? null,
        issueType: 'changed_details',
        message:
          'Cart contains multiple serving dates. Separate serving dates require separate checkouts — keep dishes for one date per order.',
      });
    }
  }

  return {
    conflicts,
    requiresReviewAcceptance,
    blockingCheckout,
    grandTotalPaise,
  };
}

export interface AddonAnalyticsSummary {
  totalReservations: number;
  confirmedOrders: number;
  cancelledOrExpiredOrders: number;
  totalRevenuePaise: number;
  successfulPayments: number;
  pendingPayments: number;
  failedPayments: number;
  refundsTotalPaise: number;
  pendingTransfers: number;
  acceptedTransfers: number;
  itemDemand: Array<{
    dishName: string;
    mealCategory: string;
    totalPlates: number;
    revenuePaise: number;
    remainingStock: number;
  }>;
  dailyRevenue: Array<{
    date: string;
    reservations: number;
    revenuePaise: number;
  }>;
}

export function computeAddonAnalytics(params: {
  listings: AddonListingRecord[];
  reservations: AddonReservationRecord[];
  payments: AddonPaymentRecord[];
  transfers: AddonTransferRecord[];
  refunds: AddonRefundRecord[];
}): AddonAnalyticsSummary {
  const { listings, reservations, payments, transfers, refunds } = params;

  const totalReservations = reservations.length;
  const confirmedOrders = reservations.filter(
    (r) => r.status === 'confirmed' || r.status === 'collected'
  ).length;
  const cancelledOrExpiredOrders = reservations.filter(
    (r) => r.status === 'expired' || r.status === 'cancelled'
  ).length;

  const verifiedPays = payments.filter((p) => p.payment_status === 'verified');
  const totalRevenuePaise = verifiedPays.reduce(
    (sum, p) => sum + p.amount_paise,
    0
  );

  const demandMap = new Map<
    string,
    {
      dishName: string;
      mealCategory: string;
      totalPlates: number;
      revenuePaise: number;
      remainingStock: number;
    }
  >();

  for (const l of listings) {
    const { remaining } = computeAddonStockState(l);
    const key = `${l.dish_name}__${l.meal_category}`;
    const prev = demandMap.get(key) ?? {
      dishName: l.dish_name,
      mealCategory: l.meal_category,
      totalPlates: 0,
      revenuePaise: 0,
      remainingStock: 0,
    };
    prev.totalPlates += l.confirmed_qty;
    prev.revenuePaise += l.confirmed_qty * l.price_paise;
    prev.remainingStock += remaining;
    demandMap.set(key, prev);
  }

  const dailyMap = new Map<string, { reservations: number; revenuePaise: number }>();
  for (const r of reservations) {
    if (r.status === 'cancelled' || r.status === 'pending_payment') continue;
    const prev = dailyMap.get(r.serving_date) ?? {
      reservations: 0,
      revenuePaise: 0,
    };
    prev.reservations += 1;
    prev.revenuePaise += r.total_amount_paise;
    dailyMap.set(r.serving_date, prev);
  }

  return {
    totalReservations,
    confirmedOrders,
    cancelledOrExpiredOrders,
    totalRevenuePaise,
    successfulPayments: verifiedPays.length,
    pendingPayments: payments.filter(
      (p) => p.payment_status === 'pending' || p.payment_status === 'initiated'
    ).length,
    failedPayments: payments.filter(
      (p) => p.payment_status === 'failed' || p.payment_status === 'late_conflict'
    ).length,
    refundsTotalPaise: refunds
      .filter((r) => r.status === 'completed' || r.status === 'initiated')
      .reduce((s, r) => s + r.refund_amount_paise, 0),
    pendingTransfers: transfers.filter((t) => t.status === 'pending').length,
    acceptedTransfers: transfers.filter((t) => t.status === 'accepted').length,
    itemDemand: Array.from(demandMap.values()).sort(
      (a, b) => b.totalPlates - a.totalPlates
    ),
    dailyRevenue: Array.from(dailyMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, info]) => ({ date, ...info })),
  };
}

function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildPrintableAddonReceiptHtml(receipt: AddonReceiptRecord): string {
  const rows = receipt.items_snapshot
    .map(
      (it) =>
        `<tr>
          <td>${esc(it.dish_name)} (${esc(formatMealCategoryLabel(it.meal_category))})</td>
          <td style="text-align:center;">${it.quantity}</td>
          <td style="text-align:right;">${esc(formatINR(it.unit_price_paise))}</td>
          <td style="text-align:right;font-weight:600;">${esc(formatINR(it.subtotal_paise))}</td>
        </tr>`
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Add-on Receipt ${esc(receipt.receipt_number)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #F7F7F3; color: #202A36; margin: 0; padding: 28px; }
    .sheet { max-width: 700px; margin: 0 auto; background: #fff; border: 1px solid rgba(20,34,56,0.14); border-radius: 12px; padding: 32px; }
    .head { display: flex; justify-content: space-between; border-bottom: 2px solid #142238; padding-bottom: 14px; }
    .title { font-family: Georgia, serif; font-size: 20px; color: #142238; font-weight: 600; margin: 0; }
    .meta { margin: 18px 0; font-size: 13px; display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 12px; }
    th, td { padding: 8px 10px; border-bottom: 1px solid rgba(20,34,56,0.08); text-align: left; }
    th { background: #F7F7F3; font-size: 11px; text-transform: uppercase; color: #5F6B78; }
    .total { margin-top: 18px; background: #142238; color: #fff; padding: 14px 18px; border-radius: 10px; display: flex; justify-content: space-between; align-items: baseline; }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="head">
      <div>
        <p class="title">${esc(receipt.committee_name || COMMITTEE_NAME)}</p>
        <p style="font-size:12px;color:#5F6B78;margin:4px 0 0;">Official Add-on Food Reservation Receipt</p>
      </div>
      <div style="text-align:right;font-size:12px;">
        <strong>${esc(receipt.receipt_number)}</strong><br/>
        <span style="color:#5F6B78;">${esc(formatShortDate(receipt.issued_at))}</span>
      </div>
    </div>
    <div class="meta">
      <div><strong>Member:</strong> ${esc(receipt.holder_name)} (${esc(receipt.holder_roll_no)})</div>
      <div><strong>Serving Date:</strong> ${esc(formatShortDate(receipt.serving_date))}</div>
      <div><strong>Serving Window:</strong> ${esc(receipt.collection_window)}</div>
      <div><strong>Transaction Ref:</strong> <span style="font-family:monospace;">${esc(receipt.payment_reference)}</span></div>
    </div>
    <table>
      <thead><tr><th>Dish &amp; Meal</th><th style="text-align:center;">Qty</th><th style="text-align:right;">Rate</th><th style="text-align:right;">Subtotal</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="total">
      <span>Total Amount Paid</span>
      <span style="font-family:Georgia,serif;font-size:24px;font-weight:600;">${esc(formatINR(receipt.total_amount_paise))}</span>
    </div>
  </div>
</body>
</html>`;
}

export function buildAddonCsvReport(params: {
  reservations: AddonReservationRecord[];
  payments: AddonPaymentRecord[];
}): string {
  const payMap = new Map(params.payments.map((p) => [p.id, p]));
  const headers = [
    'Reservation Code',
    'Order Source',
    'Customer Category',
    'Customer Name',
    'Reg No',
    'Identity Match',
    'Serving Date',
    'Status',
    'Booking Type',
    'Items',
    'Amount INR',
    'Payment Status',
    'Gateway Ref',
  ];
  const lines = [headers.join(',')];
  for (const r of params.reservations) {
    const pay = r.payment_id ? payMap.get(r.payment_id) : undefined;
    const itemDesc = (r.items ?? [])
      .map((it) => `${it.quantity}x ${it.dish_name}`)
      .join(' | ');
    const row = [
      r.reservation_code,
      formatOrderSourceLabel(r.order_source),
      formatCustomerCategoryLabel(r.customer_category),
      r.holder?.full_name ?? r.customer_name ?? 'Member',
      r.holder?.student_roll_no ?? r.customer_reg_no ?? '',
      r.identity_match_status ?? 'verified_account',
      r.serving_date,
      r.status,
      r.booking_type,
      itemDesc,
      (r.total_amount_paise / 100).toFixed(2),
      pay?.payment_status ?? (r.booking_type === 'complimentary' ? 'complimentary' : 'unknown'),
      pay?.gateway_payment_id ?? pay?.gateway_order_id ?? '',
    ].map((cell) => `"${String(cell).replace(/"/g, '""')}"`);
    lines.push(row.join(','));
  }
  return lines.join('\r\n');
}

export interface ServingListRow {
  studentName: string;
  registrationNumber: string;
  dish: string;
  quantity: number;
  orderId: string;
  orderDate: string;
  servingDate: string;
}

export interface ServingListDishTotal {
  dish: string;
  totalQuantity: number;
}

export interface ServingListSummary {
  rows: ServingListRow[];
  totalOrders: number;
  grandTotalQuantity: number;
  dishTotals: ServingListDishTotal[];
  selectedServingDate: string;
  selectedDish: string;
  generatedAtIso: string;
}

export function isAddonOrderSuccessfullyPaid(
  reservation: AddonReservationRecord,
  payment?: AddonPaymentRecord
): boolean {
  if (
    reservation.status === 'pending_payment' ||
    reservation.status === 'cancelled' ||
    reservation.status === 'expired' ||
    reservation.status === 'payment_conflict'
  ) {
    return false;
  }
  if (reservation.booking_type === 'complimentary') {
    return reservation.status === 'confirmed' || reservation.status === 'collected';
  }
  if (!payment) return false;
  return payment.payment_status === 'verified';
}

export function buildServingListSummary(params: {
  reservations: AddonReservationRecord[];
  payments: AddonPaymentRecord[];
  servingDate?: string;
  dishName?: string;
  generatedAt?: Date;
}): ServingListSummary {
  const {
    reservations,
    payments,
    servingDate = '',
    dishName = 'all',
    generatedAt = new Date(),
  } = params;

  const paymentById = new Map(payments.map((p) => [p.id, p]));
  const rows: ServingListRow[] = [];
  const matchingOrderIds = new Set<string>();
  const dishTotalsMap = new Map<string, number>();

  for (const res of reservations) {
    if (servingDate && res.serving_date !== servingDate) continue;
    const payment = res.payment_id ? paymentById.get(res.payment_id) : undefined;
    if (!isAddonOrderSuccessfullyPaid(res, payment)) continue;

    const studentName = (res.holder?.full_name ?? res.customer_name ?? 'Customer').trim();
    const registrationNumber = (
      res.holder?.student_roll_no ??
      res.customer_reg_no ??
      formatCustomerCategoryLabel(res.customer_category)
    ).trim();

    for (const item of res.items ?? []) {
      if (dishName !== 'all' && item.dish_name !== dishName) continue;
      if (item.quantity <= 0) continue;

      matchingOrderIds.add(res.id);
      rows.push({
        studentName,
        registrationNumber,
        dish: item.dish_name,
        quantity: item.quantity,
        orderId: res.reservation_code,
        orderDate: res.created_at,
        servingDate: res.serving_date,
      });
      dishTotalsMap.set(
        item.dish_name,
        (dishTotalsMap.get(item.dish_name) ?? 0) + item.quantity
      );
    }
  }

  // Sort strictly by Dish (alphabetical), then Student Name (alphabetical)
  rows.sort((a, b) => {
    const dishCmp = a.dish.localeCompare(b.dish, 'en', { sensitivity: 'base' });
    if (dishCmp !== 0) return dishCmp;
    const nameCmp = a.studentName.localeCompare(b.studentName, 'en', {
      sensitivity: 'base',
    });
    if (nameCmp !== 0) return nameCmp;
    return a.registrationNumber.localeCompare(b.registrationNumber);
  });

  const dishTotals = Array.from(dishTotalsMap.entries())
    .sort(([a], [b]) => a.localeCompare(b, 'en', { sensitivity: 'base' }))
    .map(([dish, totalQuantity]) => ({ dish, totalQuantity }));

  const grandTotalQuantity = dishTotals.reduce((sum, d) => sum + d.totalQuantity, 0);

  return {
    rows,
    totalOrders: matchingOrderIds.size,
    grandTotalQuantity,
    dishTotals,
    selectedServingDate: servingDate || 'All Dates',
    selectedDish: dishName === 'all' ? 'All Dishes' : dishName,
    generatedAtIso: generatedAt.toISOString(),
  };
}

export function buildServingListCsv(summary: ServingListSummary): string {
  const escCsv = (val: unknown) => `"${String(val ?? '').replace(/"/g, '""')}"`;
  const lines: string[] = [
    [escCsv('BASE University — Student-Run Mess Committee Serving List')].join(','),
    [
      escCsv('Selected Serving Date'),
      escCsv(summary.selectedServingDate),
      escCsv('Dish Filter'),
      escCsv(summary.selectedDish),
    ].join(','),
    [
      escCsv('Generation Date (IST)'),
      escCsv(formatShortDate(summary.generatedAtIso)),
      escCsv('Total Paid Orders'),
      escCsv(summary.totalOrders),
    ].join(','),
    '',
    ['Student Name', 'Registration Number', 'Dish', 'Quantity'].map(escCsv).join(','),
  ];

  for (const row of summary.rows) {
    lines.push(
      [row.studentName, row.registrationNumber, row.dish, row.quantity]
        .map(escCsv)
        .join(',')
    );
  }

  lines.push('');
  lines.push(['Dish Preparation Summary', 'Total Quantity Required'].map(escCsv).join(','));
  for (const dt of summary.dishTotals) {
    lines.push([dt.dish, dt.totalQuantity].map(escCsv).join(','));
  }
  lines.push(['Total Orders', summary.totalOrders].map(escCsv).join(','));
  lines.push(['Grand Total Plates', summary.grandTotalQuantity].map(escCsv).join(','));

  return lines.join('\r\n');
}

export interface AddonListingDeletionCheck {
  canDelete: boolean;
  hasPaidOrders: boolean;
  hasActiveHolds: boolean;
  paidOrdersCount: number;
  activeHoldsCount: number;
  resolvedHistoricalCount: number;
  blockingReason: string | null;
}

/**
 * Evaluates whether an add-on listing may be safely and permanently deleted.
 * Prevents silent removal of purchase history, payments, or QR tickets when
 * paid or active orders exist; allows deletion once no orders exist or after
 * existing orders have been cancelled/resolved through the cancellation flow.
 */
export function evaluateAddonListingDeletion(
  listing: AddonListingRecord,
  reservations: AddonReservationRecord[],
  payments: AddonPaymentRecord[]
): AddonListingDeletionCheck {
  const paymentById = new Map(payments.map((p) => [p.id, p]));
  let paidOrdersCount = 0;
  let activeHoldsCount = 0;
  let resolvedHistoricalCount = 0;

  for (const res of reservations) {
    const referencesListing = (res.items ?? []).some(
      (it) => it.listing_id === listing.id
    );
    if (!referencesListing) continue;

    if (res.status === 'pending_payment' || res.status === 'payment_conflict') {
      activeHoldsCount += 1;
      continue;
    }

    const pay = res.payment_id ? paymentById.get(res.payment_id) : undefined;
    if (
      res.status === 'confirmed' ||
      res.status === 'collected' ||
      (isAddonOrderSuccessfullyPaid(res, pay) && res.status !== 'cancelled')
    ) {
      paidOrdersCount += 1;
      continue;
    }

    if (res.status === 'cancelled' || res.status === 'expired') {
      resolvedHistoricalCount += 1;
    }
  }

  // Defensive fallback if confirmed_qty > 0 on an uncancelled listing
  if (paidOrdersCount === 0 && listing.confirmed_qty > 0 && listing.status !== 'cancelled') {
    paidOrdersCount = 1;
  }
  if (activeHoldsCount === 0 && listing.held_qty > 0 && listing.status !== 'cancelled') {
    activeHoldsCount = 1;
  }

  const canDelete = paidOrdersCount === 0 && activeHoldsCount === 0;
  let blockingReason: string | null = null;
  if (paidOrdersCount > 0) {
    blockingReason = `${paidOrdersCount} paid order(s) exist for this listing. Cancel and resolve existing orders through the Cancel Dish workflow before deleting.`;
  } else if (activeHoldsCount > 0) {
    blockingReason = `${activeHoldsCount} active checkout hold(s) exist for this listing. Wait for holds to expire or cancel the listing first.`;
  }

  return {
    canDelete,
    hasPaidOrders: paidOrdersCount > 0,
    hasActiveHolds: activeHoldsCount > 0,
    paidOrdersCount,
    activeHoldsCount,
    resolvedHistoricalCount,
    blockingReason,
  };
}
