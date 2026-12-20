import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Calendar,
  Clock,
  CreditCard,
  FileText,
  QrCode,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  Trash2,
  Utensils,
} from 'lucide-react';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  Select,
  StatusBadge,
  useToast,
} from '../design-system';
import {
  computeAddonStockState,
  evaluateCartItemsAgainstListings,
  formatDietaryLabel,
  formatMealCategoryLabel,
} from '../domain/addon';
import {
  COMMITTEE_NAME,
  formatINR,
  formatShortDate,
} from '../domain/finance';
import {
  acceptAddonCartChanges,
  createAddonPaymentOrder,
  fetchPublicPublishedAddons,
  fetchStudentAddonPortalData,
  initiateAddonTransfer,
  respondAddonDateChangeStudent,
  respondAddonTransfer,
  submitManualUpiAddonPayment,
  uploadAddonPaymentProof,
  upsertAddonCartItem,
  verifyAddonPaymentCallback,
  type StudentAddonPortalData,
} from '../services/addonService';
import { generateQrDataUrl } from '../utils/qrCode';
import type {
  AddonListingRecord,
  AddonMealCategory,
  AddonQrTicketRecord,
  AddonReceiptRecord,
  PublicAddonCatalogPayload,
} from '../types/addon';
import type { AuthSession } from '../types/portal';
import {
  AddonReceiptModal,
  AddonTicketModal,
} from './AddonTicketAndReceiptModal';

