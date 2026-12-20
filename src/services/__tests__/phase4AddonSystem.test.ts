import { describe, expect, it } from 'vitest';
import {
  computeAddonStockState,
  evaluateCartItemsAgainstListings,
  isReceptionOrderingQr,
} from '../../domain/addon';
import { PERMANENT_PRODUCTION_ADDON_URL } from '../../components/AdminAddonOperationsSuite';
import { generateQrMatrix, generateQrSvgString } from '../../utils/qrCode';
import type { AddonCartItemRecord, AddonListingRecord } from '../../types/addon';

const baseListing: AddonListingRecord = {
  id: 'list-chicken',
  dish_name: 'Chicken Curry',
  description: 'Special gravy',
  ingredients: 'Chicken, spices',
  allergens: '',
  portion_size: '1 plate',
  dietary_category: 'non_veg',
  meal_category: 'dinner',
  serving_date: '2027-01-05',
  image_url: null,
  price_paise: 8000,
  total_stock: 50,
  confirmed_qty: 20,
  held_qty: 5,
  limited_threshold: 10,
  booking_opens_at: '2027-01-05T03:30:00Z',
  booking_closes_at: '2027-01-05T14:00:00Z',
  collection_starts_at: '2027-01-05T14:00:00Z',
  collection_ends_at: '2027-01-05T16:00:00Z',
  status: 'published',
  version: 1,
  cancellation_reason: null,
  created_by: 'adm-1',
  updated_by: null,
  created_at: '2027-01-04T00:00:00Z',
  updated_at: '2027-01-04T00:00:00Z',
};

