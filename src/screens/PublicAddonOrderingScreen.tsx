import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  KeyRound,
  LogIn,
  QrCode,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  Trash2,
  UserCheck,
  Utensils,
} from 'lucide-react';
import {
  Button,
  EmptyState,
  Input,
  StatusBadge,
  useToast,
} from '../design-system';
import {
  computeAddonStockState,
  formatCustomerCategoryLabel,
  formatDietaryLabel,
  formatMealCategoryLabel,
} from '../domain/addon';
import { COMMITTEE_NAME, formatINR, formatShortDate } from '../domain/finance';
import { generateQrDataUrl } from '../utils/qrCode';
import {
  createAddonPaymentOrder,
  fetchPublicPublishedAddons,
  lookupPublicAddonOrder,
  submitManualUpiAddonPayment,
  verifyAddonPaymentCallback,
} from '../services/addonService';
import type {
  AddonListingRecord,
  AddonMealCategory,
  AddonQrTicketRecord,
  AddonReceiptRecord,
  AddonReservationRecord,
  PublicAddonCatalogPayload,
} from '../types/addon';
import {
  AddonReceiptModal,
  AddonTicketModal,
} from '../components/AddonTicketAndReceiptModal';

interface PublicAddonOrderingScreenProps {
  initialView?: 'order' | 'lookup';
  onNavigate: (to: string) => void;
}

const MEAL_ORDER: AddonMealCategory[] = ['breakfast', 'lunch', 'snacks', 'dinner'];

function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if ((window as unknown as { Razorpay?: unknown }).Razorpay) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export const PublicAddonOrderingScreen: React.FC<
  PublicAddonOrderingScreenProps
