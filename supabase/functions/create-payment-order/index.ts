// Supabase Edge Function: create-payment-order
// Creates provider-independent online checkout orders or provider-backed Dynamic UPI QR
// strictly from server-side monthly_accounts component balances (never trusting frontend amounts).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { getCorsHeaders } from '../_shared/cors.ts';
import {
  getPaymentGatewayAdapter,
  isProviderCheckoutSupported,
} from '../_shared/gateway.ts';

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
        JSON.stringify({ error: 'Server Supabase configuration is missing.' }),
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

    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    const { data: profile } = await adminClient
      .from('profiles')
      .select('id, full_name, student_roll_no, university_email, mobile_number, role, account_status, batch_id')
      .eq('id', user.id)
      .single();

    if (!profile || profile.role !== 'student' || profile.account_status !== 'active') {
      return new Response(
        JSON.stringify({ error: 'Only active student accounts can initiate fee payments.' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const {
      monthlyAccountId,
      paymentComponent = 'both',
      channel = 'checkout',
    } = (await req.json()) as {
      monthlyAccountId: string;
      paymentComponent?: 'fixed_only' | 'wallet_only' | 'both';
      channel?: 'checkout' | 'dynamic_qr';
    };

    if (!monthlyAccountId) {
      return new Response(
        JSON.stringify({ error: 'monthlyAccountId is required.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    if (!['fixed_only', 'wallet_only', 'both'].includes(paymentComponent)) {
      return new Response(
        JSON.stringify({ error: 'Invalid paymentComponent. Must be fixed_only, wallet_only, or both.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { data: settings } = await adminClient
      .from('portal_settings')
      .select('payment_gateway_mode, payment_gateway_provider, gateway_enabled, component_method_rules')
      .eq('id', 1)
      .single();

    if (settings?.gateway_enabled === false) {
      return new Response(
        JSON.stringify({
          error: 'Payment Gateway payments are currently disabled by the Super Admin.',
          code: 'GATEWAY_DISABLED_BY_ADMIN',
        }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const compRules = (settings?.component_method_rules ?? {}) as Record<string, { gateway?: boolean }>;
    if (compRules[paymentComponent]?.gateway === false) {
      return new Response(
        JSON.stringify({
          error: 'Payment Gateway is disabled for the selected fee category.',
          code: 'GATEWAY_DISABLED_FOR_COMPONENT',
        }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const mode = settings?.payment_gateway_mode ?? 'unconfigured';
    if (mode === 'unconfigured') {
      return new Response(
        JSON.stringify({
          error:
            'Online payment gateway is not enabled yet. Configure gateway merchant keys and enable Sandbox mode in Admin Finance Settings.',
          code: 'GATEWAY_UNCONFIGURED',
        }),
        { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const gatewayProvider = settings?.payment_gateway_provider ?? 'razorpay';
    if (!isProviderCheckoutSupported(gatewayProvider)) {
      return new Response(
        JSON.stringify({
          error: `Payment provider "${gatewayProvider}" is disabled until its full checkout and verification flow is implemented.`,
          code: 'GATEWAY_PROVIDER_UNSUPPORTED',
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const gateway = getPaymentGatewayAdapter(gatewayProvider);
    if (!gateway.isConfigured()) {
      return new Response(
        JSON.stringify({
          error: `Gateway credentials missing on server (${gateway.providerName}): ${gateway.missingEnvKeys().join(', ')}`,
          code: 'GATEWAY_SECRETS_MISSING',
        }),
        { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { data: account, error: acctErr } = await adminClient
      .from('monthly_accounts')
      .select('*')
      .eq('id', monthlyAccountId)
      .eq('student_id', user.id)
      .single();

    if (acctErr || !account) {
      return new Response(
        JSON.stringify({ error: 'Monthly billing account not found.' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Prevent initiating overlapping active unresolved attempts for the same component
    const { data: existingUnresolved } = await adminClient
      .from('payments')
      .select('id, payment_status, payment_component, gateway_order_id, attempt_reference, amount_paise')
      .eq('student_id', user.id)
      .eq('monthly_account_id', account.id)
      .in('payment_status', ['initiated', 'pending', 'pending_verification']);

    const overlapping = (existingUnresolved ?? []).find(
      (row) =>
        paymentComponent === 'both' ||
        row.payment_component === 'both' ||
        row.payment_component === paymentComponent
    );

    if (overlapping) {
      return new Response(
        JSON.stringify({
          error:
            overlapping.payment_status === 'pending_verification'
              ? 'An earlier payment is already Pending Verification for this component.'
              : `An earlier payment attempt (${overlapping.attempt_reference ?? overlapping.gateway_order_id}) is unresolved. Cancel or verify it before starting another.`,
          code: 'UNRESOLVED_ATTEMPT_EXISTS',
          existingPaymentId: overlapping.id,
        }),
        { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Compute exact server-side component breakdown & eligibility
    const { data: partsData, error: partsErr } = await adminClient.rpc(
      'compute_component_payable_by_account',
      {
        p_account_id: account.id,
        p_component: paymentComponent,
      }
    );

    const partsRow = Array.isArray(partsData) ? partsData[0] : partsData;
    if (partsErr || !partsRow) {
      return new Response(
        JSON.stringify({
          error: partsErr?.message ?? 'Selected payment component is not eligible for payment.',
        }),
        { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const fixedPartPaise = Number(partsRow.fixed_part_paise ?? 0);
    const walletPartPaise = Number(partsRow.wallet_part_paise ?? 0);
    const amountPaise = Number(partsRow.total_part_paise ?? 0);
    const attemptReference = `BASEU-${account.billing_month.replace(/-/g, '').slice(0, 6)}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

    const batchName =
      profile.batch_id
        ? (
            await adminClient
              .from('batches')
              .select('name')
              .eq('id', profile.batch_id)
              .maybeSingle()
          ).data?.name ?? null
        : null;

    if (channel === 'dynamic_qr') {
      if (!gateway.createDynamicUpiQr) {
        return new Response(
          JSON.stringify({
            error: `Provider ${gateway.providerName} does not have Dynamic QR API enabled.`,
            code: 'DYNAMIC_QR_UNSUPPORTED',
          }),
          { status: 501, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const qr = await gateway.createDynamicUpiQr({
        amountPaise,
        attemptReference,
        description: `Student-Run Mess Committee, BASEU (${account.billing_month})`,
        studentId: user.id,
        monthlyAccountId: account.id,
      });

      const { data: paymentRow, error: insertErr } = await adminClient
        .from('payments')
        .insert({
          student_id: user.id,
          monthly_account_id: account.id,
          amount_paise: amountPaise,
          payment_component: paymentComponent,
          fixed_component_paise: fixedPartPaise,
          wallet_component_paise: walletPartPaise,
          payment_method: 'dynamic_upi_qr',
          payment_channel_method: 'gateway',
          payment_source_label: 'Payment Gateway (Dynamic QR)',
          batch_id_snapshot: profile.batch_id ?? null,
          batch_name_snapshot: batchName,
          gateway_provider: qr.provider,
          attempt_reference: attemptReference,
          payment_reference: attemptReference,
          dynamic_qr_id: qr.qrId,
          dynamic_qr_url: qr.imageUrl,
          dynamic_qr_payload: qr.qrPayload,
          dynamic_qr_expires_at: qr.expiresAt,
          gateway_payload: qr.rawPayload,
          payment_status: 'initiated',
        })
        .select('*')
        .single();

      if (insertErr || !paymentRow) {
        return new Response(
          JSON.stringify({ error: insertErr?.message ?? 'Could not persist dynamic QR payment.' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      await adminClient.from('payment_attempts').insert({
        payment_id: paymentRow.id,
        student_id: user.id,
        monthly_account_id: account.id,
        payment_component: paymentComponent,
        attempt_reference: attemptReference,
        method: 'dynamic_upi_qr',
        provider: qr.provider,
        amount_paise: amountPaise,
        provider_attempt_id: qr.qrId,
        qr_payload: qr.qrPayload,
        qr_image_url: qr.imageUrl,
        status: 'initiated',
        expires_at: qr.expiresAt,
      });

      return new Response(
        JSON.stringify({
          channel: 'dynamic_qr',
          paymentId: paymentRow.id,
          attemptReference,
          qrId: qr.qrId,
          qrImageUrl: qr.imageUrl,
          qrPayload: qr.qrPayload,
          expiresAt: qr.expiresAt,
          amountPaise,
          provider: qr.provider,
          mode,
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const order = await gateway.createOrder({
      amountPaise,
      currency: 'INR',
      receiptRef: attemptReference.slice(0, 40),
      notes: {
        committee: 'Student-Run Mess Committee, BASEU',
        student_id: user.id,
        monthly_account_id: account.id,
        billing_month: account.billing_month,
        payment_component: paymentComponent,
        student_roll_no: profile.student_roll_no ?? '',
      },
      customer: {
        id: user.id,
        name: profile.full_name,
        email: profile.university_email,
        phone: profile.mobile_number,
      },
    });

    const methodByProvider =
      order.provider === 'cashfree'
        ? 'cashfree_online'
        : order.provider === 'payu'
        ? 'payu_online'
        : 'razorpay_online';

    const { data: paymentRow, error: insertErr } = await adminClient
      .from('payments')
      .insert({
        student_id: user.id,
        monthly_account_id: account.id,
        amount_paise: amountPaise,
        payment_component: paymentComponent,
        fixed_component_paise: fixedPartPaise,
        wallet_component_paise: walletPartPaise,
        payment_method: methodByProvider,
        payment_channel_method: 'gateway',
        payment_source_label: 'Payment Gateway',
        batch_id_snapshot: profile.batch_id ?? null,
        batch_name_snapshot: batchName,
        gateway_provider: order.provider,
        gateway_order_id: order.orderId,
        attempt_reference: attemptReference,
        payment_reference: attemptReference,
        gateway_payload: order.rawPayload,
        payment_status: 'initiated',
      })
      .select('*')
      .single();

    if (insertErr || !paymentRow) {
      return new Response(
        JSON.stringify({ error: insertErr?.message ?? 'Could not persist payment order.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    await adminClient.from('payment_attempts').insert({
      payment_id: paymentRow.id,
      student_id: user.id,
      monthly_account_id: account.id,
      payment_component: paymentComponent,
      attempt_reference: attemptReference,
      method: methodByProvider,
      provider: order.provider,
      amount_paise: amountPaise,
      provider_attempt_id: order.orderId,
      status: 'initiated',
    });

    return new Response(
      JSON.stringify({
        channel: 'checkout',
        paymentId: paymentRow.id,
        attemptReference,
        orderId: order.orderId,
        amountPaise: order.amountPaise,
        currency: order.currency,
        keyId: order.publicKeyId,
        paymentSessionId: order.paymentSessionId,
        provider: order.provider,
        mode,
        prefill: {
          name: profile.full_name,
          email: profile.university_email,
        },
        notes: {
          committee: 'Student-Run Mess Committee, BASEU',
          billingMonth: account.billing_month,
          studentRollNo: profile.student_roll_no ?? '',
          paymentComponent,
        },
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: err instanceof Error ? err.message : 'Unexpected server error creating payment order.',
      }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
