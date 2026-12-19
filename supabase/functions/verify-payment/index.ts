// Supabase Edge Function: verify-payment
// Verifies online gateway checkout signature + fetches trusted gateway status
// before calling finalize_verified_gateway_payment. Supports delayed settlement
// ('pending_verification' on unclear/authorized gateway states) and late reconciliation.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { dispatchPaymentEmail } from '../_shared/email.ts';
import { getPaymentGatewayAdapter } from '../_shared/gateway.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
};

interface VerifyPayload {
  orderId: string;
  paymentId?: string;
  signature?: string;
  outcome?: 'verify' | 'failed' | 'cancelled' | 'reconcile';
  failureReason?: string;
}

Deno.serve(async (req) => {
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

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: 'Missing Authorization header.' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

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

    const body = (await req.json()) as VerifyPayload;
    if (!body.orderId) {
      return new Response(
        JSON.stringify({ error: 'orderId is required.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    const { data: callerProfile } = await adminClient
      .from('profiles')
      .select('id, role')
      .eq('id', user.id)
      .single();

    const query = adminClient
      .from('payments')
      .select('*')
      .eq('gateway_order_id', body.orderId);
    if (callerProfile?.role !== 'admin') {
      query.eq('student_id', user.id);
    }
    const { data: paymentRow, error: payErr } = await query.single();

    if (payErr || !paymentRow) {
      return new Response(
        JSON.stringify({ error: 'Payment order not found.' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (paymentRow.payment_status === 'verified') {
      const { data: existingReceipt } = await adminClient
        .from('payment_receipts')
        .select('*')
        .eq('payment_id', paymentRow.id)
        .maybeSingle();

      return new Response(
        JSON.stringify({ status: 'verified', receipt: existingReceipt }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (body.outcome === 'cancelled' || body.outcome === 'failed') {
      const nextStatus = body.outcome === 'cancelled' ? 'cancelled' : 'failed';
      await adminClient
        .from('payments')
        .update({
          payment_status: nextStatus,
          rejection_reason: body.failureReason ?? `Payment ${nextStatus} at checkout`,
        })
        .eq('id', paymentRow.id)
        .in('payment_status', ['initiated', 'pending']);

      await adminClient
        .from('payment_attempts')
        .update({ status: nextStatus === 'cancelled' ? 'cancelled' : 'failed', resolved_at: new Date().toISOString() })
        .eq('payment_id', paymentRow.id);

      return new Response(
        JSON.stringify({ status: nextStatus }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const gateway = getPaymentGatewayAdapter(paymentRow.gateway_provider ?? 'razorpay');

    if (body.outcome !== 'reconcile') {
      if (!body.paymentId || !body.signature) {
        return new Response(
          JSON.stringify({ error: 'Missing gateway paymentId or signature.' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const signatureValid = await gateway.verifyCheckoutSignature({
        orderId: body.orderId,
        paymentId: body.paymentId,
        signature: body.signature,
      });

      if (!signatureValid) {
        await adminClient
          .from('payments')
          .update({
            payment_status: 'failed',
            rejection_reason: 'Invalid gateway cryptographic signature',
          })
          .eq('id', paymentRow.id)
          .in('payment_status', ['initiated', 'pending']);

        return new Response(
          JSON.stringify({ error: 'Payment signature verification failed.' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    const gwPaymentId = body.paymentId ?? paymentRow.gateway_payment_id ?? '';
    const trustedResult = await gateway.fetchTrustedPaymentStatus(
      gwPaymentId,
      body.orderId,
      Number(paymentRow.amount_paise)
    );

    if (!trustedResult.verified) {
      if (trustedResult.isPendingClarification) {
        await adminClient
          .from('payments')
          .update({
            payment_status: 'pending_verification',
            gateway_payment_id: gwPaymentId || null,
            gateway_payload: trustedResult.rawPayload,
          })
          .eq('id', paymentRow.id);

        await adminClient.rpc('sync_monthly_account_overall_status', {
          p_account_id: paymentRow.monthly_account_id,
        });

        await adminClient.rpc('_log_payment_notification', {
          p_student_id: paymentRow.student_id,
          p_event_type: 'payment_pending_verification',
          p_title: 'Gateway Confirmation Delayed',
          p_message: `Your payment (${body.orderId}) confirmation from ${gateway.providerName} is pending clarification (${trustedResult.gatewayStatus}). It will settle automatically on webhook arrival or via manual verification.`,
          p_reference_id: paymentRow.id,
          p_dedup_key: `pend_gw_${paymentRow.id}`,
          p_triggered_by: user.id,
          p_in_app_type: null,
        });

        return new Response(
          JSON.stringify({
            status: 'pending_verification',
            gatewayStatus: trustedResult.gatewayStatus,
          }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      await adminClient
        .from('payments')
        .update({
          payment_status: 'failed',
          gateway_payment_id: gwPaymentId || null,
          gateway_payload: trustedResult.rawPayload,
          rejection_reason: `Gateway reported non-captured status: ${trustedResult.gatewayStatus}`,
        })
        .eq('id', paymentRow.id)
        .in('payment_status', ['initiated', 'pending', 'pending_verification']);

      return new Response(
        JSON.stringify({
          error: `Payment was not captured by gateway (status: ${trustedResult.gatewayStatus}).`,
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { data: receipt, error: finalizeErr } = await adminClient.rpc(
      'finalize_verified_gateway_payment',
      {
        p_gateway_order_id: body.orderId,
        p_gateway_payment_id: gwPaymentId || body.orderId,
        p_gateway_signature: body.signature ?? null,
        p_gateway_payload: trustedResult.rawPayload,
      }
    );

    if (finalizeErr) {
      return new Response(
        JSON.stringify({ error: finalizeErr.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    await adminClient
      .from('payment_attempts')
      .update({ status: 'verified', resolved_at: new Date().toISOString() })
      .eq('payment_id', paymentRow.id);

    await adminClient.rpc('_log_payment_notification', {
      p_student_id: paymentRow.student_id,
      p_event_type: 'payment_successful',
      p_title: `Payment Successful — ${receipt?.receipt_number ?? ''}`,
      p_message: `Your online payment of ₹${Math.round(Number(paymentRow.amount_paise) / 100)} has been verified by Student-Run Mess Committee, BASEU. Receipt ${receipt?.receipt_number ?? ''} generated.`,
      p_reference_id: paymentRow.id,
      p_dedup_key: `ver_gw_${paymentRow.id}`,
      p_triggered_by: user.id,
      p_in_app_type: 'payment_verified',
    });

    const [{ data: studentProfile }, { data: settingsRow }] = await Promise.all([
      adminClient
        .from('profiles')
        .select('full_name, student_roll_no, university_email')
        .eq('id', paymentRow.student_id)
        .single(),
      adminClient
        .from('portal_settings')
        .select('email_notifications_enabled')
        .eq('id', 1)
        .single(),
    ]);

    if (studentProfile?.university_email && receipt) {
      await dispatchPaymentEmail({
        adminClient,
        studentId: paymentRow.student_id,
        recipientEmail: studentProfile.university_email,
        studentName: studentProfile.full_name,
        registrationNumber: studentProfile.student_roll_no ?? 'RESIDENT',
        eventType: 'payment_successful',
        subject: `Mess Fee Receipt ${receipt.receipt_number} — Student-Run Mess Committee, BASEU`,
        heading: 'Mess Fee Payment Confirmed',
        summaryHtml: `<p>Your online fee payment of <strong>₹${Math.round(Number(paymentRow.amount_paise) / 100)}</strong> has been verified.</p>
          <p>Receipt Number: <strong>${receipt.receipt_number}</strong><br/>Reference: ${receipt.transaction_reference}</p>`,
        summaryText: `Payment verified for ₹${Math.round(Number(paymentRow.amount_paise) / 100)}. Receipt ${receipt.receipt_number}.`,
        referenceId: paymentRow.id,
        dedupKey: `ver_gw_${paymentRow.id}`,
        emailEnabled: Boolean(settingsRow?.email_notifications_enabled),
      });
    }

    return new Response(
      JSON.stringify({ status: 'verified', receipt }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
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
