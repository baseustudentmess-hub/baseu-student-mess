import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { ShieldAlert } from 'lucide-react';
import {
  Button,
  ToastProvider,
  motionTokens,
  useToast,
} from './design-system';
import { getSupabaseClient } from './lib/supabase';
import {
  fetchTrustedUserProfile,
  mapProfileToSession,
  signOutPortal,
} from './services/authService';
import { LoginScreen, type AuthScreenMode } from './screens/LoginScreen';
import type { AuthSession } from './types/portal';

const StudentDashboard = lazy(() =>
  import('./screens/StudentDashboard').then((m) => ({
    default: m.StudentDashboard,
  }))
);
const AdminDashboard = lazy(() =>
  import('./screens/AdminDashboard').then((m) => ({
    default: m.AdminDashboard,
  }))
);
const PublicAddonOrderingScreen = lazy(() =>
  import('./screens/PublicAddonOrderingScreen').then((m) => ({
    default: m.PublicAddonOrderingScreen,
  }))
);
const PublicVerifyReceiptScreen = lazy(() =>
  import('./screens/PublicVerifyReceiptScreen').then((m) => ({
    default: m.PublicVerifyReceiptScreen,
  }))
);

function normalizePath(rawPath: string): string {
  const cleaned = rawPath.replace(/\/+$/, '') || '/';
  return cleaned;
}

