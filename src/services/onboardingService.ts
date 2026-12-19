import {
  getApprovedEmailDomains,
  isValidUniversityEmail,
} from '../domain/finance';
import { requireSupabase } from '../lib/supabase';
import type {
  EmailDeliveryResult,
  EmailDispatchLogRecord,
  RegistrationRequestStatus,
  RegistrationStatusHistoryRecord,
  StudentInvitationRecord,
  StudentRegistrationRequestRecord,
} from '../types/portal';

export interface SelfRegistrationInput {
  fullName: string;
  registrationNumber: string;
  universityEmail: string;
  programme: string;
  academicYear: string;
  batchId?: string;
  batchName?: string;
  mobileNumber?: string;
  password?: string;
  confirmPassword?: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: Record<string, string>;
}

const REGISTRATION_TRANSITIONS: Record<
  RegistrationRequestStatus,
  RegistrationRequestStatus[]
> = {
  pending_email_verification: ['pending_admin_approval', 'rejected'],
  pending_admin_approval: [
    'approved_pending_activation',
    'correction_requested',
    'rejected',
  ],
  correction_requested: ['pending_admin_approval', 'rejected'],
  approved_pending_activation: ['active', 'rejected'],
  active: [],
  rejected: [],
};

export function canTransitionRegistrationStatus(
  fromStatus: RegistrationRequestStatus,
  toStatus: RegistrationRequestStatus
): boolean {
  return REGISTRATION_TRANSITIONS[fromStatus]?.includes(toStatus) ?? false;
}

