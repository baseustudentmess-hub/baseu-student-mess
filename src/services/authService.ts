import { isSupabaseConfigured, requireSupabase } from '../lib/supabase';
import {
  getApprovedEmailDomains,
  isValidUniversityEmail,
} from '../domain/finance';
import type { AuthSession, ProfileRecord, UserRole } from '../types/portal';

export function mapProfileToSession(profile: ProfileRecord): AuthSession {
  return {
    userId: profile.id,
    role: profile.role,
    email: profile.university_email,
    name: profile.full_name,
    identifier:
      profile.student_roll_no ??
      (profile.role === 'admin'
        ? 'Mess Office Admin'
        : profile.role === 'staff'
        ? 'Mess Counter Staff'
        : profile.role === 'teacher'
        ? 'Faculty Member'
        : 'Resident'),
    hostelBlock: profile.hostel_block,
    program: profile.program,
    accountStatus: profile.account_status,
    mustChangePassword: Boolean(profile.must_change_password),
  };
}

export function getInactiveAccountMessage(status: ProfileRecord['account_status']): string {
  switch (status) {
    case 'suspended':
      return 'This account is currently suspended. Please contact the Mess & Hostel Administration Office.';
    case 'deactivated':
      return 'This account has been deactivated. Please contact the Mess & Hostel Administration Office.';
    case 'pending':
    case 'invited':
      return 'Your account is pending verification, committee approval, or activation. Please complete your activation link before signing in.';
    default:
      return 'This account is not active. Please contact the Mess & Hostel Administration Office.';
  }
}

export function normalizeAuthError(err: unknown): string {
  const message =
    err instanceof Error ? err.message : 'Unable to complete authentication.';
  const lower = message.toLowerCase();

  if (lower.includes('invalid login credentials')) {
    return 'Incorrect university email or password. Please check your credentials and try again.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Your university account setup is incomplete. Please use the invitation link sent to your email or contact the Mess Office.';
  }
  if (lower.includes('failed to fetch') || lower.includes('network')) {
    return 'Network error while reaching authentication servers. Please check your connection and retry.';
  }
  return message;
}

export async function fetchApprovedEmailDomains(): Promise<string[]> {
  if (!isSupabaseConfigured()) {
    return getApprovedEmailDomains();
  }
  try {
    const supabase = requireSupabase();
    const { data, error } = await supabase
      .from('portal_settings')
      .select('approved_email_domains')
      .eq('id', 1)
      .maybeSingle();

    if (error || !data?.approved_email_domains?.length) {
      return getApprovedEmailDomains();
    }
    return data.approved_email_domains;
  } catch {
    return getApprovedEmailDomains();
  }
}

export async function fetchTrustedUserProfile(
  userId: string
): Promise<ProfileRecord | null> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw new Error('Could not verify account profile permissions.');
  }
  return (data as ProfileRecord | null) ?? null;
}

export async function signInWithPortalCredentials(params: {
  email: string;
  password: string;
  expectedRole: UserRole;
}): Promise<AuthSession> {
  const supabase = requireSupabase();
  const cleanEmail = params.email.trim().toLowerCase();

  if (params.expectedRole === 'student') {
    const approvedDomains = await fetchApprovedEmailDomains();
    if (!isValidUniversityEmail(cleanEmail, approvedDomains)) {
      throw new Error(
        `Only approved university email addresses (@${approvedDomains.join(
          ' or @'
        )}) are accepted.`
      );
    }
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email: cleanEmail,
    password: params.password,
  });

  if (error || !data.user) {
    throw new Error(normalizeAuthError(error));
  }

  const profile = await fetchTrustedUserProfile(data.user.id);
  if (!profile) {
    await supabase.auth.signOut();
    throw new Error(
      'Your account is not provisioned in the BASE Mess Portal directory. Please contact the Mess Office.'
    );
  }

  if (profile.account_status !== 'active') {
    await supabase.auth.signOut();
    throw new Error(getInactiveAccountMessage(profile.account_status));
  }

  if (params.expectedRole === 'admin' && profile.role !== 'admin' && profile.role !== 'staff') {
    await supabase.auth.signOut();
    throw new Error(
      'Access denied: administrator or mess staff privileges are required for this console.'
    );
  }

  if (
    params.expectedRole === 'student' &&
    profile.role !== 'student' &&
    profile.role !== 'teacher'
  ) {
    await supabase.auth.signOut();
    throw new Error(
      'This account holds an operations role. Please sign in through the Admin / Staff Operations portal.'
    );
  }

  // Best-effort login timestamp tracking (non-blocking if migration 0005 not yet applied)
  try {
    await supabase.rpc('record_my_login');
  } catch {
    // Non-critical telemetry
  }

  return mapProfileToSession(profile);
}

export async function sendPasswordReset(email: string): Promise<void> {
  const supabase = requireSupabase();
  const cleanEmail = email.trim().toLowerCase();
  const approvedDomains = await fetchApprovedEmailDomains();

  if (!isValidUniversityEmail(cleanEmail, approvedDomains)) {
    throw new Error(
      `Enter a valid university email address (@${approvedDomains.join(
        ' or @'
      )}).`
    );
  }

  const redirectTo =
    typeof window !== 'undefined'
      ? `${window.location.origin}/reset-password`
      : undefined;

  const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
    redirectTo,
  });

  if (error) {
    throw new Error(normalizeAuthError(error));
  }
}

export async function completePasswordUpdate(newPassword: string): Promise<void> {
  const supabase = requireSupabase();
  if (newPassword.length < 8) {
    throw new Error('New password must be at least 8 characters long.');
  }

  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) {
    throw new Error(normalizeAuthError(error));
  }
}

export async function completeFirstLoginPasswordChange(
  newPassword: string
): Promise<AuthSession> {
  const supabase = requireSupabase();
  if (newPassword.length < 8) {
    throw new Error('New password must be at least 8 characters long.');
  }

  const { error: updateErr } = await supabase.auth.updateUser({
    password: newPassword,
  });
  if (updateErr) {
    throw new Error(normalizeAuthError(updateErr));
  }

  const { data: updatedProfile, error: rpcErr } = await supabase.rpc(
    'clear_must_change_password'
  );
  if (rpcErr || !updatedProfile) {
    throw new Error(
      'Password updated, but could not clear first-login flag. Please refresh and sign in again.'
    );
  }

  return mapProfileToSession(updatedProfile as ProfileRecord);
}

export async function signOutPortal(): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = requireSupabase();
  await supabase.auth.signOut();
}