const PortalShell: React.FC = () => {
  const { showToast } = useToast();
  const [pathname, setPathname] = useState<string>(() =>
    normalizePath(
      typeof window !== 'undefined' ? window.location.pathname : '/'
    )
  );
  const [session, setSession] = useState<AuthSession | null>(null);
  const [initializingSession, setInitializingSession] = useState(true);

  const navigate = useCallback((to: string) => {
    const [rawPathname, rawSearch] = to.split('?');
    const targetPath = normalizePath(rawPathname || '/');
    const fullTarget = rawSearch ? `${targetPath}?${rawSearch}` : targetPath;
    if (
      typeof window !== 'undefined' &&
      `${window.location.pathname}${window.location.search}` !== fullTarget
    ) {
      window.history.pushState({}, '', fullTarget);
    }
    setPathname(targetPath);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setPathname(normalizePath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const hydrateUserSession = useCallback(
    async (userId: string) => {
      try {
        const profile = await fetchTrustedUserProfile(userId);
        if (!profile || profile.account_status !== 'active') {
          await signOutPortal();
          setSession(null);
          return;
        }
        setSession(mapProfileToSession(profile));
      } catch {
        setSession(null);
      }
    },
    []
  );

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      setInitializingSession(false);
      return;
    }

    let mounted = true;

    supabase.auth
      .getSession()
      .then(async ({ data }) => {
        if (!mounted) return;
        if (data.session?.user) {
          await hydrateUserSession(data.session.user.id);
        }
      })
      .finally(() => {
        if (mounted) setInitializingSession(false);
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, authSession) => {
      if (!mounted) return;

      if (event === 'PASSWORD_RECOVERY') {
        navigate('/reset-password');
        return;
      }

      if (event === 'SIGNED_OUT' || !authSession?.user) {
        setSession(null);
        return;
      }

      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
        hydrateUserSession(authSession.user.id);
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [hydrateUserSession, navigate]);

  const handleLoginSuccess = (nextSession: AuthSession) => {
    setSession(nextSession);
    if (nextSession.role === 'admin') {
      navigate('/admin');
    } else if (nextSession.role === 'staff') {
      navigate('/staff');
    } else {
      navigate('/student');
    }
  };

  const handleLogout = async () => {
    const wasOps = session?.role === 'admin' || session?.role === 'staff';
    await signOutPortal();
    setSession(null);
    navigate(wasOps ? '/admin/login' : '/');
    showToast({
      tone: 'info',
      title: 'Signed out of Mess Portal',
      description: 'Your session has been securely cleared.',
    });
  };

  if (initializingSession) {
    return (
      <div className="min-h-screen bg-[#F7F7F3] flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <div className="w-10 h-10 rounded-xl bg-[#142238] text-[#C8AD7F] font-editorial text-xl font-semibold flex items-center justify-center mx-auto">
            B
          </div>
          <p className="text-xs font-medium text-[#5F6B78]">
            Verifying institutional session...
          </p>
        </div>
      </div>
    );
  }

  // Password recovery route or first-login mandatory password change
  if (pathname === '/reset-password' || session?.mustChangePassword) {
    return (
      <LoginScreen
        mode={
          session?.mustChangePassword
            ? 'force-change-password'
            : 'reset-password'
        }
        onNavigate={navigate}
        onLoginSuccess={handleLoginSuccess}
        onSignOut={session?.mustChangePassword ? handleLogout : undefined}
      />
    );
  }

  // Permanent public add-on ordering hub & external order retrieval (/addons, /addons/lookup)
  if (pathname === '/addons' || pathname === '/addons/lookup') {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen bg-[#F7F7F3] flex items-center justify-center p-6">
            <div className="text-center space-y-2">
              <div className="w-10 h-10 rounded-xl bg-[#142238] text-[#C8AD7F] font-editorial text-xl font-semibold flex items-center justify-center mx-auto">
                B
              </div>
              <p className="text-xs font-medium text-[#5F6B78]">
                Loading Add-on Ordering Counter...
              </p>
            </div>
          </div>
        }
      >
        <PublicAddonOrderingScreen
          initialView={pathname === '/addons/lookup' ? 'lookup' : 'order'}
          onNavigate={navigate}
        />
      </Suspense>
    );
  }

  // Public receipt authenticity verification route (/verify-receipt?token=...)
  if (pathname === '/verify-receipt') {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen bg-[#F7F7F3] flex items-center justify-center p-6">
            <div className="text-center space-y-2">
              <div className="w-10 h-10 rounded-xl bg-[#142238] text-[#C8AD7F] font-editorial text-xl font-semibold flex items-center justify-center mx-auto">
                B
              </div>
              <p className="text-xs font-medium text-[#5F6B78]">
                Verifying Digital Receipt...
              </p>
            </div>
          </div>
        }
      >
        <PublicVerifyReceiptScreen onNavigate={navigate} />
      </Suspense>
    );
  }

  // Unauthenticated routes
  if (!session) {
    let mode: AuthScreenMode = 'student';
    if (pathname === '/admin/login' || pathname.startsWith('/admin')) {
      mode = 'admin';
    } else if (pathname === '/register') {
      mode = 'register';
    } else if (pathname === '/registration-status') {
      mode = 'registration-status';
    } else if (pathname === '/verify-email') {
      mode = 'verify-email';
    } else if (pathname === '/accept-invitation') {
      mode = 'accept-invitation';
    } else if (pathname === '/correct-application') {
      mode = 'correct-application';
    } else if (pathname === '/activate-account') {
      mode = 'activate-account';
    }

    return (
      <AnimatePresence mode="wait">
        <motion.div
          key={`auth-${mode}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: motionTokens.durationFast }}
        >
          <LoginScreen
            mode={mode}
            onNavigate={navigate}
            onLoginSuccess={handleLoginSuccess}
          />
        </motion.div>
      </AnimatePresence>
    );
  }

  // Protected route authorization guards
  const requestingAdminRoute =
    pathname === '/admin' ||
    pathname.startsWith('/admin/') ||
    pathname === '/admin/login';
  const requestingStudentRoute =
    pathname === '/student' || pathname.startsWith('/student/');
  const isResidentRole =
    session.role === 'student' || session.role === 'teacher';

  if (requestingAdminRoute && session.role !== 'admin') {
    const returnPath = session.role === 'staff' ? '/' : '/student';
    return (
      <div className="min-h-screen bg-[#F7F7F3] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl bg-white border border-[#9E342D]/25 p-8 text-center space-y-4">
          <ShieldAlert className="w-9 h-9 text-[#9E342D] mx-auto" />
          <h1 className="font-editorial text-2xl text-[#142238]">
            Administrator Access Required
          </h1>
          <p className="text-sm text-[#5F6B78]">
            Your account holds the <strong>{session.role}</strong> role and cannot
            access the Mess Office Administration console.
          </p>
          <Button variant="primary" onClick={() => navigate(returnPath)}>
            Open My Portal
          </Button>
        </div>
      </div>
    );
  }

  if (requestingStudentRoute && !isResidentRole) {
    const returnPath = session.role === 'staff' ? '/' : '/admin';
    return (
      <div className="min-h-screen bg-[#F7F7F3] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl bg-white border border-[#142238]/15 p-8 text-center space-y-4">
          <ShieldAlert className="w-9 h-9 text-[#34465D] mx-auto" />
          <h1 className="font-editorial text-2xl text-[#142238]">
            Resident &amp; Faculty Route
          </h1>
          <p className="text-sm text-[#5F6B78]">
            You are signed in with the {session.role} role. Continue to your
            operations console.
          </p>
          <Button variant="primary" onClick={() => navigate(returnPath)}>
            Go to Operations Console
          </Button>
        </div>
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#F7F7F3] flex items-center justify-center p-6">
          <div className="text-center space-y-2">
            <div className="w-10 h-10 rounded-xl bg-[#142238] text-[#C8AD7F] font-editorial text-xl font-semibold flex items-center justify-center mx-auto">
              B
            </div>
            <p className="text-xs font-medium text-[#5F6B78]">
              Loading portal workspace...
            </p>
          </div>
        </div>
      }
    >
      <AnimatePresence mode="wait">
        {isResidentRole ? (
          <motion.div
            key="student-screen"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: motionTokens.durationFast }}
          >
            <StudentDashboard session={session} onLogout={handleLogout} />
          </motion.div>
        ) : session.role === 'staff' ? (
          <motion.div
            key="staff-retired-notice"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: motionTokens.durationFast }}
            className="min-h-screen bg-[#F7F7F3] flex items-center justify-center p-6"
          >
            <div className="max-w-md w-full rounded-2xl bg-white border border-[#142238]/15 p-8 text-center space-y-4">
              <ShieldAlert className="w-9 h-9 text-[#34465D] mx-auto" />
              <h1 className="font-editorial text-2xl text-[#142238]">
                Counter Collection Retired
              </h1>
              <p className="text-sm text-[#5F6B78]">
                Ticket scanning at the counter is no longer required. Students show their Add-on Confirmation QR Ticket to serving staff directly, and Mess Office Administrators distribute the paid Serving List from Add-on Management.
              </p>
              <div className="flex justify-center gap-2 pt-2">
                <Button variant="secondary" onClick={handleLogout}>
                  Sign Out
                </Button>
              </div>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="admin-screen"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: motionTokens.durationFast }}
          >
            <AdminDashboard session={session} onLogout={handleLogout} />
          </motion.div>
        )}
      </AnimatePresence>
    </Suspense>
  );
};

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <ToastProvider>
        <PortalShell />
      </ToastProvider>
    </MotionConfig>
  );
}

export default App;
