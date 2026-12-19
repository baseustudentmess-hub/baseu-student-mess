// Cryptographic Token Helpers & Institutional Email Notification Templates
// Never simulates successful email delivery if RESEND_API_KEY is not configured.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

export type EmailTemplateName =
  | 'email_verification'
  | 'registration_submitted'
  | 'admin_approval'
  | 'account_activated'
  | 'application_rejected'
  | 'correction_requested'
  | 'invitation_received'
  | 'invitation_expired';

export interface EmailDeliveryResult {
  delivered: boolean;
  configured: boolean;
  provider: 'resend' | 'unconfigured';
  reason?: string;
}

export function generateSecureToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Hex(raw: string): Promise<string> {
  const data = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wrapInstitutionalTemplate(params: {
  eyebrow: string;
  heading: string;
  bodyHtml: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote?: string;
}): string {
  const ctaBlock =
    params.ctaLabel && params.ctaUrl
      ? `<div style="margin:28px 0 8px;">
          <a href="${escapeHtml(params.ctaUrl)}" style="display:inline-block;background:#142238;color:#FFFFFF;text-decoration:none;font-family:system-ui,-apple-system,sans-serif;font-size:14px;font-weight:600;padding:12px 24px;border-radius:10px;">
            ${escapeHtml(params.ctaLabel)}
          </a>
        </div>
        <p style="font-family:system-ui,-apple-system,sans-serif;font-size:12px;color:#5F6B78;word-break:break-all;">
          If the button does not open, copy this link: ${escapeHtml(params.ctaUrl)}
        </p>`
      : '';

  return `<!doctype html>
<html lang="en">
<body style="margin:0;padding:24px;background:#F7F7F3;color:#202A36;font-family:system-ui,-apple-system,sans-serif;">
  <div style="max-width:580px;margin:0 auto;background:#FFFFFF;border:1px solid rgba(20,34,56,0.12);border-radius:14px;overflow:hidden;">
    <div style="background:#142238;padding:22px 28px;color:#FFFFFF;">
      <p style="margin:0;font-size:11px;letter-spacing:0.1em;text-transform:uppercase;color:#C8AD7F;font-weight:600;">
        Dr. B. R. Ambedkar School of Economics University · Bengaluru
      </p>
      <p style="margin:6px 0 0;font-size:15px;font-weight:600;">
        Student Mess Management Portal
      </p>
    </div>
    <div style="padding:28px;">
      <p style="margin:0 0 8px;font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#5F6B78;">
        ${escapeHtml(params.eyebrow)}
      </p>
      <h1 style="margin:0 0 16px;font-family:Georgia,serif;font-size:24px;font-weight:500;color:#142238;">
        ${escapeHtml(params.heading)}
      </h1>
      <div style="font-size:14px;line-height:1.6;color:#202A36;">
        ${params.bodyHtml}
      </div>
      ${ctaBlock}
      <div style="margin-top:28px;padding-top:16px;border-top:1px solid rgba(20,34,56,0.08);font-size:12px;color:#5F6B78;line-height:1.5;">
        ${escapeHtml(
          params.footerNote ??
            'This automated message was issued by the BASE University Mess Office. Never share verification or activation links with anyone.'
        )}
      </div>
    </div>
  </div>
</body>
</html>`;
}

export function buildOnboardingEmailContent(
  template: EmailTemplateName,
  vars: {
    studentName: string;
    registrationNumber: string;
    actionUrl?: string;
    expiryHoursOrDays?: string;
    reasonOrMessage?: string;
  }
): { subject: string; html: string; text: string } {
  const name = escapeHtml(vars.studentName);
  const regNo = escapeHtml(vars.registrationNumber);

  switch (template) {
    case 'email_verification':
      return {
        subject: 'Verify your university email — BASE University Mess Portal',
        html: wrapInstitutionalTemplate({
          eyebrow: 'Step 1 · Email Verification',
          heading: 'Confirm your university email address',
          bodyHtml: `<p>Dear ${name} (${regNo}),</p>
            <p>We received a registration request for the BASE University Student Mess Portal. Please verify your university email address so your application can enter the Mess Committee approval queue.</p>`,
          ctaLabel: 'Verify University Email',
          ctaUrl: vars.actionUrl,
          footerNote: `This single-use verification link expires in ${vars.expiryHoursOrDays ?? '24 hours'}.`,
        }),
        text: `Dear ${vars.studentName} (${vars.registrationNumber}), verify your email at: ${vars.actionUrl ?? ''}`,
      };

    case 'registration_submitted':
      return {
        subject: 'Registration submitted for committee review — BASE Mess Portal',
        html: wrapInstitutionalTemplate({
          eyebrow: 'Step 2 · Pending Committee Approval',
          heading: 'Your registration is awaiting verification',
          bodyHtml: `<p>Dear ${name} (${regNo}),</p>
            <p>Your university email address has been verified. The Mess Committee will now verify your registration number and academic details against university records before issuing an account activation link.</p>`,
        }),
        text: `Dear ${vars.studentName} (${vars.registrationNumber}), your email is verified and your registration is pending committee approval.`,
      };

    case 'admin_approval':
      return {
        subject: 'Registration approved — Activate your BASE Mess Portal account',
        html: wrapInstitutionalTemplate({
          eyebrow: 'Step 3 · Approved for Activation',
          heading: 'Activate your Student Mess Portal account',
          bodyHtml: `<p>Dear ${name} (${regNo}),</p>
            <p>Your university registration details have been verified and approved by the BASE University Mess Committee. Use the single-use link below to create your password and activate your account.</p>`,
          ctaLabel: 'Create Password & Activate Account',
          ctaUrl: vars.actionUrl,
          footerNote: `This single-use activation link expires in ${vars.expiryHoursOrDays ?? '48 hours'} and cannot be reused.`,
        }),
        text: `Dear ${vars.studentName} (${vars.registrationNumber}), your registration was approved. Activate your account at: ${vars.actionUrl ?? ''}`,
      };

    case 'account_activated':
      return {
        subject: 'Account activated — Welcome to BASE University Mess Portal',
        html: wrapInstitutionalTemplate({
          eyebrow: 'Account Active',
          heading: 'Your mess account is now active',
          bodyHtml: `<p>Dear ${name} (${regNo}),</p>
            <p>Your password has been configured and your Student Mess Portal account is now active. You may sign in to view your monthly fee structure, food wallet balance, and mess reduction requests.</p>`,
          ctaLabel: 'Open Student Portal',
          ctaUrl: vars.actionUrl,
        }),
        text: `Dear ${vars.studentName} (${vars.registrationNumber}), your BASE Mess Portal account is now active. Sign in at: ${vars.actionUrl ?? ''}`,
      };

    case 'application_rejected':
      return {
        subject: 'Mess portal registration update — Application not approved',
        html: wrapInstitutionalTemplate({
          eyebrow: 'Application Decision',
          heading: 'Your registration request was not approved',
          bodyHtml: `<p>Dear ${name} (${regNo}),</p>
            <p>Your registration application could not be approved by the Mess Committee for the following reason:</p>
            <blockquote style="margin:16px 0;padding:12px 16px;background:#FDF2F1;border-left:3px solid #9E342D;color:#9E342D;">
              ${escapeHtml(vars.reasonOrMessage ?? 'Details did not match university records.')}
            </blockquote>
            <p>If you believe this is an error, please contact the BASE University Mess Office or submit a corrected application.</p>`,
        }),
        text: `Dear ${vars.studentName} (${vars.registrationNumber}), your registration was rejected: ${vars.reasonOrMessage ?? ''}`,
      };

    case 'correction_requested':
      return {
        subject: 'Action required: Update your registration details — BASE Mess Portal',
        html: wrapInstitutionalTemplate({
          eyebrow: 'Correction Requested',
          heading: 'Please update your registration application',
          bodyHtml: `<p>Dear ${name} (${regNo}),</p>
            <p>The Mess Committee reviewed your application and requested the following update before approval:</p>
            <blockquote style="margin:16px 0;padding:12px 16px;background:#F9F3E6;border-left:3px solid #C8AD7F;color:#6F5524;">
              ${escapeHtml(vars.reasonOrMessage ?? 'Please review and correct your submitted details.')}
            </blockquote>`,
          ctaLabel: 'Update Application Details',
          ctaUrl: vars.actionUrl,
          footerNote: 'Once submitted, your application returns to the committee approval queue.',
        }),
        text: `Dear ${vars.studentName}, correction requested: ${vars.reasonOrMessage ?? ''}. Update here: ${vars.actionUrl ?? ''}`,
      };

    case 'invitation_received':
      return {
        subject: 'Invitation to register — BASE University Student Mess Portal',
        html: wrapInstitutionalTemplate({
          eyebrow: 'Official Invitation',
          heading: 'You are invited to the Student Mess Portal',
          bodyHtml: `<p>Dear ${name} (${regNo}),</p>
            <p>The BASE University Mess Office has invited you to register for your residential mess account. Accept the invitation below, confirm your details, and complete email verification.</p>`,
          ctaLabel: 'Accept Invitation',
          ctaUrl: vars.actionUrl,
          footerNote: `This invitation expires in ${vars.expiryHoursOrDays ?? '7 days'}.`,
        }),
        text: `Dear ${vars.studentName} (${vars.registrationNumber}), accept your invitation at: ${vars.actionUrl ?? ''}`,
      };

    case 'invitation_expired':
      return {
        subject: 'Invitation expired — BASE University Student Mess Portal',
        html: wrapInstitutionalTemplate({
          eyebrow: 'Invitation Expired',
          heading: 'Your mess portal invitation has expired',
          bodyHtml: `<p>Dear ${name} (${regNo}),</p>
            <p>Your earlier invitation link expired before onboarding was completed. Please request a renewed invitation from the Mess Office or submit a new registration request.</p>`,
        }),
        text: `Dear ${vars.studentName} (${vars.registrationNumber}), your invitation link has expired. Please request a new invitation from the Mess Office.`,
      };
  }
}

export async function dispatchOnboardingEmail(params: {
  adminClient: SupabaseClient;
  recipientEmail: string;
  templateName: EmailTemplateName;
  relatedEntityId?: string;
  vars: {
    studentName: string;
    registrationNumber: string;
    actionUrl?: string;
    expiryHoursOrDays?: string;
    reasonOrMessage?: string;
  };
}): Promise<EmailDeliveryResult> {
  const resendApiKey = Deno.env.get('RESEND_API_KEY')?.trim() ?? '';
  const fromEmail = Deno.env.get('PORTAL_FROM_EMAIL')?.trim() ?? '';
  const content = buildOnboardingEmailContent(params.templateName, params.vars);

  if (!resendApiKey || !fromEmail) {
    const reason =
      'Email provider is not configured (set RESEND_API_KEY and PORTAL_FROM_EMAIL in Supabase Edge Function secrets).';
    await params.adminClient.from('email_dispatch_logs').insert({
      recipient_email: params.recipientEmail,
      template_name: params.templateName,
      subject: content.subject,
      provider: 'unconfigured',
      delivery_status: 'not_configured',
      error_message: reason,
      related_entity_id: params.relatedEntityId ?? null,
    });

    return {
      delivered: false,
      configured: false,
      provider: 'unconfigured',
      reason,
    };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [params.recipientEmail],
        subject: content.subject,
        html: content.html,
        text: content.text,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      await params.adminClient.from('email_dispatch_logs').insert({
        recipient_email: params.recipientEmail,
        template_name: params.templateName,
        subject: content.subject,
        provider: 'resend',
        delivery_status: 'failed',
        error_message: errText.slice(0, 500),
        related_entity_id: params.relatedEntityId ?? null,
      });

      return {
        delivered: false,
        configured: true,
        provider: 'resend',
        reason: 'Email provider returned an error while sending notification.',
      };
    }

    await params.adminClient.from('email_dispatch_logs').insert({
      recipient_email: params.recipientEmail,
      template_name: params.templateName,
      subject: content.subject,
      provider: 'resend',
      delivery_status: 'sent',
      related_entity_id: params.relatedEntityId ?? null,
    });

    return {
      delivered: true,
      configured: true,
      provider: 'resend',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    await params.adminClient.from('email_dispatch_logs').insert({
      recipient_email: params.recipientEmail,
      template_name: params.templateName,
      subject: content.subject,
      provider: 'resend',
      delivery_status: 'failed',
      error_message: msg.slice(0, 500),
      related_entity_id: params.relatedEntityId ?? null,
    });

    return {
      delivered: false,
      configured: true,
      provider: 'resend',
      reason: msg,
    };
  }
}

export type PaymentEmailEvent =
  | 'payment_successful'
  | 'payment_rejected'
  | 'refund_initiated'
  | 'refund_completed'
  | 'fee_configuration_changed'
  | 'payment_corrected';

export async function dispatchPaymentEmail(params: {
  adminClient: SupabaseClient;
  studentId: string;
  recipientEmail: string;
  studentName: string;
  registrationNumber: string;
  eventType: PaymentEmailEvent;
  subject: string;
  heading: string;
  summaryHtml: string;
  summaryText: string;
  referenceId?: string;
  dedupKey?: string;
  emailEnabled: boolean;
}): Promise<EmailDeliveryResult> {
  const resendApiKey = Deno.env.get('RESEND_API_KEY')?.trim() ?? '';
  const fromEmail = Deno.env.get('PORTAL_FROM_EMAIL')?.trim() ?? '';

  if (!params.emailEnabled || !resendApiKey || !fromEmail) {
    const reason = !params.emailEnabled
      ? 'Email payment notifications are disabled in Admin settings.'
      : 'Resend email credentials (RESEND_API_KEY / PORTAL_FROM_EMAIL) are not configured.';

    await params.adminClient.from('notification_logs').upsert(
      {
        student_id: params.studentId,
        channel: 'email',
        event_type: params.eventType,
        delivery_mode: resendApiKey && fromEmail ? 'resend' : 'unconfigured',
        delivery_status: 'skipped_unconfigured',
        recipient: params.recipientEmail,
        subject: params.subject,
        message_body: params.summaryText,
        reference_id: params.referenceId ?? null,
        dedup_key: params.dedupKey ? `em_${params.dedupKey}` : null,
      },
      { onConflict: 'dedup_key', ignoreDuplicates: true }
    );

    return {
      delivered: false,
      configured: Boolean(resendApiKey && fromEmail),
      provider: resendApiKey && fromEmail ? 'resend' : 'unconfigured',
      reason,
    };
  }

  const html = wrapInstitutionalTemplate({
    eyebrow: 'Student-Run Mess Committee, BASEU · Payment Notification',
    heading: params.heading,
    bodyHtml: `<p>Dear ${escapeHtml(params.studentName)} (${escapeHtml(params.registrationNumber)}),</p>${params.summaryHtml}`,
    footerNote:
      'Issued by Student-Run Mess Committee, BASEU · Dr. B. R. Ambedkar School of Economics University, Bengaluru.',
  });

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [params.recipientEmail],
        subject: params.subject,
        html,
        text: params.summaryText,
      }),
    });

    await params.adminClient.from('notification_logs').upsert(
      {
        student_id: params.studentId,
        channel: 'email',
        event_type: params.eventType,
        delivery_mode: 'resend',
        delivery_status: res.ok ? 'sent' : 'failed',
        recipient: params.recipientEmail,
        subject: params.subject,
        message_body: params.summaryText,
        reference_id: params.referenceId ?? null,
        dedup_key: params.dedupKey ? `em_${params.dedupKey}` : null,
      },
      { onConflict: 'dedup_key', ignoreDuplicates: true }
    );

    return {
      delivered: res.ok,
      configured: true,
      provider: 'resend',
      reason: res.ok ? undefined : 'Email delivery returned non-2xx response.',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    return {
      delivered: false,
      configured: true,
      provider: 'resend',
      reason: msg,
    };
  }
}
