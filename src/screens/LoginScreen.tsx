import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import {
  Button,
  Input,
  StatusBadge,
  motionTokens,
  useToast,
} from '../design-system';
import {
  BASE_FOOD_WALLET_PAISE,
  MONTHLY_FIXED_CHARGES_PAISE,
  REDUCTION_CREDIT_PER_DAY_PAISE,
  UNIVERSITY_CITY,
  UNIVERSITY_NAME,
  formatINR,
  getApprovedEmailDomains,
  isValidUniversityEmail,
} from '../domain/finance';
import { getSupabaseConfigStatus } from '../lib/supabase';
import {
  completeFirstLoginPasswordChange,
  completePasswordUpdate,
  fetchPublicLoginMetadata,
  sendPasswordReset,
  signInWithPortalCredentials,
} from '../services/authService';
import type { AuthSession, PublicBatchOption, UserRole } from '../types/portal';
import {
  AcceptInvitationView,
  ActivateAccountView,
  CorrectionApplicationView,
  RegistrationStatusLookupView,
  SelfRegistrationView,
  VerifyEmailView,
} from '../components/StudentOnboardingViews';

export type AuthScreenMode =
  | 'student'
  | 'admin'
  | 'reset-password'
  | 'force-change-password'
  | 'register'
  | 'registration-status'
  | 'verify-email'
  | 'accept-invitation'
  | 'correct-application'
  | 'activate-account';

