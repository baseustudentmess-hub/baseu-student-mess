import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Eye,
  EyeOff,
  GraduationCap,
  Hash,
  KeyRound,
  Lock,
  Mail,
  Phone,
  RefreshCw,
  ShieldCheck,
  User,
} from 'lucide-react';
import { Button, Input, Select, StatusBadge } from '../design-system';
import { signInWithPortalCredentials } from '../services/authService';
import {
  acceptStudentInvitation,
  activateStudentAccount,
  checkRegistrationStatus,
  resendStudentVerificationEmail,
  submitApplicationCorrection,
  submitSelfRegistration,
  validateActivationToken,
  validateCorrectionToken,
  validateInvitationToken,
  validatePasswordStrength,
  validateSelfRegistrationInput,
  verifyStudentEmailToken,
} from '../services/onboardingService';
import type {
  AuthSession,
  EmailDeliveryResult,
  PublicBatchOption,
  RegistrationRequestStatus,
  StudentRegistrationRequestRecord,
} from '../types/portal';

const PROGRAMMES = [
  'B.Sc. (Hons.) Economics',
  'M.Sc. Economics',
  'M.Sc. Financial Economics',
  'Integrated M.Sc. Economics',
  'Ph.D. Economics',
  'Other',
];

const ACADEMIC_YEARS = [
  '1st Year',
  '2nd Year',
  '3rd Year',
  '4th Year',
  '5th Year',
  'Doctoral Researcher',
];

function extractTokenFromUrlOrInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    if (trimmed.includes('://') || trimmed.includes('?')) {
      const parsed = new URL(
        trimmed.startsWith('http') ? trimmed : `https://portal.local/${trimmed}`
      );
      const tokenParam = parsed.searchParams.get('token');
      if (tokenParam) return tokenParam.trim();
    }
  } catch {
    // Not a URL; treat as raw token
  }
  return trimmed;
}

function getQueryToken(): string {
  if (typeof window === 'undefined') return '';
  return new URLSearchParams(window.location.search).get('token')?.trim() ?? '';
}

