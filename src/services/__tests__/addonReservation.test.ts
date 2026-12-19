import { describe, expect, it } from 'vitest';
import {
  buildAddonCsvReport,
  buildPrintableAddonReceiptHtml,
  buildServingListCsv,
  buildServingListSummary,
  computeAddonAnalytics,
  computeAddonStockState,
  evaluateAddonListingDeletion,
  evaluateCartItemsAgainstListings,
  formatCustomerCategoryLabel,
  formatDietaryLabel,
  formatMealCategoryLabel,
  formatOrderSourceLabel,
  isAddonOrderSuccessfullyPaid,
  isReceptionOrderingQr,
} from '../../domain/addon';
import type {
  AddonCartItemRecord,
  AddonListingRecord,
  AddonPaymentRecord,
  AddonReceiptRecord,
  AddonRefundRecord,
  AddonReservationRecord,
  AddonTransferRecord,
} from '../../types/addon';
import { generateQrDataUrl, generateQrMatrix, generateQrSvgString } from '../../utils/qrCode';

function makeListing(overrides: Partial<AddonListingRecord> = {}): AddonListingRecord {
  return {
    id: 'listing-1',
    dish_name: 'Pepper Chicken Plate',
    description: 'Spicy homestyle chicken',
    ingredients: 'Chicken, pepper, spices',
    allergens: 'None',
    portion_size: '250g',
    dietary_category: 'non_veg',
    meal_category: 'lunch',
    serving_date: '2026-12-20',
    image_url: null,
    price_paise: 12000,
    total_stock: 50,
    confirmed_qty: 0,
    held_qty: 0,
    limited_threshold: 10,
    booking_opens_at: '2026-12-19T08:00:00+05:30',
    booking_closes_at: '2026-12-20T11:30:00+05:30',
    collection_starts_at: '2026-12-20T12:30:00+05:30',
    collection_ends_at: '2026-12-20T14:15:00+05:30',
    status: 'published',
    version: 1,
    cancellation_reason: null,
    created_by: 'admin-1',
    updated_by: null,
    created_at: '2026-12-15T00:00:00Z',
    updated_at: '2026-12-15T00:00:00Z',
    ...overrides,
  };
}

