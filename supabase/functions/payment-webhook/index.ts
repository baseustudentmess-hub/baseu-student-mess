// Supabase Edge Function: payment-webhook
// Handles asynchronous gateway webhooks (payment.captured, qr_code.credited,
// payment.failed, refund.processed) with cryptographic signature validation and
// payment_webhook_logs deduplication so duplicate retries are idempotent no-ops.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { getPaymentGatewayAdapter } from '../_shared/gateway.ts';

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !serviceRoleKey) {
      return new Response('Server config missing', { status: 500 });
    }

    const rawBody = await req.text();
    const url = new URL(req.url);
    const provider = (url.searchParams.get('provider') ?? 'razorpay').toLowerCase();
    const signature =
      req.headers.get('X-Razorpay-Signature') ??
      req.headers.get('x-webhook-signature') ??
      '';
    const gateway = getPaymentGatewayAdapter(provider);

    const valid = await gateway.verifyWebhookSignature(rawBody, signature);
    if (!valid) {
      return new Response(JSON.stringify({ error: 'Invalid webhook signature' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const event = JSON.parse(rawBody) as {
      id?: string;
      event?: string;
      payload?: {
        payment?: {
          entity?: {
            id?: string;
            order_id?: string;
            amount?: number;
            currency?: string;
            status?: string;
            error_description?: string;
          };
        };
        qr_code?: {
          entity?: {
            id?: string;
          };
        };
        refund?: {
          entity?: {
            id?: string;
            payment_id?: string;
            amount?: number;
            status?: string;
          };
        };
      };
    };

    const paymentEntity = event.payload?.payment?.entity;
    const qrEntity = event.payload?.qr_code?.entity;
    const refundEntity = event.payload?.refund?.entity;
    const eventType = String(event.event ?? 'unknown');
    const eventId =
      event.id ??
      req.headers.get('x-razorpay-event-id') ??
      `${eventType}:${paymentEntity?.id ?? qrEntity?.id ?? refundEntity?.id ?? rawBody.slice(0, 32)}`;

    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    // Detect if this gateway order belongs to an Add-on Reservation payment
    const candidateOrderId = paymentEntity?.order_id;
    const { data: isAddonOrder } = candidateOrderId
      ? await adminClient
          .from('addon_payments')
          .select('id, amount_paise')
          .eq('gateway_order_id', candidateOrderId)
          .maybeSingle()
      : { data: null };

    if (isAddonOrder) {
      const { error: addonDedupErr } = await adminClient
        .from('addon_payment_webhook_logs')
        .insert({
          provider,
          event_id: eventId,
          event_type: eventType,
          order_id: candidateOrderId ?? null,
          payment_id: paymentEntity?.id ?? null,
          signature_verified: true,
          payload: event as Record<string, unknown>,
        });

      if (addonDedupErr?.code === '23505') {
        return new Response(JSON.stringify({ ok: true, duplicate: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (eventType === 'payment.captured' && candidateOrderId && paymentEntity?.id) {
        const addonCurrency = String(paymentEntity.currency ?? 'INR').toUpperCase();
        if (
          addonCurrency !== 'INR' ||
          typeof paymentEntity.amount !== 'number' ||
          Number(paymentEntity.amount) !== Number(isAddonOrder.amount_paise)
        ) {
          await adminClient.from('addon_payment_reconciliation_logs').insert({
            addon_payment_id: isAddonOrder.id,
            source: 'checkout_callback',
            gateway_status: paymentEntity.status ?? 'captured',
            amount_matched: false,
            outcome: 'failed',
            note: `Webhook amount mismatch: gateway=${paymentEntity.amount ?? 'missing'}, expected=${isAddonOrder.amount_paise}`,
          });
          return new Response(
            JSON.stringify({ error: 'Webhook captured amount does not match server order total.' }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }

        const { error: addonConfErr } = await adminClient.rpc(
          'addon_confirm_paid_reservation',
          {
            p_gateway_order_id: candidateOrderId,
            p_gateway_payment_id: paymentEntity.id,
            p_gateway_signature: null,
            p_gateway_payload: paymentEntity,
          }
        );
        if (addonConfErr) {
          return new Response(JSON.stringify({ error: addonConfErr.message }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }
      } else if (eventType === 'payment.failed' && candidateOrderId) {
        await adminClient.rpc('addon_release_hold_for_payment', {
          p_gateway_order_id: candidateOrderId,
          p_reason: paymentEntity?.error_description ?? 'Gateway webhook reported failure',
        });
      }

      return new Response(JSON.stringify({ ok: true, category: 'addon' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Idempotent webhook deduplication via UNIQUE (provider, event_id)
    const { error: dedupErr } = await adminClient
      .from('payment_webhook_logs')
      .insert({
        provider,
        event_id: eventId,
        event_type: eventType,
        order_id: paymentEntity?.order_id ?? qrEntity?.id ?? null,
        payment_id: paymentEntity?.id ?? refundEntity?.payment_id ?? null,
        signature_verified: true,
        payload: event as Record<string, unknown>,
      });

    if (dedupErr) {
      // Unique violation 23505 => duplicate webhook retry safely ignored
      if (dedupErr.code === '23505') {
        return new Response(JSON.stringify({ ok: true, duplicate: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(dedupErr.message);
    }

    if (eventType === 'payment.captured' || eventType === 'qr_code.credited') {
      const gatewayPaymentId = paymentEntity?.id;
      let orderId = paymentEntity?.order_id;

      // For Dynamic UPI QR events, map dynamic_qr_id -> payment record cleanly
      if (!orderId && qrEntity?.id) {
        const { data: qrPay } = await adminClient
          .from('payments')
          .select('id, gateway_order_id')
          .eq('dynamic_qr_id', qrEntity.id)
          .maybeSingle();

        if (qrPay) {
          orderId = qrPay.gateway_order_id ?? qrPay.id;
          if (!qrPay.gateway_order_id) {
            await adminClient
              .from('payments')
              .update({ gateway_order_id: orderId })
              .eq('id', qrPay.id);
          }
        }
      }

      if (orderId && gatewayPaymentId) {
        // Strict amount, currency, and identifier verification before finalizing mess fee payments
        const { data: messPayment } = await adminClient
          .from('payments')
          .select('id, amount_paise, payment_status')
          .eq('gateway_order_id', orderId)
          .maybeSingle();

        if (!messPayment) {
          return new Response(
            JSON.stringify({ error: 'Matching monthly mess payment record not found.' }),
            { status: 404, headers: { 'Content-Type': 'application/json' } }
          );
        }

        const capturedCurrency = String(paymentEntity?.currency ?? 'INR').toUpperCase();
        if (capturedCurrency !== 'INR') {
          return new Response(
            JSON.stringify({ error: `Unsupported webhook currency: ${capturedCurrency}` }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }

        if (
          typeof paymentEntity?.amount !== 'number' ||
          Number(paymentEntity.amount) !== Number(messPayment.amount_paise)
        ) {
          if (messPayment.payment_status !== 'verified') {
            await adminClient
              .from('payments')
              .update({
                payment_status: 'failed',
                gateway_payment_id: gatewayPaymentId,
                gateway_payload: paymentEntity ?? event,
                rejection_reason: `Webhook amount mismatch: gateway=${paymentEntity?.amount ?? 'missing'}, expected=${messPayment.amount_paise}`,
              })
              .eq('id', messPayment.id)
              .in('payment_status', ['initiated', 'pending', 'pending_verification']);
          }
          return new Response(
            JSON.stringify({
              error: 'Webhook captured amount does not match server monthly payment total.',
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }

        const { error } = await adminClient.rpc('finalize_verified_gateway_payment', {
          p_gateway_order_id: orderId,
          p_gateway_payment_id: gatewayPaymentId,
          p_gateway_signature: null,
          p_gateway_payload: paymentEntity ?? event,
        });
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }
      }
    } else if (eventType === 'payment.failed' && paymentEntity?.order_id) {
      await adminClient
        .from('payments')
        .update({
          payment_status: 'failed',
          gateway_payment_id: paymentEntity.id ?? null,
          gateway_payload: paymentEntity,
          rejection_reason:
            paymentEntity.error_description ?? 'Gateway payment failed',
        })
        .eq('gateway_order_id', paymentEntity.order_id)
        .in('payment_status', ['initiated', 'pending', 'pending_verification']);
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: err instanceof Error ? err.message : 'Webhook error',
      }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
});
