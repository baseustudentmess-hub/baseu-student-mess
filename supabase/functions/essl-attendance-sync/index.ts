// Supabase Edge Function: essl-attendance-sync
// Supports TWO verified eSSL K21 Pro integration paths:
//   1. ADMS / iClock HTTP Push (GET / POST ?SN=<serial>&table=ATTLOG)
//      when device/gateway points Cloud Server URL here.
//   2. Authenticated Admin CSV/Batch Sync (Authorization: Bearer <admin-jwt>).
// Never fabricates attendance logs and deduplicates every punch via
// UNIQUE (device_sn, device_user_id, punch_timestamp).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-essl-secret',
};

function parseAdmsIstTimestamp(raw: string): string | null {
  const clean = raw.trim();
  if (!clean) return null;
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}$/.test(clean)) {
    return `${clean.replace(' ', 'T')}+05:30`;
  }
  const dt = new Date(clean);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const admsSecret = Deno.env.get('ESSL_ADMS_SHARED_SECRET');

    if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
      return new Response('Server configuration missing', { status: 500 });
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const url = new URL(req.url);
    const snParam = (url.searchParams.get('SN') ?? url.searchParams.get('sn') ?? '').trim();
    const tableParam = (url.searchParams.get('table') ?? '').trim().toUpperCase();

    // -----------------------------------------------------------------------
    // Path 1: eSSL K21 Pro ADMS Push Handshake (GET ?SN=...)
    // -----------------------------------------------------------------------
    if (req.method === 'GET' && snParam) {
      const { data: device } = await adminClient
        .from('attendance_devices')
        .select('id, serial_number, is_active')
        .eq('serial_number', snParam)
        .maybeSingle();

      if (!device || !device.is_active) {
        return new Response('ERR: Unregistered or inactive device', { status: 403 });
      }

      return new Response(
        `GET OPTION FROM: ${snParam}\nATTLOGStamp=0\nDelay=30\nRealtime=1\nEncrypt=0\nOK`,
        { status: 200, headers: { 'Content-Type': 'text/plain' } }
      );
    }

    // -----------------------------------------------------------------------
    // Path 2: eSSL K21 Pro ADMS Push Upload (POST ?SN=...&table=ATTLOG)
    // -----------------------------------------------------------------------
    if (req.method === 'POST' && snParam) {
      if (admsSecret) {
        const providedSecret = req.headers.get('x-essl-secret') ?? url.searchParams.get('token') ?? '';
        if (providedSecret !== admsSecret) {
          return new Response('ERR: Unauthorized ADMS push', { status: 401 });
        }
      }

      const { data: device } = await adminClient
        .from('attendance_devices')
        .select('id, serial_number, is_active')
        .eq('serial_number', snParam)
        .maybeSingle();

      if (!device || !device.is_active) {
        return new Response('ERR: Unregistered or inactive device', { status: 403 });
      }

      const rawBody = await req.text();
      if (tableParam && tableParam !== 'ATTLOG' && tableParam !== 'ICLOCK') {
        return new Response('OK', { status: 200, headers: { 'Content-Type': 'text/plain' } });
      }

      const lines = rawBody
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      const { data: runRow } = await adminClient
        .from('attendance_sync_runs')
        .insert({
          device_id: device.id,
          device_sn: snParam,
          sync_source: 'adms_push',
          status: 'success',
          total_records: lines.length,
        })
        .select('*')
        .single();

      let newCount = 0;
      let dupCount = 0;
      let conflictCount = 0;

      for (const line of lines) {
        const cols = line.split('\t').map((c) => c.trim());
        const pin = cols[0];
        const tsIso = parseAdmsIstTimestamp(cols[1] ?? '');
        if (!pin || !tsIso) continue;

        const { data: res } = await adminClient.rpc('reconcile_attendance_log_entry', {
          p_device_sn: snParam,
          p_device_user_id: pin,
          p_punch_timestamp: tsIso,
          p_verification_mode: cols[3] ?? 'fingerprint',
          p_punch_state: cols[2] ?? '0',
          p_sync_run_id: runRow?.id ?? null,
          p_raw_payload: { raw_line: line, adms_table: tableParam || 'ATTLOG' },
        });

        if (res?.is_duplicate) dupCount += 1;
        else newCount += 1;
        if (res?.conflict_adjusted) conflictCount += 1;
      }

      if (runRow?.id) {
        await adminClient
          .from('attendance_sync_runs')
          .update({
            new_records: newCount,
            duplicate_records: dupCount,
            reduction_conflicts_found: conflictCount,
          })
          .eq('id', runRow.id);
      }

      await adminClient
        .from('attendance_devices')
        .update({
          last_sync_at: new Date().toISOString(),
          last_sync_status: 'success',
          last_error: null,
        })
        .eq('id', device.id);

      return new Response(`OK:${lines.length}`, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      });
    }

    // -----------------------------------------------------------------------
    // Path 3: Authenticated Admin Batch / Bridge JSON Sync
    // -----------------------------------------------------------------------
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Missing Authorization header.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const callerClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
      error: authErr,
    } = await callerClient.auth.getUser();

    if (authErr || !user) {
      return new Response(JSON.stringify({ error: 'Invalid session.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const body = (await req.json()) as {
      deviceSn: string;
      syncSource?: 'csv_import' | 'lan_pull_bridge' | 'adms_push';
      logs?: Array<{
        device_user_id: string;
        punch_timestamp: string;
        verification_mode?: string;
        punch_state?: string;
      }>;
      offlineError?: string;
    };

    const { data: runResult, error: rpcErr } = await callerClient.rpc(
      'admin_sync_attendance_batch',
      {
        p_device_sn: body.deviceSn,
        p_sync_source: body.syncSource ?? 'csv_import',
        p_logs: body.logs ?? [],
        p_offline_error: body.offlineError ?? null,
      }
    );

    if (rpcErr) {
      return new Response(JSON.stringify({ error: rpcErr.message }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ run: runResult }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: err instanceof Error ? err.message : 'Attendance sync error.',
      }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
