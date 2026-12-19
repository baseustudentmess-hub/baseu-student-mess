// Supabase Edge Function: addon-public-lookup
// Secure Order Retrieval for External Customers & Unlinked Public Orders.
// Validates non-predictable Order ID + hashed Access Code with rate limiting.
// Never exposes other customers' orders, phone numbers, or emails.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
};

async function sha256Hex(raw: string): Promise<string> {
  const buf = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(raw.trim().toUpperCase())
  );
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !serviceRoleKey) {
      return new Response(
        JSON.stringify({ error: 'Server Supabase configuration missing.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const body = (await req.json().catch(() => ({}))) as {
      orderId?: string;
      accessCode?: string;
    };

    const orderCode = String(body.orderId ?? '').trim().toUpperCase();
    const accessCode = String(body.accessCode ?? '').trim().toUpperCase();

    if (!orderCode || !accessCode) {
      return new Response(
        JSON.stringify({ error: 'Order ID and Access Code are required.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const clientIp =
      req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      req.headers.get('cf-connecting-ip') ||
      'unknown';
    const clientKey = (await sha256Hex(`${clientIp}`)).slice(0, 24);
    const windowStart = new Date(Date.now() - 15 * 60 * 1000).toISOString();

    const [{ count: ipFailures }, { count: orderFailures }] = await Promise.all([
      adminClient
        .from('addon_public_lookup_attempts')
        .select('id', { count: 'exact', head: true })
        .eq('client_key', clientKey)
        .eq('succeeded', false)
        .gte('attempted_at', windowStart),
      adminClient
        .from('addon_public_lookup_attempts')
        .select('id', { count: 'exact', head: true })
        .eq('order_code', orderCode)
        .eq('succeeded', false)
        .gte('attempted_at', windowStart),
    ]);

    if ((ipFailures ?? 0) >= 8 || (orderFailures ?? 0) >= 5) {
      return new Response(
        JSON.stringify({
          error:
            'Too many failed order lookup attempts. Please wait 15 minutes before retrying.',
        }),
        { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { data: resRow } = await adminClient
      .from('addon_reservations')
      .select(
        'id, reservation_code, payment_id, serving_date, collection_starts_at, collection_ends_at, total_amount_paise, status, customer_category, order_source, customer_name, customer_reg_no, identity_match_status, access_code_hash, created_at'
      )
      .eq('reservation_code', orderCode)
      .maybeSingle();

    const providedHash = await sha256Hex(accessCode);
    const storedHash = resRow?.access_code_hash ?? '';
    const isValid =
      Boolean(resRow) &&
      Boolean(storedHash) &&
      timingSafeEqualStr(providedHash, storedHash);

    await adminClient.from('addon_public_lookup_attempts').insert({
      client_key: clientKey,
      order_code: orderCode,
      succeeded: isValid,
    });

    if (!isValid || !resRow) {
      return new Response(
        JSON.stringify({ error: 'Invalid Order ID or Access Code.' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const [itemsRes, receiptRes, ticketsRes] = await Promise.all([
      adminClient
        .from('addon_reservation_items')
        .select('id, listing_id, dish_name, meal_category, portion_size, dietary_category, quantity, unit_price_paise, subtotal_paise')
        .eq('reservation_id', resRow.id),
      adminClient
        .from('addon_receipts')
        .select('id, receipt_number, committee_name, reservation_id, payment_id, holder_name, holder_roll_no, total_amount_paise, payment_reference, serving_date, collection_window, items_snapshot, issued_at')
        .eq('reservation_id', resRow.id)
        .maybeSingle(),
      adminClient
        .from('addon_qr_tickets')
        .select('id, ticket_code, qr_token, reservation_id, original_reservation_id, is_transferred_portion, items_summary, serving_date, collection_starts_at, collection_ends_at, status, collected_at, holder_name_snapshot, holder_reg_no_snapshot, created_at')
        .eq('reservation_id', resRow.id)
        .order('created_at', { ascending: false }),
    ]);

    const { access_code_hash: _omitted, ...safeReservation } = resRow;

    return new Response(
      JSON.stringify({
        reservation: {
          ...safeReservation,
          items: itemsRes.data ?? [],
        },
        receipt: receiptRes.data ?? null,
        tickets: ticketsRes.data ?? [],
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: err instanceof Error ? err.message : 'Unable to retrieve order.',
      }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