const EmailDeliveryNotice: React.FC<{
  delivery?: EmailDeliveryResult | null;
  recipientEmail: string;
}> = ({ delivery, recipientEmail }) => {
  if (!delivery) return null;

  if (delivery.delivered) {
    return (
      <div className="rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/60 p-4 flex items-start gap-3 text-xs text-[#245235] leading-relaxed">
        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
        <div>
          <p className="font-semibold">Email sent to {recipientEmail}</p>
          <p className="mt-1 text-[#245235]/90">
            Please check your university inbox (and spam folder) and follow the
            secure link to continue.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 p-4 flex items-start gap-3 text-xs text-[#6F5524] leading-relaxed"
    >
      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
      <div>
        <p className="font-semibold">
          Record saved — automated email delivery is not configured
        </p>
        <p className="mt-1">
          {delivery.reason ??
            'Transactional email secrets (RESEND_API_KEY) are not configured on the Supabase Edge Functions environment yet.'}
        </p>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 1. Self-Registration ("Create New Account")
// ---------------------------------------------------------------------------

interface RegisterViewProps {
  approvedDomains: string[];
  publicBatches?: PublicBatchOption[];
  configured: boolean;
  onNavigate: (path: string) => void;
}

export const SelfRegistrationView: React.FC<RegisterViewProps> = ({
  approvedDomains,
  publicBatches = [],
  configured,
  onNavigate,
}) => {
  const [fullName, setFullName] = useState('');
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [universityEmail, setUniversityEmail] = useState('');
  const [programmeChoice, setProgrammeChoice] = useState(PROGRAMMES[0]);
  const [customProgramme, setCustomProgramme] = useState('');
  const [academicYear, setAcademicYear] = useState(ACADEMIC_YEARS[0]);
  const [batchId, setBatchId] = useState('');
  const [customBatchName, setCustomBatchName] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [submittedState, setSubmittedState] = useState<{
    email: string;
    delivery: EmailDeliveryResult;
  } | null>(null);
  const [resending, setResending] = useState(false);
  const [resendMessage, setResendMessage] = useState<string | null>(null);

  const effectiveProgramme =
    programmeChoice === 'Other' ? customProgramme.trim() : programmeChoice;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    const selectedBatch = publicBatches.find((b) => b.id === batchId);
    const resolvedBatchName = selectedBatch?.batch_name || customBatchName.trim();

    const validation = validateSelfRegistrationInput(
      {
        fullName,
        registrationNumber,
        universityEmail,
        programme: effectiveProgramme,
        academicYear,
        batchId: batchId || undefined,
        batchName: resolvedBatchName || undefined,
        mobileNumber,
        password,
        confirmPassword,
      },
      approvedDomains
    );

    if (!validation.valid) {
      setErrors(validation.errors);
      return;
    }

    setErrors({});
    setSubmitting(true);
    try {
      const res = await submitSelfRegistration({
        fullName,
        registrationNumber,
        universityEmail,
        programme: effectiveProgramme,
        academicYear,
        batchId: batchId || undefined,
        batchName: resolvedBatchName || undefined,
        mobileNumber,
        password,
        confirmPassword,
      });
      setSubmittedState({
        email: universityEmail.trim().toLowerCase(),
        delivery: res.emailDelivery,
      });
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Unable to submit registration.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async () => {
    if (!submittedState) return;
    setResending(true);
    setResendMessage(null);
    setSubmitError(null);
    try {
      const res = await resendStudentVerificationEmail(submittedState.email);
      setSubmittedState({
        email: submittedState.email,
        delivery: res.emailDelivery,
      });
      setResendMessage(
        res.emailDelivery.delivered
          ? 'A fresh verification link has been sent to your university email.'
          : 'Verification request updated, but email delivery is not configured on the server.'
      );
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Unable to resend verification.'
      );
    } finally {
      setResending(false);
    }
  };

  if (submittedState) {
    return (
      <div className="space-y-6">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#34465D] hover:text-[#142238] cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Student Login
        </button>

        <div>
          <h2 className="font-editorial text-3xl font-medium text-[#142238] tracking-[-0.02em]">
            Verify your university email
          </h2>
          <p className="mt-2 text-sm text-[#5F6B78] leading-relaxed">
            Your registration request has been recorded with status{' '}
            <span className="font-medium text-[#142238]">
              Pending Email Verification
            </span>
            .
          </p>
        </div>

        <EmailDeliveryNotice
          delivery={submittedState.delivery}
          recipientEmail={submittedState.email}
        />

        {resendMessage && (
          <div className="rounded-xl bg-[#F0F2F5] border border-[#34465D]/15 p-3.5 text-xs text-[#34465D] font-medium">
            {resendMessage}
          </div>
        )}

        {submitError && (
          <div
            role="alert"
            className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium"
          >
            {submitError}
          </div>
        )}

        <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 space-y-2 text-xs text-[#5F6B78]">
          <p className="font-semibold text-[#142238]">What happens next?</p>
          <ol className="list-decimal pl-4 space-y-1.5 leading-relaxed">
            <li>Open the verification link sent to your university email.</li>
            <li>
              Your application enters the Mess Committee queue for manual
              verification against university registration records.
            </li>
            <li>
              Once approved, you will receive a single-use activation link to set
              your password.
            </li>
          </ol>
        </div>

        <div className="flex flex-col sm:flex-row gap-3">
          <Button
            type="button"
            variant="secondary"
            onClick={handleResend}
            loading={resending}
            leftIcon={<RefreshCw className="w-4 h-4" />}
          >
            Resend Verification Email
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => onNavigate('/registration-status')}
          >
            Check Application Status
          </Button>
          <Button type="button" variant="primary" onClick={() => onNavigate('/')}>
            Return to Sign In
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => onNavigate('/')}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#34465D] hover:text-[#142238] mb-4 cursor-pointer"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        Back to Student Login
      </button>

      <h2 className="font-editorial text-3xl font-medium text-[#142238] tracking-[-0.02em]">
        Create student account
      </h2>
      <p className="mt-2 text-sm text-[#5F6B78] leading-relaxed">
        Submit your details for verification by Student-Run Mess Committee, BASEU. Your account remains locked until administrator approval.
      </p>

      {submitError && (
        <div
          role="alert"
          className="mt-5 rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium leading-relaxed"
        >
          {submitError}
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
        <Input
          label="Full Name *"
          placeholder="As registered with BASE University"
          value={fullName}
          onChange={(e) => {
            setFullName(e.target.value);
            if (errors.fullName) setErrors((p) => ({ ...p, fullName: '' }));
          }}
          error={errors.fullName}
          leftIcon={<User className="w-4 h-4" />}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input
            label="University Registration No. *"
            placeholder="e.g. BASE2025042"
            value={registrationNumber}
            onChange={(e) => {
              setRegistrationNumber(e.target.value);
              if (errors.registrationNumber) {
                setErrors((p) => ({ ...p, registrationNumber: '' }));
              }
            }}
            error={errors.registrationNumber}
            leftIcon={<Hash className="w-4 h-4" />}
          />

          <Input
            label="Mobile Number (Optional)"
            type="tel"
            placeholder="10-digit mobile"
            value={mobileNumber}
            onChange={(e) => {
              setMobileNumber(e.target.value);
              if (errors.mobileNumber) {
                setErrors((p) => ({ ...p, mobileNumber: '' }));
              }
            }}
            error={errors.mobileNumber}
            leftIcon={<Phone className="w-4 h-4" />}
          />
        </div>

        <Input
          label="Email Address *"
          type="email"
          placeholder={
            approvedDomains.length > 0
              ? `name.surname@${approvedDomains[0]}`
              : 'student@university.edu'
          }
          value={universityEmail}
          onChange={(e) => {
            setUniversityEmail(e.target.value);
            if (errors.universityEmail) {
              setErrors((p) => ({ ...p, universityEmail: '' }));
            }
          }}
          error={errors.universityEmail}
          helperText={
            !errors.universityEmail
              ? approvedDomains.length > 0
                ? `Approved institutional domain(s): @${approvedDomains.join(', @')}`
                : 'Use your active institutional or personal email address.'
              : undefined
          }
          leftIcon={<Mail className="w-4 h-4" />}
        />

        {publicBatches.length > 0 ? (
          <Select
            label="Batch"
            value={batchId}
            onChange={(e) => setBatchId(e.target.value)}
          >
            <option value="">Select your batch (optional)</option>
            {publicBatches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.batch_code} — {b.batch_name}
              </option>
            ))}
          </Select>
        ) : (
          <Input
            label="Batch (Optional)"
            placeholder="e.g., 2025-30 PGE / Batch A"
            value={customBatchName}
            onChange={(e) => setCustomBatchName(e.target.value)}
            leftIcon={<GraduationCap className="w-4 h-4" />}
          />
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Select
            label="Programme / Course *"
            value={programmeChoice}
            onChange={(e) => {
              setProgrammeChoice(e.target.value);
              if (errors.programme) setErrors((p) => ({ ...p, programme: '' }));
            }}
          >
            {PROGRAMMES.map((prog) => (
              <option key={prog} value={prog}>
                {prog}
              </option>
            ))}
          </Select>

          <Select
            label="Current Academic Year *"
            value={academicYear}
            onChange={(e) => {
              setAcademicYear(e.target.value);
              if (errors.academicYear) {
                setErrors((p) => ({ ...p, academicYear: '' }));
              }
            }}
          >
            {ACADEMIC_YEARS.map((yr) => (
              <option key={yr} value={yr}>
                {yr}
              </option>
            ))}
          </Select>
        </div>

        {programmeChoice === 'Other' && (
          <Input
            label="Specify Programme / Course *"
            placeholder="Enter exact course name"
            value={customProgramme}
            onChange={(e) => {
              setCustomProgramme(e.target.value);
              if (errors.programme) setErrors((p) => ({ ...p, programme: '' }));
            }}
            error={errors.programme}
            leftIcon={<BookOpen className="w-4 h-4" />}
          />
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input
            label="Create Password *"
            type={showPassword ? 'text' : 'password'}
            placeholder="Min 10 chars (upper, lower, digit)"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (errors.password) setErrors((p) => ({ ...p, password: '' }));
            }}
            leftIcon={<Lock className="w-4 h-4" />}
            rightElement={
              <button
                type="button"
                onClick={() => setShowPassword((p) => !p)}
                className="p-1.5 rounded-lg text-[#5F6B78] hover:text-[#142238] cursor-pointer"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            }
          />
          <Input
            label="Confirm Password *"
            type={showPassword ? 'text' : 'password'}
            placeholder="Re-enter password"
            value={confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (errors.password) setErrors((p) => ({ ...p, password: '' }));
            }}
            error={errors.password}
            leftIcon={<Lock className="w-4 h-4" />}
          />
        </div>

        <Button
          type="submit"
          variant="primary"
          size="lg"
          fullWidth
          loading={submitting}
          disabled={!configured}
          rightIcon={<ArrowRight className="w-4 h-4" />}
        >
          Submit Registration Request
        </Button>
      </form>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 2. Verify Email Token Handler
// ---------------------------------------------------------------------------

export const VerifyEmailView: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const token = getQueryToken();
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>(
    token ? 'loading' : 'error'
  );
  const [result, setResult] = useState<{
    studentName: string;
    registrationNumber: string;
    delivery?: EmailDeliveryResult;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(
    token ? null : 'Verification token is missing from the URL.'
  );

  useEffect(() => {
    if (!token) return;
    let active = true;
    verifyStudentEmailToken(token)
      .then((res) => {
        if (!active) return;
        setResult({
          studentName: res.studentName,
          registrationNumber: res.registrationNumber,
          delivery: res.emailDelivery,
        });
        setStatus('success');
      })
      .catch((err) => {
        if (!active) return;
        setErrorMsg(
          err instanceof Error ? err.message : 'Unable to verify email token.'
        );
        setStatus('error');
      });
    return () => {
      active = false;
    };
  }, [token]);

  return (
    <div className="space-y-6">
      <button
        type="button"
        onClick={() => onNavigate('/')}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#34465D] hover:text-[#142238] cursor-pointer"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        Back to Student Login
      </button>

      {status === 'loading' ? (
        <div className="py-8 text-center space-y-3">
          <div className="w-10 h-10 rounded-full border-2 border-[#142238]/20 border-t-[#142238] animate-spin mx-auto" />
          <h2 className="font-editorial text-2xl font-medium text-[#142238]">
            Verifying your university email
          </h2>
          <p className="text-xs text-[#5F6B78]">
            Validating token integrity and updating your application...
          </p>
        </div>
      ) : status === 'success' && result ? (
        <>
          <div className="rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/60 p-5 flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-[#245235] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h2 className="font-editorial text-2xl font-medium text-[#142238]">
                Email verified & queued for committee review
              </h2>
              <p className="text-xs text-[#245235] leading-relaxed">
                Thank you, <span className="font-semibold">{result.studentName}</span>{' '}
                ({result.registrationNumber}). Your request is now marked{' '}
                <span className="font-semibold">Pending Admin Approval</span>.
              </p>
            </div>
          </div>

          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 text-xs text-[#5F6B78] leading-relaxed space-y-2">
            <p className="font-semibold text-[#142238]">Committee Manual Check</p>
            <p>
              The Mess & Hostel Administration Committee will manually verify your
              university registration details against residential records before
              issuing your single-use activation link.
            </p>
          </div>

          <Button type="button" variant="primary" fullWidth onClick={() => onNavigate('/')}>
            Return to Student Login
          </Button>
        </>
      ) : (
        <>
          <h2 className="font-editorial text-2xl font-medium text-[#142238]">
            Verification link invalid or expired
          </h2>
          <div
            role="alert"
            className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium"
          >
            {errorMsg ?? 'This email verification link is no longer valid.'}
          </div>
          <div className="flex flex-col sm:flex-row gap-3">
            <Button
              type="button"
              variant="secondary"
              onClick={() => onNavigate('/register')}
            >
              Start Registration
            </Button>
            <Button type="button" variant="primary" onClick={() => onNavigate('/')}>
              Return to Sign In
            </Button>
          </div>
        </>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// 3. Accept Invitation (/accept-invitation)
// ---------------------------------------------------------------------------

export const AcceptInvitationView: React.FC<{
  configured: boolean;
  onNavigate: (path: string) => void;
}> = ({ configured, onNavigate }) => {
  const urlToken = getQueryToken();
  const [tokenInput, setTokenInput] = useState(urlToken);
  const [activeToken, setActiveToken] = useState(urlToken);

  const [loadingInvite, setLoadingInvite] = useState(Boolean(urlToken));
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [invitation, setInvitation] = useState<{
    studentName: string;
    registrationNumber: string;
    universityEmail: string;
    programme: string;
    academicYear: string;
    expiresAt: string;
  } | null>(null);

  const [programme, setProgramme] = useState(PROGRAMMES[0]);
  const [academicYear, setAcademicYear] = useState(ACADEMIC_YEARS[0]);
  const [mobileNumber, setMobileNumber] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submittedDelivery, setSubmittedDelivery] =
    useState<EmailDeliveryResult | null>(null);

  useEffect(() => {
    if (!activeToken) return;
    let mounted = true;
    setLoadingInvite(true);
    setInviteError(null);

    validateInvitationToken(activeToken)
      .then((res) => {
        if (!mounted) return;
        setInvitation(res.invitation);
        if (res.invitation.programme) setProgramme(res.invitation.programme);
        if (res.invitation.academicYear) {
          setAcademicYear(res.invitation.academicYear);
        }
      })
      .catch((err) => {
        if (!mounted) return;
        setInvitation(null);
        setInviteError(
          err instanceof Error ? err.message : 'Unable to validate invitation link.'
        );
      })
      .finally(() => {
        if (mounted) setLoadingInvite(false);
      });

    return () => {
      mounted = false;
    };
  }, [activeToken]);

  const handleTokenLookup = (e: React.FormEvent) => {
    e.preventDefault();
    const extracted = extractTokenFromUrlOrInput(tokenInput);
    if (!extracted) {
      setInviteError('Please paste the invitation link or token sent to you.');
      return;
    }
    setActiveToken(extracted);
  };

  const handleAcceptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeToken || !invitation) return;
    setInviteError(null);
    if (programme.trim().length < 2 || !academicYear.trim()) {
      setInviteError('Programme and academic year are required.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await acceptStudentInvitation({
        token: activeToken,
        programme,
        academicYear,
        mobileNumber,
      });
      setSubmittedDelivery(res.emailDelivery);
    } catch (err) {
      setInviteError(
        err instanceof Error ? err.message : 'Unable to submit invitation acceptance.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (submittedDelivery && invitation) {
    return (
      <div className="space-y-6">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#34465D] hover:text-[#142238] cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Student Login
        </button>

        <h2 className="font-editorial text-3xl font-medium text-[#142238]">
          Invitation accepted — verify your email
        </h2>
        <p className="text-sm text-[#5F6B78] leading-relaxed">
          Your invited profile for{' '}
          <span className="font-medium text-[#142238]">
            {invitation.registrationNumber}
          </span>{' '}
          now enters email verification followed by Mess Committee approval.
        </p>

        <EmailDeliveryNotice
          delivery={submittedDelivery}
          recipientEmail={invitation.universityEmail}
        />

        <Button type="button" variant="primary" fullWidth onClick={() => onNavigate('/')}>
          Return to Sign In
        </Button>
      </div>
    );
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => onNavigate('/')}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#34465D] hover:text-[#142238] mb-4 cursor-pointer"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        Back to Student Login
      </button>

      <h2 className="font-editorial text-3xl font-medium text-[#142238] tracking-[-0.02em]">
        Accept Mess Portal Invitation
      </h2>
      <p className="mt-2 text-sm text-[#5F6B78] leading-relaxed">
        Confirm your invited student details to begin email verification and
        committee approval.
      </p>

      {inviteError && (
        <div
          role="alert"
          className="mt-5 rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium"
        >
          {inviteError}
        </div>
      )}

      {loadingInvite ? (
        <div className="py-10 text-center space-y-2">
          <div className="w-8 h-8 rounded-full border-2 border-[#142238]/20 border-t-[#142238] animate-spin mx-auto" />
          <p className="text-xs text-[#5F6B78]">Validating invitation token...</p>
        </div>
      ) : !invitation ? (
        <form onSubmit={handleTokenLookup} className="mt-6 space-y-4">
          <Input
            label="Invitation Link or Token"
            placeholder="Paste your invitation URL or token"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            leftIcon={<KeyRound className="w-4 h-4" />}
          />
          <Button
            type="submit"
            variant="primary"
            size="lg"
            fullWidth
            disabled={!configured}
            rightIcon={<ArrowRight className="w-4 h-4" />}
          >
            Verify Invitation
          </Button>
        </form>
      ) : (
        <form onSubmit={handleAcceptSubmit} className="mt-6 space-y-4">
          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 space-y-1.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[#5F6B78]">Student</span>
              <span className="font-semibold text-[#142238]">
                {invitation.studentName}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#5F6B78]">Registration No.</span>
              <span className="font-mono font-semibold text-[#142238]">
                {invitation.registrationNumber}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#5F6B78]">University Email</span>
              <span className="font-medium text-[#142238]">
                {invitation.universityEmail}
              </span>
            </div>
          </div>

          <Input
            label="Programme / Course *"
            value={programme}
            onChange={(e) => setProgramme(e.target.value)}
            leftIcon={<GraduationCap className="w-4 h-4" />}
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Select
              label="Current Academic Year *"
              value={academicYear}
              onChange={(e) => setAcademicYear(e.target.value)}
            >
              {ACADEMIC_YEARS.map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </Select>

            <Input
              label="Mobile Number (Optional)"
              type="tel"
              placeholder="10-digit mobile"
              value={mobileNumber}
              onChange={(e) => setMobileNumber(e.target.value)}
              leftIcon={<Phone className="w-4 h-4" />}
            />
          </div>

          <Button
            type="submit"
            variant="primary"
            size="lg"
            fullWidth
            loading={submitting}
            rightIcon={<ArrowRight className="w-4 h-4" />}
          >
            Confirm & Proceed to Email Verification
          </Button>
        </form>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// 4. Application Correction (/correct-application)
// ---------------------------------------------------------------------------

export const CorrectionApplicationView: React.FC<{
  onNavigate: (path: string) => void;
}> = ({ onNavigate }) => {
  const token = getQueryToken();
  const [loading, setLoading] = useState(Boolean(token));
  const [error, setError] = useState<string | null>(
    token ? null : 'Correction link token is missing.'
  );
  const [application, setApplication] =
    useState<StudentRegistrationRequestRecord | null>(null);

  const [fullName, setFullName] = useState('');
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [programme, setProgramme] = useState('');
  const [academicYear, setAcademicYear] = useState(ACADEMIC_YEARS[0]);
  const [mobileNumber, setMobileNumber] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!token) return;
    let active = true;
    validateCorrectionToken(token)
      .then((res) => {
        if (!active) return;
        setApplication(res.application);
        setFullName(res.application.full_name);
        setRegistrationNumber(res.application.registration_number);
        setProgramme(res.application.programme);
        setAcademicYear(res.application.academic_year);
        setMobileNumber(res.application.mobile_number ?? '');
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to validate correction link.'
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setError(null);
    setSubmitting(true);
    try {
      await submitApplicationCorrection({
        token,
        fullName,
        registrationNumber,
        programme,
        academicYear,
        mobileNumber,
      });
      setDone(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to resubmit application.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <button
        type="button"
        onClick={() => onNavigate('/')}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#34465D] hover:text-[#142238] cursor-pointer"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        Back to Student Login
      </button>

      {loading ? (
        <div className="py-10 text-center text-xs text-[#5F6B78]">
          Loading application details...
        </div>
      ) : done ? (
        <div className="space-y-4">
          <div className="rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/60 p-5 flex items-start gap-3 text-xs text-[#245235]">
            <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-sm text-[#142238]">
                Corrections resubmitted for approval
              </p>
              <p className="mt-1 leading-relaxed">
                Your application has returned to the Mess Committee{' '}
                <span className="font-semibold">Pending Approval</span> queue.
              </p>
            </div>
          </div>
          <Button type="button" variant="primary" fullWidth onClick={() => onNavigate('/')}>
            Return to Sign In
          </Button>
        </div>
      ) : !application ? (
        <div
          role="alert"
          className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium"
        >
          {error ?? 'Correction link is invalid or expired.'}
        </div>
      ) : (
        <>
          <h2 className="font-editorial text-2xl font-medium text-[#142238]">
            Update registration details
          </h2>

          {application.correction_message && (
            <div className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 p-4 text-xs text-[#6F5524] leading-relaxed">
              <p className="font-semibold uppercase tracking-wider text-[10px]">
                Committee Correction Request
              </p>
              <p className="mt-1">{application.correction_message}</p>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <Input
              label="Full Name *"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
            <Input
              label="University Registration No. *"
              value={registrationNumber}
              onChange={(e) => setRegistrationNumber(e.target.value)}
            />
            <Input
              label="Programme / Course *"
              value={programme}
              onChange={(e) => setProgramme(e.target.value)}
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Select
                label="Current Academic Year *"
                value={academicYear}
                onChange={(e) => setAcademicYear(e.target.value)}
              >
                {ACADEMIC_YEARS.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr}
                  </option>
                ))}
              </Select>
              <Input
                label="Mobile Number"
                value={mobileNumber}
                onChange={(e) => setMobileNumber(e.target.value)}
              />
            </div>

            <Button type="submit" variant="primary" fullWidth loading={submitting}>
              Resubmit for Committee Review
            </Button>
          </form>
        </>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// 5. Single-Use Account Activation + Password Creation (/activate-account)
// ---------------------------------------------------------------------------

export const ActivateAccountView: React.FC<{
  onNavigate: (path: string) => void;
  onLoginSuccess: (session: AuthSession) => void;
}> = ({ onNavigate, onLoginSuccess }) => {
  const token = getQueryToken();
  const [loading, setLoading] = useState(Boolean(token));
  const [error, setError] = useState<string | null>(
    token ? null : 'Activation token is missing from the URL.'
  );
  const [applicant, setApplicant] = useState<{
    fullName: string;
    registrationNumber: string;
    universityEmail: string;
    expiresAt: string;
  } | null>(null);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [activatedEmail, setActivatedEmail] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let active = true;
    validateActivationToken(token)
      .then((res) => {
        if (!active) return;
        setApplicant(res.applicant);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'This activation link is invalid or has expired.'
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !applicant) return;

    const strength = validatePasswordStrength(password, confirmPassword);
    if (!strength.valid) {
      setError(strength.error);
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const res = await activateStudentAccount({ token, password });
      try {
        const session = await signInWithPortalCredentials({
          email: res.email,
          password,
          expectedRole: 'student',
        });
        onLoginSuccess(session);
        onNavigate('/student');
        return;
      } catch {
        setActivatedEmail(res.email);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to activate account.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <button
        type="button"
        onClick={() => onNavigate('/')}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#34465D] hover:text-[#142238] cursor-pointer"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        Back to Student Login
      </button>

      {loading ? (
        <div className="py-10 text-center space-y-2">
          <div className="w-8 h-8 rounded-full border-2 border-[#142238]/20 border-t-[#142238] animate-spin mx-auto" />
          <p className="text-xs text-[#5F6B78]">
            Validating single-use activation link...
          </p>
        </div>
      ) : activatedEmail ? (
        <div className="space-y-4">
          <div className="rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/60 p-5 flex items-start gap-3 text-xs text-[#245235]">
            <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-sm text-[#142238]">
                Account activated
              </p>
              <p className="mt-1">
                Your BASE Mess Portal account ({activatedEmail}) is now active.
                You can sign in with your new password.
              </p>
            </div>
          </div>
          <Button type="button" variant="primary" fullWidth onClick={() => onNavigate('/')}>
            Proceed to Student Login
          </Button>
        </div>
      ) : !applicant ? (
        <>
          <h2 className="font-editorial text-2xl font-medium text-[#142238]">
            Activation link unavailable
          </h2>
          <div
            role="alert"
            className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium leading-relaxed"
          >
            {error ?? 'This single-use activation link is invalid, expired, or already used.'}
          </div>
          <p className="text-xs text-[#5F6B78] leading-relaxed">
            If your activation link has expired, please contact the Mess Office
            Administration to regenerate a fresh activation link.
          </p>
          <Button type="button" variant="primary" fullWidth onClick={() => onNavigate('/')}>
            Return to Student Login
          </Button>
        </>
      ) : (
        <>
          <div className="flex items-center gap-2 text-xs font-semibold text-[#245235]">
            <ShieldCheck className="w-4 h-4" />
            <span>Committee Approved · Single-Use Activation</span>
          </div>

          <h2 className="font-editorial text-3xl font-medium text-[#142238] tracking-[-0.02em]">
            Set your portal password
          </h2>

          <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 space-y-1.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[#5F6B78]">Approved Scholar</span>
              <span className="font-semibold text-[#142238]">
                {applicant.fullName}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#5F6B78]">Registration No.</span>
              <span className="font-mono font-semibold text-[#142238]">
                {applicant.registrationNumber}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#5F6B78]">University Email</span>
              <span className="font-medium text-[#142238]">
                {applicant.universityEmail}
              </span>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleActivate} className="space-y-4">
            <Input
              label="Create Password"
              type={showPassword ? 'text' : 'password'}
              placeholder="Minimum 10 characters (upper, lower, digit)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              leftIcon={<Lock className="w-4 h-4" />}
              rightElement={
                <button
                  type="button"
                  onClick={() => setShowPassword((p) => !p)}
                  className="p-1.5 rounded-lg text-[#5F6B78] hover:text-[#142238] cursor-pointer"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              }
            />

            <Input
              label="Confirm Password"
              type={showPassword ? 'text' : 'password'}
              placeholder="Re-enter your password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              leftIcon={<Lock className="w-4 h-4" />}
            />

            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              loading={submitting}
              rightIcon={<ArrowRight className="w-4 h-4" />}
            >
              Activate Account & Sign In
            </Button>
          </form>
        </>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// 6. Check Registration Application Status
// ---------------------------------------------------------------------------

const STATUS_DISPLAY_MAP: Record<
  RegistrationRequestStatus,
  { tone: 'pending' | 'approved' | 'rejected' | 'posted' | 'demo'; label: string }
> = {
  pending_email_verification: { tone: 'pending', label: 'Pending Verification' },
  pending_admin_approval: { tone: 'pending', label: 'Pending Approval' },
  correction_requested: { tone: 'demo', label: 'Correction Requested' },
  approved_pending_activation: { tone: 'posted', label: 'Approved · Awaiting Activation' },
  active: { tone: 'approved', label: 'Approved & Active' },
  rejected: { tone: 'rejected', label: 'Rejected' },
};

export const RegistrationStatusLookupView: React.FC<{
  configured: boolean;
  onNavigate: (path: string) => void;
}> = ({ configured, onNavigate }) => {
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [universityEmail, setUniversityEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Awaited<
    ReturnType<typeof checkRegistrationStatus>
  >['application'] | null>(null);

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);
    if (registrationNumber.trim().length < 3 || !universityEmail.includes('@')) {
      setError('Enter both your registration number and registered email address.');
      return;
    }
    setLoading(true);
    try {
      const res = await checkRegistrationStatus({
        registrationNumber,
        universityEmail,
      });
      setResult(res.application);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to retrieve application status.'
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      <button
        type="button"
        onClick={() => onNavigate('/')}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#34465D] hover:text-[#142238] cursor-pointer"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        Back to Student Login
      </button>

      <div>
        <h2 className="font-editorial text-3xl font-medium text-[#142238] tracking-[-0.02em]">
          Check registration status
        </h2>
        <p className="mt-2 text-sm text-[#5F6B78] leading-relaxed">
          Verify whether your Student-Run Mess Committee, BASEU account request is pending verification, approved, or requires correction.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleLookup} noValidate className="space-y-4">
        <Input
          label="University Registration No. *"
          placeholder="e.g., 24BASE001"
          value={registrationNumber}
          onChange={(e) => setRegistrationNumber(e.target.value)}
          leftIcon={<Hash className="w-4 h-4" />}
        />
        <Input
          label="Registered Email Address *"
          type="email"
          placeholder="Your registration email"
          value={universityEmail}
          onChange={(e) => setUniversityEmail(e.target.value)}
          leftIcon={<Mail className="w-4 h-4" />}
        />
        <Button
          type="submit"
          variant="primary"
          size="lg"
          fullWidth
          loading={loading}
          disabled={!configured}
        >
          Check Application Status
        </Button>
      </form>

      {result && (
        <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/12 p-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#142238] text-sm">
              {result.full_name}
            </span>
            <StatusBadge
              tone={STATUS_DISPLAY_MAP[result.status].tone}
              label={STATUS_DISPLAY_MAP[result.status].label}
            />
          </div>
          <div className="grid grid-cols-2 gap-2 text-[#5F6B78]">
            <p>
              Reg No:{' '}
              <span className="font-mono font-semibold text-[#142238]">
                {result.registration_number}
              </span>
            </p>
            <p>
              Batch:{' '}
              <span className="font-medium text-[#142238]">
                {result.batch_name ?? 'Standard'}
              </span>
            </p>
            <p className="col-span-2">
              Programme: {result.programme} ({result.academic_year})
            </p>
          </div>
          {result.status === 'rejected' && result.rejection_reason && (
            <div className="rounded-lg bg-[#FDF2F1] border border-[#9E342D]/20 p-2.5 text-[#9E342D]">
              <strong>Rejection Reason:</strong> {result.rejection_reason}
            </div>
          )}
          {result.status === 'correction_requested' && result.correction_message && (
            <div className="rounded-lg bg-[#F9F3E6] border border-[#C8AD7F]/40 p-2.5 text-[#6F5524]">
              <strong>Committee Note:</strong> {result.correction_message}
            </div>
          )}
          {result.status === 'active' && (
            <Button
              type="button"
              variant="approve"
              size="sm"
              fullWidth
              onClick={() => onNavigate('/')}
            >
              Sign In to Student Portal
            </Button>
          )}
        </div>
      )}
    </div>
  );
};
