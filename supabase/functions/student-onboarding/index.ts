// Supabase Edge Function: student-onboarding
// Handles public/token-verified student registration, email verification,
// invitation acceptance, correction resubmission, and single-use account activation.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  dispatchOnboardingEmail,
  generateSecureToken,
  sha256Hex,
} from '../_shared/email.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function getAppOrigin(req: Request, bodyOrigin?: string): string {
  const configured = Deno.env.get('PORTAL_APP_URL')?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  const origin = bodyOrigin?.trim() || req.headers.get('origin') || '';
  return origin.replace(/\/+$/, '');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse(
        { error: 'Server Supabase configuration is missing.' },
        500
      );
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action ?? '');
    const appOrigin = getAppOrigin(
      req,
      typeof body.appOrigin === 'string' ? body.appOrigin : undefined
    );
    const clientIp =
      req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';

    const { data: settings } = await adminClient
      .from('portal_settings')
      .select('approved_email_domains, activation_expiry_hours, invitation_expiry_days')
      .eq('id', 1)
      .single();

    const approvedDomains: string[] = settings?.approved_email_domains ?? ['base.ac.in'];

    // ------------------------------------------------------------------------
    // 1. Self-Registration (no password created at this stage)
    // ------------------------------------------------------------------------
    if (action === 'register') {
      const fullName = String(body.fullName ?? '').trim();
      const registrationNumber = String(body.registrationNumber ?? '')
        .trim()
        .toUpperCase();
      const universityEmail = String(body.universityEmail ?? '')
        .trim()
        .toLowerCase();
      const programme = String(body.programme ?? '').trim();
      const academicYear = String(body.academicYear ?? '').trim();
      const mobileNumber = String(body.mobileNumber ?? '').trim() || null;

      if (
        fullName.length < 2 ||
        registrationNumber.length < 3 ||
        !universityEmail.includes('@') ||
        programme.length < 2 ||
        academicYear.length < 1
      ) {
        return jsonResponse(
          { error: 'All required registration fields must be completed.' },
          400
        );
      }

      const { data: allowedIp } = await adminClient.rpc(
        'consume_onboarding_rate_limit',
        {
          p_action_type: 'self_register_ip',
          p_rate_key: clientIp,
          p_max_attempts: 10,
          p_window_minutes: 15,
        }
      );
      if (allowedIp === false) {
        return jsonResponse(
          {
            error:
              'Too many registration attempts from this network. Please wait 15 minutes and try again.',
          },
          429
        );
      }

      const emailDomain = universityEmail.split('@')[1] ?? '';
      if (!approvedDomains.includes(emailDomain)) {
        return jsonResponse(
          {
            error: `Only approved university email domains (@${approvedDomains.join(
              ' or @'
            )}) are permitted.`,
          },
          400
        );
      }

      // Check existing profiles and active registration requests for duplicates
      const [{ data: existingProfile }, { data: existingReq }] =
        await Promise.all([
          adminClient
            .from('profiles')
            .select('id, student_roll_no, university_email')
            .or(
              `university_email.eq.${universityEmail},student_roll_no.eq.${registrationNumber}`
            )
            .limit(1)
            .maybeSingle(),
          adminClient
            .from('student_registration_requests')
            .select('id, status, registration_number, university_email')
            .neq('status', 'rejected')
            .or(
              `university_email.eq.${universityEmail},registration_number.eq.${registrationNumber}`
            )
            .limit(1)
            .maybeSingle(),
        ]);

      if (existingProfile) {
        return jsonResponse(
          {
            error:
              'An account already exists with this university email or registration number.',
          },
          409
        );
      }

      if (existingReq) {
        return jsonResponse(
          {
            error:
              existingReq.registration_number === registrationNumber
                ? 'A registration request with this registration number is already in progress.'
                : 'A registration request with this university email is already in progress.',
          },
          409
        );
      }

      const rawVerifyToken = generateSecureToken();
      const verifyHash = await sha256Hex(rawVerifyToken);
      const verifyExpiresAt = new Date(
        Date.now() + 24 * 60 * 60 * 1000
      ).toISOString();

      const { data: created, error: insertErr } = await adminClient
        .from('student_registration_requests')
        .insert({
          full_name: fullName,
          registration_number: registrationNumber,
          university_email: universityEmail,
          programme,
          academic_year: academicYear,
          mobile_number: mobileNumber,
          registration_method: 'self_registration',
          status: 'pending_email_verification',
          email_verification_token_hash: verifyHash,
          email_verification_expires_at: verifyExpiresAt,
        })
        .select('id, status, full_name, registration_number, university_email')
        .single();

      if (insertErr || !created) {
        if (insertErr?.code === '23505') {
          return jsonResponse(
            {
              error:
                'Duplicate registration request: registration number or email is already registered.',
            },
            409
          );
        }
        return jsonResponse(
          { error: insertErr?.message ?? 'Could not create registration.' },
          400
        );
      }

      await adminClient.from('registration_status_history').insert({
        request_id: created.id,
        previous_status: null,
        new_status: 'pending_email_verification',
        actor_type: 'student',
        note: 'Self-registration submitted; awaiting email verification.',
      });

      const verifyUrl = `${appOrigin}/verify-email?token=${rawVerifyToken}`;
      const emailDelivery = await dispatchOnboardingEmail({
        adminClient,
        recipientEmail: universityEmail,
        templateName: 'email_verification',
        relatedEntityId: created.id,
        vars: {
          studentName: fullName,
          registrationNumber,
          actionUrl: verifyUrl,
          expiryHoursOrDays: '24 hours',
        },
      });

      return jsonResponse({
        ok: true,
        requestId: created.id,
        status: created.status,
        emailDelivery,
      });
    }

    // ------------------------------------------------------------------------
    // 2. Resend Verification Email (Rate-limited)
    // ------------------------------------------------------------------------
    if (action === 'resend_verification') {
      const universityEmail = String(body.universityEmail ?? '')
        .trim()
        .toLowerCase();

      const { data: allowed } = await adminClient.rpc(
        'consume_onboarding_rate_limit',
        {
          p_action_type: 'resend_verify',
          p_rate_key: universityEmail || clientIp,
          p_max_attempts: 3,
          p_window_minutes: 15,
        }
      );
      if (allowed === false) {
        return jsonResponse(
          { error: 'Please wait before requesting another verification email.' },
          429
        );
      }

      const { data: reqRow } = await adminClient
        .from('student_registration_requests')
        .select('*')
        .eq('university_email', universityEmail)
        .eq('status', 'pending_email_verification')
        .maybeSingle();

      if (!reqRow) {
        return jsonResponse(
          {
            error:
              'No pending verification application was found for this university email.',
          },
          404
        );
      }

      const rawToken = generateSecureToken();
      const tokenHash = await sha256Hex(rawToken);
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

      await adminClient
        .from('student_registration_requests')
        .update({
          email_verification_token_hash: tokenHash,
          email_verification_expires_at: expiresAt,
        })
        .eq('id', reqRow.id);

      const emailDelivery = await dispatchOnboardingEmail({
        adminClient,
        recipientEmail: reqRow.university_email,
        templateName: 'email_verification',
        relatedEntityId: reqRow.id,
        vars: {
          studentName: reqRow.full_name,
          registrationNumber: reqRow.registration_number,
          actionUrl: `${appOrigin}/verify-email?token=${rawToken}`,
          expiryHoursOrDays: '24 hours',
        },
      });

      return jsonResponse({ ok: true, emailDelivery });
    }

    // ------------------------------------------------------------------------
    // 3. Verify Email Token -> pending_admin_approval
    // ------------------------------------------------------------------------
    if (action === 'verify_email') {
      const rawToken = String(body.token ?? '').trim();
      if (!rawToken) {
        return jsonResponse({ error: 'Verification token is missing.' }, 400);
      }

      const tokenHash = await sha256Hex(rawToken);
      const { data: reqRow } = await adminClient
        .from('student_registration_requests')
        .select('*')
        .eq('email_verification_token_hash', tokenHash)
        .maybeSingle();

      if (!reqRow) {
        return jsonResponse(
          { error: 'This email verification link is invalid or already used.' },
          400
        );
      }

      if (
        reqRow.email_verification_expires_at &&
        new Date(reqRow.email_verification_expires_at).getTime() < Date.now()
      ) {
        return jsonResponse(
          {
            error:
              'This verification link has expired. Request a new verification email from the login screen.',
          },
          410
        );
      }

      if (reqRow.status !== 'pending_email_verification') {
        return jsonResponse(
          { error: 'Email has already been verified for this application.' },
          409
        );
      }

      const { error: updErr } = await adminClient
        .from('student_registration_requests')
        .update({
          status: 'pending_admin_approval',
          email_verified_at: new Date().toISOString(),
          email_verification_token_hash: null,
          email_verification_expires_at: null,
        })
        .eq('id', reqRow.id)
        .eq('status', 'pending_email_verification');

      if (updErr) {
        return jsonResponse({ error: updErr.message }, 400);
      }

      await adminClient.from('registration_status_history').insert({
        request_id: reqRow.id,
        previous_status: 'pending_email_verification',
        new_status: 'pending_admin_approval',
        actor_type: 'student',
        note: 'University email verified; moved to committee approval queue.',
      });

      const emailDelivery = await dispatchOnboardingEmail({
        adminClient,
        recipientEmail: reqRow.university_email,
        templateName: 'registration_submitted',
        relatedEntityId: reqRow.id,
        vars: {
          studentName: reqRow.full_name,
          registrationNumber: reqRow.registration_number,
        },
      });

      return jsonResponse({
        ok: true,
        status: 'pending_admin_approval',
        studentName: reqRow.full_name,
        registrationNumber: reqRow.registration_number,
        emailDelivery,
      });
    }

    // ------------------------------------------------------------------------
    // 4. Validate Invitation Token
    // ------------------------------------------------------------------------
    if (action === 'validate_invitation') {
      const rawToken = String(body.token ?? '').trim();
      if (!rawToken) {
        return jsonResponse({ error: 'Invitation token is required.' }, 400);
      }

      const tokenHash = await sha256Hex(rawToken);
      const { data: inv } = await adminClient
        .from('student_invitations')
        .select('*')
        .eq('invitation_token_hash', tokenHash)
        .maybeSingle();

      if (!inv) {
        return jsonResponse({ error: 'Invalid invitation link.' }, 404);
      }

      if (inv.status === 'cancelled') {
        return jsonResponse(
          { error: 'This invitation was cancelled by the Mess Office.' },
          410
        );
      }

      if (inv.status === 'accepted') {
        return jsonResponse(
          { error: 'This invitation has already been accepted.' },
          409
        );
      }

      if (
        inv.status === 'expired' ||
        new Date(inv.expires_at).getTime() < Date.now()
      ) {
        if (inv.status === 'pending') {
          await adminClient
            .from('student_invitations')
            .update({ status: 'expired' })
            .eq('id', inv.id);

          await dispatchOnboardingEmail({
            adminClient,
            recipientEmail: inv.university_email,
            templateName: 'invitation_expired',
            relatedEntityId: inv.id,
            vars: {
              studentName: inv.student_name,
              registrationNumber: inv.registration_number,
            },
          });
        }
        return jsonResponse(
          {
            error:
              'This invitation has expired. Please ask the Mess Office to resend your invitation.',
          },
          410
        );
      }

      return jsonResponse({
        ok: true,
        invitation: {
          studentName: inv.student_name,
          registrationNumber: inv.registration_number,
          universityEmail: inv.university_email,
          programme: inv.programme ?? '',
          academicYear: inv.academic_year ?? '',
          expiresAt: inv.expires_at,
        },
      });
    }

    // ------------------------------------------------------------------------
    // 5. Accept Invitation -> Creates registration request & triggers email verification
    // ------------------------------------------------------------------------
    if (action === 'accept_invitation') {
      const rawToken = String(body.token ?? '').trim();
      const programme = String(body.programme ?? '').trim();
      const academicYear = String(body.academicYear ?? '').trim();
      const mobileNumber = String(body.mobileNumber ?? '').trim() || null;

      if (!rawToken || programme.length < 2 || academicYear.length < 1) {
        return jsonResponse(
          { error: 'Invitation token, programme, and academic year are required.' },
          400
        );
      }

      const tokenHash = await sha256Hex(rawToken);
      const { data: inv } = await adminClient
        .from('student_invitations')
        .select('*')
        .eq('invitation_token_hash', tokenHash)
        .maybeSingle();

      if (!inv || inv.status !== 'pending') {
        return jsonResponse(
          { error: 'This invitation is no longer active.' },
          400
        );
      }

      if (new Date(inv.expires_at).getTime() < Date.now()) {
        await adminClient
          .from('student_invitations')
          .update({ status: 'expired' })
          .eq('id', inv.id);
        return jsonResponse({ error: 'This invitation has expired.' }, 410);
      }

      const rawVerifyToken = generateSecureToken();
      const verifyHash = await sha256Hex(rawVerifyToken);
      const verifyExpiresAt = new Date(
        Date.now() + 24 * 60 * 60 * 1000
      ).toISOString();

      const { data: reqCreated, error: reqErr } = await adminClient
        .from('student_registration_requests')
        .insert({
          full_name: inv.student_name,
          registration_number: inv.registration_number,
          university_email: inv.university_email,
          programme,
          academic_year: academicYear,
          mobile_number: mobileNumber,
          registration_method: 'admin_invitation',
          invitation_id: inv.id,
          status: 'pending_email_verification',
          email_verification_token_hash: verifyHash,
          email_verification_expires_at: verifyExpiresAt,
        })
        .select('id, status')
        .single();

      if (reqErr || !reqCreated) {
        return jsonResponse(
          {
            error:
              reqErr?.code === '23505'
                ? 'A registration application already exists for this student.'
                : reqErr?.message ?? 'Could not accept invitation.',
          },
          409
        );
      }

      await adminClient
        .from('student_invitations')
        .update({
          status: 'accepted',
          accepted_at: new Date().toISOString(),
        })
        .eq('id', inv.id);

      await adminClient.from('registration_status_history').insert({
        request_id: reqCreated.id,
        previous_status: null,
        new_status: 'pending_email_verification',
        actor_type: 'student',
        note: 'Invitation accepted; awaiting email verification before committee approval.',
      });

      const emailDelivery = await dispatchOnboardingEmail({
        adminClient,
        recipientEmail: inv.university_email,
        templateName: 'email_verification',
        relatedEntityId: reqCreated.id,
        vars: {
          studentName: inv.student_name,
          registrationNumber: inv.registration_number,
          actionUrl: `${appOrigin}/verify-email?token=${rawVerifyToken}`,
          expiryHoursOrDays: '24 hours',
        },
      });

      return jsonResponse({
        ok: true,
        requestId: reqCreated.id,
        status: reqCreated.status,
        emailDelivery,
      });
    }

    // ------------------------------------------------------------------------
    // 6. Validate / Submit Correction Application
    // ------------------------------------------------------------------------
    if (action === 'validate_correction') {
      const rawToken = String(body.token ?? '').trim();
      const tokenHash = await sha256Hex(rawToken);
      const { data: reqRow } = await adminClient
        .from('student_registration_requests')
        .select(
          'id, full_name, registration_number, university_email, programme, academic_year, mobile_number, status, correction_message, correction_expires_at'
        )
        .eq('correction_token_hash', tokenHash)
        .maybeSingle();

      if (!reqRow || reqRow.status !== 'correction_requested') {
        return jsonResponse(
          { error: 'Correction link is invalid or already submitted.' },
          404
        );
      }

      if (
        reqRow.correction_expires_at &&
        new Date(reqRow.correction_expires_at).getTime() < Date.now()
      ) {
        return jsonResponse({ error: 'Correction link has expired.' }, 410);
      }

      return jsonResponse({ ok: true, application: reqRow });
    }

    if (action === 'submit_correction') {
      const rawToken = String(body.token ?? '').trim();
      const fullName = String(body.fullName ?? '').trim();
      const registrationNumber = String(body.registrationNumber ?? '')
        .trim()
        .toUpperCase();
      const programme = String(body.programme ?? '').trim();
      const academicYear = String(body.academicYear ?? '').trim();
      const mobileNumber = String(body.mobileNumber ?? '').trim() || null;

      if (
        !rawToken ||
        fullName.length < 2 ||
        registrationNumber.length < 3 ||
        programme.length < 2 ||
        academicYear.length < 1
      ) {
        return jsonResponse(
          { error: 'All required application details must be valid.' },
          400
        );
      }

      const tokenHash = await sha256Hex(rawToken);
      const { data: reqRow } = await adminClient
        .from('student_registration_requests')
        .select('*')
        .eq('correction_token_hash', tokenHash)
        .maybeSingle();

      if (!reqRow || reqRow.status !== 'correction_requested') {
        return jsonResponse(
          { error: 'Correction link is invalid or no longer active.' },
          400
        );
      }

      if (
        reqRow.correction_expires_at &&
        new Date(reqRow.correction_expires_at).getTime() < Date.now()
      ) {
        return jsonResponse({ error: 'Correction link has expired.' }, 410);
      }

      const { error: updErr } = await adminClient
        .from('student_registration_requests')
        .update({
          full_name: fullName,
          registration_number: registrationNumber,
          programme,
          academic_year: academicYear,
          mobile_number: mobileNumber,
          status: 'pending_admin_approval',
          correction_token_hash: null,
          correction_expires_at: null,
        })
        .eq('id', reqRow.id)
        .eq('status', 'correction_requested');

      if (updErr) {
        return jsonResponse(
          {
            error:
              updErr.code === '23505'
                ? 'That registration number is already linked to another application.'
                : updErr.message,
          },
          409
        );
      }

      await adminClient.from('registration_status_history').insert({
        request_id: reqRow.id,
        previous_status: 'correction_requested',
        new_status: 'pending_admin_approval',
        actor_type: 'student',
        note: 'Student updated application details; returned to pending approval queue.',
      });

      return jsonResponse({ ok: true, status: 'pending_admin_approval' });
    }

    // ------------------------------------------------------------------------
    // 7. Validate Activation Token & Activate Approved Account
    // ------------------------------------------------------------------------
    if (action === 'validate_activation') {
      const rawToken = String(body.token ?? '').trim();
      if (!rawToken) {
        return jsonResponse({ error: 'Activation token is missing.' }, 400);
      }

      const tokenHash = await sha256Hex(rawToken);
      const { data: reqRow } = await adminClient
        .from('student_registration_requests')
        .select(
          'id, full_name, registration_number, university_email, status, activation_expires_at'
        )
        .eq('activation_token_hash', tokenHash)
        .maybeSingle();

      if (!reqRow || reqRow.status !== 'approved_pending_activation') {
        return jsonResponse(
          {
            error:
              'This activation link is invalid, already used, or the application is not approved.',
          },
          404
        );
      }

      if (
        reqRow.activation_expires_at &&
        new Date(reqRow.activation_expires_at).getTime() < Date.now()
      ) {
        return jsonResponse(
          {
            error:
              'This activation link has expired. Contact the Mess Office to regenerate your activation link.',
          },
          410
        );
      }

      return jsonResponse({
        ok: true,
        applicant: {
          fullName: reqRow.full_name,
          registrationNumber: reqRow.registration_number,
          universityEmail: reqRow.university_email,
          expiresAt: reqRow.activation_expires_at,
        },
      });
    }

    if (action === 'activate_account') {
      const rawToken = String(body.token ?? '').trim();
      const password = String(body.password ?? '');

      if (!rawToken || password.length < 8) {
        return jsonResponse(
          {
            error:
              'Valid activation token and a password of at least 8 characters are required.',
          },
          400
        );
      }

      const tokenHash = await sha256Hex(rawToken);
      const { data: reqRow } = await adminClient
        .from('student_registration_requests')
        .select('*')
        .eq('activation_token_hash', tokenHash)
        .maybeSingle();

      if (!reqRow) {
        return jsonResponse(
          { error: 'Activation link is invalid or has already been used.' },
          400
        );
      }

      if (reqRow.status !== 'approved_pending_activation') {
        return jsonResponse(
          {
            error:
              reqRow.status === 'rejected'
                ? 'Rejected applications cannot activate an account.'
                : 'This account has already been activated.',
          },
          409
        );
      }

      if (!reqRow.verification_confirmed) {
        return jsonResponse(
          { error: 'Manual registration verification has not been confirmed.' },
          403
        );
      }

      if (
        reqRow.activation_expires_at &&
        new Date(reqRow.activation_expires_at).getTime() < Date.now()
      ) {
        return jsonResponse(
          {
            error:
              'This activation link has expired. Ask the Mess Office to regenerate a new link.',
          },
          410
        );
      }

      // Create Supabase Auth user with email_confirm: true
      const { data: authData, error: authErr } =
        await adminClient.auth.admin.createUser({
          email: reqRow.university_email,
          password,
          email_confirm: true,
          user_metadata: {
            full_name: reqRow.full_name,
            student_roll_no: reqRow.registration_number,
          },
        });

      if (authErr || !authData.user) {
        return jsonResponse(
          {
            error:
              authErr?.message ?? 'Could not create authenticated student account.',
          },
          400
        );
      }

      const newUserId = authData.user.id;

      const { error: profileErr } = await adminClient.from('profiles').insert({
        id: newUserId,
        full_name: reqRow.full_name,
        student_roll_no: reqRow.registration_number,
        university_email: reqRow.university_email,
        program: reqRow.programme,
        academic_year: reqRow.academic_year,
        mobile_number: reqRow.mobile_number,
        role: 'student',
        account_status: 'active',
        must_change_password: false,
      });

      if (profileErr) {
        await adminClient.auth.admin.deleteUser(newUserId);
        return jsonResponse({ error: profileErr.message }, 400);
      }

      // Initialize current IST month ledger idempotently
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

      // Single-use invalidation: clear activation_token_hash and mark active
      await adminClient
        .from('student_registration_requests')
        .update({
          status: 'active',
          activation_token_hash: null,
          activation_expires_at: null,
          activated_at: new Date().toISOString(),
          user_id: newUserId,
        })
        .eq('id', reqRow.id);

      await adminClient.from('registration_status_history').insert({
        request_id: reqRow.id,
        previous_status: 'approved_pending_activation',
        new_status: 'active',
        actor_type: 'student',
        note: 'Student set password via single-use activation link; account is active.',
      });

      const emailDelivery = await dispatchOnboardingEmail({
        adminClient,
        recipientEmail: reqRow.university_email,
        templateName: 'account_activated',
        relatedEntityId: reqRow.id,
        vars: {
          studentName: reqRow.full_name,
          registrationNumber: reqRow.registration_number,
          actionUrl: `${appOrigin}/`,
        },
      });

      return jsonResponse({
        ok: true,
        email: reqRow.university_email,
        emailDelivery,
      });
    }

    return jsonResponse({ error: `Unsupported action: ${action}` }, 400);
  } catch (err) {
    return jsonResponse(
      {
        error: err instanceof Error ? err.message : 'Unexpected server error.',
      },
      500
    );
  }
});