describe('Phase 4 Complete Smart Add-on Ordering & Collection', () => {
  it('calculates authoritative available stock = total - confirmed - held', () => {
    const state = computeAddonStockState(baseListing);
    expect(state.remaining).toBe(25);
    expect(state.label).toBe('Available');
    expect(state.isSoldOut).toBe(false);

    const low = computeAddonStockState({ ...baseListing, confirmed_qty: 40, held_qty: 5 });
    expect(low.remaining).toBe(5);
    expect(low.label).toBe('Limited');

    const soldOut = computeAddonStockState({ ...baseListing, confirmed_qty: 45, held_qty: 5 });
    expect(soldOut.remaining).toBe(0);
    expect(soldOut.label).toBe('Sold Out');
    expect(soldOut.isSoldOut).toBe(true);
  });

  it('uses permanent production /addons URL for reception QR and blocks it from ticket collection', () => {
    expect(PERMANENT_PRODUCTION_ADDON_URL).toBe('https://baseu-student-mess.vercel.app/addons');
    expect(isReceptionOrderingQr(PERMANENT_PRODUCTION_ADDON_URL)).toBe(true);
    expect(isReceptionOrderingQr('9f8c2a1e4d6b7a3c5e1f8d2b4a6c9e0f')).toBe(false);
    const matrix = generateQrMatrix(PERMANENT_PRODUCTION_ADDON_URL);
    expect(matrix.length).toBeGreaterThanOrEqual(29);
    const svg = generateQrSvgString(PERMANENT_PRODUCTION_ADDON_URL, 320);
    expect(svg).toContain('<svg');
    expect(svg).toContain('#142238');
  });

  it('computes multi-dish cart totals accurately (3x₹80 + 2x₹60 = ₹360) without convenience fee', () => {
    const paneer: AddonListingRecord = {
      ...baseListing,
      id: 'list-paneer',
      dish_name: 'Paneer Curry',
      dietary_category: 'veg',
      price_paise: 6000,
    };
    const items: AddonCartItemRecord[] = [
      {
        id: 'ci-1',
        cart_id: 'c-1',
        user_id: 'u-1',
        listing_id: 'list-chicken',
        quantity: 3,
        snapshot_version: 1,
        snapshot_price_paise: 8000,
        snapshot_dish_name: 'Chicken Curry',
        snapshot_serving_date: '2027-01-05',
        snapshot_meal_category: 'dinner',
        snapshot_collection_starts_at: baseListing.collection_starts_at,
        snapshot_collection_ends_at: baseListing.collection_ends_at,
        created_at: '',
        updated_at: '',
      },
      {
        id: 'ci-2',
        cart_id: 'c-1',
        user_id: 'u-1',
        listing_id: 'list-paneer',
        quantity: 2,
        snapshot_version: 1,
        snapshot_price_paise: 6000,
        snapshot_dish_name: 'Paneer Curry',
        snapshot_serving_date: '2027-01-05',
        snapshot_meal_category: 'dinner',
        snapshot_collection_starts_at: paneer.collection_starts_at,
        snapshot_collection_ends_at: paneer.collection_ends_at,
        created_at: '',
        updated_at: '',
      },
    ];
    const evalRes = evaluateCartItemsAgainstListings(items, [baseListing, paneer], new Date('2027-01-05T10:00:00Z'));
    expect(evalRes.blockingCheckout).toBe(false);
    expect(evalRes.grandTotalPaise).toBe(36000);
  });

  it('blocks multi-date combined checkouts and expired booking windows', () => {
    const nextDay: AddonListingRecord = { ...baseListing, id: 'list-next', serving_date: '2027-01-06' };
    const items: AddonCartItemRecord[] = [
      {
        id: 'ci-1',
        cart_id: 'c-1',
        user_id: 'u-1',
        listing_id: 'list-chicken',
        quantity: 1,
        snapshot_version: 1,
        snapshot_price_paise: 8000,
        snapshot_dish_name: 'Chicken Curry',
        snapshot_serving_date: '2027-01-05',
        snapshot_meal_category: 'dinner',
        snapshot_collection_starts_at: baseListing.collection_starts_at,
        snapshot_collection_ends_at: baseListing.collection_ends_at,
        created_at: '',
        updated_at: '',
      },
      {
        id: 'ci-2',
        cart_id: 'c-1',
        user_id: 'u-1',
        listing_id: 'list-next',
        quantity: 1,
        snapshot_version: 1,
        snapshot_price_paise: 8000,
        snapshot_dish_name: 'Chicken Curry',
        snapshot_serving_date: '2027-01-06',
        snapshot_meal_category: 'dinner',
        snapshot_collection_starts_at: nextDay.collection_starts_at,
        snapshot_collection_ends_at: nextDay.collection_ends_at,
        created_at: '',
        updated_at: '',
      },
    ];
    const evalRes = evaluateCartItemsAgainstListings(items, [baseListing, nextDay], new Date('2027-01-05T10:00:00Z'));
    expect(evalRes.blockingCheckout).toBe(true);
  });

  it('flags price changes and stock reductions for cart review/blocking', () => {
    const items: AddonCartItemRecord[] = [
      {
        id: 'ci-price',
        cart_id: 'c-1',
        user_id: 'u-1',
        listing_id: 'list-chicken',
        quantity: 3,
        snapshot_version: 1,
        snapshot_price_paise: 8000,
        snapshot_dish_name: 'Chicken Curry',
        snapshot_serving_date: '2027-01-05',
        snapshot_meal_category: 'dinner',
        snapshot_collection_starts_at: baseListing.collection_starts_at,
        snapshot_collection_ends_at: baseListing.collection_ends_at,
        created_at: '',
        updated_at: '',
      },
    ];
    const repriced = evaluateCartItemsAgainstListings(
      items,
      [{ ...baseListing, version: 2, price_paise: 9500 }],
      new Date('2027-01-05T10:00:00Z')
    );
    expect(repriced.requiresReviewAcceptance).toBe(true);
    expect(repriced.grandTotalPaise).toBe(28500);

    const reducedStock = evaluateCartItemsAgainstListings(
      items,
      [{ ...baseListing, total_stock: 22, confirmed_qty: 20, held_qty: 0 }],
      new Date('2027-01-05T10:00:00Z')
    );
    expect(reducedStock.blockingCheckout).toBe(true);

    const closedWindow = evaluateCartItemsAgainstListings(
      items,
      [baseListing],
      new Date('2027-01-05T15:00:00Z')
    );
    expect(closedWindow.blockingCheckout).toBe(true);
  });

  it('handles zero-stock and negative-safe clamping without ever displaying negative plates', () => {
    const oversold = computeAddonStockState({ ...baseListing, total_stock: 10, confirmed_qty: 12, held_qty: 0 });
    expect(oversold.remaining).toBe(0);
    expect(oversold.isSoldOut).toBe(true);
    expect(oversold.label).toBe('Sold Out');
  });

  it('rejects malformed or non-reception QR URLs accurately', () => {
    expect(isReceptionOrderingQr('https://baseu-student-mess.vercel.app/addons?ref=poster')).toBe(true);
    expect(isReceptionOrderingQr('a'.repeat(48))).toBe(false);
    expect(isReceptionOrderingQr('TKT-1234ABCD')).toBe(false);
  });

  it('keeps permanent QR SVG crisp with valid viewBox and high contrast modules', () => {
    const svg = generateQrSvgString('https://baseu-student-mess.vercel.app/addons', 280);
    expect(svg).toMatch(/viewBox="0 0 \d+ \d+"/);
    expect(svg).toContain('#FFFFFF');
    expect(svg).toContain('#142238');
  });
});
