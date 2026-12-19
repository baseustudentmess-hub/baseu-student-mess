// Supabase Edge Function: admin-onboarding-actions
// Authenticated active-admin endpoint for invitations, registration verification,
// approvals, rejections, correction requests, and activation link regeneration.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  buildValidatedPortalUrl,
  getCorsHeaders,
  requireTrustedPortalAppUrl,
} from '../_shared/cors.ts';
import {
  dispatchOnboardingEmail,
  generateSecureToken,
  sha256Hex,
} from '../_shared/email.ts';

function jsonResponse(
  body: unknown,
  corsHeaders: Record<string, string>,
  status = 200
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function getCurrentIstMonth(): string {
  const nowIst = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })
  );
  return `${nowIst.getFullYear()}-${String(nowIst.getMonth() + 1).padStart(2, '0')}-01`;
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
      return jsonResponse({ error: 'Server Supabase configuration missing.' }, corsHeaders, 500);
    }

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return jsonResponse({ error: 'Missing Authorization header.' }, corsHeaders, 401);
    }

    const callerClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user: callerUser },
      error: callerAuthErr,
    } = await callerClient.auth.getUser();

    if (callerAuthErr || !callerUser) {
      return jsonResponse({ error: 'Invalid or expired session.' }, corsHeaders, 401);
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: callerProfile } = await adminClient
      .from('profiles')
      .select('id, role, account_status')
      .eq('id', callerUser.id)
      .single();

    if (
      !callerProfile ||
      callerProfile.role !== 'admin' ||
      callerProfile.account_status !== 'active'
    ) {
      return jsonResponse(
        { error: 'Forbidden: active administrator role required.' },
        corsHeaders,
        403
      );
    }

    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action ?? '');

    const { data: settings } = await adminClient
      .from('portal_settings')
      .select('approved_email_domains, activation_expiry_hours, invitation_expiry_days')
      .eq('id', 1)
      .single();

    const approvedDomains: string[] = Array.isArray(settings?.approved_email_domains)
      ? settings.approved_email_domains.filter((d: string) => Boolean(d?.trim()))
      : [];
    const activationExpiryHours = Number(settings?.activation_expiry_hours ?? 48);
    const invitationExpiryDays = Number(settings?.invitation_expiry_days ?? 7);

    // Fail closed if PORTAL_APP_URL is unset for actions that emit verification/activation URLs
    const trustedOrigin =
      action === 'cancel_invitation' || action === 'reject_registration'
        ? Deno.env.get('PORTAL_APP_URL')?.trim() || ''
        : requireTrustedPortalAppUrl();

    // ------------------------------------------------------------------------
    // 1. Create Invitation
    // ------------------------------------------------------------------------
    if (action === 'create_invitation') {
      const studentName = String(body.studentName ?? '').trim();
      const registrationNumber = String(body.registrationNumber ?? '')
        .trim()
        .toUpperCase();
      const universityEmail = String(body.universityEmail ?? '')
        .trim()
        .toLowerCase();
      const programme = String(body.programme ?? '').trim() || null;
      const academicYear = String(body.academicYear ?? '').trim() || null;
      const batchId = String(body.batchId ?? '').trim() || null;
      let batchName = String(body.batchName ?? '').trim() || null;

      if (
        studentName.length < 2 ||
        registrationNumber.length < 3 ||
        !universityEmail.includes('@')
      ) {
        return jsonResponse(
          { error: 'Student name, registration number, and valid email are required.' },
          corsHeaders,
          400
        );
      }

      if (batchId) {
        const { data: batchRow } = await adminClient
          .from('batches')
          .select('id, name')
          .eq('id', batchId)
          .maybeSingle();
        if (batchRow?.name) {
          batchName = batchRow.name;
        }
      }

      const emailDomain = universityEmail.split('@')[1] ?? '';
      if (approvedDomains.length > 0 && !approvedDomains.includes(emailDomain)) {
        return jsonResponse(
          {
            error: `Email domain @${emailDomain} is not in approved domains (${approvedDomains.join(
              ', '
            )}).`,
          },
          corsHeaders,
          400
        );
      }

      const { data: allowedRate } = await adminClient.rpc(
        'consume_onboarding_rate_limit',
        {
          p_action_type: 'admin_invite',
          p_rate_key: callerUser.id,
          p_max_attempts: 40,
          p_window_minutes: 15,
        }
      );
      if (allowedRate === false) {
        return jsonResponse({ error: 'Invitation rate limit reached.' }, corsHeaders, 429);
      }

      // Check existing profiles or active applications
      const [{ data: existingProfile }, { data: existingReq }] =
        await Promise.all([
          adminClient
            .from('profiles')
            .select('id')
            .or(
              `university_email.eq.${universityEmail},student_roll_no.eq.${registrationNumber}`
            )
            .limit(1)
            .maybeSingle(),
          adminClient
            .from('student_registration_requests')
            .select('id')
            .neq('status', 'rejected')
            .or(
              `university_email.eq.${universityEmail},registration_number.eq.${registrationNumber}`
            )
            .limit(1)
            .maybeSingle(),
        ]);

      if (existingProfile || existingReq) {
        return jsonResponse(
          {
            error:
              'A student profile or active registration request already exists for this email or registration number.',
          },
          corsHeaders,
          409
        );
      }

      const rawToken = generateSecureToken();
      const tokenHash = await sha256Hex(rawToken);
      const expiresAt = new Date(
        Date.now() + invitationExpiryDays * 24 * 60 * 60 * 1000
      ).toISOString();

      const { data: inv, error: invErr } = await adminClient
        .from('student_invitations')
        .insert({
          student_name: studentName,
          registration_number: registrationNumber,
          university_email: universityEmail,
          programme,
          academic_year: academicYear,
          batch_id: batchId,
          batch_name: batchName,
          invitation_token_hash: tokenHash,
          status: 'pending',
          invited_by: callerUser.id,
          expires_at: expiresAt,
        })
        .select('*')
        .single();

      if (invErr || !inv) {
        return jsonResponse(
          {
            error:
              invErr?.code === '23505'
                ? 'An active invitation already exists for this email or registration number.'
                : invErr?.message ?? 'Could not create invitation.',
          },
          corsHeaders,
          409
        );
      }

      await adminClient.from('admin_audit_logs').insert({
        acting_admin_id: callerUser.id,
        action: 'create_student_invitation',
        target_table: 'student_invitations',
        target_id: inv.id,
        metadata: { registration_number: registrationNumber, university_email: universityEmail, batch_name: batchName },
      });

      const inviteUrl = buildValidatedPortalUrl(trustedOrigin, '/accept-invitation', {
        token: rawToken,
      });
      const emailDelivery = await dispatchOnboardingEmail({
        adminClient,
        recipientEmail: universityEmail,
        templateName: 'invitation_received',
        relatedEntityId: inv.id,
        vars: {
          studentName,
          registrationNumber,
          actionUrl: inviteUrl,
          expiryHoursOrDays: `${invitationExpiryDays} days`,
        },
      });

      return jsonResponse({ ok: true, invitation: inv, emailDelivery }, corsHeaders);
    }

    // ------------------------------------------------------------------------
    // 2. Resend / Cancel Invitation
    // ------------------------------------------------------------------------
    if (action === 'resend_invitation') {
      const invitationId = String(body.invitationId ?? '');
      const { data: inv } = await adminClient
        .from('student_invitations')
        .select('*')
        .eq('id', invitationId)
        .single();

      if (!inv || inv.status === 'accepted' || inv.status === 'cancelled') {
        return jsonResponse(
          { error: 'Only pending or expired invitations can be resent.' },
          corsHeaders,
          400
        );
      }

      const rawToken = generateSecureToken();
      const tokenHash = await sha256Hex(rawToken);
      const expiresAt = new Date(
        Date.now() + invitationExpiryDays * 24 * 60 * 60 * 1000
      ).toISOString();

      const { data: updated } = await adminClient
        .from('student_invitations')
        .update({
          invitation_token_hash: tokenHash,
          status: 'pending',
          expires_at: expiresAt,
        })
        .eq('id', inv.id)
        .select('*')
        .single();

      await adminClient.from('admin_audit_logs').insert({
        acting_admin_id: callerUser.id,
        action: 'resend_student_invitation',
        target_table: 'student_invitations',
        target_id: inv.id,
        metadata: { registration_number: inv.registration_number },
      });

      const emailDelivery = await dispatchOnboardingEmail({
        adminClient,
        recipientEmail: inv.university_email,
        templateName: 'invitation_received',
        relatedEntityId: inv.id,
        vars: {
          studentName: inv.student_name,
          registrationNumber: inv.registration_number,
          actionUrl: buildValidatedPortalUrl(trustedOrigin, '/accept-invitation', {
            token: rawToken,
          }),
          expiryHoursOrDays: `${invitationExpiryDays} days`,
        },
      });

      return jsonResponse({ ok: true, invitation: updated, emailDelivery }, corsHeaders);
    }

    if (action === 'cancel_invitation') {
      const invitationId = String(body.invitationId ?? '');
      const { data: inv } = await adminClient
        .from('student_invitations')
        .select('*')
        .eq('id', invitationId)
        .single();

      if (!inv || inv.status !== 'pending') {
        return jsonResponse(
          { error: 'Only unused pending invitations can be cancelled.' },
          corsHeaders,
          400
        );
      }

      await adminClient
        .from('student_invitations')
        .update({ status: 'cancelled' })
        .eq('id', inv.id);

      await adminClient.from('admin_audit_logs').insert({
        acting_admin_id: callerUser.id,
        action: 'cancel_student_invitation',
        target_table: 'student_invitations',
        target_id: inv.id,
        metadata: { registration_number: inv.registration_number },
      });

      return jsonResponse({ ok: true }, corsHeaders);
    }

    // ------------------------------------------------------------------------
    // 3. Approve Registration
    //    - If student set password at self-registration (user_id + has_password_set),
    //      activate profile & Auth user immediately.
    //    - Otherwise issue single-use /activate-account token.
    // ------------------------------------------------------------------------
    if (action === 'approve_registration') {
      const requestId = String(body.requestId ?? '');
      const verifiedConfirmation = body.verifiedConfirmation === true;

      if (!verifiedConfirmation) {
        return jsonResponse(
          {
            error:
              'Explicit confirmation ("Have you verified this student\'s university registration details?") is required.',
          },
          corsHeaders,
          400
        );
      }

      const { data: reqRow } = await adminClient
        .from('student_registration_requests')
        .select('*')
        .eq('id', requestId)
        .single();

      if (!reqRow || reqRow.status !== 'pending_admin_approval') {
        return jsonResponse(
          {
            error:
              'Only verified applications in Pending Approval can be approved.',
          },
          corsHeaders,
          409
        );
      }

      if (reqRow.user_id && reqRow.has_password_set) {
        await adminClient.auth.admin.updateUserById(reqRow.user_id, {
          email_confirm: true,
        });

        await adminClient
          .from('profiles')
          .update({
            account_status: 'active',
            batch_id: reqRow.batch_id ?? null,
          })
          .eq('id', reqRow.user_id);

        await adminClient.rpc('ensure_student_monthly_account', {
          p_student_id: reqRow.user_id,
          p_billing_month: getCurrentIstMonth(),
        });

        const { data: updated, error: updErr } = await adminClient
          .from('student_registration_requests')
          .update({
            status: 'active',
            verification_confirmed: true,
            reviewed_by: callerUser.id,
            reviewed_at: new Date().toISOString(),
            activated_at: new Date().toISOString(),
            activation_token_hash: null,
            activation_expires_at: null,
            rejection_reason: null,
          })
          .eq('id', reqRow.id)
          .eq('status', 'pending_admin_approval')
          .select('*')
          .single();

        if (updErr || !updated) {
          return jsonResponse(
            { error: updErr?.message ?? 'Approval could not be completed.' },
            corsHeaders,
            409
          );
        }

        await adminClient.from('registration_status_history').insert({
          request_id: reqRow.id,
          previous_status: 'pending_admin_approval',
          new_status: 'active',
          actor_type: 'admin',
          actor_id: callerUser.id,
          note: 'University registration details verified and approved; pre-created account activated.',
        });

        await adminClient.from('admin_audit_logs').insert({
          acting_admin_id: callerUser.id,
          action: 'approve_student_registration',
          target_table: 'student_registration_requests',
          target_id: reqRow.id,
          metadata: {
            registration_number: reqRow.registration_number,
            university_email: reqRow.university_email,
            activated_immediately: true,
          },
        });

        const emailDelivery = await dispatchOnboardingEmail({
          adminClient,
          recipientEmail: reqRow.university_email,
          templateName: 'account_activated',
          relatedEntityId: reqRow.id,
          vars: {
            studentName: reqRow.full_name,
            registrationNumber: reqRow.registration_number,
            actionUrl: buildValidatedPortalUrl(trustedOrigin, '/'),
          },
        });

        return jsonResponse({ ok: true, application: updated, emailDelivery }, corsHeaders);
      }

      const rawActivationToken = generateSecureToken();
      const activationHash = await sha256Hex(rawActivationToken);
      const activationExpiresAt = new Date(
        Date.now() + activationExpiryHours * 60 * 60 * 1000
      ).toISOString();

      const { data: updated, error: updErr } = await adminClient
        .from('student_registration_requests')
        .update({
          status: 'approved_pending_activation',
          verification_confirmed: true,
          reviewed_by: callerUser.id,
          reviewed_at: new Date().toISOString(),
          activation_token_hash: activationHash,
          activation_expires_at: activationExpiresAt,
          rejection_reason: null,
        })
        .eq('id', reqRow.id)
        .eq('status', 'pending_admin_approval')
        .select('*')
        .single();

      if (updErr || !updated) {
        return jsonResponse(
          { error: updErr?.message ?? 'Approval could not be completed.' },
          corsHeaders,
          409
        );
      }

      await adminClient.from('registration_status_history').insert({
        request_id: reqRow.id,
        previous_status: 'pending_admin_approval',
        new_status: 'approved_pending_activation',
        actor_type: 'admin',
        actor_id: callerUser.id,
        note: 'University registration details verified and approved; activation link generated.',
      });

      await adminClient.from('admin_audit_logs').insert({
        acting_admin_id: callerUser.id,
        action: 'approve_student_registration',
        target_table: 'student_registration_requests',
        target_id: reqRow.id,
        metadata: {
          registration_number: reqRow.registration_number,
          university_email: reqRow.university_email,
          activation_expires_at: activationExpiresAt,
        },
      });

      const activationUrl = buildValidatedPortalUrl(trustedOrigin, '/activate-account', {
        token: rawActivationToken,
      });
      const emailDelivery = await dispatchOnboardingEmail({
        adminClient,
        recipientEmail: reqRow.university_email,
        templateName: 'admin_approval',
        relatedEntityId: reqRow.id,
        vars: {
          studentName: reqRow.full_name,
          registrationNumber: reqRow.registration_number,
          actionUrl: activationUrl,
          expiryHoursOrDays: `${activationExpiryHours} hours`,
        },
      });

      return jsonResponse({ ok: true, application: updated, emailDelivery }, corsHeaders);
    }

    // ------------------------------------------------------------------------
    // 4. Regenerate Single-Use Activation Link
    // ------------------------------------------------------------------------
    if (action === 'regenerate_activation') {
      const requestId = String(body.requestId ?? '');
      const { data: reqRow } = await adminClient
        .from('student_registration_requests')
        .select('*')
        .eq('id', requestId)
        .single();

      if (!reqRow || reqRow.status !== 'approved_pending_activation') {
        return jsonResponse(
          {
            error:
              'Activation links can only be regenerated for approved applications awaiting activation.',
          },
          corsHeaders,
          400
        );
      }

      const rawToken = generateSecureToken();
      const tokenHash = await sha256Hex(rawToken);
      const expiresAt = new Date(
        Date.now() + activationExpiryHours * 60 * 60 * 1000
      ).toISOString();

      await adminClient
        .from('student_registration_requests')
        .update({
          activation_token_hash: tokenHash,
          activation_expires_at: expiresAt,
        })
        .eq('id', reqRow.id);

      await adminClient.from('registration_status_history').insert({
        request_id: reqRow.id,
        previous_status: 'approved_pending_activation',
        new_status: 'approved_pending_activation',
        actor_type: 'admin',
        actor_id: callerUser.id,
        note: 'Previous activation link invalidated; new single-use activation link issued.',
      });

      await adminClient.from('admin_audit_logs').insert({
        acting_admin_id: callerUser.id,
        action: 'regenerate_activation_link',
        target_table: 'student_registration_requests',
        target_id: reqRow.id,
        metadata: { registration_number: reqRow.registration_number },
      });

      const emailDelivery = await dispatchOnboardingEmail({
        adminClient,
        recipientEmail: reqRow.university_email,
        templateName: 'admin_approval',
        relatedEntityId: reqRow.id,
        vars: {
          studentName: reqRow.full_name,
          registrationNumber: reqRow.registration_number,
          actionUrl: buildValidatedPortalUrl(trustedOrigin, '/activate-account', {
            token: rawToken,
          }),
          expiryHoursOrDays: `${activationExpiryHours} hours`,
        },
      });

      return jsonResponse({ ok: true, emailDelivery }, corsHeaders);
    }

    // ------------------------------------------------------------------------
    // 5. Reject Application
    // ------------------------------------------------------------------------
    if (action === 'reject_registration') {
      const requestId = String(body.requestId ?? '');
      const rejectionReason = String(body.rejectionReason ?? '').trim();

      if (rejectionReason.length < 3) {
        return jsonResponse(
          { error: 'A rejection reason (minimum 3 characters) is required.' },
          corsHeaders,
          400
        );
      }

      const { data: reqRow } = await adminClient
        .from('student_registration_requests')
        .select('*')
        .eq('id', requestId)
        .single();

      if (!reqRow || reqRow.status === 'active' || reqRow.status === 'rejected') {
        return jsonResponse(
          { error: 'This application cannot be rejected in its current state.' },
          corsHeaders,
          409
        );
      }

      if (reqRow.user_id) {
        await adminClient
          .from('profiles')
          .update({ account_status: 'deactivated' })
          .eq('id', reqRow.user_id);
      }

      const { data: updated, error: updErr } = await adminClient
        .from('student_registration_requests')
        .update({
          status: 'rejected',
          reviewed_by: callerUser.id,
          reviewed_at: new Date().toISOString(),
          rejection_reason: rejectionReason,
          email_verification_token_hash: null,
          activation_token_hash: null,
          correction_token_hash: null,
        })
        .eq('id', reqRow.id)
        .select('*')
        .single();

      if (updErr || !updated) {
        return jsonResponse({ error: updErr?.message ?? 'Rejection failed.' }, corsHeaders, 400);
      }

      await adminClient.from('registration_status_history').insert({
        request_id: reqRow.id,
        previous_status: reqRow.status,
        new_status: 'rejected',
        actor_type: 'admin',
        actor_id: callerUser.id,
        note: rejectionReason,
      });

      await adminClient.from('admin_audit_logs').insert({
        acting_admin_id: callerUser.id,
        action: 'reject_student_registration',
        target_table: 'student_registration_requests',
        target_id: reqRow.id,
        metadata: {
          registration_number: reqRow.registration_number,
          rejection_reason: rejectionReason,
        },
      });

      const emailDelivery = await dispatchOnboardingEmail({
        adminClient,
        recipientEmail: reqRow.university_email,
        templateName: 'application_rejected',
        relatedEntityId: reqRow.id,
        vars: {
          studentName: reqRow.full_name,
          registrationNumber: reqRow.registration_number,
          reasonOrMessage: rejectionReason,
        },
      });

      return jsonResponse({ ok: true, application: updated, emailDelivery }, corsHeaders);
    }

    // ------------------------------------------------------------------------
    // 6. Request Correction
    // ------------------------------------------------------------------------
    if (action === 'request_correction') {
      const requestId = String(body.requestId ?? '');
      const correctionMessage = String(body.correctionMessage ?? '').trim();

      if (correctionMessage.length < 3) {
        return jsonResponse(
          { error: 'A correction message (minimum 3 characters) is required.' },
          corsHeaders,
          400
        );
      }

      const { data: reqRow } = await adminClient
        .from('student_registration_requests')
        .select('*')
        .eq('id', requestId)
        .single();

      if (!reqRow || reqRow.status !== 'pending_admin_approval') {
        return jsonResponse(
          {
            error:
              'Corrections can only be requested for applications in Pending Approval.',
          },
          corsHeaders,
          409
        );
      }

      const rawToken = generateSecureToken();
      const tokenHash = await sha256Hex(rawToken);
      const expiresAt = new Date(
        Date.now() + 72 * 60 * 60 * 1000
      ).toISOString();

      const { data: updated, error: updErr } = await adminClient
        .from('student_registration_requests')
        .update({
          status: 'correction_requested',
          correction_message: correctionMessage,
          correction_token_hash: tokenHash,
          correction_expires_at: expiresAt,
          reviewed_by: callerUser.id,
          reviewed_at: new Date().toISOString(),
        })
        .eq('id', reqRow.id)
        .select('*')
        .single();

      if (updErr || !updated) {
        return jsonResponse({ error: updErr?.message ?? 'Update failed.' }, corsHeaders, 400);
      }

      await adminClient.from('registration_status_history').insert({
        request_id: reqRow.id,
        previous_status: reqRow.status,
        new_status: 'correction_requested',
        actor_type: 'admin',
        actor_id: callerUser.id,
        note: correctionMessage,
      });

      await adminClient.from('admin_audit_logs').insert({
        acting_admin_id: callerUser.id,
        action: 'request_registration_correction',
        target_table: 'student_registration_requests',
        target_id: reqRow.id,
        metadata: {
          registration_number: reqRow.registration_number,
          correction_message: correctionMessage,
        },
      });

      const emailDelivery = await dispatchOnboardingEmail({
        adminClient,
        recipientEmail: reqRow.university_email,
        templateName: 'correction_requested',
        relatedEntityId: reqRow.id,
        vars: {
          studentName: reqRow.full_name,
          registrationNumber: reqRow.registration_number,
          reasonOrMessage: correctionMessage,
          actionUrl: buildValidatedPortalUrl(trustedOrigin, '/correct-application', {
            token: rawToken,
          }),
        },
      });

      return jsonResponse({ ok: true, application: updated, emailDelivery }, corsHeaders);
    }

    // ------------------------------------------------------------------------
    // 7. Admin Resend Verification Email
    // ------------------------------------------------------------------------
    if (action === 'resend_verification') {
      const requestId = String(body.requestId ?? '');
      const { data: reqRow } = await adminClient
        .from('student_registration_requests')
        .select('*')
        .eq('id', requestId)
        .single();

      if (!reqRow || reqRow.status !== 'pending_email_verification') {
        return jsonResponse(
          { error: 'Verification email is only applicable for Pending Verification.' },
          corsHeaders,
          400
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
          actionUrl: buildValidatedPortalUrl(trustedOrigin, '/verify-email', {
            token: rawToken,
          }),
          expiryHoursOrDays: '24 hours',
        },
      });

      return jsonResponse({ ok: true, emailDelivery }, corsHeaders);
    }

    return jsonResponse({ error: `Unsupported admin action: ${action}` }, corsHeaders, 400);
  } catch (err) {
    return jsonResponse(
      {
        error: err instanceof Error ? err.message : 'Unexpected server error.',
      },
      corsHeaders,
      500
    );
  }
});