describe('Add-on Reservation & Pre-Booking Domain Logic', () => {
  it('supports unlimited per-person stock up to total_stock and flips to Sold Out at 0', () => {
    const initial = makeListing({ total_stock: 50, confirmed_qty: 0, held_qty: 0 });
    expect(computeAddonStockState(initial)).toEqual({
      remaining: 50,
      label: 'Available',
      isSoldOut: false,
    });

    const limited = makeListing({ total_stock: 50, confirmed_qty: 42, held_qty: 0 });
    expect(computeAddonStockState(limited)).toEqual({
      remaining: 8,
      label: 'Limited',
      isSoldOut: false,
    });

    // Purchasing all 50 plates in one order leaves 0 remaining -> Sold Out
    const soldOut = makeListing({ total_stock: 50, confirmed_qty: 50, held_qty: 0 });
    expect(computeAddonStockState(soldOut)).toEqual({
      remaining: 0,
      label: 'Sold Out',
      isSoldOut: true,
    });

    // Active 5-minute holds also count against remaining stock before release
    const heldOut = makeListing({ total_stock: 50, confirmed_qty: 40, held_qty: 10 });
    expect(computeAddonStockState(heldOut)).toEqual({
      remaining: 0,
      label: 'Sold Out',
      isSoldOut: true,
    });

    // Cancelled listing always shows Sold Out
    const cancelled = makeListing({ total_stock: 50, status: 'cancelled' });
    expect(computeAddonStockState(cancelled)).toEqual({
      remaining: 0,
      label: 'Sold Out',
      isSoldOut: true,
    });
  });

  it('detects admin price/version updates and stock exhaustion in shopping cart before checkout', () => {
    const baseItem: AddonCartItemRecord = {
      id: 'ci-1',
      cart_id: 'cart-1',
      user_id: 'user-1',
      listing_id: 'listing-1',
      quantity: 3,
      snapshot_version: 1,
      snapshot_price_paise: 12000,
      snapshot_dish_name: 'Pepper Chicken Plate',
      snapshot_serving_date: '2026-12-20',
      snapshot_meal_category: 'lunch',
      snapshot_collection_starts_at: '2026-12-20T12:30:00+05:30',
      snapshot_collection_ends_at: '2026-12-20T14:15:00+05:30',
      created_at: '2026-12-15T10:00:00Z',
      updated_at: '2026-12-15T10:00:00Z',
    };

    const updatedListing = makeListing({ version: 2, price_paise: 14000 });
    const evalChanged = evaluateCartItemsAgainstListings(
      [baseItem],
      [updatedListing],
      new Date('2026-12-19T12:00:00+05:30')
    );
    expect(evalChanged.requiresReviewAcceptance).toBe(true);
    expect(evalChanged.blockingCheckout).toBe(false);
    expect(evalChanged.grandTotalPaise).toBe(42000);
    expect(evalChanged.conflicts[0]?.issueType).toBe('changed_details');

    const scarceListing = makeListing({ confirmed_qty: 49, total_stock: 50 });
    const evalScarce = evaluateCartItemsAgainstListings(
      [baseItem],
      [scarceListing],
      new Date('2026-12-19T12:00:00+05:30')
    );
    expect(evalScarce.blockingCheckout).toBe(true);
    expect(evalScarce.conflicts[0]?.issueType).toBe('insufficient_stock');

    const unpublishedListing = makeListing({ status: 'unpublished' });
    const evalUnpub = evaluateCartItemsAgainstListings(
      [baseItem],
      [unpublishedListing],
      new Date('2026-12-19T12:00:00+05:30')
    );
    expect(evalUnpub.blockingCheckout).toBe(true);
    expect(evalUnpub.conflicts[0]?.issueType).toBe('removed_or_unpublished');
  });

  it('computes accurate add-on analytics, receipts, and CSV reports', () => {
    const listings: AddonListingRecord[] = [
      makeListing({ id: 'l1', dish_name: 'Chicken Plate', confirmed_qty: 20, total_stock: 50, price_paise: 12000 }),
      makeListing({ id: 'l2', dish_name: 'Paneer Tikka', meal_category: 'dinner', confirmed_qty: 10, total_stock: 30, price_paise: 10000 }),
    ];

    const reservations: AddonReservationRecord[] = [
      {
        id: 'r1',
        reservation_code: 'RES-001',
        user_id: 'u1',
        payment_id: 'p1',
        serving_date: '2026-12-20',
        collection_starts_at: '2026-12-20T12:30:00+05:30',
        collection_ends_at: '2026-12-20T14:15:00+05:30',
        total_amount_paise: 24000,
        status: 'collected',
        booking_type: 'standard',
        admin_reason: null,
        created_by_admin: null,
        proposed_serving_date: null,
        date_change_status: 'none',
        date_change_reason: null,
        created_at: '2026-12-19T10:00:00Z',
        updated_at: '2026-12-20T13:00:00Z',
        holder: {
          id: 'u1',
          full_name: 'Aarav Sharma',
          student_roll_no: '2401001',
          university_email: 'aarav@base.ac.in',
          role: 'student',
        },
        items: [
          {
            id: 'ri1',
            reservation_id: 'r1',
            listing_id: 'l1',
            dish_name: 'Chicken Plate',
            meal_category: 'lunch',
            portion_size: '250g',
            dietary_category: 'non_veg',
            quantity: 2,
            unit_price_paise: 12000,
            subtotal_paise: 24000,
            transferred_qty: 0,
          },
        ],
      },
    ];

    const payments: AddonPaymentRecord[] = [
      {
        id: 'p1',
        user_id: 'u1',
        amount_paise: 24000,
        currency: 'INR',
        gateway_provider: 'razorpay',
        gateway_order_id: 'order_123',
        gateway_payment_id: 'pay_456',
        payment_status: 'verified',
        is_complimentary: false,
        override_reason: null,
        paid_at: '2026-12-19T10:01:00Z',
        created_at: '2026-12-19T10:00:00Z',
        updated_at: '2026-12-19T10:01:00Z',
      },
      {
        id: 'p2',
        user_id: 'u2',
        amount_paise: 10000,
        currency: 'INR',
        gateway_provider: 'razorpay',
        gateway_order_id: 'order_late',
        gateway_payment_id: null,
        payment_status: 'late_conflict',
        is_complimentary: false,
        override_reason: null,
        paid_at: null,
        created_at: '2026-12-19T10:05:00Z',
        updated_at: '2026-12-19T10:11:00Z',
      },
    ];

    const transfers: AddonTransferRecord[] = [];
    const refunds: AddonRefundRecord[] = [
      {
        id: 'ref1',
        payment_id: 'p2',
        reservation_id: 'r1',
        user_id: 'u2',
        resolution_type: 'automatic_refund',
        refund_amount_paise: 10000,
        alternative_description: null,
        reason: 'Late conflict refund',
        status: 'completed',
        reference_no: 'rfnd_1',
        created_at: '2026-12-19T10:12:00Z',
      },
    ];

    const analytics = computeAddonAnalytics({
      listings,
      reservations,
      payments,
      transfers,
      refunds,
    });

    expect(analytics.totalRevenuePaise).toBe(24000);
    expect(analytics.successfulPayments).toBe(1);
    expect(analytics.failedPayments).toBe(1);
    expect(analytics.refundsTotalPaise).toBe(10000);
    expect(analytics.confirmedOrders).toBe(1);
    expect(analytics.itemDemand[0]?.dishName).toBe('Chicken Plate');

    const receipt: AddonReceiptRecord = {
      id: 'rcpt1',
      receipt_number: 'ADD-20261219-001',
      committee_name: 'Student-Run Mess Committee, BASEU',
      reservation_id: 'r1',
      payment_id: 'p1',
      user_id: 'u1',
      holder_name: 'Aarav Sharma',
      holder_roll_no: '2401001',
      total_amount_paise: 24000,
      payment_reference: 'pay_456',
      serving_date: '2026-12-20',
      collection_window: '12:30 – 14:15 IST',
      items_snapshot: [
        {
          listing_id: 'l1',
          dish_name: 'Chicken Plate',
          meal_category: 'lunch',
          portion_size: '250g',
          quantity: 2,
          unit_price_paise: 12000,
          subtotal_paise: 24000,
        },
      ],
      issued_at: '2026-12-19T10:01:00Z',
    };

    const html = buildPrintableAddonReceiptHtml(receipt);
    expect(html).toContain('Student-Run Mess Committee, BASEU');
    expect(html).toContain('ADD-20261219-001');
    expect(html).toContain('pay_456');

    const csv = buildAddonCsvReport({ reservations, payments });
    expect(csv).toContain('RES-001');
    expect(csv).toContain('240.00');
    expect(csv).toContain('BASEU Student');
  });

  it('enforces single serving date per cart and separates reception ordering QRs from collection tickets', () => {
    const day1 = makeListing({ id: 'l-day1', serving_date: '2026-12-20', version: 1, price_paise: 10000 });
    const day2 = makeListing({ id: 'l-day2', serving_date: '2026-12-21', version: 1, price_paise: 12000 });

    const cartMixed: AddonCartItemRecord[] = [
      {
        id: 'ci-a',
        cart_id: 'c1',
        user_id: 'u1',
        listing_id: 'l-day1',
        quantity: 1,
        snapshot_version: 1,
        snapshot_price_paise: 10000,
        snapshot_dish_name: 'Pepper Chicken Plate',
        snapshot_serving_date: '2026-12-20',
        snapshot_meal_category: 'lunch',
        snapshot_collection_starts_at: day1.collection_starts_at,
        snapshot_collection_ends_at: day1.collection_ends_at,
        created_at: '2026-12-15T10:00:00Z',
        updated_at: '2026-12-15T10:00:00Z',
      },
      {
        id: 'ci-b',
        cart_id: 'c1',
        user_id: 'u1',
        listing_id: 'l-day2',
        quantity: 2,
        snapshot_version: 1,
        snapshot_price_paise: 12000,
        snapshot_dish_name: 'Pepper Chicken Plate',
        snapshot_serving_date: '2026-12-21',
        snapshot_meal_category: 'lunch',
        snapshot_collection_starts_at: day2.collection_starts_at,
        snapshot_collection_ends_at: day2.collection_ends_at,
        created_at: '2026-12-15T10:01:00Z',
        updated_at: '2026-12-15T10:01:00Z',
      },
    ];

    const evalMixed = evaluateCartItemsAgainstListings(
      cartMixed,
      [day1, day2],
      new Date('2026-12-19T12:00:00+05:30')
    );
    expect(evalMixed.blockingCheckout).toBe(true);
    expect(
      evalMixed.conflicts.some((c) => c.message.includes('multiple serving dates'))
    ).toBe(true);

    // Reception QR URL must always be rejected at collection counter
    expect(isReceptionOrderingQr('https://mess.base.ac.in/addons')).toBe(true);
    expect(isReceptionOrderingQr('http://localhost:5173/addons')).toBe(true);
    expect(isReceptionOrderingQr('/addons')).toBe(true);
    expect(isReceptionOrderingQr('a3f8e9c1b2d407556677889900112233445566778899aabb')).toBe(false);
    expect(isReceptionOrderingQr('TKT-20261220-01001')).toBe(false);

    expect(formatCustomerCategoryLabel('baseu_student')).toBe('BASEU Student');
    expect(formatCustomerCategoryLabel('baseu_teacher')).toBe('BASEU Teacher');
    expect(formatCustomerCategoryLabel('external')).toBe('External Customer');
    expect(formatOrderSourceLabel('public_page')).toBe('Public Ordering Page');
  });

  it('formats dietary and meal labels consistently and generates offline QR SVG without PII', () => {
    expect(formatDietaryLabel('veg')).toBe('Vegetarian');
    expect(formatDietaryLabel('non_veg')).toBe('Non-Vegetarian');
    expect(formatDietaryLabel('egg')).toBe('Egg');
    expect(formatMealCategoryLabel('snacks')).toBe('Evening Snacks');

    const opaqueToken = 'a3f8e9c1b2d407556677889900112233445566778899aabb';
    const matrix = generateQrMatrix(opaqueToken);
    expect(matrix.length).toBeGreaterThanOrEqual(25);
    expect(matrix.length).toBe(matrix[0]?.length);

    const svg = generateQrSvgString(opaqueToken, 180);
    expect(svg).toContain('<svg');
    expect(svg).toContain('#142238');

    const dataUrl = generateQrDataUrl(opaqueToken, 180);
    expect(dataUrl.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(decodeURIComponent(dataUrl)).not.toContain('2401001');
  });

  it('writes standard ISO-18004 format bits (0x5412 for M/Mask 0) & escapes XSS payloads in receipts', () => {
    const matrix = generateQrMatrix('https://mess.base.ac.in/addons');
    const n = matrix.length;
    expect(matrix[n - 8]?.[8]).toBe(1);

    const topLeftBits = [
      matrix[0][8], matrix[1][8], matrix[2][8], matrix[3][8], matrix[4][8], matrix[5][8],
      matrix[7][8], matrix[8][8], matrix[8][7],
      matrix[8][5], matrix[8][4], matrix[8][3], matrix[8][2], matrix[8][1], matrix[8][0],
    ];
    let reconstructed = 0;
    for (let i = 0; i < 15; i++) {
      reconstructed |= (topLeftBits[i] & 1) << i;
    }
    expect(reconstructed).toBe(0x5412);

    const mirrorBits = [
      matrix[8][n - 1], matrix[8][n - 2], matrix[8][n - 3], matrix[8][n - 4],
      matrix[8][n - 5], matrix[8][n - 6], matrix[8][n - 7], matrix[8][n - 8],
      matrix[n - 7][8], matrix[n - 6][8], matrix[n - 5][8], matrix[n - 4][8],
      matrix[n - 3][8], matrix[n - 2][8], matrix[n - 1][8],
    ];
    let mirrored = 0;
    for (let i = 0; i < 15; i++) {
      mirrored |= (mirrorBits[i] & 1) << i;
    }
    expect(mirrored).toBe(0x5412);

    const unsafeReceipt: AddonReceiptRecord = {
      id: 'xss-1',
      receipt_number: 'ADD-20261215-001',
      committee_name: 'Student-Run Mess Committee, BASEU',
      reservation_id: 'r-xss',
      payment_id: 'p-xss',
      user_id: null,
      holder_name: '<script>alert(1)</script>',
      holder_roll_no: '" onerror="alert(2)',
      total_amount_paise: 10000,
      payment_reference: 'pay_safe',
      serving_date: '2026-12-20',
      collection_window: '12:30 – 14:15 IST',
      items_snapshot: [
        {
          listing_id: 'l-1',
          dish_name: '<img src=x onerror=alert(3)>',
          meal_category: 'lunch',
          portion_size: '1 Plate',
          quantity: 1,
          unit_price_paise: 10000,
          subtotal_paise: 10000,
        },
      ],
      issued_at: '2026-12-15T10:00:00Z',
    };
    const html = buildPrintableAddonReceiptHtml(unsafeReceipt);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('builds sorted paid-only Serving Lists and excludes unpaid, failed, or cancelled orders', () => {
    const baseRes = (overrides: Partial<AddonReservationRecord>): AddonReservationRecord => ({
      id: 'res',
      reservation_code: 'ORD-1',
      user_id: 'u1',
      payment_id: 'pay-1',
      serving_date: '2026-12-20',
      collection_starts_at: '2026-12-20T12:30:00+05:30',
      collection_ends_at: '2026-12-20T14:15:00+05:30',
      total_amount_paise: 12000,
      status: 'confirmed',
      booking_type: 'standard',
      admin_reason: null,
      created_by_admin: null,
      proposed_serving_date: null,
      date_change_status: 'none',
      date_change_reason: null,
      created_at: '2026-12-19T09:00:00Z',
      updated_at: '2026-12-19T09:05:00Z',
      ...overrides,
    });

    const payments: AddonPaymentRecord[] = [
      {
        id: 'pay-verified-1',
        user_id: 'u1',
        amount_paise: 24000,
        currency: 'INR',
        gateway_provider: 'razorpay',
        gateway_order_id: 'order_1',
        gateway_payment_id: 'pay_1',
        payment_status: 'verified',
        is_complimentary: false,
        override_reason: null,
        paid_at: '2026-12-19T09:05:00Z',
        created_at: '2026-12-19T09:00:00Z',
        updated_at: '2026-12-19T09:05:00Z',
      },
      {
        id: 'pay-verified-2',
        user_id: 'u2',
        amount_paise: 12000,
        currency: 'INR',
        gateway_provider: 'razorpay',
        gateway_order_id: 'order_2',
        gateway_payment_id: 'pay_2',
        payment_status: 'verified',
        is_complimentary: false,
        override_reason: null,
        paid_at: '2026-12-19T09:10:00Z',
        created_at: '2026-12-19T09:06:00Z',
        updated_at: '2026-12-19T09:10:00Z',
      },
      {
        id: 'pay-unpaid',
        user_id: 'u3',
        amount_paise: 12000,
        currency: 'INR',
        gateway_provider: 'razorpay',
        gateway_order_id: 'order_3',
        gateway_payment_id: null,
        payment_status: 'initiated',
        is_complimentary: false,
        override_reason: null,
        paid_at: null,
        created_at: '2026-12-19T09:15:00Z',
        updated_at: '2026-12-19T09:15:00Z',
      },
      {
        id: 'pay-failed',
        user_id: 'u4',
        amount_paise: 12000,
        currency: 'INR',
        gateway_provider: 'razorpay',
        gateway_order_id: 'order_4',
        gateway_payment_id: null,
        payment_status: 'failed',
        is_complimentary: false,
        override_reason: null,
        paid_at: null,
        created_at: '2026-12-19T09:20:00Z',
        updated_at: '2026-12-19T09:21:00Z',
      },
    ];

    const reservations: AddonReservationRecord[] = [
      baseRes({
        id: 'res-zoya',
        reservation_code: 'ORD-ZOYA',
        payment_id: 'pay-verified-1',
        holder: {
          id: 'u1',
          full_name: 'Zoya Khan',
          student_roll_no: '24UG019',
          university_email: 'zoya@base.ac.in',
          role: 'student',
        },
        items: [
          {
            id: 'i1',
            reservation_id: 'res-zoya',
            listing_id: 'l-chick',
            dish_name: 'Chicken Plate',
            meal_category: 'lunch',
            portion_size: '250g',
            dietary_category: 'non_veg',
            quantity: 2,
            unit_price_paise: 12000,
            subtotal_paise: 24000,
            transferred_qty: 0,
          },
          {
            id: 'i2',
            reservation_id: 'res-zoya',
            listing_id: 'l-pan',
            dish_name: 'Butter Paneer Bowl',
            meal_category: 'lunch',
            portion_size: '250g',
            dietary_category: 'veg',
            quantity: 1,
            unit_price_paise: 10000,
            subtotal_paise: 10000,
            transferred_qty: 0,
          },
        ],
      }),
      baseRes({
        id: 'res-aarav',
        reservation_code: 'ORD-AARAV',
        payment_id: 'pay-verified-2',
        holder: {
          id: 'u2',
          full_name: 'Aarav Nair',
          student_roll_no: '24UG002',
          university_email: 'aarav@base.ac.in',
          role: 'student',
        },
        items: [
          {
            id: 'i3',
            reservation_id: 'res-aarav',
            listing_id: 'l-chick',
            dish_name: 'Chicken Plate',
            meal_category: 'lunch',
            portion_size: '250g',
            dietary_category: 'non_veg',
            quantity: 3,
            unit_price_paise: 12000,
            subtotal_paise: 36000,
            transferred_qty: 0,
          },
        ],
      }),
      baseRes({
        id: 'res-unpaid',
        reservation_code: 'ORD-UNPAID',
        payment_id: 'pay-unpaid',
        status: 'pending_payment',
        customer_name: 'Unpaid Hold',
        customer_reg_no: '24UG099',
        items: [
          {
            id: 'i4',
            reservation_id: 'res-unpaid',
            listing_id: 'l-chick',
            dish_name: 'Chicken Plate',
            meal_category: 'lunch',
            portion_size: '250g',
            dietary_category: 'non_veg',
            quantity: 9,
            unit_price_paise: 12000,
            subtotal_paise: 108000,
            transferred_qty: 0,
          },
        ],
      }),
      baseRes({
        id: 'res-failed',
        reservation_code: 'ORD-FAILED',
        payment_id: 'pay-failed',
        status: 'expired',
        customer_name: 'Failed Student',
        customer_reg_no: '24UG088',
        items: [
          {
            id: 'i5',
            reservation_id: 'res-failed',
            listing_id: 'l-chick',
            dish_name: 'Chicken Plate',
            meal_category: 'lunch',
            portion_size: '250g',
            dietary_category: 'non_veg',
            quantity: 4,
            unit_price_paise: 12000,
            subtotal_paise: 48000,
            transferred_qty: 0,
          },
        ],
      }),
    ];

    expect(isAddonOrderSuccessfullyPaid(reservations[0], payments[0])).toBe(true);
    expect(isAddonOrderSuccessfullyPaid(reservations[2], payments[2])).toBe(false);
    expect(isAddonOrderSuccessfullyPaid(reservations[3], payments[3])).toBe(false);

    const summary = buildServingListSummary({
      reservations,
      payments,
      servingDate: '2026-12-20',
      dishName: 'all',
      generatedAt: new Date('2026-12-19T11:00:00Z'),
    });

    expect(summary.totalOrders).toBe(2);
    expect(summary.grandTotalQuantity).toBe(6);
    expect(summary.dishTotals).toEqual([
      { dish: 'Butter Paneer Bowl', totalQuantity: 1 },
      { dish: 'Chicken Plate', totalQuantity: 5 },
    ]);
    // Sorted by Dish first (Butter Paneer Bowl -> Chicken Plate), then Student Name (Aarav -> Zoya)
    expect(summary.rows.map((r) => `${r.dish}|${r.studentName}|${r.quantity}`)).toEqual([
      'Butter Paneer Bowl|Zoya Khan|1',
      'Chicken Plate|Aarav Nair|3',
      'Chicken Plate|Zoya Khan|2',
    ]);

    const filteredDish = buildServingListSummary({
      reservations,
      payments,
      servingDate: '2026-12-20',
      dishName: 'Chicken Plate',
    });
    expect(filteredDish.totalOrders).toBe(2);
    expect(filteredDish.grandTotalQuantity).toBe(5);
    expect(filteredDish.rows).toHaveLength(2);

    const csv = buildServingListCsv(summary);
    expect(csv).toContain('Student Name');
    expect(csv).toContain('Registration Number');
    expect(csv).toContain('Aarav Nair');
    expect(csv).not.toContain('Unpaid Hold');
    expect(csv).not.toContain('Failed Student');
  });

  it('blocks deletion when paid or active orders exist and allows deletion with zero or resolved orders', () => {
    const emptyListing = makeListing({ id: 'l-empty', confirmed_qty: 0, held_qty: 0 });
    expect(evaluateAddonListingDeletion(emptyListing, [], [])).toEqual({
      canDelete: true,
      hasPaidOrders: false,
      hasActiveHolds: false,
      paidOrdersCount: 0,
      activeHoldsCount: 0,
      resolvedHistoricalCount: 0,
      blockingReason: null,
    });

    const paidListing = makeListing({ id: 'l-paid', confirmed_qty: 2, held_qty: 0 });
    const paidPayment: AddonPaymentRecord = {
      id: 'p-paid',
      user_id: 'u1',
      amount_paise: 24000,
      currency: 'INR',
      gateway_provider: 'razorpay',
      gateway_order_id: 'ord_paid',
      gateway_payment_id: 'pay_paid',
      payment_status: 'verified',
      is_complimentary: false,
      override_reason: null,
      paid_at: '2026-12-19T10:00:00Z',
      created_at: '2026-12-19T09:59:00Z',
      updated_at: '2026-12-19T10:00:00Z',
    };
    const confirmedOrder: AddonReservationRecord = {
      id: 'res-paid',
      reservation_code: 'ORD-PAID-1',
      user_id: 'u1',
      payment_id: 'p-paid',
      serving_date: '2026-12-20',
      collection_starts_at: '2026-12-20T12:30:00+05:30',
      collection_ends_at: '2026-12-20T14:15:00+05:30',
      total_amount_paise: 24000,
      status: 'confirmed',
      booking_type: 'standard',
      admin_reason: null,
      created_by_admin: null,
      proposed_serving_date: null,
      date_change_status: 'none',
      date_change_reason: null,
      created_at: '2026-12-19T09:59:00Z',
      updated_at: '2026-12-19T10:00:00Z',
      items: [
        {
          id: 'ri-paid',
          reservation_id: 'res-paid',
          listing_id: 'l-paid',
          dish_name: 'Pepper Chicken Plate',
          meal_category: 'lunch',
          portion_size: '250g',
          dietary_category: 'non_veg',
          quantity: 2,
          unit_price_paise: 12000,
          subtotal_paise: 24000,
          transferred_qty: 0,
        },
      ],
    };

    const blockedCheck = evaluateAddonListingDeletion(
      paidListing,
      [confirmedOrder],
      [paidPayment]
    );
    expect(blockedCheck.canDelete).toBe(false);
    expect(blockedCheck.hasPaidOrders).toBe(true);
    expect(blockedCheck.paidOrdersCount).toBe(1);
    expect(blockedCheck.blockingReason).toContain('Cancel Dish');

    // Pending checkout hold also blocks deletion
    const holdListing = makeListing({ id: 'l-hold', confirmed_qty: 0, held_qty: 1 });
    const holdOrder: AddonReservationRecord = {
      ...confirmedOrder,
      id: 'res-hold',
      status: 'pending_payment',
      items: [{ ...confirmedOrder.items![0], listing_id: 'l-hold' }],
    };
    const holdCheck = evaluateAddonListingDeletion(holdListing, [holdOrder], []);
    expect(holdCheck.canDelete).toBe(false);
    expect(holdCheck.hasActiveHolds).toBe(true);

    // Once the admin cancels & resolves the listing, deletion becomes allowed while preserving history
    const cancelledListing = makeListing({
      id: 'l-paid',
      status: 'cancelled',
      confirmed_qty: 2,
      held_qty: 0,
    });
    const cancelledOrder: AddonReservationRecord = {
      ...confirmedOrder,
      status: 'cancelled',
    };
    const resolvedCheck = evaluateAddonListingDeletion(
      cancelledListing,
      [cancelledOrder],
      [paidPayment]
    );
    expect(resolvedCheck.canDelete).toBe(true);
    expect(resolvedCheck.hasPaidOrders).toBe(false);
    expect(resolvedCheck.resolvedHistoricalCount).toBe(1);
  });
});
