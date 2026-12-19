// Supabase Edge Function: admin-onboard-student
// Deploy with: supabase functions deploy admin-onboard-student
//
// Security model:
// - Verifies caller JWT via Supabase Auth.
// - Verifies caller has role = 'admin' and account_status = 'active' in public.profiles.
// - Validates student email against portal_settings.approved_email_domains.
// - Uses SUPABASE_SERVICE_ROLE_KEY strictly server-side inside Deno runtime.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { getCorsHeaders } from '../_shared/cors.ts';

interface OnboardPayload {
  fullName: string;
  studentRollNo: string;
  universityEmail: string;
  hostelBlock?: string;
  program?: string;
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
        JSON.stringify({ error: 'Server environment is missing Supabase keys.' }),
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
      data: { user: callerUser },
      error: callerAuthError,
    } = await callerClient.auth.getUser();

    if (callerAuthError || !callerUser) {
      return new Response(
        JSON.stringify({ error: 'Invalid or expired session token.' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    const { data: callerProfile, error: profileErr } = await adminClient
      .from('profiles')
      .select('id, role, account_status')
      .eq('id', callerUser.id)
      .single();

    if (
      profileErr ||
      !callerProfile ||
      callerProfile.role !== 'admin' ||
      callerProfile.account_status !== 'active'
    ) {
      return new Response(
        JSON.stringify({
          error: 'Forbidden: active administrator role required.',
        }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const body = (await req.json()) as OnboardPayload;
    const fullName = (body.fullName ?? '').trim();
    const studentRollNo = (body.studentRollNo ?? '').trim().toUpperCase();
    const universityEmail = (body.universityEmail ?? '').trim().toLowerCase();
    const hostelBlock = (body.hostelBlock ?? '').trim() || null;
    const program = (body.program ?? '').trim() || null;

    if (fullName.length < 2 || studentRollNo.length < 3 || !universityEmail.includes('@')) {
      return new Response(
        JSON.stringify({
          error: 'Full name, roll number, and valid university email are required.',
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { data: settings } = await adminClient
      .from('portal_settings')
      .select('approved_email_domains')
      .eq('id', 1)
      .single();

    const approvedDomains: string[] = Array.isArray(settings?.approved_email_domains)
      ? settings.approved_email_domains.filter((d: string) => Boolean(d?.trim()))
      : [];
    const emailDomain = universityEmail.split('@')[1] ?? '';
    if (approvedDomains.length > 0 && !approvedDomains.includes(emailDomain)) {
      return new Response(
        JSON.stringify({
          error: `Email domain @${emailDomain} is not in approved university domains (${approvedDomains.join(', ')}).`,
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { data: inviteData, error: inviteError } =
      await adminClient.auth.admin.inviteUserByEmail(universityEmail, {
        data: {
          full_name: fullName,
          student_roll_no: studentRollNo,
        },
      });

    if (inviteError || !inviteData.user) {
      return new Response(
        JSON.stringify({
          error: inviteError?.message ?? 'Failed to invite student in Auth.',
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const newUserId = inviteData.user.id;

    const { error: insertProfileErr } = await adminClient.from('profiles').insert({
      id: newUserId,
      full_name: fullName,
      student_roll_no: studentRollNo,
      university_email: universityEmail,
      hostel_block: hostelBlock,
      program,
      role: 'student',
      account_status: 'invited',
    });

    if (insertProfileErr) {
      await adminClient.auth.admin.deleteUser(newUserId);
      return new Response(
        JSON.stringify({ error: insertProfileErr.message }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Initialize current IST month ledger
    const nowIst = new Date(
      new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })
    );
    const billingMonth = `${nowIst.getFullYear()}-${String(
      nowIst.getMonth() + 1
    ).padStart(2, '0')}-01`;

    await adminClient.rpc('ensure_student_monthly_account', {
      p_student_id: newUserId,
      p_billing_month: billingMonth,
    });

    await adminClient.from('admin_audit_logs').insert({
      acting_admin_id: callerUser.id,
      action: 'onboard_student',
      target_table: 'profiles',
      target_id: newUserId,
      metadata: {
        student_roll_no: studentRollNo,
        university_email: universityEmail,
      },
    });

    return new Response(
      JSON.stringify({
        ok: true,
        studentId: newUserId,
        universityEmail,
        studentRollNo,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: err instanceof Error ? err.message : 'Unexpected server error',
      }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
