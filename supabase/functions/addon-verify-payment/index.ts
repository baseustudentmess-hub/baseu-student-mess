// Supabase Edge Function: addon-verify-payment
// Verifies Add-on gateway checkout callbacks for both authenticated portal orders
// and public /addons ordering page transactions, executes pending reconciliation,
// issues single-view Access Codes for External / unassociated public orders,
// and cleanly triggers 5-minute hold expiry / release.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { getCorsHeaders } from '../_shared/cors.ts';
import { dispatchPaymentEmail } from '../_shared/email.ts';
import { getPaymentGatewayAdapter } from '../_shared/gateway.ts';

function timingSafeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256HexRaw(raw: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function generateAccessCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let chars = '';
  for (let i = 0; i < 8; i++) {
    chars += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `BASE-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

async function sha256Hex(raw: string): Promise<string> {
  const buf = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(raw.trim().toUpperCase())
  );
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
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

    const body = (await req.json()) as {
      orderId?: string;
      paymentId?: string;
      signature?: string;
      outcome?: 'verify' | 'failed' | 'cancelled' | 'reconcile' | 'reconcile_all_pending';
      failureReason?: string;
      publicOrderContext?: boolean;
      publicCancelToken?: string;
    };

    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const authHeader = req.headers.get('Authorization');

    let callerUserId: string | null = null;
    let callerRole: string | null = null;

    if (authHeader) {
      const callerClient = createClient(supabaseUrl, supabaseAnonKey, {
        global: { headers: { Authorization: authHeader } },
      });
      const {
        data: { user },
      } = await callerClient.auth.getUser();
      if (user) {
        callerUserId = user.id;
        const { data: prof } = await adminClient
          .from('profiles')
          .select('id, role')
          .eq('id', user.id)
          .single();
        callerRole = prof?.role ?? null;
      }
    }

    // Admin batch reconciliation
    if (body.outcome === 'reconcile_all_pending') {
      if (callerRole !== 'admin') {
        return new Response(
          JSON.stringify({ error: 'Admin access required.' }),
          { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const { data: pendingRows } = await adminClient
        .from('addon_payments')
        .select('*')
        .in('payment_status', ['initiated', 'pending'])
        .not('gateway_order_id', 'is', null)
        .limit(30);

      let confirmed = 0;
      let conflicts = 0;
      let released = 0;

      for (const pay of pendingRows ?? []) {
        const gw = getPaymentGatewayAdapter(pay.gateway_provider ?? 'razorpay');
        if (!gw.isConfigured() || !pay.gateway_payment_id || !pay.gateway_order_id) {
          continue;
        }
        try {
          const res = await gw.fetchTrustedPaymentStatus(
            pay.gateway_payment_id,
            pay.gateway_order_id,
            Number(pay.amount_paise)
          );
          if (res.verified) {
            const { data: confRes } = await adminClient.rpc('addon_confirm_paid_reservation', {
              p_gateway_order_id: pay.gateway_order_id,
              p_gateway_payment_id: pay.gateway_payment_id,
              p_gateway_signature: null,
              p_gateway_payload: res.rawPayload,
            });
            if (confRes?.status === 'late_conflict') conflicts++;
            else {
              confirmed++;
              // Ensure unassociated public/external orders also have a valid access_code_hash
              const resObj = confRes?.reservation as {
                id?: string;
                user_id?: string | null;
                customer_category?: string;
                access_code_hash?: string | null;
              } | null;
              if (resObj?.id && !resObj.user_id && !resObj.access_code_hash) {
                const code = generateAccessCode();
                await adminClient
                  .from('addon_reservations')
                  .update({ access_code_hash: await sha256Hex(code) })
                  .eq('id', resObj.id);
              }
            }
          } else if (!res.isPendingClarification) {
            await adminClient.rpc('addon_release_hold_for_payment', {
              p_gateway_order_id: pay.gateway_order_id,
              p_reason: `Gateway status ${res.gatewayStatus}`,
            });
            released++;
          }
          await adminClient.from('addon_payment_reconciliation_logs').insert({
            addon_payment_id: pay.id,
            checked_by: callerUserId,
            source: 'admin_manual_check',
            gateway_status: res.gatewayStatus,
            amount_matched: res.amountPaise === Number(pay.amount_paise),
            outcome: res.verified ? 'verified' : res.isPendingClarification ? 'pending' : 'failed_released',
          });
        } catch {
          // Ignore single gateway API failure
        }
      }

      await adminClient.rpc('addon_release_expired_holds');

      return new Response(
        JSON.stringify({ ok: true, confirmed, conflicts, released }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!body.orderId) {
      return new Response(
        JSON.stringify({ error: 'orderId is required.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { data: paymentRow, error: payErr } = await adminClient
      .from('addon_payments')
      .select('*')
      .eq('gateway_order_id', body.orderId)
      .single();

    if (payErr || !paymentRow) {
      return new Response(
        JSON.stringify({ error: 'Add-on payment order not found.' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const isPublicOrder = paymentRow.order_source === 'public_page';
    if (!isPublicOrder && callerRole !== 'admin') {
      if (!callerUserId || paymentRow.user_id !== callerUserId) {
        return new Response(
          JSON.stringify({ error: 'Unauthorized to modify this payment order.' }),
          { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    // Security Guard: Unauthenticated callers cannot cancel/fail another customer's public hold
    // simply by passing an orderId; they must present the single-use publicCancelToken issued at checkout.
    if (
      isPublicOrder &&
      callerRole !== 'admin' &&
      (body.outcome === 'failed' || body.outcome === 'cancelled')
    ) {
      const storedHash = String(paymentRow.public_cancel_token_hash ?? '');
      const suppliedToken = String(body.publicCancelToken ?? '').trim();
      const suppliedHash = suppliedToken ? await sha256HexRaw(suppliedToken) : '';
      if (!storedHash || !suppliedHash || !timingSafeEqualHex(suppliedHash, storedHash)) {
        return new Response(
          JSON.stringify({
            error:
              'Invalid or missing checkout cancellation token. Public stock holds cannot be released without token ownership.',
          }),
          { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    if (paymentRow.payment_status === 'verified') {
      const { data: existingRes } = await adminClient
        .from('addon_reservations')
        .select('*')
        .eq('payment_id', paymentRow.id)
        .maybeSingle();
      const { data: existingReceipt } = await adminClient
        .from('addon_receipts')
        .select('*')
        .eq('payment_id', paymentRow.id)
        .maybeSingle();
      const { data: existingTicket } = existingRes
        ? await adminClient
            .from('addon_qr_tickets')
            .select('*')
            .eq('reservation_id', existingRes.id)
            .limit(1)
            .maybeSingle()
        : { data: null };

      let issuedLateAccessCode: string | null = null;
      if (
        existingRes &&
        !existingRes.access_code_hash &&
        (existingRes.customer_category === 'external' || !existingRes.user_id)
      ) {
        issuedLateAccessCode = generateAccessCode();
        await adminClient
          .from('addon_reservations')
          .update({ access_code_hash: await sha256Hex(issuedLateAccessCode) })
          .eq('id', existingRes.id);
      }

      return new Response(
        JSON.stringify({
          status: 'verified',
          reservation: existingRes,
          receipt: existingReceipt,
          ticket: existingTicket,
          ...(issuedLateAccessCode ? { accessCode: issuedLateAccessCode } : {}),
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const gateway = getPaymentGatewayAdapter(paymentRow.gateway_provider ?? 'razorpay');

    if (body.outcome === 'failed' || body.outcome === 'cancelled') {
      const candidatePayId = body.paymentId ?? paymentRow.gateway_payment_id ?? '';
      if (candidatePayId && gateway.isConfigured()) {
        try {
          const check = await gateway.fetchTrustedPaymentStatus(
            candidatePayId,
            body.orderId,
            Number(paymentRow.amount_paise)
          );
          if (check.verified && check.amountPaise === Number(paymentRow.amount_paise)) {
            const { data: rescued } = await adminClient.rpc('addon_confirm_paid_reservation', {
              p_gateway_order_id: body.orderId,
              p_gateway_payment_id: candidatePayId,
              p_gateway_signature: body.signature ?? null,
              p_gateway_payload: check.rawPayload,
            });
            return new Response(JSON.stringify(rescued), {
              status: 200,
              headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            });
          }
          if (check.isPendingClarification) {
            return new Response(
              JSON.stringify({
                status: 'pending',
                gatewayStatus: check.gatewayStatus,
                message: 'Hold retained while gateway clarifies payment status.',
              }),
              { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
            );
          }
        } catch {
          // Gateway lookup unavailable -> proceed cautiously with cancellation release only if no payment exists
        }
      }

      await adminClient.rpc('addon_release_hold_for_payment', {
        p_gateway_order_id: body.orderId,
        p_reason: body.failureReason ?? `Payment ${body.outcome} after gateway status check`,
      });
      return new Response(
        JSON.stringify({ status: body.outcome }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (body.outcome !== 'reconcile') {
      if (!body.paymentId || !body.signature) {
        return new Response(
          JSON.stringify({ error: 'Missing paymentId or signature.' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const validSig = await gateway.verifyCheckoutSignature({
        orderId: body.orderId,
        paymentId: body.paymentId,
        signature: body.signature,
      });

      if (!validSig) {
        await adminClient.rpc('addon_release_hold_for_payment', {
          p_gateway_order_id: body.orderId,
          p_reason: 'Invalid cryptographic signature',
        });
        return new Response(
          JSON.stringify({ error: 'Invalid payment signature.' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    const gwPaymentId = body.paymentId ?? paymentRow.gateway_payment_id ?? '';
    const trusted = await gateway.fetchTrustedPaymentStatus(
      gwPaymentId,
      body.orderId,
      Number(paymentRow.amount_paise)
    );

    const amountMatched =
      trusted.amountPaise === Number(paymentRow.amount_paise);

    await adminClient.from('addon_payment_reconciliation_logs').insert({
      addon_payment_id: paymentRow.id,
      checked_by: callerUserId,
      source: body.outcome === 'reconcile' ? 'admin_manual_check' : 'checkout_callback',
      gateway_status: trusted.gatewayStatus,
      amount_matched: amountMatched,
      outcome:
        trusted.verified && amountMatched
          ? 'verified'
          : trusted.isPendingClarification
          ? 'pending'
          : 'failed',
    });

    if (!trusted.verified || !amountMatched) {
      if (trusted.isPendingClarification) {
        await adminClient
          .from('addon_payments')
          .update({
            payment_status: 'pending',
            gateway_payment_id: gwPaymentId || null,
            gateway_payload: trusted.rawPayload,
            last_reconciled_at: new Date().toISOString(),
          })
          .eq('id', paymentRow.id);

        return new Response(
          JSON.stringify({ status: 'pending', gatewayStatus: trusted.gatewayStatus }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      await adminClient.rpc('addon_release_hold_for_payment', {
        p_gateway_order_id: body.orderId,
        p_reason: `Gateway reported status ${trusted.gatewayStatus}`,
      });

      return new Response(
        JSON.stringify({ error: `Payment not captured (${trusted.gatewayStatus}).` }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { data: confirmed, error: confErr } = await adminClient.rpc(
      'addon_confirm_paid_reservation',
      {
        p_gateway_order_id: body.orderId,
        p_gateway_payment_id: gwPaymentId || body.orderId,
        p_gateway_signature: body.signature ?? null,
        p_gateway_payload: trusted.rawPayload,
      }
    );

    if (confErr) {
      return new Response(
        JSON.stringify({ error: confErr.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let plainAccessCode: string | null = null;
    const confReservation = confirmed?.reservation as {
      id?: string;
      user_id?: string | null;
      customer_category?: string;
      identity_match_status?: string;
    } | null;

    if (
      confirmed?.status === 'verified' &&
      confReservation?.id &&
      (confReservation.customer_category === 'external' || !confReservation.user_id)
    ) {
      plainAccessCode = generateAccessCode();
      const hashed = await sha256Hex(plainAccessCode);
      await adminClient
        .from('addon_reservations')
        .update({ access_code_hash: hashed })
        .eq('id', confReservation.id);
    }

    if (paymentRow.user_id && confirmed?.receipt) {
      const { data: holder } = await adminClient
        .from('profiles')
        .select('full_name, student_roll_no, university_email')
        .eq('id', paymentRow.user_id)
        .single();
      const { data: settings } = await adminClient
        .from('portal_settings')
        .select('addon_notifications_email')
        .eq('id', 1)
        .single();

      if (holder?.university_email) {
        await dispatchPaymentEmail({
          adminClient,
          studentId: paymentRow.user_id,
          recipientEmail: holder.university_email,
          studentName: holder.full_name,
          registrationNumber: holder.student_roll_no ?? 'MEMBER',
          eventType: 'payment_successful',
          subject: `Add-on Receipt ${confirmed.receipt.receipt_number} — Student-Run Mess Committee, BASEU`,
          heading: 'Add-on Reservation Confirmed',
          summaryHtml: `<p>Your add-on booking (Receipt <strong>${confirmed.receipt.receipt_number}</strong>) for <strong>${confirmed.receipt.serving_date}</strong> (${confirmed.receipt.collection_window}) is confirmed.</p>`,
          summaryText: `Add-on reservation confirmed. Receipt ${confirmed.receipt.receipt_number}.`,
          referenceId: paymentRow.id,
          dedupKey: `addon_ver_${paymentRow.id}`,
          emailEnabled: Boolean(settings?.addon_notifications_email),
        });
      }
    }

    return new Response(
      JSON.stringify({
        ...confirmed,
        ...(plainAccessCode ? { accessCode: plainAccessCode } : {}),
      }),
      {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: err instanceof Error ? err.message : 'Unexpected verification error.',
      }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