> = ({ initialView = 'order', onNavigate }) => {
  const { showToast } = useToast();
  const [view, setView] = useState<'order' | 'lookup'>(initialView);
  const [catalog, setCatalog] = useState<PublicAddonCatalogPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Customer identity inputs (no mandatory email or mobile fields)
  const [customerCategory, setCustomerCategory] =
    useState<'baseu_student' | 'baseu_teacher'>('baseu_student');
  const [customerName, setCustomerName] = useState('');
  const [customerRegNo, setCustomerRegNo] = useState('');
  const [manualUtr, setManualUtr] = useState('');
  const [selectedPayMethod, setSelectedPayMethod] = useState<'manual_upi' | 'gateway'>('manual_upi');
  const [pendingManualResult, setPendingManualResult] = useState<{
    reservation_code: string;
    total_amount_paise: number;
    hold_expires_at: string;
    recovery_token: string;
    notice: string;
  } | null>(null);

  // Date-wise shopping cart (strictly one serving date per checkout)
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [qtyInputs, setQtyInputs] = useState<Record<string, number>>({});
  const [cartLines, setCartLines] = useState<
    Array<{ listingId: string; quantity: number; servingDate: string }>
  >([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [holdExpiresAt, setHoldExpiresAt] = useState<string | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  // Confirmed order receipt / ticket state
  const [confirmedOrder, setConfirmedOrder] = useState<{
    reservation: AddonReservationRecord;
    receipt: AddonReceiptRecord | null;
    ticket: AddonQrTicketRecord | null;
    accessCode?: string;
  } | null>(null);

  // External Order Lookup state
  const [lookupOrderId, setLookupOrderId] = useState('');
  const [lookupAccessCode, setLookupAccessCode] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [retrievedOrder, setRetrievedOrder] = useState<{
    reservation: AddonReservationRecord;
    receipt: AddonReceiptRecord | null;
    tickets: AddonQrTicketRecord[];
  } | null>(null);

  // Modals
  const [modalTicket, setModalTicket] = useState<{
    ticket: AddonQrTicketRecord;
    holderName: string;
    holderRollNo: string;
    reservationCode?: string;
  } | null>(null);
  const [modalReceipt, setModalReceipt] = useState<AddonReceiptRecord | null>(null);

  useEffect(() => {
    setView(initialView);
  }, [initialView]);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchPublicPublishedAddons();
      setCatalog(data);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Unable to load available add-ons right now.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const listings = catalog?.listings ?? [];
  const limitedThreshold = catalog?.limited_threshold ?? 10;

  const availableDates = useMemo(
    () =>
      Array.from(new Set(listings.map((l) => l.serving_date))).sort((a, b) =>
        a.localeCompare(b)
      ),
    [listings]
  );

  const activeDate =
    selectedDate && availableDates.includes(selectedDate)
      ? selectedDate
      : availableDates[0] ?? '';

  const dateListings = useMemo(
    () => listings.filter((l) => l.serving_date === activeDate),
    [listings, activeDate]
  );

  const listingById = useMemo(
    () => new Map(listings.map((l) => [l.id, l])),
    [listings]
  );

  const cartDate = cartLines[0]?.servingDate ?? null;

  const cartGrandTotalPaise = useMemo(() => {
    return cartLines.reduce((sum, line) => {
      const dish = listingById.get(line.listingId);
      return sum + (dish?.price_paise ?? 0) * line.quantity;
    }, 0);
  }, [cartLines, listingById]);

  const holdSecondsLeft = holdExpiresAt
    ? Math.max(0, Math.floor((new Date(holdExpiresAt).getTime() - nowMs) / 1000))
    : 0;

  const handleSelectServingDate = (nextDate: string) => {
    setSelectedDate(nextDate);
    setCheckoutError(null);
  };

  const handleAddDish = (dish: AddonListingRecord) => {
    setCheckoutError(null);
    const { remaining, isSoldOut } = computeAddonStockState(dish, limitedThreshold);
    const notOpenYet = nowMs < new Date(dish.booking_opens_at).getTime();
    const closed = nowMs > new Date(dish.booking_closes_at).getTime();
    if (isSoldOut || notOpenYet || closed) return;

    const desiredQty = Math.max(
      1,
      Math.min(remaining, Math.floor(qtyInputs[dish.id] ?? 1))
    );

    if (cartDate && cartDate !== dish.serving_date) {
      setCheckoutError(
        `Different serving dates require separate checkouts. Clear your ${formatShortDate(
          cartDate
        )} cart to order for ${formatShortDate(dish.serving_date)}.`
      );
      return;
    }

    setCartLines((prev) => {
      const idx = prev.findIndex((i) => i.listingId === dish.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = {
          listingId: dish.id,
          quantity: Math.min(remaining, desiredQty),
          servingDate: dish.serving_date,
        };
        return next;
      }
      return [
        ...prev,
        {
          listingId: dish.id,
          quantity: desiredQty,
          servingDate: dish.serving_date,
        },
      ];
    });

    showToast({
      tone: 'success',
      title: `Selected ${desiredQty}× ${dish.dish_name}`,
      description: `Added to ${formatShortDate(dish.serving_date)} order summary.`,
    });
  };

  const handleRemoveCartLine = (listingId: string) => {
    setCartLines((prev) => prev.filter((l) => l.listingId !== listingId));
  };

  const handlePayNow = async (e: React.FormEvent) => {
    e.preventDefault();
    setCheckoutError(null);

    if (customerName.trim().length < 2) {
      setCheckoutError('Please enter your full name.');
      return;
    }
    if (customerRegNo.trim().length < 2) {
      setCheckoutError(
        customerCategory === 'baseu_student'
          ? 'Registration number is required for BASEU students.'
          : 'Approved faculty code is required for BASEU teachers.'
      );
      return;
    }
    if (cartLines.length === 0) {
      setCheckoutError('Add at least one dish to your order.');
      return;
    }

    const activePayMode = catalog?.addon_payment_mode ?? 'neither';
    if (activePayMode === 'neither') {
      setCheckoutError('Add-on ordering is temporarily unavailable for payment until the committee activates an approved destination.');
      return;
    }

    const useManualUpi =
      activePayMode === 'manual_upi_only' ||
      (activePayMode === 'both' && selectedPayMethod === 'manual_upi');

    if (useManualUpi) {
      const cleanUtr = manualUtr.replace(/[^A-Za-z0-9]/g, '');
      if (cleanUtr.length < 8) {
        setCheckoutError('Enter a valid 8–35 character UPI UTR / transaction reference after paying.');
        return;
      }
      setCheckingOut(true);
      try {
        const res = await submitManualUpiAddonPayment({
          lines: cartLines.map((l) => ({ listing_id: l.listingId, quantity: l.quantity })),
          customerCategory,
          customerName: customerName.trim(),
          identifier: customerRegNo.trim().toUpperCase(),
          upiUtr: cleanUtr,
          proofStoragePath: null,
        });
        setPendingManualResult(res);
        setHoldExpiresAt(res.hold_expires_at);
        setCartLines([]);
        setManualUtr('');
        await loadCatalog();
        showToast({
          tone: 'info',
          title: 'Payment submitted for verification',
          description: `Order ${res.reservation_code} is pending committee verification.`,
        });
      } catch (err) {
        setCheckoutError(err instanceof Error ? err.message : 'Could not submit payment.');
      } finally {
        setCheckingOut(false);
      }
      return;
    }

    setCheckingOut(true);
    try {
      const orderInit = await createAddonPaymentOrder({
        orderSource: 'public_page',
        customerCategory,
        customerName: customerName.trim(),
        customerRegNo:
          customerCategory === 'baseu_student' ? customerRegNo.trim() : undefined,
        items: cartLines.map((l) => ({
          listing_id: l.listingId,
          quantity: l.quantity,
        })),
      });

      setHoldExpiresAt(orderInit.holdExpiresAt);
      await loadCatalog();

      const loaded = await loadRazorpayCheckoutScript();
      const RazorpayCtor = (
        window as unknown as {
          Razorpay?: new (opts: Record<string, unknown>) => {
            open: () => void;
            on: (ev: string, cb: (r: Record<string, unknown>) => void) => void;
          };
        }
      ).Razorpay;

      if (!loaded || !RazorpayCtor || !orderInit.keyId) {
        setCheckoutError(
          `5-minute stock hold created for Order ${orderInit.reservationCode}, but gateway checkout SDK is unavailable.`
        );
        setCheckingOut(false);
        return;
      }

      const rzp = new RazorpayCtor({
        key: orderInit.keyId,
        amount: orderInit.amountPaise,
        currency: orderInit.currency,
        name: COMMITTEE_NAME,
        description: `Add-on Order ${orderInit.reservationCode}`,
        order_id: orderInit.orderId,
        prefill: orderInit.prefill,
        theme: { color: '#142238' },
        handler: async (resp: Record<string, string>) => {
          try {
            const verified = await verifyAddonPaymentCallback({
              orderId: orderInit.orderId,
              paymentId: resp.razorpay_payment_id,
              signature: resp.razorpay_signature,
              outcome: 'verify',
              publicOrderContext: true,
            });
            setHoldExpiresAt(null);
            setCartLines([]);
            setConfirmedOrder({
              reservation: verified.reservation as AddonReservationRecord,
              receipt: (verified.receipt as AddonReceiptRecord) ?? null,
              ticket: (verified.ticket as AddonQrTicketRecord) ?? null,
              accessCode:
                typeof verified.accessCode === 'string'
                  ? verified.accessCode
                  : undefined,
            });
            showToast({
              tone: 'success',
              title: 'Payment verified & QR ticket ready',
              description: `Order ${orderInit.reservationCode} confirmed.`,
            });
            await loadCatalog();
          } catch (verErr) {
            setCheckoutError(
              verErr instanceof Error ? verErr.message : 'Verification pending.'
            );
          } finally {
            setCheckingOut(false);
          }
        },
        modal: {
          ondismiss: async () => {
            await verifyAddonPaymentCallback({
              orderId: orderInit.orderId,
              outcome: 'cancelled',
              failureReason: 'Public checkout dismissed before completing payment',
              publicOrderContext: true,
              publicCancelToken: orderInit.publicCancelToken,
            }).catch(() => {});
            setHoldExpiresAt(null);
            setCheckingOut(false);
            await loadCatalog();
          },
        },
      });

      rzp.on('payment.failed', async (failEvt: Record<string, unknown>) => {
        const desc =
          (failEvt?.error as { description?: string })?.description ??
          'Payment failed at gateway';
        await verifyAddonPaymentCallback({
          orderId: orderInit.orderId,
          outcome: 'failed',
          failureReason: desc,
          publicOrderContext: true,
          publicCancelToken: orderInit.publicCancelToken,
        }).catch(() => {});
        setHoldExpiresAt(null);
        setCheckingOut(false);
        setCheckoutError(desc);
        await loadCatalog();
      });

      rzp.open();
    } catch (err) {
      setCheckoutError(
        err instanceof Error ? err.message : 'Unable to start public checkout.'
      );
      setCheckingOut(false);
    }
  };

  const handleLookupOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setLookupError(null);
    setRetrievedOrder(null);
    if (!lookupOrderId.trim() || !lookupAccessCode.trim()) {
      setLookupError('Enter both your Order ID and Secure Order Access Code.');
      return;
    }
    setLookupBusy(true);
    try {
      const res = await lookupPublicAddonOrder({
        orderId: lookupOrderId.trim(),
        accessCode: lookupAccessCode.trim(),
      });
      setRetrievedOrder(res);
    } catch (err) {
      setLookupError(
        err instanceof Error
          ? err.message
          : 'Unable to retrieve order. Check Order ID and Access Code.'
      );
    } finally {
      setLookupBusy(false);
    }
  };

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      showToast({
        tone: 'success',
        title: `${label} copied`,
        description: value,
      });
    } catch {
      showToast({
        tone: 'info',
        title: label,
        description: value,
      });
    }
  };

  return (
    <div className="min-h-screen bg-[#F7F7F3] text-[#202A36]">
      {/* Sticky Institutional Header (No Admin Controls Exposed) */}
      <header className="sticky top-0 z-30 bg-[#142238] text-white border-b border-white/10">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 shrink-0 rounded-xl bg-white/10 border border-white/15 text-[#C8AD7F] font-editorial font-semibold text-base flex items-center justify-center">
              B
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-[0.08em] text-[#C8AD7F] font-semibold">
                {COMMITTEE_NAME}
              </p>
              <h1 className="font-editorial text-lg sm:text-xl leading-tight">
                Add-on Pre-Booking &amp; Instant Order Counter
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-xl bg-white/10 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => {
                  setView('order');
                  onNavigate('/addons');
                }}
                className={[
                  'px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer',
                  view === 'order'
                    ? 'bg-white text-[#142238]'
                    : 'text-white/80 hover:text-white',
                ].join(' ')}
              >
                Order Add-ons
              </button>
              <button
                type="button"
                onClick={() => {
                  setView('lookup');
                  onNavigate('/addons/lookup');
                }}
                className={[
                  'px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer',
                  view === 'lookup'
                    ? 'bg-white text-[#142238]'
                    : 'text-white/80 hover:text-white',
                ].join(' ')}
              >
                Retrieve Order
              </button>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/')}
              aria-label="Sign in to BASEU Mess Portal"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-white/85 hover:text-white bg-white/10 hover:bg-white/15 cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Portal Sign In</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {/* VIEW A: PERMANENT PUBLIC ORDERING HUB */}
        {view === 'order' && (
          <>
            {/* Confirmed Payment Receipt / QR Ticket Screen */}
            {confirmedOrder && (
              <section className="rounded-2xl bg-white border-2 border-[#467E59]/40 p-5 sm:p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-[#EEF4EF] text-[#245235] flex items-center justify-center shrink-0">
                      <CheckCircle2 className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#245235]">
                        Reservation Confirmed
                      </p>
                      <h2 className="font-editorial text-2xl text-[#142238] mt-0.5">
                        Order {confirmedOrder.reservation.reservation_code}
                      </h2>
                      <p className="text-xs text-[#5F6B78] mt-0.5">
                        {formatCustomerCategoryLabel(
                          confirmedOrder.reservation.customer_category
                        )}{' '}
                        · Serving {formatShortDate(confirmedOrder.reservation.serving_date)}
                      </p>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setConfirmedOrder(null)}
                  >
                    Place Another Order
                  </Button>
                </div>

                {confirmedOrder.reservation.identity_match_status === 'verified_account' ? (
                  <div className="p-3.5 rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/55 text-xs text-[#245235] flex items-center gap-2">
                    <UserCheck className="w-4 h-4 shrink-0" />
                    <span>
                      <strong>Synced to Your BASEU Portal:</strong> This reservation, digital receipt, and QR ticket automatically appear in your BASEU Portal purchase history.
                    </span>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[#F9F3E6] border border-[#C8AD7F] space-y-2 text-xs text-[#6F5524]">
                    <p className="font-semibold text-[#142238]">
                      Save Your Order Credentials Now (No Email/Account Needed)
                    </p>
                    <p>
                      Use these credentials on the <strong>Retrieve Order</strong> tab anytime if you close this page or need to re-download your QR ticket and receipt:
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                      <div className="p-2.5 rounded-lg bg-white border border-[#142238]/10 flex items-center justify-between">
                        <div>
                          <span className="text-[10px] uppercase text-[#5F6B78] block">
                            Unique Order ID
                          </span>
                          <strong className="font-mono text-sm text-[#142238]">
                            {confirmedOrder.reservation.reservation_code}
                          </strong>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            copyText(
                              confirmedOrder.reservation.reservation_code,
                              'Order ID'
                            )
                          }
                          className="p-1.5 rounded-lg hover:bg-[#F7F7F3] text-[#142238] cursor-pointer"
                          aria-label="Copy Order ID"
                        >
                          <Copy className="w-4 h-4" />
                        </button>
                      </div>

                      {confirmedOrder.accessCode && (
                        <div className="p-2.5 rounded-lg bg-white border border-[#142238]/10 flex items-center justify-between">
                          <div>
                            <span className="text-[10px] uppercase text-[#5F6B78] block">
                              Secure Order Access Code
                            </span>
                            <strong className="font-mono text-sm text-[#142238]">
                              {confirmedOrder.accessCode}
                            </strong>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              copyText(confirmedOrder.accessCode!, 'Access Code')
                            }
                            className="p-1.5 rounded-lg hover:bg-[#F7F7F3] text-[#142238] cursor-pointer"
                            aria-label="Copy Access Code"
                          >
                            <Copy className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2.5">
                  {confirmedOrder.ticket && (
                    <Button
                      variant="primary"
                      size="sm"
                      leftIcon={<QrCode className="w-4 h-4" />}
                      onClick={() =>
                        setModalTicket({
                          ticket: confirmedOrder.ticket!,
                          holderName:
                            confirmedOrder.reservation.customer_name ?? 'Customer',
                          holderRollNo:
                            confirmedOrder.reservation.customer_reg_no ??
                            formatCustomerCategoryLabel(
                              confirmedOrder.reservation.customer_category
                            ),
                          reservationCode:
                            confirmedOrder.reservation.reservation_code,
                        })
                      }
                    >
                      View / Download QR Ticket
                    </Button>
                  )}
                  {confirmedOrder.receipt && (
                    <Button
                      variant="secondary"
                      size="sm"
                      leftIcon={<FileText className="w-4 h-4" />}
                      onClick={() => setModalReceipt(confirmedOrder.receipt)}
                    >
                      View / Download Receipt ({confirmedOrder.receipt.receipt_number})
                    </Button>
                  )}
                </div>
              </section>
            )}

            {/* Live Catalog Section */}
            {loading ? (
              <div className="rounded-2xl bg-white border border-[#142238]/10 p-10 text-center space-y-2">
                <RefreshCw className="w-6 h-6 animate-spin text-[#142238] mx-auto" />
                <p className="text-xs text-[#5F6B78]">
                  Fetching live published add-on dishes and stock…
                </p>
              </div>
            ) : loadError ? (
              <div className="rounded-2xl bg-white border border-[#9E342D]/25 p-6 text-center space-y-3">
                <AlertTriangle className="w-7 h-7 text-[#9E342D] mx-auto" />
                <p className="text-sm font-semibold text-[#142238]">
                  Unable to load add-on ordering hub
                </p>
                <p className="text-xs text-[#5F6B78]">{loadError}</p>
                <Button size="sm" onClick={loadCatalog}>
                  Retry
                </Button>
              </div>
            ) : !catalog?.public_ordering_enabled ? (
              <EmptyState
                icon={<ShoppingBag className="w-5 h-5" />}
                title="Public Add-on Ordering Paused"
                description="Online public add-on ordering is temporarily closed by the Mess Committee. If you already paid for an external order, use the Retrieve Order tab above."
              />
            ) : availableDates.length === 0 ? (
              <EmptyState
                icon={<Calendar className="w-5 h-5" />}
                title="No Active Add-ons Available"
                description="New extra food items and serving dates will appear automatically here as soon as the Student-Run Mess Committee, BASEU publishes them."
                action={
                  <Button size="sm" variant="secondary" onClick={loadCatalog}>
                    Refresh Menu
                  </Button>
                }
              />
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                {/* LEFT COLUMN: Date Tabs + Meal-Organized Dish Cards */}
                <div className="lg:col-span-2 space-y-5">
                  {/* Step 1: Select Serving Date */}
                  <section className="rounded-2xl bg-white border border-[#142238]/10 p-4 sm:p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5F6B78]">
                          Step 1 · Select Serving Date (1 Date Per Checkout)
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={loadCatalog}
                        className="inline-flex items-center gap-1 text-xs text-[#34465D] hover:text-[#142238] cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Live Stock
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {availableDates.map((d) => {
                        const isSelected = d === activeDate;
                        const countOnDate = listings.filter(
                          (l) => l.serving_date === d
                        ).length;
                        return (
                          <button
                            key={d}
                            type="button"
                            onClick={() => handleSelectServingDate(d)}
                            className={[
                              'px-3.5 py-2.5 rounded-xl border text-left transition-colors cursor-pointer',
                              isSelected
                                ? 'bg-[#142238] text-white border-[#142238]'
                                : 'bg-[#F7F7F3] text-[#142238] border-[#142238]/12 hover:bg-white',
                            ].join(' ')}
                          >
                            <span className="block text-xs font-semibold tabular-nums">
                              {formatShortDate(d)}
                            </span>
                            <span
                              className={[
                                'block text-[10px] mt-0.5',
                                isSelected ? 'text-white/75' : 'text-[#5F6B78]',
                              ].join(' ')}
                            >
                              {countOnDate} dish{countOnDate === 1 ? '' : 'es'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>

                  {/* Dish Cards Grouped by Meal Category */}
                  {MEAL_ORDER.map((meal) => {
                    const group = dateListings.filter(
                      (l) => l.meal_category === meal
                    );
                    if (group.length === 0) return null;
                    return (
                      <section key={meal} className="space-y-3">
                        <h2 className="text-xs font-semibold uppercase tracking-[0.08em] text-[#5F6B78] px-1">
                          {formatMealCategoryLabel(meal)}
                        </h2>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          {group.map((dish) => {
                            const stock = computeAddonStockState(
                              dish,
                              limitedThreshold
                            );
                            const notOpenYet =
                              nowMs < new Date(dish.booking_opens_at).getTime();
                            const closed =
                              nowMs > new Date(dish.booking_closes_at).getTime();
                            const unavailableToBook = notOpenYet || closed;
                            const inCart = cartLines.find(
                              (c) => c.listingId === dish.id
                            );
                            const desired =
                              qtyInputs[dish.id] ?? inCart?.quantity ?? 1;

                            return (
                              <div
                                key={dish.id}
                                className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden flex flex-col justify-between"
                              >
                                <div>
                                  <div className="h-36 bg-[#F7F7F3] border-b border-[#142238]/8 relative overflow-hidden">
                                    {dish.image_url ? (
                                      <img
                                        src={dish.image_url}
                                        alt={dish.dish_name}
                                        className="w-full h-full object-cover"
                                      />
                                    ) : (
                                      <div className="w-full h-full flex flex-col items-center justify-center text-[#5F6B78]">
                                        <Utensils className="w-7 h-7 opacity-40" />
                                        <span className="text-[11px] mt-1 font-medium">
                                          {formatMealCategoryLabel(
                                            dish.meal_category
                                          )}
                                        </span>
                                      </div>
                                    )}
                                    <span className="absolute top-2.5 left-2.5 px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-white/95 text-[#142238] border border-[#142238]/10">
                                      {formatDietaryLabel(dish.dietary_category)}
                                    </span>
                                  </div>

                                  <div className="p-4 space-y-2">
                                    <div className="flex items-start justify-between gap-2">
                                      <div>
                                        <h3 className="font-semibold text-base text-[#142238] leading-snug">
                                          {dish.dish_name}
                                        </h3>
                                        <p className="text-[11px] text-[#5F6B78]">
                                          {dish.portion_size}
                                        </p>
                                      </div>
                                      <span className="font-editorial text-xl text-[#142238] tabular-nums shrink-0">
                                        {formatINR(dish.price_paise)}
                                      </span>
                                    </div>

                                    {dish.description && (
                                      <p className="text-xs text-[#5F6B78] line-clamp-2">
                                        {dish.description}
                                      </p>
                                    )}

                                    <div className="text-[11px] text-[#5F6B78] space-y-0.5 pt-1 tabular-nums">
                                      <p>
                                        <strong className="text-[#142238]">
                                          Serving Window:
                                        </strong>{' '}
                                        {formatShortDate(dish.serving_date)} ·{' '}
                                        {new Date(
                                          dish.collection_starts_at
                                        ).toLocaleTimeString('en-IN', {
                                          timeZone: 'Asia/Kolkata',
                                          hour: '2-digit',
                                          minute: '2-digit',
                                        })}{' '}
                                        –{' '}
                                        {new Date(
                                          dish.collection_ends_at
                                        ).toLocaleTimeString('en-IN', {
                                          timeZone: 'Asia/Kolkata',
                                          hour: '2-digit',
                                          minute: '2-digit',
                                        })}{' '}
                                        IST
                                      </p>
                                      <p>
                                        <strong className="text-[#142238]">
                                          Closes:
                                        </strong>{' '}
                                        {new Date(
                                          dish.booking_closes_at
                                        ).toLocaleString('en-IN', {
                                          timeZone: 'Asia/Kolkata',
                                          day: '2-digit',
                                          month: 'short',
                                          hour: '2-digit',
                                          minute: '2-digit',
                                        })}
                                      </p>
                                    </div>

                                    <div className="pt-2 border-t border-[#142238]/8 flex items-center justify-between">
                                      <StatusBadge
                                        tone={
                                          stock.isSoldOut
                                            ? 'rejected'
                                            : stock.label === 'Limited'
                                            ? 'pending'
                                            : 'approved'
                                        }
                                        label={
                                          stock.isSoldOut
                                            ? 'SOLD OUT — 0 left'
                                            : `${stock.label} · ${stock.remaining} left`
                                        }
                                      />
                                      {inCart && (
                                        <span className="text-[11px] font-semibold text-[#245235] tabular-nums">
                                          {inCart.quantity} in order
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>

                                <div className="px-4 pb-4 pt-1 flex items-center gap-2">
                                  <input
                                    type="number"
                                    min={1}
                                    max={Math.max(1, stock.remaining)}
                                    disabled={stock.isSoldOut || unavailableToBook}
                                    aria-label={`Quantity for ${dish.dish_name}`}
                                    value={desired}
                                    onChange={(e) =>
                                      setQtyInputs((prev) => ({
                                        ...prev,
                                        [dish.id]: Math.max(
                                          1,
                                          Math.min(
                                            stock.remaining || 1,
                                            Math.floor(Number(e.target.value) || 1)
                                          )
                                        ),
                                      }))
                                    }
                                    className="w-20 h-10 rounded-xl border border-[#142238]/15 px-2 text-sm text-center font-semibold tabular-nums"
                                  />
                                  <Button
                                    fullWidth
                                    size="md"
                                    disabled={stock.isSoldOut || unavailableToBook}
                                    onClick={() => handleAddDish(dish)}
                                  >
                                    {stock.isSoldOut
                                      ? 'Sold Out'
                                      : notOpenYet
                                      ? 'Opens Soon'
                                      : closed
                                      ? 'Closed'
                                      : inCart
                                      ? 'Update Order'
                                      : 'Add Dish'}
                                  </Button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}
                </div>

                {/* RIGHT COLUMN: Customer Identity + Checkout Summary (Mobile-Friendly Sticky) */}
                <form
                  onSubmit={handlePayNow}
                  className="rounded-2xl bg-white border border-[#142238]/12 p-5 space-y-4 lg:sticky lg:top-20"
                >
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5F6B78]">
                      Step 2 · Customer Details
                    </p>
                    <h2 className="font-editorial text-xl text-[#142238] mt-0.5">
                      Order &amp; Pay Online
                    </h2>
                  </div>

                  {/* Customer Category Selector (BASEU Students & Verified Teachers ONLY) */}
                  <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                    {(
                      [
                        { id: 'baseu_student', label: 'BASEU Student' },
                        { id: 'baseu_teacher', label: 'BASEU Teacher' },
                      ] as const
                    ).map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => {
                          if (customerCategory !== cat.id) {
                            setCustomerCategory(cat.id);
                            setCustomerRegNo('');
                            setCheckoutError(null);
                          }
                        }}
                        className={[
                          'px-2 py-2 rounded-xl border font-semibold transition-colors cursor-pointer text-center',
                          customerCategory === cat.id
                            ? 'bg-[#142238] text-white border-[#142238]'
                            : 'bg-[#F7F7F3] text-[#34465D] border-[#142238]/10 hover:bg-white',
                        ].join(' ')}
                      >
                        {cat.label}
                      </button>
                    ))}
                  </div>

                  <Input
                    label="Full Name"
                    placeholder={
                      customerCategory === 'baseu_student'
                        ? 'Enter registered student name'
                        : 'Enter verified faculty full name'
                    }
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                  />

                  <Input
                    label={
                      customerCategory === 'baseu_student'
                        ? 'University Registration Number'
                        : 'Approved Faculty Code'
                    }
                    placeholder={
                      customerCategory === 'baseu_student'
                        ? 'e.g. 2401001'
                        : 'e.g. FAC-ECON-01'
                    }
                    value={customerRegNo}
                    onChange={(e) => setCustomerRegNo(e.target.value)}
                  />

                  <div className="p-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/8 text-[11px] text-[#5F6B78] leading-relaxed">
                    {customerCategory === 'baseu_student' ? (
                      <span>
                        Eligible BASEU students only. Verified orders sync to your Portal Purchase History after payment confirmation.
                      </span>
                    ) : (
                      <span>
                        Teachers must match an active entry in the committee&apos;s Approved Faculty Directory.
                      </span>
                    )}
                  </div>

                  {/* Selected Order Lines */}
                  <div className="pt-2 border-t border-[#142238]/10 space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#142238]">
                        Selected Dishes{cartDate ? ` · ${formatShortDate(cartDate)}` : ''}
                      </span>
                      {cartLines.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setCartLines([])}
                          className="text-[11px] text-[#9E342D] hover:underline cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>

                    {cartLines.length === 0 ? (
                      <p className="text-xs text-[#5F6B78] py-2">
                        Select dishes on the left to build your order for{' '}
                        {activeDate ? formatShortDate(activeDate) : 'a serving date'}.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {cartLines.map((line) => {
                          const dish = listingById.get(line.listingId);
                          if (!dish) return null;
                          return (
                            <div
                              key={line.listingId}
                              className="flex items-center justify-between gap-2 text-xs bg-[#F7F7F3] rounded-xl px-3 py-2"
                            >
                              <div className="min-w-0">
                                <p className="font-medium text-[#142238] truncate">
                                  {dish.dish_name}
                                </p>
                                <p className="text-[11px] text-[#5F6B78] tabular-nums">
                                  {line.quantity} × {formatINR(dish.price_paise)}
                                </p>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="font-semibold text-[#142238] tabular-nums">
                                  {formatINR(dish.price_paise * line.quantity)}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleRemoveCartLine(line.listingId)
                                  }
                                  className="text-[#9E342D] p-1 hover:bg-white rounded cursor-pointer"
                                  aria-label={`Remove ${dish.dish_name}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })}

                        <div className="pt-2 border-t border-[#142238]/10 flex items-baseline justify-between">
                          <span className="text-xs font-medium text-[#5F6B78]">
                            Total Payable
                          </span>
                          <span className="font-editorial text-2xl text-[#142238] tabular-nums">
                            {formatINR(cartGrandTotalPaise)}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  {holdSecondsLeft > 0 && (
                    <div className="p-3 rounded-xl bg-[#F9F3E6] border border-[#C8AD7F] text-xs text-[#6F5524] flex items-center gap-2 tabular-nums">
                      <Sparkles className="w-4 h-4 shrink-0" />
                      <span>
                        5-Minute Stock Hold Active: {Math.floor(holdSecondsLeft / 60)}m{' '}
                        {String(holdSecondsLeft % 60).padStart(2, '0')}s remaining
                      </span>
                    </div>
                  )}

                  {checkoutError && (
                    <div className="p-3 rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 text-xs text-[#9E342D]">
                      {checkoutError}
                    </div>
                  )}

                  {pendingManualResult && (
                    <div className="p-4 rounded-xl bg-[#EEF4EF] border border-[#9DBBA5] text-xs text-[#1D4A2E] space-y-1.5">
                      <div className="font-semibold">Payment Pending Verification · {pendingManualResult.reservation_code}</div>
                      <p>{pendingManualResult.notice}</p>
                      <div className="font-mono text-[10px] break-all bg-white/80 rounded p-2 border border-[#9DBBA5]/50">
                        Recovery Token (save privately): {pendingManualResult.recovery_token}
                      </div>
                    </div>
                  )}

                  {catalog?.addon_payment_mode === 'neither' || !catalog?.addon_payment_mode ? (
                    <div className="p-3 rounded-xl bg-[#FBF7EE] border border-[#C8AD7F]/50 text-xs text-[#6B5427]">
                      Ordering is temporarily unavailable for payment. Please check back once the committee activates an approved payment destination.
                    </div>
                  ) : (
                    <>
                      {catalog.addon_payment_mode === 'both' && (
                        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setSelectedPayMethod('manual_upi')}
                            className={`px-2 py-2 rounded-xl border font-semibold cursor-pointer ${selectedPayMethod === 'manual_upi' ? 'bg-[#142238] text-white border-[#142238]' : 'bg-[#F7F7F3] text-[#34465D] border-[#142238]/10'}`}
                          >
                            Manual UPI QR
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedPayMethod('gateway')}
                            className={`px-2 py-2 rounded-xl border font-semibold cursor-pointer ${selectedPayMethod === 'gateway' ? 'bg-[#142238] text-white border-[#142238]' : 'bg-[#F7F7F3] text-[#34465D] border-[#142238]/10'}`}
                          >
                            Online Gateway
                          </button>
                        </div>
                      )}

                      {(catalog.addon_payment_mode === 'manual_upi_only' ||
                        (catalog.addon_payment_mode === 'both' && selectedPayMethod === 'manual_upi')) &&
                        cartLines.length > 0 && (
                          <div className="p-3.5 rounded-xl bg-[#F7F7F3] border border-[#142238]/12 space-y-3">
                            {catalog.addon_upi_id && (
                              <div className="flex items-center gap-3">
                                <img
                                  src={generateQrDataUrl(
                                    `upi://pay?pa=${encodeURIComponent(catalog.addon_upi_id)}&pn=${encodeURIComponent(catalog.addon_upi_recipient_name || COMMITTEE_NAME)}&am=${(cartGrandTotalPaise / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent('BASEU Add-on Order')}`,
                                    112
                                  )}
                                  alt="Add-on Manual UPI QR"
                                  className="w-28 h-28 rounded-lg border border-[#142238]/10 bg-white shrink-0"
                                />
                                <div className="text-[11px] space-y-1 min-w-0">
                                  <div className="font-semibold text-[#142238]">{catalog.addon_upi_recipient_name || 'BASEU Add-ons'}</div>
                                  <div className="font-mono text-[10px] break-all text-[#34465D]">{catalog.addon_upi_id}</div>
                                  <div className="font-semibold text-[#245235] tabular-nums">Exact amount: {formatINR(cartGrandTotalPaise)}</div>
                                </div>
                              </div>
                            )}
                            {catalog.addon_payment_instructions && (
                              <p className="text-[11px] text-[#5F6B78]">{catalog.addon_payment_instructions}</p>
                            )}
                            <Input
                              label="UPI UTR / Transaction Reference"
                              placeholder="Enter 12-digit UTR after payment"
                              value={manualUtr}
                              onChange={(e) => setManualUtr(e.target.value)}
                            />
                            <p className="text-[11px] text-[#5F6B78]">
                              UTR reference is required for bank matching. Optional screenshot upload is available after signing in to the Student Portal.
                            </p>
                            <p className="text-[10px] text-[#8A6D3B] font-medium">
                              Warning: Submitting a UTR is NOT an order confirmation. Your QR ticket is issued only after committee verification.
                            </p>
                          </div>
                        )}

                      <Button
                        type="submit"
                        fullWidth
                        size="lg"
                        loading={checkingOut}
                        disabled={cartLines.length === 0}
                      >
                        {catalog.addon_payment_mode === 'manual_upi_only' ||
                        (catalog.addon_payment_mode === 'both' && selectedPayMethod === 'manual_upi')
                          ? `Submit UPI Payment · ${formatINR(cartGrandTotalPaise)}`
                          : `Pay Now · ${formatINR(cartGrandTotalPaise)}`}
                      </Button>
                    </>
                  )}

                  <p className="text-[11px] text-[#5F6B78] text-center flex items-center justify-center gap-1">
                    <Clock className="w-3 h-3" />
                    5-minute stock hold starts on submission. No refund on confirmed customer cancellations or uncollected meals.
                  </p>
                </form>
              </div>
            )}
          </>
        )}

        {/* VIEW B: EXTERNAL ORDER RETRIEVAL (/addons/lookup) */}
        {view === 'lookup' && (
          <div className="max-w-xl mx-auto space-y-6">
            <form
              onSubmit={handleLookupOrder}
              className="rounded-2xl bg-white border border-[#142238]/10 p-6 space-y-4"
            >
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 flex items-center justify-center shrink-0">
                  <KeyRound className="w-5 h-5 text-[#142238]" />
                </div>
                <div>
                  <h2 className="font-editorial text-2xl text-[#142238]">
                    Retrieve Your Add-on Ticket &amp; Receipt
                  </h2>
                  <p className="text-xs text-[#5F6B78] mt-1">
                    Enter your Unique Order ID and Secure Access Code shown after payment verification. No email or portal login is required.
                  </p>
                </div>
              </div>

              <Input
                label="Unique Order ID"
                placeholder="e.g. ORD-8F4A9C12B0"
                value={lookupOrderId}
                onChange={(e) => setLookupOrderId(e.target.value)}
              />
              <Input
                label="Secure Order Access Code"
                placeholder="e.g. BASE-X7K9-M2P4"
                value={lookupAccessCode}
                onChange={(e) => setLookupAccessCode(e.target.value)}
              />

              {lookupError && (
                <div className="p-3 rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 text-xs text-[#9E342D]">
                  {lookupError}
                </div>
              )}

              <Button type="submit" fullWidth loading={lookupBusy}>
                Retrieve Order Ticket &amp; Receipt
              </Button>
            </form>

            {retrievedOrder && (
              <div className="rounded-2xl bg-white border border-[#142238]/10 p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-[11px] uppercase tracking-wider text-[#5F6B78]">
                      Verified Order Record
                    </p>
                    <h3 className="font-editorial text-xl text-[#142238]">
                      {retrievedOrder.reservation.reservation_code}
                    </h3>
                    <p className="text-xs text-[#5F6B78] mt-0.5">
                      {retrievedOrder.reservation.customer_name} · Serving{' '}
                      {formatShortDate(retrievedOrder.reservation.serving_date)}
                    </p>
                  </div>
                  <StatusBadge
                    tone={
                      retrievedOrder.reservation.status === 'confirmed' ||
                      retrievedOrder.reservation.status === 'collected'
                        ? 'approved'
                        : 'pending'
                    }
                    label={
                      retrievedOrder.reservation.status === 'collected' ||
                      retrievedOrder.reservation.status === 'confirmed'
                        ? 'Confirmed'
                        : retrievedOrder.reservation.status
                    }
                  />
                </div>

                <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 p-3.5 space-y-1.5 text-xs">
                  {(retrievedOrder.reservation.items ?? []).map((it) => (
                    <div key={it.id} className="flex justify-between">
                      <span>
                        {it.dish_name} × {it.quantity}
                      </span>
                      <strong className="tabular-nums">
                        {formatINR(it.subtotal_paise)}
                      </strong>
                    </div>
                  ))}
                  <div className="pt-2 border-t border-[#142238]/10 flex justify-between font-semibold text-[#142238]">
                    <span>Total Paid</span>
                    <span className="tabular-nums">
                      {formatINR(retrievedOrder.reservation.total_amount_paise)}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {retrievedOrder.tickets.map((tkt) => (
                    <Button
                      key={tkt.id}
                      size="sm"
                      leftIcon={<QrCode className="w-4 h-4" />}
                      onClick={() =>
                        setModalTicket({
                          ticket: tkt,
                          holderName:
                            tkt.holder_name_snapshot ??
                            retrievedOrder.reservation.customer_name ??
                            'External Customer',
                          holderRollNo:
                            tkt.holder_reg_no_snapshot ?? 'EXTERNAL',
                          reservationCode:
                            retrievedOrder.reservation.reservation_code,
                        })
                      }
                    >
                      QR Ticket ({tkt.ticket_code})
                    </Button>
                  ))}
                  {retrievedOrder.receipt && (
                    <Button
                      size="sm"
                      variant="secondary"
                      leftIcon={<FileText className="w-4 h-4" />}
                      onClick={() => setModalReceipt(retrievedOrder.receipt)}
                    >
                      Receipt ({retrievedOrder.receipt.receipt_number})
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      <AddonTicketModal
        ticket={modalTicket?.ticket ?? null}
        holderName={modalTicket?.holderName ?? ''}
        holderRollNo={modalTicket?.holderRollNo ?? ''}
        reservationCode={modalTicket?.reservationCode}
        onClose={() => setModalTicket(null)}
      />

      <AddonReceiptModal
        receipt={modalReceipt}
        onClose={() => setModalReceipt(null)}
      />
    </div>
  );
};