interface StudentAddonViewProps {
  session: AuthSession;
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

export const StudentAddonView: React.FC<StudentAddonViewProps> = ({ session }) => {
  const { showToast } = useToast();
  const [data, setData] = useState<StudentAddonPortalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [subTab, setSubTab] = useState<'browse' | 'cart' | 'reservations'>('browse');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [qtyInputs, setQtyInputs] = useState<Record<string, number>>({});
  const [busyListingId, setBusyListingId] = useState<string | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [holdExpiresAt, setHoldExpiresAt] = useState<string | null>(null);
  const [payMeta, setPayMeta] = useState<PublicAddonCatalogPayload | null>(null);
  const [selectedPayMethod, setSelectedPayMethod] = useState<'manual_upi' | 'gateway'>('manual_upi');
  const [manualUtr, setManualUtr] = useState('');
  const [manualProofFile, setManualProofFile] = useState<File | null>(null);
  const [pendingManualResult, setPendingManualResult] = useState<{
    reservation_code: string;
    notice: string;
  } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // History filters
  const [histDateFilter, setHistDateFilter] = useState('');
  const [histStatusFilter, setHistStatusFilter] = useState('all');

  // Modals: Ticket, Receipt, Transfer
  const [activeTicket, setActiveTicket] = useState<{
    ticket: AddonQrTicketRecord;
    reservationCode?: string;
  } | null>(null);
  const [activeReceipt, setActiveReceipt] = useState<AddonReceiptRecord | null>(
    null
  );
  const [transferTicket, setTransferTicket] =
    useState<AddonQrTicketRecord | null>(null);
  const [recipientRegNo, setRecipientRegNo] = useState('');
  const [transferQty, setTransferQty] = useState(1);
  const [transferBusy, setTransferBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [payload, publicMeta] = await Promise.all([
        fetchStudentAddonPortalData(session.userId),
        fetchPublicPublishedAddons().catch(() => null),
      ]);
      setData(payload);
      if (publicMeta) setPayMeta(publicMeta);
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Add-on workspace unavailable',
        description: err instanceof Error ? err.message : 'Database sync needed.',
      });
    } finally {
      setLoading(false);
    }
  }, [session.userId, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Live countdown ticker for unpaid cart expiry & 5-minute stock holds
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const listings = data?.listings ?? [];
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

  const limitedThreshold = data?.settings?.addon_limited_stock_threshold ?? 10;
  const cartItems = data?.cartItems ?? [];
  const cartEvaluation = useMemo(
    () => evaluateCartItemsAgainstListings(cartItems, listings, new Date(nowMs)),
    [cartItems, listings, nowMs]
  );

  const cartSecondsLeft = data?.cart?.expires_at
    ? Math.max(0, Math.floor((new Date(data.cart.expires_at).getTime() - nowMs) / 1000))
    : 0;
  const holdSecondsLeft = holdExpiresAt
    ? Math.max(0, Math.floor((new Date(holdExpiresAt).getTime() - nowMs) / 1000))
    : 0;

  const totalCartCount = cartItems.reduce((s, i) => s + i.quantity, 0);

  const handleAddToCart = async (listing: AddonListingRecord) => {
    const existingOtherDate = cartItems.find(
      (ci) => ci.snapshot_serving_date !== listing.serving_date
    );
    if (existingOtherDate) {
      showToast({
        tone: 'warning',
        title: 'One serving date per checkout',
        description: `Your cart has dishes for ${formatShortDate(
          existingOtherDate.snapshot_serving_date
        )}. Clear or complete that cart before ordering for ${formatShortDate(
          listing.serving_date
        )}.`,
      });
      return;
    }

    const desiredQty = Math.max(1, qtyInputs[listing.id] ?? 1);
    setBusyListingId(listing.id);
    try {
      await upsertAddonCartItem({
        listingId: listing.id,
        quantity: desiredQty,
      });
      await loadData();
      showToast({
        tone: 'success',
        title: `Added ${desiredQty}x ${listing.dish_name}`,
        description: `Held in cart (expires in ${data?.settings?.addon_cart_expiry_minutes ?? 30} min if unpaid).`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Cannot add to cart',
        description: err instanceof Error ? err.message : 'Stock or deadline issue.',
      });
    } finally {
      setBusyListingId(null);
    }
  };

  const handleRemoveCartItem = async (listingId: string) => {
    setBusyListingId(listingId);
    try {
      await upsertAddonCartItem({ listingId, quantity: 0 });
      await loadData();
    } finally {
      setBusyListingId(null);
    }
  };

  const handleAcceptCartUpdates = async () => {
    setCheckingOut(true);
    try {
      await acceptAddonCartChanges();
      await loadData();
      showToast({
        tone: 'info',
        title: 'Updated dish prices/details accepted',
        description: 'Review your grand total and proceed to checkout.',
      });
    } finally {
      setCheckingOut(false);
    }
  };

  const handleCheckout = async () => {
    setCheckoutError(null);
    if (cartEvaluation.blockingCheckout || cartEvaluation.requiresReviewAcceptance) {
      setCheckoutError('Resolve cart alerts above before initiating checkout.');
      return;
    }

    const activePayMode = payMeta?.addon_payment_mode ?? 'neither';
    if (activePayMode === 'neither') {
      setCheckoutError(
        'Add-on checkout is temporarily unavailable until the committee activates an approved payment destination.'
      );
      return;
    }

    const useManualUpi =
      activePayMode === 'manual_upi_only' ||
      (activePayMode === 'both' && selectedPayMethod === 'manual_upi');

    if (useManualUpi) {
      const cleanUtr = manualUtr.replace(/[^A-Za-z0-9]/g, '');
      if (cleanUtr.length < 8) {
        setCheckoutError('Enter a valid 8–35 character UPI UTR / transaction reference.');
        return;
      }
      setCheckingOut(true);
      try {
        let proofPath: string | null = null;
        if (manualProofFile) {
          proofPath = await uploadAddonPaymentProof(session.userId, manualProofFile);
        }
        const res = await submitManualUpiAddonPayment({
          lines: cartItems.map((ci) => ({
            listing_id: ci.listing_id,
            quantity: ci.quantity,
          })),
          customerCategory: session.role === 'teacher' ? 'baseu_teacher' : 'baseu_student',
          customerName: session.name,
          identifier: session.identifier || session.email,
          upiUtr: cleanUtr,
          proofStoragePath: proofPath,
        });
        setPendingManualResult({
          reservation_code: res.reservation_code,
          notice: res.notice,
        });
        setHoldExpiresAt(res.hold_expires_at);
        setManualUtr('');
        setManualProofFile(null);
        // Clear cart items after submitting manual UPI order
        for (const ci of cartItems) {
          await upsertAddonCartItem({ listingId: ci.listing_id, quantity: 0 }).catch(() => {});
        }
        await loadData();
        setSubTab('reservations');
        showToast({
          tone: 'info',
          title: 'Payment pending committee verification',
          description: `Order ${res.reservation_code} submitted. QR ticket is issued only after verification.`,
        });
      } catch (err) {
        setCheckoutError(
          err instanceof Error ? err.message : 'Manual UPI submission failed.'
        );
      } finally {
        setCheckingOut(false);
      }
      return;
    }

    setCheckingOut(true);
    try {
      const orderInit = await createAddonPaymentOrder({ bookingType: 'standard' });
      setHoldExpiresAt(orderInit.holdExpiresAt);
      await loadData();

      const loaded = await loadRazorpayCheckoutScript();
      const RazorpayCtor = (window as unknown as {
        Razorpay?: new (opts: Record<string, unknown>) => {
          open: () => void;
          on: (ev: string, cb: (r: Record<string, unknown>) => void) => void;
        };
      }).Razorpay;

      if (!loaded || !RazorpayCtor) {
        await verifyAddonPaymentCallback({
          orderId: orderInit.orderId,
          outcome: 'failed',
          failureReason: 'Payment gateway script unavailable',
        });
        setHoldExpiresAt(null);
        throw new Error('Could not load online payment checkout script.');
      }

      const rzp = new RazorpayCtor({
        key: orderInit.keyId,
        amount: orderInit.amountPaise,
        currency: orderInit.currency,
        name: COMMITTEE_NAME,
        description: `Add-on Reservation ${orderInit.reservationCode}`,
        order_id: orderInit.orderId,
        prefill: orderInit.prefill,
        theme: { color: '#142238' },
        handler: async (resp: {
          razorpay_order_id?: string;
          razorpay_payment_id?: string;
          razorpay_signature?: string;
        }) => {
          try {
            const conf = await verifyAddonPaymentCallback({
              orderId: resp.razorpay_order_id ?? orderInit.orderId,
              paymentId: resp.razorpay_payment_id,
              signature: resp.razorpay_signature,
              outcome: 'verify',
            });
            setHoldExpiresAt(null);
            await loadData();
            setSubTab('reservations');
            if (conf.status === 'late_conflict') {
              showToast({
                tone: 'warning',
                title: 'Payment captured after hold expiry — flagged for admin resolution',
                description: 'Stock sold out after the 5-minute hold expired. Committee will resolve/refund.',
              });
            } else {
              showToast({
                tone: 'success',
                title: 'Add-on reservation confirmed',
                description: 'Your QR ticket and ADD receipt are ready below.',
              });
            }
          } catch (vErr) {
            setCheckoutError(
              vErr instanceof Error ? vErr.message : 'Payment verification failed.'
            );
            setHoldExpiresAt(null);
            await loadData();
          } finally {
            setCheckingOut(false);
          }
        },
        modal: {
          ondismiss: async () => {
            await verifyAddonPaymentCallback({
              orderId: orderInit.orderId,
              outcome: 'cancelled',
              failureReason: 'Checkout dismissed by user',
            });
            setHoldExpiresAt(null);
            setCheckingOut(false);
            await loadData();
          },
        },
      });

      rzp.on('payment.failed', async (errResp) => {
        const msg =
          (errResp.error as { description?: string } | undefined)?.description ??
          'Payment failed at gateway';
        await verifyAddonPaymentCallback({
          orderId: orderInit.orderId,
          outcome: 'failed',
          failureReason: msg,
        });
        setHoldExpiresAt(null);
        setCheckingOut(false);
        setCheckoutError(msg);
        await loadData();
      });

      rzp.open();
    } catch (err) {
      setCheckoutError(
        err instanceof Error ? err.message : 'Checkout initiation failed.'
      );
      setCheckingOut(false);
    }
  };

  const handleSubmitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferTicket) return;
    setTransferBusy(true);
    try {
      await initiateAddonTransfer({
        ticketId: transferTicket.id,
        recipientRegNo,
        quantity: transferQty,
      });
      setTransferTicket(null);
      setRecipientRegNo('');
      await loadData();
      showToast({
        tone: 'success',
        title: 'Transfer request sent',
        description: `Awaiting acceptance before collection starts (${formatShortDate(transferTicket.serving_date)}).`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Transfer failed',
        description: err instanceof Error ? err.message : 'Validation failed.',
      });
    } finally {
      setTransferBusy(false);
    }
  };

  const handleTransferDecision = async (
    transferId: string,
    action: 'accept' | 'reject' | 'withdraw'
  ) => {
    try {
      await respondAddonTransfer({ transferId, action });
      await loadData();
      showToast({
        tone: action === 'accept' ? 'success' : 'info',
        title:
          action === 'accept'
            ? 'Transfer accepted — new QR ticket ready'
            : action === 'reject'
            ? 'Transfer declined'
            : 'Transfer withdrawn',
        description: 'Ownership and QR validity updated atomically.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Action failed',
        description: err instanceof Error ? err.message : 'Error.',
      });
    }
  };

  const receiptByReservation = useMemo(
    () => new Map((data?.receipts ?? []).map((r) => [r.reservation_id, r])),
    [data?.receipts]
  );

  const ticketsByReservation = useMemo(() => {
    const map = new Map<string, AddonQrTicketRecord[]>();
    for (const t of data?.tickets ?? []) {
      const list = map.get(t.reservation_id) ?? [];
      list.push(t);
      map.set(t.reservation_id, list);
    }
    return map;
  }, [data?.tickets]);

  const filteredTickets = useMemo(() => {
    return (data?.tickets ?? []).filter((t) => {
      if (histDateFilter && t.serving_date !== histDateFilter) return false;
      if (histStatusFilter === 'transferred_in' && !t.is_transferred_portion) {
        return false;
      }
      if (
        histStatusFilter === 'active' &&
        t.status !== 'active' &&
        t.status !== 'collected'
      ) {
        return false;
      }
      if (
        histStatusFilter !== 'all' &&
        histStatusFilter !== 'transferred_in' &&
        histStatusFilter !== 'active' &&
        t.status !== histStatusFilter
      ) {
        return false;
      }
      return true;
    });
  }, [data?.tickets, histDateFilter, histStatusFilter]);

  if (loading && !data) {
    return (
      <div className="rounded-2xl bg-white border border-[#142238]/10 p-10 text-center text-sm text-[#5F6B78]">
        Loading Add-on Food Menu &amp; Reservations...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Sub-navigation */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-semibold">
            {COMMITTEE_NAME} · Eligible Residents &amp; Faculty
          </p>
          <h2 className="font-editorial text-2xl font-medium text-[#142238] mt-0.5">
            Add-On Dishes, Cart &amp; QR Tickets
          </h2>
          <p className="text-xs text-[#5F6B78] mt-1">
            Unlimited quantity per booking up to available dish stock. Paid reservations are confirmed via server-verified payment.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex p-1 rounded-xl bg-[#F7F7F3] border border-[#142238]/8">
            <button
              type="button"
              onClick={() => setSubTab('browse')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                subTab === 'browse'
                  ? 'bg-white text-[#142238] shadow-2xs border border-[#142238]/10'
                  : 'text-[#5F6B78]'
              }`}
            >
              Browse Dishes
            </button>
            <button
              type="button"
              onClick={() => setSubTab('cart')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                subTab === 'cart'
                  ? 'bg-white text-[#142238] shadow-2xs border border-[#142238]/10'
                  : 'text-[#5F6B78]'
              }`}
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              Cart ({totalCartCount})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('reservations')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                subTab === 'reservations'
                  ? 'bg-white text-[#142238] shadow-2xs border border-[#142238]/10'
                  : 'text-[#5F6B78]'
              }`}
            >
              Tickets &amp; Transfers ({data?.tickets.length ?? 0})
            </button>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={loadData}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Proposed Date Changes Banner */}
      {(data?.reservations ?? [])
        .filter((r) => r.date_change_status === 'proposed' && r.proposed_serving_date)
        .map((r) => (
          <div
            key={r.id}
            className="rounded-2xl bg-[#F9F3E6] border border-[#C8AD7F] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
          >
            <div>
              <p className="font-semibold text-[#142238]">
                Serving Date Change Proposed ({r.reservation_code})
              </p>
              <p className="text-[#6F5524] mt-0.5">
                {formatShortDate(r.serving_date)} →{' '}
                <strong>{formatShortDate(r.proposed_serving_date!)}</strong> ·{' '}
                {r.date_change_reason}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="approve"
                onClick={() =>
                  respondAddonDateChangeStudent({ reservationId: r.id, accept: true }).then(loadData)
                }
              >
                Accept New Date
              </Button>
              <Button
                size="sm"
                variant="reject"
                onClick={() =>
                  respondAddonDateChangeStudent({ reservationId: r.id, accept: false }).then(loadData)
                }
              >
                Decline
              </Button>
            </div>
          </div>
        ))}

      {/* SUBTAB 1: BROWSE ADD-ONS */}
      {subTab === 'browse' && (
        <div className="space-y-6">
          {availableDates.length === 0 ? (
            <div className="rounded-2xl bg-white border border-[#142238]/10 p-10">
              <EmptyState
                icon={<Utensils className="w-5 h-5" />}
                title="No add-on dishes published right now"
                description="When the Mess Committee publishes special add-on plates for upcoming dates, they will appear here."
              />
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                {availableDates.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setSelectedDate(d)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-medium border cursor-pointer tabular-nums inline-flex items-center gap-1.5 ${
                      activeDate === d
                        ? 'bg-[#142238] text-white border-[#142238]'
                        : 'bg-white text-[#142238] border-[#142238]/12 hover:border-[#142238]/40'
                    }`}
                  >
                    <Calendar className="w-3.5 h-3.5" />
                    {formatShortDate(d)}
                  </button>
                ))}
              </div>

              {MEAL_ORDER.map((mealCat) => {
                const items = dateListings.filter(
                  (l) => l.meal_category === mealCat
                );
                if (items.length === 0) return null;
                return (
                  <section key={mealCat} className="space-y-3">
                    <h3 className="text-sm font-semibold uppercase tracking-[0.06em] text-[#34465D]">
                      {formatMealCategoryLabel(mealCat)}
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                      {items.map((dish) => {
                        const stock = computeAddonStockState(
                          dish,
                          limitedThreshold
                        );
                        const closed =
                          nowMs < new Date(dish.booking_opens_at).getTime() ||
                          nowMs > new Date(dish.booking_closes_at).getTime();
                        const desired = qtyInputs[dish.id] ?? 1;
                        return (
                          <div
                            key={dish.id}
                            className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden flex flex-col justify-between"
                          >
                            <div>
                              {dish.image_url ? (
                                <img
                                  src={dish.image_url}
                                  alt={dish.dish_name}
                                  className="w-full h-40 object-cover bg-[#F7F7F3]"
                                />
                              ) : (
                                <div className="w-full h-36 bg-[#F7F7F3] border-b border-[#142238]/8 flex flex-col items-center justify-center text-[#34465D]">
                                  <Utensils className="w-7 h-7 text-[#C8AD7F]" />
                                  <span className="text-[11px] uppercase tracking-[0.08em] mt-1.5 font-medium">
                                    {formatMealCategoryLabel(dish.meal_category)} ·{' '}
                                    {formatDietaryLabel(dish.dietary_category)}
                                  </span>
                                </div>
                              )}

                              <div className="p-4 sm:p-5 space-y-3">
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <h4 className="font-editorial text-lg font-medium text-[#142238]">
                                      {dish.dish_name}
                                    </h4>
                                    <p className="text-[11px] text-[#5F6B78]">
                                      {dish.portion_size} ·{' '}
                                      {formatDietaryLabel(dish.dietary_category)}
                                    </p>
                                  </div>
                                  <span className="font-editorial text-xl font-semibold text-[#142238] tabular-nums">
                                    {formatINR(dish.price_paise)}
                                  </span>
                                </div>

                                {dish.description && (
                                  <p className="text-xs text-[#202A36] leading-relaxed">
                                    {dish.description}
                                  </p>
                                )}

                                <div className="text-[11px] text-[#5F6B78] space-y-1">
                                  {dish.ingredients && (
                                    <p>
                                      <strong className="text-[#142238]">Ingredients:</strong>{' '}
                                      {dish.ingredients}
                                    </p>
                                  )}
                                  <p>
                                    <strong className="text-[#142238]">Allergens:</strong>{' '}
                                    {dish.allergens || 'None declared'}
                                  </p>
                                  <p className="tabular-nums">
                                    <strong className="text-[#142238]">Serving Window:</strong>{' '}
                                    {new Date(dish.collection_starts_at).toLocaleTimeString('en-IN', {
                                      timeZone: 'Asia/Kolkata',
                                      hour: '2-digit',
                                      minute: '2-digit',
                                    })}{' '}
                                    –{' '}
                                    {new Date(dish.collection_ends_at).toLocaleTimeString('en-IN', {
                                      timeZone: 'Asia/Kolkata',
                                      hour: '2-digit',
                                      minute: '2-digit',
                                    })}{' '}
                                    IST
                                  </p>
                                  <p className="tabular-nums">
                                    <strong className="text-[#142238]">Deadline:</strong>{' '}
                                    {formatShortDate(dish.booking_closes_at)}
                                  </p>
                                </div>

                                <div className="flex items-center justify-between pt-2 border-t border-[#142238]/8">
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
                                  {dish.held_qty > 0 && (
                                    <span className="text-[10px] text-[#5F6B78] tabular-nums">
                                      ({dish.held_qty} held in checkout)
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="px-4 sm:px-5 pb-4 pt-1 flex items-center gap-2">
                              <input
                                type="number"
                                min={1}
                                max={Math.max(1, stock.remaining)}
                                disabled={stock.isSoldOut || closed}
                                aria-label={`Quantity for ${dish.dish_name}`}
                                value={desired}
                                onChange={(e) =>
                                  setQtyInputs((prev) => ({
                                    ...prev,
                                    [dish.id]: Math.max(
                                      1,
                                      Math.min(
                                        stock.remaining || 1,
                                        Number(e.target.value) || 1
                                      )
                                    ),
                                  }))
                                }
                                className="w-20 h-9 rounded-xl border border-[#142238]/15 px-2.5 text-xs text-center font-semibold tabular-nums"
                              />
                              <Button
                                fullWidth
                                size="sm"
                                variant="primary"
                                loading={busyListingId === dish.id}
                                disabled={stock.isSoldOut || closed}
                                onClick={() => handleAddToCart(dish)}
                              >
                                {stock.isSoldOut
                                  ? 'Sold Out'
                                  : closed
                                  ? 'Booking Closed'
                                  : 'Add to Cart'}
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </>
          )}
        </div>
      )}

      {/* SUBTAB 2: SHOPPING CART & 5-MINUTE HOLD CHECKOUT */}
      {subTab === 'cart' && (
        <div className="rounded-2xl bg-white border border-[#142238]/10 p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-[#142238]/8">
            <div>
              <h3 className="text-base font-semibold text-[#142238]">
                Your Add-on Cart
              </h3>
              <p className="text-xs text-[#5F6B78]">
                Unpaid carts do not consume stock and expire after the configured timer.
              </p>
            </div>
            {cartItems.length > 0 && (
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F7F7F3] border border-[#142238]/10 text-xs font-medium tabular-nums">
                <Clock className="w-3.5 h-3.5 text-[#34465D]" />
                Cart expires in {Math.floor(cartSecondsLeft / 60)}m{' '}
                {String(cartSecondsLeft % 60).padStart(2, '0')}s
              </div>
            )}
          </div>

          {holdSecondsLeft > 0 && (
            <div className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F] p-3.5 flex items-center gap-2 text-xs text-[#6F5524] font-medium tabular-nums">
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>
                5-Minute Stock Hold Active: complete gateway payment within{' '}
                {Math.floor(holdSecondsLeft / 60)}m{' '}
                {String(holdSecondsLeft % 60).padStart(2, '0')}s before stock is released.
              </span>
            </div>
          )}

          {cartEvaluation.conflicts.length > 0 && (
            <div className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 p-4 space-y-2 text-xs">
              <div className="flex items-center gap-2 font-semibold text-[#9E342D]">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Action Required Before Checkout</span>
              </div>
              {cartEvaluation.conflicts.map((c) => (
                <p key={c.cartItem.id} className="text-[#9E342D]">
                  • {c.message}
                </p>
              ))}
              {cartEvaluation.requiresReviewAcceptance &&
                !cartEvaluation.blockingCheckout && (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={checkingOut}
                    onClick={handleAcceptCartUpdates}
                  >
                    Accept Updated Listing Price / Schedule
                  </Button>
                )}
            </div>
          )}

          {cartItems.length === 0 ? (
            <EmptyState
              icon={<ShoppingBag className="w-5 h-5" />}
              title="Your add-on cart is empty"
              description="Browse dishes by date and add as many plates as available in mess stock."
              action={
                <Button variant="primary" size="sm" onClick={() => setSubTab('browse')}>
                  Browse Add-on Dishes
                </Button>
              }
            />
          ) : (
            <div className="space-y-4">
              <div className="divide-y divide-[#142238]/8 border border-[#142238]/10 rounded-xl overflow-hidden">
                {cartItems.map((item) => {
                  const live = listings.find((l) => l.id === item.listing_id);
                  const unitPrice = live?.price_paise ?? item.snapshot_price_paise;
                  return (
                    <div
                      key={item.id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                    >
                      <div>
                        <p className="font-semibold text-sm text-[#142238]">
                          {live?.dish_name ?? item.snapshot_dish_name}
                        </p>
                        <p className="text-[#5F6B78] mt-0.5 tabular-nums">
                          {formatShortDate(live?.serving_date ?? item.snapshot_serving_date)}{' '}
                          · {formatMealCategoryLabel(item.snapshot_meal_category)} ·{' '}
                          {item.quantity} plate(s) × {formatINR(unitPrice)}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-editorial text-lg text-[#142238] tabular-nums">
                          {formatINR(unitPrice * item.quantity)}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={busyListingId === item.listing_id}
                          onClick={() => handleRemoveCartItem(item.listing_id)}
                          leftIcon={<Trash2 className="w-3.5 h-3.5 text-[#9E342D]" />}
                        >
                          Remove
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {checkoutError && (
                <div className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 p-3 text-xs text-[#9E342D] font-medium">
                  {checkoutError}
                </div>
              )}

              {pendingManualResult && (
                <div className="rounded-xl bg-[#EEF4EF] border border-[#9DBBA5] p-3.5 text-xs text-[#1D4A2E] space-y-1">
                  <p className="font-semibold">
                    Payment Pending Verification · {pendingManualResult.reservation_code}
                  </p>
                  <p>{pendingManualResult.notice}</p>
                </div>
              )}

              {!payMeta?.addon_payment_mode || payMeta.addon_payment_mode === 'neither' ? (
                <div className="rounded-xl bg-[#FBF7EE] border border-[#C8AD7F]/50 p-3.5 text-xs text-[#6B5427]">
                  Add-on payment collection is currently inactive until the committee enables an approved payment destination.
                </div>
              ) : (
                <div className="space-y-4">
                  {payMeta.addon_payment_mode === 'both' && (
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => setSelectedPayMethod('manual_upi')}
                        className={`px-3 py-2 rounded-xl border font-semibold cursor-pointer ${
                          selectedPayMethod === 'manual_upi'
                            ? 'bg-[#142238] text-white border-[#142238]'
                            : 'bg-[#F7F7F3] text-[#34465D] border-[#142238]/10'
                        }`}
                      >
                        Manual UPI QR
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedPayMethod('gateway')}
                        className={`px-3 py-2 rounded-xl border font-semibold cursor-pointer ${
                          selectedPayMethod === 'gateway'
                            ? 'bg-[#142238] text-white border-[#142238]'
                            : 'bg-[#F7F7F3] text-[#34465D] border-[#142238]/10'
                        }`}
                      >
                        Online Gateway
                      </button>
                    </div>
                  )}

                  {(payMeta.addon_payment_mode === 'manual_upi_only' ||
                    (payMeta.addon_payment_mode === 'both' && selectedPayMethod === 'manual_upi')) && (
                    <div className="p-4 rounded-xl bg-[#F7F7F3] border border-[#142238]/12 space-y-3">
                      {payMeta.addon_upi_id && (
                        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                          <img
                            src={generateQrDataUrl(
                              `upi://pay?pa=${encodeURIComponent(payMeta.addon_upi_id)}&pn=${encodeURIComponent(payMeta.addon_upi_recipient_name || COMMITTEE_NAME)}&am=${(cartEvaluation.grandTotalPaise / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent('BASEU Add-on Order')}`,
                              120
                            )}
                            alt="Add-on Manual UPI QR"
                            className="w-28 h-28 rounded-lg border border-[#142238]/10 bg-white shrink-0"
                          />
                          <div className="text-xs space-y-1">
                            <p className="font-semibold text-[#142238]">
                              {payMeta.addon_upi_recipient_name || 'BASEU Add-ons'}
                            </p>
                            <p className="font-mono text-[11px] text-[#34465D]">
                              {payMeta.addon_upi_id}
                            </p>
                            <p className="font-semibold text-[#245235] tabular-nums">
                              Exact payable amount: {formatINR(cartEvaluation.grandTotalPaise)}
                            </p>
                            {payMeta.addon_payment_instructions && (
                              <p className="text-[11px] text-[#5F6B78]">
                                {payMeta.addon_payment_instructions}
                              </p>
                            )}
                          </div>
                        </div>
                      )}
                      <Input
                        label="UPI UTR / Transaction Reference"
                        placeholder="Enter 12-digit UTR after payment"
                        value={manualUtr}
                        onChange={(e) => setManualUtr(e.target.value)}
                      />
                      <label className="block text-xs text-[#34465D] space-y-1">
                        <span className="font-medium">Payment Screenshot (optional, JPG/PNG/WebP, max 2 MB)</span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          onChange={(e) => setManualProofFile(e.target.files?.[0] ?? null)}
                          className="block w-full text-xs text-[#5F6B78]"
                        />
                        {manualProofFile && (
                          <span className="text-[11px] text-[#245235]">
                            Selected: {manualProofFile.name}
                          </span>
                        )}
                      </label>
                      <p className="text-[11px] text-[#8A6D3B] font-medium">
                        Warning: Submitting a UTR or screenshot does NOT confirm your order. A collection QR ticket is issued only after committee verification.
                      </p>
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-3 border-t border-[#142238]/10">
                    <div>
                      <p className="text-xs text-[#5F6B78]">Grand Total (Single Transaction)</p>
                      <p className="font-editorial text-3xl text-[#142238] tabular-nums">
                        {formatINR(cartEvaluation.grandTotalPaise)}
                      </p>
                    </div>
                    <Button
                      size="lg"
                      variant="primary"
                      loading={checkingOut}
                      disabled={
                        cartEvaluation.blockingCheckout ||
                        cartEvaluation.requiresReviewAcceptance
                      }
                      onClick={handleCheckout}
                      leftIcon={<CreditCard className="w-4 h-4" />}
                    >
                      {payMeta.addon_payment_mode === 'manual_upi_only' ||
                      (payMeta.addon_payment_mode === 'both' && selectedPayMethod === 'manual_upi')
                        ? `Submit UPI Payment · ${formatINR(cartEvaluation.grandTotalPaise)}`
                        : `Pay ${formatINR(cartEvaluation.grandTotalPaise)} & Reserve`}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* SUBTAB 3: QR TICKETS, TRANSFERS & RESERVATION HISTORY */}
      {subTab === 'reservations' && (
        <div className="space-y-6">
          {/* Pending / Historical Transfers */}
          {(data?.transfers ?? []).length > 0 && (
            <section className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6 space-y-3">
              <h3 className="text-base font-semibold text-[#142238]">
                Reservation Transfers ({data!.transfers.length})
              </h3>
              <div className="divide-y divide-[#142238]/8">
                {data!.transfers.map((tr) => {
                  const isRecipient = tr.recipient_id === session.userId;
                  const isSender = tr.sender_id === session.userId;
                  return (
                    <div
                      key={tr.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                    >
                      <div>
                        <p className="font-semibold text-[#142238]">
                          {tr.quantity_transferred}x {tr.dish_name} ·{' '}
                          {isRecipient
                            ? `Offered by ${tr.sender?.full_name ?? 'Member'} (${tr.sender?.student_roll_no ?? ''})`
                            : `To ${tr.recipient?.full_name ?? tr.recipient_reg_no}`}
                        </p>
                        <p className="text-[#5F6B78] mt-0.5 tabular-nums">
                          Status: <strong className="capitalize">{tr.status}</strong> · Expires at collection start ({formatShortDate(tr.expires_at)})
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {tr.status === 'pending' && isRecipient && (
                          <>
                            <Button
                              size="sm"
                              variant="approve"
                              onClick={() => handleTransferDecision(tr.id, 'accept')}
                            >
                              Accept &amp; Get QR
                            </Button>
                            <Button
                              size="sm"
                              variant="reject"
                              onClick={() => handleTransferDecision(tr.id, 'reject')}
                            >
                              Reject
                            </Button>
                          </>
                        )}
                        {tr.status === 'pending' && isSender && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => handleTransferDecision(tr.id, 'withdraw')}
                          >
                            Withdraw Transfer
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Tickets & History Filter Bar */}
          <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
            <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-[#142238]">
                  My QR Tickets &amp; Reservation History
                </h3>
                <p className="text-xs text-[#5F6B78]">
                  Paid add-on reservations cannot be self-cancelled. Eligible confirmed orders can be transferred before the serving window opens.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  type="date"
                  aria-label="Filter reservations by date"
                  value={histDateFilter}
                  onChange={(e) => setHistDateFilter(e.target.value)}
                  className="h-9 px-3 rounded-lg bg-white text-[#202A36] border border-[#142238]/14 text-xs font-medium"
                />
                <div className="w-44">
                  <Select
                    compact
                    value={histStatusFilter}
                    onChange={(e) => setHistStatusFilter(e.target.value)}
                  >
                    <option value="all">All Statuses</option>
                    <option value="active">Confirmed QR Ticket</option>
                    <option value="invalidated">Transferred Out</option>
                    <option value="transferred_in">Transferred In</option>
                    <option value="cancelled">Cancelled / Refunded</option>
                  </Select>
                </div>
              </div>
            </div>

            {filteredTickets.length === 0 ? (
              <div className="p-8">
                <EmptyState
                  icon={<QrCode className="w-5 h-5" />}
                  title="No add-on tickets match these filters"
                  description="Confirmed paid orders and accepted transfers appear here with your QR confirmation ticket."
                />
              </div>
            ) : (
              <div className="divide-y divide-[#142238]/8">
                {filteredTickets.map((tkt) => {
                  const res = data?.reservations.find(
                    (r) => r.id === tkt.reservation_id
                  );
                  const rcpt = receiptByReservation.get(tkt.reservation_id);
                  const isConfirmedTicket =
                    tkt.status === 'active' || tkt.status === 'collected';
                  const canTransfer =
                    tkt.status === 'active' &&
                    !tkt.is_transferred_portion &&
                    tkt.items_summary.length === 1 &&
                    nowMs < new Date(tkt.collection_starts_at).getTime();
                  return (
                    <div
                      key={tkt.id}
                      className="px-5 sm:px-6 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4 text-xs"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-sm text-[#142238]">
                            {tkt.ticket_code}
                          </span>
                          <StatusBadge
                            tone={isConfirmedTicket ? 'approved' : 'rejected'}
                            label={
                              isConfirmedTicket
                                ? 'CONFIRMED QR'
                                : tkt.status === 'invalidated'
                                ? 'Transferred / Invalidated'
                                : tkt.status.toUpperCase()
                            }
                          />
                          {tkt.is_transferred_portion && (
                            <StatusBadge tone="demo" label="Transfer Ticket" />
                          )}
                          {res?.order_source === 'public_page' && (
                            <StatusBadge tone="posted" label="Public QR Order" />
                          )}
                        </div>
                        <p className="font-medium text-[#202A36]">
                          {tkt.items_summary
                            .map((it) => `${it.quantity}x ${it.dish_name}`)
                            .join(', ')}
                        </p>
                        <p className="text-[#5F6B78] tabular-nums">
                          Serving: {formatShortDate(tkt.serving_date)}
                          {res ? ` · Order ID: ${res.reservation_code} (${formatINR(res.total_amount_paise)})` : ''}
                          {rcpt ? ` · Receipt: ${rcpt.receipt_number}` : ''}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {isConfirmedTicket && (
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() =>
                              setActiveTicket({
                                ticket: tkt,
                                reservationCode: res?.reservation_code,
                              })
                            }
                            leftIcon={<QrCode className="w-3.5 h-3.5" />}
                          >
                            View QR Ticket
                          </Button>
                        )}
                        {canTransfer && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setTransferTicket(tkt);
                              setTransferQty(1);
                              setRecipientRegNo('');
                            }}
                            leftIcon={<ArrowRightLeft className="w-3.5 h-3.5" />}
                          >
                            Transfer
                          </Button>
                        )}
                        {rcpt && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setActiveReceipt(rcpt)}
                            leftIcon={<FileText className="w-3.5 h-3.5" />}
                          >
                            Receipt
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Keep reference count cleanly used */}
      {ticketsByReservation.size < 0 && <div />}

      {/* Modals */}
      <AddonTicketModal
        ticket={activeTicket?.ticket ?? null}
        holderName={session.name}
        holderRollNo={session.identifier}
        reservationCode={activeTicket?.reservationCode}
        onClose={() => setActiveTicket(null)}
      />

      <AddonReceiptModal
        receipt={activeReceipt}
        onClose={() => setActiveReceipt(null)}
      />

      <Modal
        open={Boolean(transferTicket)}
        onClose={() => !transferBusy && setTransferTicket(null)}
        title="Transfer Add-on Reservation"
        subtitle={
          transferTicket
            ? `One-time transfer (${transferTicket.items_summary[0]?.dish_name ?? ''}) to another registered BASEU student or teacher`
            : undefined
        }
      >
        {transferTicket && (
          <form onSubmit={handleSubmitTransfer} className="space-y-4 text-xs">
            <Input
              label="Recipient Registration / Faculty ID *"
              placeholder="e.g., 245PGE038"
              value={recipientRegNo}
              onChange={(e) => setRecipientRegNo(e.target.value)}
              required
            />

            <Input
              label={`Quantity to Transfer (Max ${transferTicket.items_summary[0]?.quantity ?? 1})`}
              type="number"
              min={1}
              max={transferTicket.items_summary[0]?.quantity ?? 1}
              value={transferQty}
              onChange={(e) =>
                setTransferQty(
                  Math.max(
                    1,
                    Math.min(
                      transferTicket.items_summary[0]?.quantity ?? 1,
                      Number(e.target.value) || 1
                    )
                  )
                )
              }
              helperText="Partial transfers mint separate QR tickets once accepted and cannot be transferred again."
              required
            />

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                disabled={transferBusy}
                onClick={() => setTransferTicket(null)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={transferBusy}>
                Send Transfer Offer
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};
