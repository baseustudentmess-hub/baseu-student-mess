// Supabase Edge Function: addon-create-order
// Creates an online payment gateway order + atomic 5-minute stock hold for:
//   1) Authenticated student/teacher Add-on cart checkout (standard)
//   2) Admin late-booking reservation (late_admin)
//   3) Permanent public ordering page (/addons) without requiring login or email/phone
// Never trusts client prices; enforces date-wise single checkout and safe identity matching.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { getCorsHeaders } from '../_shared/cors.ts';
import {
  getPaymentGatewayAdapter,
  isProviderCheckoutSupported,
} from '../_shared/gateway.ts';

async function sha256Hex(raw: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function generatePublicCancelToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function normalizeHumanName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ');
}

function studentNameLooksConsistent(entered: string, official: string): boolean {
  const normEntered = normalizeHumanName(entered);
  const normOfficial = normalizeHumanName(official);
  if (!normEntered || !normOfficial) return false;
  if (normEntered === normOfficial) return true;
  const enteredTokens = normEntered.split(' ').filter((t) => t.length >= 2);
  const officialTokens = normOfficial.split(' ').filter((t) => t.length >= 2);
  if (enteredTokens.length === 0 || officialTokens.length === 0) return false;
  // Require every entered token (or prefix >=3) to match the registered name so typos/aliases
  // work safely without falsely attaching a mismatched student's registration number.
  return enteredTokens.every((et) =>
    officialTokens.some(
      (ot) => ot === et || (et.length >= 3 && ot.startsWith(et))
    )
  );
}

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
      return new Response(
        JSON.stringify({ error: 'Server Supabase configuration missing.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const body = (await req.json().catch(() => ({}))) as {
      orderSource?: 'portal' | 'public_page';
      bookingType?: 'standard' | 'late_admin';
      recipientRegNo?: string;
      adminReason?: string;
      items?: Array<{ listing_id: string; quantity: number }>;
      customerCategory?: 'baseu_student' | 'baseu_teacher' | 'external';
      customerName?: string;
      customerRegNo?: string;
    };

    const isPublicOrder = body.orderSource === 'public_page';
    const authHeader = req.headers.get('Authorization');

    let callerProfile: {
      id: string;
      full_name: string;
      student_roll_no: string | null;
      university_email: string;
      mobile_number: string | null;
      role: string;
      account_status: string;
    } | null = null;

    if (authHeader && !isPublicOrder) {
      const callerClient = createClient(supabaseUrl, supabaseAnonKey, {
        global: { headers: { Authorization: authHeader } },
      });
      const {
        data: { user },
        error: authErr,
      } = await callerClient.auth.getUser();

      if (authErr || !user) {
        return new Response(
          JSON.stringify({ error: 'Invalid or expired session.' }),
          { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const { data: prof } = await adminClient
        .from('profiles')
        .select('id, full_name, student_roll_no, university_email, mobile_number, role, account_status')
        .eq('id', user.id)
        .single();

      if (!prof || prof.account_status !== 'active') {
        return new Response(
          JSON.stringify({ error: 'Active portal account required.' }),
          { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      callerProfile = prof;
    } else if (!isPublicOrder) {
      return new Response(
        JSON.stringify({ error: 'Missing Authorization header.' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { data: settings } = await adminClient
      .from('portal_settings')
      .select(
        'payment_gateway_mode, payment_gateway_provider, addon_public_ordering_enabled'
      )
      .eq('id', 1)
      .single();

    if (isPublicOrder && settings?.addon_public_ordering_enabled === false) {
      return new Response(
        JSON.stringify({
          error:
            'Public add-on ordering is temporarily paused by Student-Run Mess Committee, BASEU.',
        }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const mode = settings?.payment_gateway_mode ?? 'unconfigured';
    if (mode === 'unconfigured') {
      return new Response(
        JSON.stringify({
          error:
            'Online payment gateway is unconfigured. Configure Razorpay/Cashfree/PayU credentials in Admin Settings before taking paid add-on bookings.',
          code: 'GATEWAY_UNCONFIGURED',
        }),
        { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const providerName = String(settings?.payment_gateway_provider ?? 'razorpay');
    if (!isProviderCheckoutSupported(providerName)) {
      return new Response(
        JSON.stringify({
          error: `Payment provider "${providerName}" is disabled until its full checkout and server verification flow is implemented.`,
          code: 'GATEWAY_PROVIDER_UNSUPPORTED',
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const gateway = getPaymentGatewayAdapter(providerName);
    if (!gateway.isConfigured()) {
      return new Response(
        JSON.stringify({
          error: `Gateway secrets missing (${gateway.providerName}): ${gateway.missingEnvKeys().join(', ')}`,
          code: 'GATEWAY_SECRETS_MISSING',
        }),
        { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    await adminClient.rpc('addon_release_expired_holds');

    let bookingType: 'standard' | 'late_admin' = 'standard';
    let targetUserId: string | null = null;
    let customerCategory: 'baseu_student' | 'baseu_teacher' | 'external' = 'baseu_student';
    let orderSource: 'portal' | 'public_page' | 'admin_manual' = 'portal';
    let customerName = '';
    let customerRegNo: string | null = null;
    let customerEmail: string | null = null;
    let customerPhone: string | null = null;
    let identityMatchStatus: 'verified_account' | 'flagged_review' | 'external_guest' =
      'verified_account';
    let identityFlagReason: string | null = null;
    let serverLines: Array<{ listing_id: string; quantity: number }> = [];

    if (isPublicOrder) {
      orderSource = 'public_page';
      customerCategory =
        body.customerCategory === 'baseu_teacher'
          ? 'baseu_teacher'
          : body.customerCategory === 'external'
          ? 'external'
          : 'baseu_student';
      customerName = String(body.customerName ?? '').trim();
      customerRegNo = String(body.customerRegNo ?? '').trim() || null;

      if (customerName.length < 2) {
        return new Response(
          JSON.stringify({ error: 'Please enter your full name.' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      if (!body.items?.length) {
        return new Response(
          JSON.stringify({ error: 'Select at least one add-on dish before checking out.' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      serverLines = body.items
        .map((it) => ({
          listing_id: String(it.listing_id),
          quantity: Math.floor(Number(it.quantity)),
        }))
        .filter((it) => it.listing_id && it.quantity > 0);

      if (serverLines.length === 0) {
        return new Response(
          JSON.stringify({ error: 'Quantities must be positive integers.' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      if (customerCategory === 'baseu_student') {
        if (!customerRegNo || customerRegNo.length < 3) {
          return new Response(
            JSON.stringify({ error: 'Registration number is required for BASEU students.' }),
            { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        const { data: matchedStudents } = await adminClient
          .from('profiles')
          .select('id, full_name, student_roll_no, university_email, mobile_number')
          .ilike('student_roll_no', customerRegNo)
          .eq('role', 'student')
          .eq('account_status', 'active')
          .limit(2);

        if (
          matchedStudents?.length === 1 &&
          studentNameLooksConsistent(customerName, matchedStudents[0].full_name)
        ) {
          targetUserId = matchedStudents[0].id;
          customerName = matchedStudents[0].full_name;
          customerRegNo = matchedStudents[0].student_roll_no;
          customerEmail = matchedStudents[0].university_email;
          customerPhone = matchedStudents[0].mobile_number;
          identityMatchStatus = 'verified_account';
        } else {
          // Uncertain or unmatched student reg no / name: retain order safely & flag for admin association
          targetUserId = null;
          identityMatchStatus = 'flagged_review';
          identityFlagReason =
            matchedStudents?.length === 1
              ? 'Entered student name differed from directory record for this registration number.'
              : 'Submitted registration number did not match an active student account.';
        }
      } else if (customerCategory === 'baseu_teacher') {
        const { data: teacherList } = await adminClient
          .from('profiles')
          .select('id, full_name, student_roll_no, university_email, mobile_number')
          .eq('role', 'teacher')
          .eq('account_status', 'active');

        const normInput = normalizeHumanName(customerName);
        const exactMatches = (teacherList ?? []).filter(
          (t) => normalizeHumanName(t.full_name) === normInput
        );

        if (exactMatches.length === 1) {
          targetUserId = exactMatches[0].id;
          customerName = exactMatches[0].full_name;
          customerRegNo = exactMatches[0].student_roll_no;
          customerEmail = exactMatches[0].university_email;
          customerPhone = exactMatches[0].mobile_number;
          identityMatchStatus = 'verified_account';
        } else {
          // Never risk attaching duplicate/ambiguous teacher names to another teacher
          targetUserId = null;
          identityMatchStatus = 'flagged_review';
          identityFlagReason =
            exactMatches.length > 1
              ? 'Multiple active faculty profiles share this exact name; flagged for admin review.'
              : 'Entered faculty name did not uniquely match an active teacher profile.';
        }
      } else {
        targetUserId = null;
        identityMatchStatus = 'external_guest';
      }
    } else {
      // Authenticated portal flow (preserved)
      bookingType = body.bookingType === 'late_admin' ? 'late_admin' : 'standard';
      let targetProfile = callerProfile!;

      if (bookingType === 'late_admin') {
        orderSource = 'admin_manual';
        if (callerProfile!.role !== 'admin') {
          return new Response(
            JSON.stringify({ error: 'Admin privileges required for late bookings.' }),
            { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }
        if (!body.recipientRegNo || !body.items?.length) {
          return new Response(
            JSON.stringify({ error: 'Recipient registration number and dish items are required.' }),
            { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        const { data: recProfile } = await adminClient
          .from('profiles')
          .select('id, full_name, student_roll_no, university_email, mobile_number, role, account_status')
          .ilike('student_roll_no', body.recipientRegNo.trim())
          .in('role', ['student', 'teacher'])
          .eq('account_status', 'active')
          .single();

        if (!recProfile) {
          return new Response(
            JSON.stringify({ error: `Active student or teacher ${body.recipientRegNo} not found.` }),
            { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }
        targetProfile = recProfile;
        serverLines = body.items;
      } else {
        if (!['student', 'teacher'].includes(callerProfile!.role)) {
          return new Response(
            JSON.stringify({ error: 'Only registered students and teachers can book add-ons.' }),
            { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        const { data: cartRow } = await adminClient
          .from('addon_carts')
          .select('id, expires_at')
          .eq('user_id', targetProfile.id)
          .maybeSingle();

        if (!cartRow || new Date(cartRow.expires_at).getTime() <= Date.now()) {
          return new Response(
            JSON.stringify({ error: 'Your add-on cart has expired. Please re-add dishes cleanly.' }),
            { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        const { data: cartItems } = await adminClient
          .from('addon_cart_items')
          .select('listing_id, quantity, snapshot_version, snapshot_price_paise, snapshot_serving_date')
          .eq('cart_id', cartRow.id);

        if (!cartItems?.length) {
          return new Response(
            JSON.stringify({ error: 'Your cart is empty.' }),
            { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        const distinctDates = new Set(cartItems.map((ci) => ci.snapshot_serving_date));
        if (distinctDates.size > 1) {
          return new Response(
            JSON.stringify({
              error: 'Different serving dates cannot be combined in a single checkout.',
            }),
            { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        const listingIds = cartItems.map((i) => i.listing_id);
        const { data: liveListings } = await adminClient
          .from('addon_listings')
          .select('*')
          .in('id', listingIds);

        const liveMap = new Map((liveListings ?? []).map((l) => [l.id, l]));
        for (const ci of cartItems) {
          const live = liveMap.get(ci.listing_id);
          if (!live || live.status !== 'published') {
            return new Response(
              JSON.stringify({ error: 'An item in your cart is no longer available.' }),
              { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
            );
          }
          if (live.version !== ci.snapshot_version || live.price_paise !== ci.snapshot_price_paise) {
            return new Response(
              JSON.stringify({
                error: 'Dish price or schedule changed since adding to cart. Review and accept the changes first.',
                code: 'CART_LISTING_CHANGED',
              }),
              { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
            );
          }
        }

        serverLines = cartItems.map((ci) => ({
          listing_id: ci.listing_id,
          quantity: Number(ci.quantity),
        }));
      }

      targetUserId = targetProfile.id;
      customerCategory = targetProfile.role === 'teacher' ? 'baseu_teacher' : 'baseu_student';
      customerName = targetProfile.full_name;
      customerRegNo = targetProfile.student_roll_no;
      customerEmail = targetProfile.university_email;
      customerPhone = targetProfile.mobile_number;
      identityMatchStatus = 'verified_account';
    }

    const { data: liveListings } = await adminClient
      .from('addon_listings')
      .select('id, price_paise, serving_date')
      .in('id', serverLines.map((l) => l.listing_id));

    if (!liveListings?.length || new Set(liveListings.map((l) => l.serving_date)).size !== 1) {
      return new Response(
        JSON.stringify({
          error: 'All dishes in a single checkout must belong to the exact same serving date.',
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const priceMap = new Map(liveListings.map((l) => [l.id, Number(l.price_paise)]));
    const amountPaise = serverLines.reduce(
      (sum, line) => sum + (priceMap.get(line.listing_id) ?? 0) * line.quantity,
      0
    );

    if (amountPaise <= 0) {
      return new Response(
        JSON.stringify({ error: 'Total order amount must be greater than ₹0.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const receiptRef = `ADD-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
    const order = await gateway.createOrder({
      amountPaise,
      currency: 'INR',
      receiptRef,
      notes: {
        committee: 'Student-Run Mess Committee, BASEU',
        category: 'addon_reservation',
        order_source: orderSource,
        customer_category: customerCategory,
        booking_type: bookingType,
      },
      customer: {
        id: targetUserId ?? `public:${crypto.randomUUID().slice(0, 8)}`,
        name: customerName,
        email: customerEmail ?? 'mess-public-order@base.ac.in',
        phone: customerPhone,
      },
    });

    const publicCancelToken = isPublicOrder ? generatePublicCancelToken() : null;
    const publicCancelTokenHash = publicCancelToken
      ? await sha256Hex(publicCancelToken)
      : null;

    const { data: holdData, error: holdErr } = await adminClient.rpc(
      'addon_create_checkout_hold',
      {
        p_user_id: targetUserId,
        p_provider: order.provider,
        p_order_id: order.orderId,
        p_booking_type: bookingType,
        p_admin_id: bookingType === 'late_admin' && callerProfile ? callerProfile.id : null,
        p_admin_reason: bookingType === 'late_admin' ? (body.adminReason ?? 'Admin late booking') : null,
        p_items_override: isPublicOrder || bookingType === 'late_admin' ? serverLines : null,
        p_customer_category: customerCategory,
        p_order_source: orderSource,
        p_customer_name: customerName,
        p_customer_reg_no: customerRegNo,
        p_identity_match_status: identityMatchStatus,
        p_identity_flag_reason: identityFlagReason,
        p_public_cancel_token_hash: publicCancelTokenHash,
      }
    );

    if (holdErr || !holdData) {
      return new Response(
        JSON.stringify({ error: holdErr?.message ?? 'Could not reserve add-on stock.' }),
        { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        orderId: order.orderId,
        amountPaise: holdData.amount_paise,
        currency: order.currency,
        keyId: order.publicKeyId,
        provider: order.provider,
        paymentSessionId: order.paymentSessionId,
        mode,
        reservationId: holdData.reservation_id,
        reservationCode: holdData.reservation_code,
        holdExpiresAt: holdData.hold_expires_at,
        identityMatchStatus,
        ...(publicCancelToken ? { publicCancelToken } : {}),
        prefill: {
          name: customerName,
          email: customerEmail ?? '',
        },
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: err instanceof Error ? err.message : 'Unexpected server error.',
      }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