interface LoginScreenProps {
  mode: AuthScreenMode;
  onNavigate: (path: string) => void;
  onLoginSuccess: (session: AuthSession) => void;
  onSignOut?: () => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  mode,
  onNavigate,
  onLoginSuccess,
  onSignOut,
}) => {
  const { showToast } = useToast();
  const configStatus = getSupabaseConfigStatus();

  const [approvedDomains, setApprovedDomains] = useState<string[]>(
    getApprovedEmailDomains()
  );
  const [publicBatches, setPublicBatches] = useState<PublicBatchOption[]>([]);
  const [liveFee, setLiveFee] = useState<{
    fixed_charge_paise: number;
    monthly_meal_allocation_paise: number;
    daily_meal_price_paise: number;
    total_monthly_fee_paise: number;
  } | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [forgotMode, setForgotMode] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  const [emailError, setEmailError] = useState<string | undefined>();
  const [passwordError, setPasswordError] = useState<string | undefined>();
  const [authError, setAuthError] = useState<string | undefined>();
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    setAuthError(undefined);
    setEmailError(undefined);
    setPasswordError(undefined);
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setForgotMode(false);
    setResetSent(false);
  }, [mode]);

  useEffect(() => {
    let active = true;
    fetchPublicLoginMetadata().then((meta) => {
      if (!active || !meta) return;
      setApprovedDomains(meta.approved_email_domains ?? []);
      setPublicBatches(meta.public_batches ?? []);
      setLiveFee({
        fixed_charge_paise: meta.fixed_charge_paise,
        monthly_meal_allocation_paise: meta.monthly_meal_allocation_paise,
        daily_meal_price_paise: meta.daily_meal_price_paise,
        total_monthly_fee_paise: meta.total_monthly_fee_paise,
      });
    });
    return () => {
      active = false;
    };
  }, []);

  const targetRole: UserRole = mode === 'admin' ? 'admin' : 'student';

  const handleSignInSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(undefined);

    if (!configStatus.configured) {
      setAuthError(
        `Supabase credentials are missing (${configStatus.missingKeys.join(
          ', '
        )}). Configure .env.local before signing in.`
      );
      return;
    }

    let hasError = false;
    const trimmedEmail = email.trim().toLowerCase();

    if (!trimmedEmail) {
      setEmailError('Please enter your email address.');
      hasError = true;
    } else if (
      targetRole === 'student' &&
      !isValidUniversityEmail(trimmedEmail, approvedDomains)
    ) {
      setEmailError(
        approvedDomains.length > 0
          ? `Only approved institutional email addresses (@${approvedDomains.join(
              ' or @'
            )}) are accepted.`
          : 'Please enter a valid email address.'
      );
      hasError = true;
    } else if (!trimmedEmail.includes('@')) {
      setEmailError('Please enter a valid email address.');
      hasError = true;
    } else {
      setEmailError(undefined);
    }

    if (!password || password.length < 6) {
      setPasswordError('Password must be at least 6 characters.');
      hasError = true;
    } else {
      setPasswordError(undefined);
    }

    if (hasError) return;

    setIsSubmitting(true);
    try {
      const session = await signInWithPortalCredentials({
        email: trimmedEmail,
        password,
        expectedRole: targetRole,
      });

      showToast({
        tone: 'success',
        title: `Signed in as ${session.name}`,
        description:
          session.role === 'admin'
            ? 'Authenticated Mess Office administrator session active.'
            : 'Connected to your BASE University mess ledger.',
      });

      onLoginSuccess(session);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to sign in right now.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(undefined);

    if (!configStatus.configured) {
      setAuthError(
        `Supabase credentials are missing (${configStatus.missingKeys.join(
          ', '
        )}).`
      );
      return;
    }

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !isValidUniversityEmail(trimmedEmail, approvedDomains)) {
      setEmailError(
        approvedDomains.length > 0
          ? `Enter your approved institutional email (@${approvedDomains.join(' or @')}).`
          : 'Enter a valid registered email address.'
      );
      return;
    }

    setIsSubmitting(true);
    try {
      await sendPasswordReset(trimmedEmail);
      setResetSent(true);
      showToast({
        tone: 'info',
        title: 'Password reset link requested',
        description: `If ${trimmedEmail} is registered, a reset email has been dispatched.`,
      });
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to send reset email.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePasswordRecoverySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(undefined);

    if (password.length < 8) {
      setPasswordError('New password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setPasswordError('Passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      if (mode === 'force-change-password') {
        const updatedSession = await completeFirstLoginPasswordChange(password);
        showToast({
          tone: 'success',
          title: 'Personal password saved',
          description: 'Your account is now secured. Welcome to your mess ledger.',
        });
        onLoginSuccess(updatedSession);
      } else {
        await completePasswordUpdate(password);
        showToast({
          tone: 'success',
          title: 'Password updated successfully',
          description: 'You can now sign in with your new university password.',
        });
        onNavigate('/');
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to update password.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const foodWalletPaise =
    liveFee?.monthly_meal_allocation_paise ?? BASE_FOOD_WALLET_PAISE;
  const dailyMealRatePaise =
    liveFee?.daily_meal_price_paise ?? REDUCTION_CREDIT_PER_DAY_PAISE;
  const totalMonthlyFee =
    liveFee?.total_monthly_fee_paise ??
    MONTHLY_FIXED_CHARGES_PAISE + BASE_FOOD_WALLET_PAISE;

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-[#F7F7F3]">
      {/* Left Institutional Architectural Composition (Preserved from Phase 1) */}
      <motion.section
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: motionTokens.durationSlow, ease: motionTokens.easeOut }}
        aria-label="Institutional overview"
        className="relative lg:w-[48%] xl:w-[50%] bg-[#142238] text-white px-6 py-10 sm:px-12 sm:py-14 lg:px-14 lg:py-16 flex flex-col justify-between overflow-hidden"
      >
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 w-full h-full opacity-[0.07]"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <pattern
              id="arch-grid"
              width="64"
              height="64"
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M 64 0 L 0 0 0 64"
                fill="none"
                stroke="#C8AD7F"
                strokeWidth="0.75"
              />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#arch-grid)" />
          <circle
            cx="88%"
            cy="18%"
            r="190"
            fill="none"
            stroke="#C8AD7F"
            strokeWidth="0.8"
          />
          <circle
            cx="88%"
            cy="18%"
            r="260"
            fill="none"
            stroke="#9DBBA5"
            strokeWidth="0.6"
          />
        </svg>

        <div className="relative z-10 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="w-11 h-11 shrink-0 rounded-xl bg-white/[0.08] border border-[#C8AD7F]/40 flex items-center justify-center font-editorial text-xl font-semibold text-[#C8AD7F]">
              B
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#C8AD7F]">
                {UNIVERSITY_CITY} · Est. 2017
              </p>
              <p className="text-sm font-medium text-white/95 leading-snug">
                Student-Run Mess Committee, BASEU · {UNIVERSITY_NAME}
              </p>
            </div>
          </div>
        </div>

        <div className="relative z-10 my-10 lg:my-0 max-w-xl">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.06] border border-white/12 text-xs text-[#9DBBA5] mb-6">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>
              {mode === 'admin'
                ? 'Mess Committee & Administration Console'
                : 'Residential Mess & Dining Ledger'}
            </span>
          </div>

          <h1 className="font-editorial text-3xl sm:text-4xl xl:text-[44px] font-normal leading-[1.14] tracking-[-0.02em] text-white">
            {mode === 'admin'
              ? 'Operational control with verifiable audit trails.'
              : 'Clarity and accountability for every campus meal cycle.'}
          </h1>

          <p className="mt-5 text-sm sm:text-base text-white/70 leading-relaxed max-w-md">
            {mode === 'admin'
              ? 'Dedicated portal for Mess Office administrators to onboard resident accounts, review reduction requests, and issue verified ledger credits.'
              : 'Designed for the 300 resident scholars of BASE University. Track monthly fixed charges, manage your food wallet, and submit mess reduction applications.'}
          </p>
        </div>

        <div className="relative z-10 pt-8 border-t border-white/12 grid grid-cols-3 gap-4 sm:gap-6">
          <div>
            <p className="text-[11px] uppercase tracking-[0.08em] text-white/55">
              Monthly Fee
            </p>
            <p className="mt-1.5 font-editorial text-xl sm:text-2xl text-white tabular-nums">
              {formatINR(totalMonthlyFee)}
            </p>
            <p className="text-[11px] text-white/55 mt-0.5">
              Fixed + Food Wallet
            </p>
          </div>

          <div>
            <p className="text-[11px] uppercase tracking-[0.08em] text-white/55">
              Food Wallet
            </p>
            <p className="mt-1.5 font-editorial text-xl sm:text-2xl text-[#9DBBA5] tabular-nums">
              {formatINR(foodWalletPaise)}
            </p>
            <p className="text-[11px] text-white/55 mt-0.5">
              Base monthly credit
            </p>
          </div>

          <div>
            <p className="text-[11px] uppercase tracking-[0.08em] text-white/55">
              Reduction
            </p>
            <p className="mt-1.5 font-editorial text-xl sm:text-2xl text-[#C8AD7F] tabular-nums">
              {formatINR(dailyMealRatePaise)}
            </p>
            <p className="text-[11px] text-white/55 mt-0.5">
              Per approved day
            </p>
          </div>
        </div>
      </motion.section>

      {/* Right Authentication Workspace */}
      <main className="flex-1 flex flex-col justify-center px-5 py-10 sm:px-10 lg:px-16">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{
            duration: motionTokens.durationBase,
            ease: motionTokens.easeOut,
          }}
          className={[
            'w-full mx-auto',
            mode === 'register' ||
            mode === 'accept-invitation' ||
            mode === 'correct-application'
              ? 'max-w-[470px]'
              : 'max-w-[420px]',
          ].join(' ')}
        >
          <div className="flex items-center justify-between gap-2 mb-6">
            <StatusBadge
              tone={
                !configStatus.configured
                  ? 'pending'
                  : mode === 'admin'
                  ? 'compulsory'
                  : 'approved'
              }
              label={
                !configStatus.configured
                  ? 'Supabase Config Required'
                  : mode === 'admin'
                  ? 'Admin Route · Role Protected'
                  : mode === 'force-change-password'
                  ? 'First-Login Security Step'
                  : mode === 'register' ||
                    mode === 'registration-status' ||
                    mode === 'verify-email' ||
                    mode === 'accept-invitation' ||
                    mode === 'correct-application' ||
                    mode === 'activate-account'
                  ? 'Student Onboarding'
                  : 'University Auth Active'
              }
            />
            <span className="text-xs text-[#5F6B78] tabular-nums">
              AY 2026–27
            </span>
          </div>

          {!configStatus.configured && (
            <div
              role="status"
              className="mb-6 rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 p-4 flex items-start gap-3 text-xs text-[#6F5524] leading-relaxed"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#8A6727]" />
              <div>
                <p className="font-semibold text-[#142238]">
                  Supabase environment variables not configured
                </p>
                <p className="mt-1">
                  Add{' '}
                  <code className="font-mono text-[11px] bg-white/70 px-1 py-0.5 rounded">
                    {configStatus.missingKeys.join(', ')}
                  </code>{' '}
                  to <code className="font-mono text-[11px]">.env.local</code>{' '}
                  and run the SQL migrations in{' '}
                  <code className="font-mono text-[11px]">
                    supabase/migrations/
                  </code>{' '}
                  to connect live authentication and database records.
                </p>
              </div>
            </div>
          )}

          {mode === 'register' ? (
            <SelfRegistrationView
              approvedDomains={approvedDomains}
              publicBatches={publicBatches}
              configured={configStatus.configured}
              onNavigate={onNavigate}
            />
          ) : mode === 'registration-status' ? (
            <RegistrationStatusLookupView
              configured={configStatus.configured}
              onNavigate={onNavigate}
            />
          ) : mode === 'verify-email' ? (
            <VerifyEmailView onNavigate={onNavigate} />
          ) : mode === 'accept-invitation' ? (
            <AcceptInvitationView
              configured={configStatus.configured}
              onNavigate={onNavigate}
            />
          ) : mode === 'correct-application' ? (
            <CorrectionApplicationView onNavigate={onNavigate} />
          ) : mode === 'activate-account' ? (
            <ActivateAccountView
              onNavigate={onNavigate}
              onLoginSuccess={onLoginSuccess}
            />
          ) : mode === 'reset-password' || mode === 'force-change-password' ? (
            <>
              <h2 className="font-editorial text-3xl font-medium text-[#142238] tracking-[-0.02em]">
                {mode === 'force-change-password'
                  ? 'Change initial password'
                  : 'Set a new password'}
              </h2>
              <p className="mt-2 text-sm text-[#5F6B78] leading-relaxed">
                {mode === 'force-change-password'
                  ? 'Your account uses a generated initial password. Choose a personal password (minimum 8 characters) to continue.'
                  : 'Choose a strong password (minimum 8 characters) to complete your account recovery or invitation onboarding.'}
              </p>

              {authError && (
                <div
                  role="alert"
                  className="mt-5 rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium"
                >
                  {authError}
                </div>
              )}

              <form
                onSubmit={handlePasswordRecoverySubmit}
                noValidate
                className="mt-6 space-y-5"
              >
                <Input
                  label="New Password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (passwordError) setPasswordError(undefined);
                  }}
                  leftIcon={<KeyRound className="w-4 h-4" />}
                  rightElement={
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="p-1.5 rounded-lg text-[#5F6B78] hover:text-[#142238] cursor-pointer"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      aria-pressed={showPassword}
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
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (passwordError) setPasswordError(undefined);
                  }}
                  error={passwordError}
                  leftIcon={<Lock className="w-4 h-4" />}
                />

                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  fullWidth
                  loading={isSubmitting}
                >
                  Update Password
                </Button>

                {mode === 'force-change-password' && onSignOut && (
                  <div className="pt-2 text-center">
                    <button
                      type="button"
                      onClick={onSignOut}
                      className="text-xs font-medium text-[#5F6B78] hover:text-[#142238] cursor-pointer"
                    >
                      Sign out and switch account
                    </button>
                  </div>
                )}
              </form>
            </>
          ) : forgotMode ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setForgotMode(false);
                  setResetSent(false);
                  setAuthError(undefined);
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#34465D] hover:text-[#142238] mb-4 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to sign in
              </button>

              <h2 className="font-editorial text-3xl font-medium text-[#142238] tracking-[-0.02em]">
                Reset portal password
              </h2>
              <p className="mt-2 text-sm text-[#5F6B78] leading-relaxed">
                Enter your onboarded university email address and we will send a
                password recovery link.
              </p>

              {authError && (
                <div
                  role="alert"
                  className="mt-5 rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium"
                >
                  {authError}
                </div>
              )}

              {resetSent ? (
                <div className="mt-6 rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/60 p-4 flex items-start gap-3 text-xs text-[#245235]">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <p>
                    Recovery instructions have been sent to{' '}
                    <span className="font-semibold">{email}</span> if an active
                    account exists.
                  </p>
                </div>
              ) : (
                <form
                  onSubmit={handleForgotSubmit}
                  noValidate
                  className="mt-6 space-y-5"
                >
                  <Input
                    label="Registered Email"
                    type="email"
                    autoComplete="email"
                    placeholder={
                      approvedDomains.length > 0
                        ? `name.surname@${approvedDomains[0]}`
                        : 'student@university.edu'
                    }
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (emailError) setEmailError(undefined);
                    }}
                    error={emailError}
                    leftIcon={<Mail className="w-4 h-4" />}
                  />

                  <Button
                    type="submit"
                    variant="primary"
                    size="lg"
                    fullWidth
                    loading={isSubmitting}
                    disabled={!configStatus.configured}
                  >
                    Send Recovery Link
                  </Button>
                </form>
              )}
            </>
          ) : (
            <>
              <h2 className="font-editorial text-3xl font-medium text-[#142238] tracking-[-0.02em]">
                {mode === 'admin'
                  ? 'Mess Office Admin Sign-In'
                  : 'Sign in to your portal'}
              </h2>
              <p className="mt-2 text-sm text-[#5F6B78] leading-relaxed">
                {mode === 'admin' ? (
                  'Restricted to authorized Mess & Hostel administrators verified by database role.'
                ) : approvedDomains.length > 0 ? (
                  <>
                    Use your active{' '}
                    <span className="font-medium text-[#202A36]">
                      @{approvedDomains.join(' / @')}
                    </span>{' '}
                    institutional credentials for Student-Run Mess Committee, BASEU.
                  </>
                ) : (
                  'Use your active Student-Run Mess Committee, BASEU credentials to access your mess wallet and reduction ledger.'
                )}
              </p>

              {authError && (
                <div
                  role="alert"
                  className="mt-5 rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-4 py-3 text-xs text-[#9E342D] font-medium leading-relaxed"
                >
                  {authError}
                </div>
              )}

              <form
                onSubmit={handleSignInSubmit}
                noValidate
                className="mt-6 space-y-5"
              >
                <Input
                  label={
                    mode === 'admin' ? 'Administrator Email' : 'Email Address'
                  }
                  type="email"
                  autoComplete="email"
                  placeholder={
                    approvedDomains.length > 0
                      ? mode === 'admin'
                        ? `mess.office@${approvedDomains[0]}`
                        : `name.surname@${approvedDomains[0]}`
                      : mode === 'admin'
                      ? 'mess.office@university.edu'
                      : 'student@university.edu'
                  }
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (emailError) setEmailError(undefined);
                  }}
                  error={emailError}
                  helperText={
                    !emailError && mode === 'student' && approvedDomains.length > 0
                      ? `Only @${approvedDomains.join(
                          ' or @'
                        )} addresses are accepted.`
                      : undefined
                  }
                  leftIcon={<Mail className="w-4 h-4" />}
                />

                <div className="space-y-1.5">
                  <Input
                    label="Password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (passwordError) setPasswordError(undefined);
                    }}
                    error={passwordError}
                    leftIcon={<Lock className="w-4 h-4" />}
                    rightElement={
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="p-1.5 rounded-lg text-[#5F6B78] hover:text-[#142238] hover:bg-[#F7F7F3] transition-colors cursor-pointer"
                        aria-label={
                          showPassword ? 'Hide password' : 'Show password'
                        }
                        aria-pressed={showPassword}
                      >
                        {showPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    }
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => setForgotMode(true)}
                      className="text-xs font-medium text-[#34465D] hover:text-[#142238] cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  </div>
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  fullWidth
                  loading={isSubmitting}
                  disabled={!configStatus.configured}
                  rightIcon={<ArrowRight className="w-4 h-4" />}
                >
                  {mode === 'admin'
                    ? 'Sign in to Admin Console'
                    : 'Sign in to Student Portal'}
                </Button>
              </form>

              {mode === 'student' && (
                <div className="mt-5 rounded-xl bg-white border border-[#142238]/10 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                  <span className="text-[#5F6B78]">
                    New BASE resident scholar?
                  </span>
                  <div className="flex items-center gap-3 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onNavigate('/register')}
                      className="font-semibold text-[#142238] hover:underline cursor-pointer"
                    >
                      Create New Account
                    </button>
                    <span className="text-[#142238]/20" aria-hidden="true">
                      |
                    </span>
                    <button
                      type="button"
                      onClick={() => onNavigate('/accept-invitation')}
                      className="font-medium text-[#34465D] hover:text-[#142238] hover:underline cursor-pointer"
                    >
                      Accept Invitation
                    </button>
                    <span className="text-[#142238]/20" aria-hidden="true">
                      |
                    </span>
                    <button
                      type="button"
                      onClick={() => onNavigate('/registration-status')}
                      className="font-medium text-[#34465D] hover:text-[#142238] hover:underline cursor-pointer"
                    >
                      Check Status
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-7 pt-5 border-t border-[#142238]/10 flex items-center justify-between gap-4 text-xs text-[#5F6B78]">
                <span>
                  {mode === 'admin'
                    ? 'Resident scholar?'
                    : 'Mess Committee staff?'}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onNavigate(mode === 'admin' ? '/' : '/admin/login')
                  }
                  className="font-medium text-[#142238] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>
                    {mode === 'admin'
                      ? 'Student Portal Login'
                      : 'Admin Operations Login'}
                  </span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </>
          )}
        </motion.div>
      </main>
    </div>
  );
};