export function validateSelfRegistrationInput(
  input: SelfRegistrationInput,
  allowedDomains: string[] = getApprovedEmailDomains()
): ValidationResult {
  const errors: Record<string, string> = {};
  const fullName = input.fullName.trim();
  const regNo = input.registrationNumber.trim().toUpperCase();
  const email = input.universityEmail.trim().toLowerCase();
  const programme = input.programme.trim();
  const academicYear = input.academicYear.trim();
  const mobile = (input.mobileNumber ?? '').trim();

  if (fullName.length < 2) {
    errors.fullName = 'Please enter your full name as per university records.';
  }

  if (!/^[A-Z0-9][A-Z0-9/-]{2,29}$/.test(regNo)) {
    errors.registrationNumber =
      'Enter a valid university registration number (3–30 alphanumeric characters).';
  }

  if (!email) {
    errors.universityEmail = 'Email address is required.';
  } else if (!isValidUniversityEmail(email, allowedDomains)) {
    errors.universityEmail =
      allowedDomains.length > 0
        ? `Only approved institutional email domains (${allowedDomains
            .map((d) => `@${d}`)
            .join(', ')}) are accepted.`
        : 'Enter a valid email address.';
  }

  if (programme.length < 2) {
    errors.programme = 'Please select or enter your programme / course.';
  }

  if (!academicYear) {
    errors.academicYear = 'Please select your current academic year.';
  }

  if (mobile && !/^[0-9+\-\s()]{8,16}$/.test(mobile)) {
    errors.mobileNumber = 'Enter a valid 10-digit mobile number or leave blank.';
  }

  if (typeof input.password === 'string' || typeof input.confirmPassword === 'string') {
    const pw = input.password ?? '';
    const confirmPw = input.confirmPassword ?? '';
    const pwCheck = validatePasswordStrength(pw, confirmPw);
    if (!pwCheck.valid && pwCheck.error) {
      errors.password = pwCheck.error;
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export function validatePasswordStrength(
  password: string,
  confirmPassword: string
): { valid: boolean; error: string | null } {
  if (password.length < 10) {
    return {
      valid: false,
      error: 'Password must be at least 10 characters long.',
    };
  }
  if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
    return {
      valid: false,
      error: 'Password must include uppercase, lowercase, and numeric characters.',
    };
  }
  if (password !== confirmPassword) {
    return {
      valid: false,
      error: 'Passwords do not match.',
    };
  }
  return { valid: true, error: null };
}

async function invokeEdgeFunction<T>(
  functionName: 'student-onboarding' | 'admin-onboarding-actions',
  payload: Record<string, unknown>
): Promise<T> {
  const supabase = requireSupabase();
  const appOrigin =
    typeof window !== 'undefined' ? window.location.origin : '';

  const { data, error } = await supabase.functions.invoke(functionName, {
    body: {
      ...payload,
      appOrigin,
    },
  });

  if (error) {
    let detailedMessage = error.message || 'Unable to complete request.';
    const context = (error as { context?: Response }).context;
    if (context && typeof context.json === 'function') {
      try {
        const errBody = (await context.json()) as { error?: string };
        if (errBody?.error) {
          detailedMessage = errBody.error;
        }
      } catch {
        // Fallback to default message if response is non-JSON
      }
    }
    throw new Error(detailedMessage);
  }

  if (data && typeof data === 'object' && 'error' in data && data.error) {
    throw new Error(String((data as { error: unknown }).error));
  }

  return data as T;
}

// ---------------------------------------------------------------------------
// Public / Student Token Flows
// ---------------------------------------------------------------------------

export async function submitSelfRegistration(
  input: SelfRegistrationInput
): Promise<{
  ok: boolean;
  requestId: string;
  status: RegistrationRequestStatus;
  emailDelivery: EmailDeliveryResult;
}> {
  return invokeEdgeFunction('student-onboarding', {
    action: 'register',
    fullName: input.fullName.trim(),
    registrationNumber: input.registrationNumber.trim().toUpperCase(),
    universityEmail: input.universityEmail.trim().toLowerCase(),
    programme: input.programme.trim(),
    academicYear: input.academicYear.trim(),
    batchId: input.batchId?.trim() || null,
    batchName: input.batchName?.trim() || null,
    mobileNumber: input.mobileNumber?.trim() || null,
    ...(input.password ? { password: input.password } : {}),
  });
}

export async function checkRegistrationStatus(params: {
  registrationNumber: string;
  universityEmail: string;
}): Promise<{
  ok: boolean;
  application: {
    full_name: string;
    registration_number: string;
    programme: string;
    academic_year: string;
    batch_name: string | null;
    status: RegistrationRequestStatus;
    rejection_reason: string | null;
    correction_message: string | null;
    has_password_set?: boolean;
    created_at: string;
    reviewed_at: string | null;
  };
}> {
  return invokeEdgeFunction('student-onboarding', {
    action: 'check_status',
    registrationNumber: params.registrationNumber.trim().toUpperCase(),
    universityEmail: params.universityEmail.trim().toLowerCase(),
  });
}

export async function resendStudentVerificationEmail(
  universityEmail: string
): Promise<{ ok: boolean; emailDelivery: EmailDeliveryResult }> {
  return invokeEdgeFunction('student-onboarding', {
    action: 'resend_verification',
    universityEmail: universityEmail.trim().toLowerCase(),
  });
}

export async function verifyStudentEmailToken(token: string): Promise<{
  ok: boolean;
  status: RegistrationRequestStatus;
  studentName: string;
  registrationNumber: string;
  emailDelivery: EmailDeliveryResult;
}> {
  return invokeEdgeFunction('student-onboarding', {
    action: 'verify_email',
    token,
  });
}

export async function validateInvitationToken(token: string): Promise<{
  ok: boolean;
  invitation: {
    studentName: string;
    registrationNumber: string;
    universityEmail: string;
    programme: string;
    academicYear: string;
    expiresAt: string;
  };
}> {
  return invokeEdgeFunction('student-onboarding', {
    action: 'validate_invitation',
    token,
  });
}

export async function acceptStudentInvitation(params: {
  token: string;
  programme: string;
  academicYear: string;
  mobileNumber?: string;
}): Promise<{
  ok: boolean;
  requestId: string;
  status: RegistrationRequestStatus;
  emailDelivery: EmailDeliveryResult;
}> {
  return invokeEdgeFunction('student-onboarding', {
    action: 'accept_invitation',
    token: params.token,
    programme: params.programme.trim(),
    academicYear: params.academicYear.trim(),
    mobileNumber: params.mobileNumber?.trim() || null,
  });
}

export async function validateCorrectionToken(token: string): Promise<{
  ok: boolean;
  application: StudentRegistrationRequestRecord;
}> {
  return invokeEdgeFunction('student-onboarding', {
    action: 'validate_correction',
    token,
  });
}

export async function submitApplicationCorrection(params: {
  token: string;
  fullName: string;
  registrationNumber: string;
  programme: string;
  academicYear: string;
  mobileNumber?: string;
}): Promise<{ ok: boolean; status: RegistrationRequestStatus }> {
  return invokeEdgeFunction('student-onboarding', {
    action: 'submit_correction',
    token: params.token,
    fullName: params.fullName.trim(),
    registrationNumber: params.registrationNumber.trim().toUpperCase(),
    programme: params.programme.trim(),
    academicYear: params.academicYear.trim(),
    mobileNumber: params.mobileNumber?.trim() || null,
  });
}

export async function validateActivationToken(token: string): Promise<{
  ok: boolean;
  applicant: {
    fullName: string;
    registrationNumber: string;
    universityEmail: string;
    expiresAt: string;
  };
}> {
  return invokeEdgeFunction('student-onboarding', {
    action: 'validate_activation',
    token,
  });
}

export async function activateStudentAccount(params: {
  token: string;
  password: string;
}): Promise<{
  ok: boolean;
  email: string;
  emailDelivery: EmailDeliveryResult;
}> {
  return invokeEdgeFunction('student-onboarding', {
    action: 'activate_account',
    token: params.token,
    password: params.password,
  });
}

// ---------------------------------------------------------------------------
// Admin Onboarding & Registration Management
// ---------------------------------------------------------------------------

export async function fetchAdminOnboardingOverview(): Promise<{
  requests: StudentRegistrationRequestRecord[];
  invitations: StudentInvitationRecord[];
  emailLogs: EmailDispatchLogRecord[];
}> {
  const supabase = requireSupabase();

  const [reqRes, invRes, logRes] = await Promise.all([
    supabase
      .from('student_registration_requests')
      .select('*')
      .order('created_at', { ascending: false }),
    supabase
      .from('student_invitations')
      .select('*')
      .order('created_at', { ascending: false }),
    supabase
      .from('email_dispatch_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(30),
  ]);

  if (reqRes.error) throw new Error(reqRes.error.message);
  if (invRes.error) throw new Error(invRes.error.message);
  if (logRes.error) throw new Error(logRes.error.message);

  return {
    requests: (reqRes.data ?? []) as StudentRegistrationRequestRecord[],
    invitations: (invRes.data ?? []) as StudentInvitationRecord[],
    emailLogs: (logRes.data ?? []) as EmailDispatchLogRecord[],
  };
}

export async function fetchRegistrationStatusHistory(
  requestId: string
): Promise<RegistrationStatusHistoryRecord[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('registration_status_history')
    .select('*')
    .eq('request_id', requestId)
    .order('created_at', { ascending: false });

  if (error) throw new Error(error.message);
  return (data ?? []) as RegistrationStatusHistoryRecord[];
}

export async function createStudentInvitationAdmin(params: {
  studentName: string;
  registrationNumber: string;
  universityEmail: string;
  programme?: string;
  academicYear?: string;
  batchId?: string;
  batchName?: string;
}): Promise<{
  ok: boolean;
  invitation: StudentInvitationRecord;
  emailDelivery: EmailDeliveryResult;
}> {
  return invokeEdgeFunction('admin-onboarding-actions', {
    action: 'create_invitation',
    studentName: params.studentName.trim(),
    registrationNumber: params.registrationNumber.trim().toUpperCase(),
    universityEmail: params.universityEmail.trim().toLowerCase(),
    programme: params.programme?.trim() || null,
    academicYear: params.academicYear?.trim() || null,
    batchId: params.batchId?.trim() || null,
    batchName: params.batchName?.trim() || null,
  });
}

export async function resendStudentInvitationAdmin(invitationId: string): Promise<{
  ok: boolean;
  invitation: StudentInvitationRecord;
  emailDelivery: EmailDeliveryResult;
}> {
  return invokeEdgeFunction('admin-onboarding-actions', {
    action: 'resend_invitation',
    invitationId,
  });
}

export async function cancelStudentInvitationAdmin(
  invitationId: string
): Promise<{ ok: boolean }> {
  return invokeEdgeFunction('admin-onboarding-actions', {
    action: 'cancel_invitation',
    invitationId,
  });
}

export async function approveRegistrationAdmin(params: {
  requestId: string;
  verifiedConfirmation: boolean;
}): Promise<{
  ok: boolean;
  application: StudentRegistrationRequestRecord;
  emailDelivery: EmailDeliveryResult;
}> {
  return invokeEdgeFunction('admin-onboarding-actions', {
    action: 'approve_registration',
    requestId: params.requestId,
    verifiedConfirmation: params.verifiedConfirmation,
  });
}

export async function regenerateActivationAdmin(requestId: string): Promise<{
  ok: boolean;
  emailDelivery: EmailDeliveryResult;
}> {
  return invokeEdgeFunction('admin-onboarding-actions', {
    action: 'regenerate_activation',
    requestId,
  });
}

export async function rejectRegistrationAdmin(params: {
  requestId: string;
  rejectionReason: string;
}): Promise<{
  ok: boolean;
  application: StudentRegistrationRequestRecord;
  emailDelivery: EmailDeliveryResult;
}> {
  return invokeEdgeFunction('admin-onboarding-actions', {
    action: 'reject_registration',
    requestId: params.requestId,
    rejectionReason: params.rejectionReason.trim(),
  });
}

export async function requestCorrectionAdmin(params: {
  requestId: string;
  correctionMessage: string;
}): Promise<{
  ok: boolean;
  application: StudentRegistrationRequestRecord;
  emailDelivery: EmailDeliveryResult;
}> {
  return invokeEdgeFunction('admin-onboarding-actions', {
    action: 'request_correction',
    requestId: params.requestId,
    correctionMessage: params.correctionMessage.trim(),
  });
}

export async function resendRegistrationVerificationAdmin(
  requestId: string
): Promise<{ ok: boolean; emailDelivery: EmailDeliveryResult }> {
  return invokeEdgeFunction('admin-onboarding-actions', {
    action: 'resend_verification',
    requestId,
  });
}
