import { useState, useEffect, useRef } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { signIn, getCurrentUser, fetchAuthSession, confirmSignIn } from 'aws-amplify/auth';
import {
  ShieldCheck,
  Loader2,
  ArrowRight,
  Globe,
  Lock,
  KeyRound,
  Users,
  Building,
  Stethoscope,
  ArrowLeft,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api";
import { clearAllSensitive } from "@/lib/secure-storage";
import { signInAs } from "@/lib/signed-in-person";
import { publicEnv, isStaticShowcaseBuild } from "@/config/env";
import { signInContent } from "@/lib/sign-in-recovery";
import { hasMfaAuthentication, stopRememberingThisBrowser } from "@/lib/portal-mfa";
import { getSignedInClient, rememberSignedInClient } from "@/lib/signed-in-client";
import { configureSignIn } from "@/lib/configure-sign-in";
import { endIdentitySession } from "@/lib/end-identity-session";
import { getAwsConfig } from "@/aws-config";

type Region = "US" | "EU";
type PortalType = "admin" | "staff";
type AuthStep = "login" | "mfa-verify";

function portalClientId(region: Region, portal: PortalType): string {
  const isEU = region === 'EU';
  if (portal === 'admin') {
    return isEU ? publicEnv("VITE_COGNITO_CLIENT_ADMIN_EU") : publicEnv("VITE_COGNITO_CLIENT_ADMIN_US");
  }
  return isEU ? publicEnv("VITE_COGNITO_CLIENT_STAFF_EU") : publicEnv("VITE_COGNITO_CLIENT_STAFF_US");
}


export default function AdminStaffAuth() {
  const navigate = useNavigate();
  const { toast } = useToast();

  // A reload of this page looks for the session under the client it was signed in with (T8-90).
  const [portalType, setPortalType] = useState<PortalType>(() => {
    const remembered = getSignedInClient()?.kind;
    return remembered === "staff" ? "staff" : "admin";
  });
  const [authStep, setAuthStep] = useState<AuthStep>("login");
  const [loading, setLoading] = useState(false);
  const [isCheckingSession, setIsCheckingSession] = useState(!isStaticShowcaseBuild);

  const [selectedRegion, setSelectedRegion] = useState<Region>(
    (localStorage.getItem('userRegion') as Region) || "US"
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otpValue, setOtpValue] = useState("");

  // Configure Amplify for admin/staff with dedicated client IDs
  // The region of this browser is stored only once a sign-in succeeded: it also decides which services a patient's pages
  // call and which emergency number they show.
  useEffect(() => {
    const isEU = selectedRegion === 'EU';

    configureSignIn({
      Auth: {
        Cognito: {
          userPoolId: isEU ? publicEnv("VITE_COGNITO_USER_POOL_ID_EU") : publicEnv("VITE_COGNITO_USER_POOL_ID_US"),
          userPoolClientId: portalClientId(selectedRegion, portalType),
          // No identity pool: it trusts only the patient and doctor app clients, so asking it for AWS credentials
          // failed every admin/staff sign-in after a correct code ("Token is not from a supported provider",
          // 2026-12-12). The portal needs only its user-pool tokens; it must not receive patient-role AWS credentials.
        }
      }
    });
  }, [selectedRegion, portalType]);

  // Leaving without a sign-in points the page back at the session this browser remembers (a patient who only looked
  // at the portal stays signed in). A sign-in still in flight keeps its own client, or its tokens would be misfiled.
  const signingIn = useRef(false);
  signingIn.current = loading;
  useEffect(() => () => {
    if (signingIn.current) return;
    try { configureSignIn(getAwsConfig()); } catch { /* A missing setting is reported by the page that needs it. */ }
  }, []);

  // Check existing session
  useEffect(() => {
    // The public static showcase cannot reach the identity service, so it never looks for a session (T7-21).
    if (isStaticShowcaseBuild) return;
    checkSession();
  }, []);

  // Best effort: if Cognito cannot be reached the browser stays remembered, and the next sign-in is caught by the
  // amr check below, which retries this and asks for the code.
  const stopRemembering = () => stopRememberingThisBrowser(selectedRegion).catch(() => false);
  const location = useLocation();

  // The admin/staff page guard sends a session without a code here (T8-89); say why.
  useEffect(() => {
    if ((location.state as { portalSessionEnded?: boolean } | null)?.portalSessionEnded) {
      toast({ variant: "destructive", title: signInContent.portalCodeRequiredTitle, description: signInContent.portalSessionEndedDescription });
    }
  }, [location.state, toast]);

  /** Ends a session and forgets the person, so nothing of a patient who used this browser stays for the staff member. */
  const endSession = async () => {
    await endIdentitySession();
    clearAllSensitive();
  };

  async function checkSession() {
    try {
      const user = await getCurrentUser();
      if (user) {
        const session = await fetchAuthSession();
        const payload = session.tokens?.idToken?.payload;
        const groups = (payload?.['cognito:groups'] as string[]) || [];
        // A session that skipped the code (remembered browser) never enters the portal.
        if (!hasMfaAuthentication(payload)) {
          await stopRemembering();
          await endSession();
          toast({ variant: "destructive", title: signInContent.portalCodeRequiredTitle, description: signInContent.portalSessionEndedDescription });
          return;
        }

        if (groups.includes('admin')) {
          navigate('/admin/dashboard', { replace: true });
          return;
        }
        if (groups.includes('staff')) {
          navigate('/staff/dashboard', { replace: true });
          return;
        }
        // A session of another kind is not left behind under the portal's app client.
        await endSession();
      }
    } catch {
      // No session
    } finally {
      setIsCheckingSession(false);
    }
  }

  /**
   * Starts a sign-in. 'code': Cognito asked for the authenticator code; 'handled': the sign-in finished or was refused
   * and the user was told; 'setup': a step this page cannot finish (also told). Retries at most once.
   */
  async function startSignIn(retryWithCode: boolean): Promise<'code' | 'handled' | 'setup'> {
    const { isSignedIn, nextStep } = await signIn({ username: email, password });
    if (nextStep?.signInStep === 'CONFIRM_SIGN_IN_WITH_TOTP_CODE') {
      setOtpValue("");
      setAuthStep("mfa-verify");
      return 'code';
    }
    if (isSignedIn) {
      await verifyAndRedirect(retryWithCode);
      return 'handled';
    }
    // Authenticator setup, new password and other steps cannot be finished on this page.
    toast({ variant: "destructive", title: signInContent.portalSetupRequiredTitle, description: signInContent.portalSetupRequiredDescription });
    return 'setup';
  }

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      await startSignIn(true);
    } catch (error: any) {
      toast({ variant: "destructive", title: signInContent.portalSignInFailedTitle, description: error.message });
    } finally {
      setLoading(false);
    }
  };

  const handleMfaVerify = async () => {
    setLoading(true);
    try {
      await confirmSignIn({ challengeResponse: otpValue });
    } catch (error: any) {
      // Wrong or expired code: nothing is signed in; the user starts again from the sign-in form.
      toast({ variant: "destructive", title: signInContent.portalInvalidCodeTitle, description: error.message });
      setAuthStep("login");
      setOtpValue("");
      setLoading(false);
      return;
    }
    try {
      await verifyAndRedirect(false);
    } finally {
      setLoading(false);
    }
  };

  /** retryWithCode: a password-only sign-in (remembered browser) is turned into a sign-in that asks for the code. */
  async function verifyAndRedirect(retryWithCode: boolean) {
    try {
      const user = await getCurrentUser();
      const session = await fetchAuthSession();
      const payload = session.tokens?.idToken?.payload;
      const groups = (payload?.['cognito:groups'] as string[]) || [];
      const userEmail = payload?.email?.toString() || email;
      const userName = payload?.name?.toString() || userEmail.split('@')[0];

      const isAdmin = groups.includes('admin');
      const isStaff = groups.includes('staff');

      if (!hasMfaAuthentication(payload)) {
        // Un-remember before signing out: the call needs the session's access token.
        const browserReset = await stopRemembering();
        await endSession();
        setAuthStep("login");
        setOtpValue("");
        if (retryWithCode) {
          if (await startSignIn(false) === 'code') {
            toast({ title: signInContent.portalCodeRequiredTitle, description: signInContent.portalCodeRequiredDescription });
          }
          return;
        }
        toast({ variant: "destructive", title: signInContent.portalCodeRequiredTitle,
          description: browserReset ? signInContent.portalSessionEndedDescription : signInContent.portalBrowserResetFailedDescription });
        return;
      }

      if (!isAdmin && !isStaff) {
        await endSession();
        setAuthStep("login");
        setOtpValue("");
        toast({ variant: "destructive", title: signInContent.portalAccessDeniedTitle, description: signInContent.portalAccessDeniedDescription });
        return;
      }

      const role = isAdmin ? 'admin' : 'staff';
      // The next sign-in on this browser must ask for the code again.
      await stopRemembering();

      localStorage.setItem('userRegion', selectedRegion);
      signInAs({
        name: userName,
        email: userEmail,
        role,
        id: user.userId,
        groups,
      });
      // A reload configures this portal's app client again, so the session is kept (T8-90).
      rememberSignedInClient({ kind: portalType, region: selectedRegion });

      toast({ title: signInContent.portalWelcomeTitle.replace('{name}', userName),
        description: signInContent.portalWelcomeDescription.replace('{role}', role === 'admin' ? signInContent.portalAdminRole : signInContent.portalStaffRole) });
      navigate(isAdmin ? '/admin/dashboard' : '/staff/dashboard', { replace: true });
    } catch (error: any) {
      // Never leave a half-finished sign-in behind: the user starts again from the sign-in form.
      await endSession().catch(() => undefined);
      setAuthStep("login");
      setOtpValue("");
      toast({ variant: "destructive", title: signInContent.portalSignInFailedTitle, description: error.message });
    }
  }

  if (isCheckingSession) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0C1222]">
        <div className="flex flex-col items-center gap-4">
          <div className="h-14 w-14 rounded-2xl bg-gradient-to-br from-rose-500 to-orange-500 flex items-center justify-center shadow-lg">
            <ShieldCheck className="h-7 w-7 text-white" />
          </div>
          <Loader2 className="h-6 w-6 animate-spin text-white/50" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col lg:flex-row" style={{ backgroundColor: '#0C1222' }}>
      {/* Left Panel — Dark Branding */}
      <div className="hidden lg:flex lg:w-1/2 relative overflow-hidden">
        <div className="absolute inset-0 bg-gradient-to-br from-[#0C1222] via-[#131B2E] to-[#1A1040]" />
        {/* Grid pattern */}
        <div
          className="absolute inset-0 opacity-[0.04]"
          style={{
            backgroundImage: `linear-gradient(rgba(255,255,255,0.1) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.1) 1px, transparent 1px)`,
            backgroundSize: '64px 64px',
          }}
        />
        {/* Accent glows */}
        <div className="absolute top-1/4 left-1/3 w-72 h-72 bg-rose-500/10 rounded-full blur-[100px]" />
        <div className="absolute bottom-1/4 right-1/4 w-60 h-60 bg-violet-500/10 rounded-full blur-[100px]" />

        <div className="relative z-10 p-16 xl:p-24 flex flex-col justify-between w-full">
          <div>
            <div className="flex items-center gap-3 mb-20">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/5 border border-white/10">
                <Stethoscope className="h-5 w-5 text-white/80" />
              </div>
              <span className="font-display text-xl font-bold text-white/90">MediConnect</span>
            </div>

            <div className="space-y-6">
              <div className="inline-flex items-center gap-2 rounded-full bg-rose-500/10 border border-rose-500/20 px-4 py-1.5 text-sm text-rose-400">
                <ShieldCheck className="h-4 w-4" />
                Operations Portal
              </div>
              <h1 className="font-display text-4xl xl:text-5xl font-bold text-white leading-[1.15]">
                Internal
                <br />
                <span className="text-transparent bg-clip-text bg-gradient-to-r from-rose-400 to-orange-400">
                  Operations Hub
                </span>
              </h1>
              <p className="text-lg text-white/60 max-w-md leading-relaxed">
                Secure access for administrators and staff. Manage users, audit logs, system health, schedules, and facility operations.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-6 text-sm text-white/60">
            <span>Role-Based Access</span>
            <span className="h-1 w-1 rounded-full bg-white/20" />
            <span>Audit Logged</span>
            <span className="h-1 w-1 rounded-full bg-white/20" />
            <span>MFA Required</span>
          </div>
        </div>
      </div>

      {/* Right Panel — Auth Form */}
      <div className="flex-1 flex items-center justify-center p-6 relative">
        {/* Subtle background */}
        <div className="absolute top-0 right-0 w-60 h-60 bg-rose-500/5 rounded-full blur-[80px]" />

        <div className="w-full max-w-md relative z-10">
          {/* Back to main site */}
          <button
            onClick={() => navigate("/")}
            className="flex items-center gap-2 text-sm text-white/60 hover:text-white/70 transition-colors mb-8 group"
          >
            <ArrowLeft className="h-4 w-4 group-hover:-translate-x-1 transition-transform" />
            Back to MediConnect
          </button>

          {authStep === "login" && (
            <div className="space-y-6 animate-fade-in">
              {/* Region (not on the public static showcase, where no one can sign in; T7-21) */}
              {!isStaticShowcaseBuild && <div className="flex items-center justify-between rounded-xl border border-white/10 bg-white/5 p-2.5 px-4">
                <div className="flex items-center gap-2 text-sm font-medium text-white/50">
                  <Globe className="h-4 w-4" />
                  <span>Region</span>
                </div>
                <div className="flex gap-1 bg-white/5 rounded-lg p-0.5">
                  {(["US", "EU"] as Region[]).map((r) => (
                    <button
                      key={r}
                      onClick={() => setSelectedRegion(r)} disabled={loading}
                      className={`px-4 py-1.5 rounded-md text-xs font-medium transition-all ${
                        selectedRegion === r
                          ? 'bg-rose-600 text-white shadow-sm'
                          : 'text-white/50 hover:text-white/70'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>}

              {/* Card */}
              <div className="rounded-2xl border border-white/10 bg-white/[0.03] backdrop-blur-sm overflow-hidden">
                <div className="p-8 pb-3 text-center">
                  <div className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-rose-500 to-orange-500 mb-5 shadow-lg">
                    <ShieldCheck className="h-7 w-7 text-white" />
                  </div>
                  <h2 className="font-display text-2xl font-bold text-white mb-1.5">Operations Portal</h2>
                  {!isStaticShowcaseBuild && <p className="text-sm text-white/60">Sign in with your admin or staff credentials</p>}
                </div>

                <div className="px-8 pb-8">
                  {isStaticShowcaseBuild ? (
                    // T7-21: the public static showcase cannot reach the identity service, so no staff sign-in form.
                    <section aria-labelledby="staff-showcase-signin-title" className="space-y-4 text-center">
                      <h3 id="staff-showcase-signin-title" className="text-lg font-semibold text-white">{signInContent.showcaseUnavailableTitle}</h3>
                      <p className="text-sm text-white/60">{signInContent.showcaseUnavailableDescription}</p>
                      <Link to="/" className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-white/10 text-sm font-medium text-white hover:bg-white/15">{signInContent.showcaseUnavailableAction}</Link>
                    </section>
                  ) : (<>
                  {/* Portal Type Toggle */}
                  <div className="flex gap-2 bg-white/5 rounded-xl p-1 mb-6">
                    <button
                      onClick={() => setPortalType("admin")}
                      disabled={loading}
                      className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-sm font-medium transition-all ${
                        portalType === "admin"
                          ? 'bg-white/10 text-white shadow-sm'
                          : 'text-white/60 hover:text-white/80'
                      }`}
                    >
                      <Building className="h-4 w-4" /> Admin
                    </button>
                    <button
                      onClick={() => setPortalType("staff")}
                      disabled={loading}
                      className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-sm font-medium transition-all ${
                        portalType === "staff"
                          ? 'bg-white/10 text-white shadow-sm'
                          : 'text-white/60 hover:text-white/80'
                      }`}
                    >
                      <Users className="h-4 w-4" /> Staff
                    </button>
                  </div>

                  <form onSubmit={handleLogin} className="space-y-4">
                    <div className="space-y-2">
                      <label htmlFor="admin-email" className="text-sm font-medium text-white/60">Email Address</label>
                      <input
                        id="admin-email"
                        type="email"
                        autoComplete="username"
                        placeholder="admin@mediconnect.com"
                        value={email}
                        onChange={e => setEmail(e.target.value)}
                        required
                        className="w-full h-11 rounded-xl bg-white/5 border border-white/10 px-4 text-sm text-white placeholder:text-white/25 focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-500/40 transition-all"
                      />
                    </div>
                    <div className="space-y-2">
                      <label htmlFor="admin-password" className="text-sm font-medium text-white/60">Password</label>
                      <input
                        id="admin-password"
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={e => setPassword(e.target.value)}
                        required
                        className="w-full h-11 rounded-xl bg-white/5 border border-white/10 px-4 text-sm text-white placeholder:text-white/25 focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-500/40 transition-all"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full h-12 rounded-xl bg-gradient-to-r from-rose-500 to-orange-500 text-white font-semibold text-sm shadow-lg hover:shadow-rose-500/25 hover:-translate-y-0.5 transition-all duration-300 active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      {loading ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <>
                          <Lock className="h-4 w-4" />
                          Authenticate
                          <ArrowRight className="h-4 w-4" />
                        </>
                      )}
                    </button>
                  </form>
                  </>)}

                  <div className="mt-6 pt-5 border-t border-white/5 text-center">
                    <p className="text-xs text-white/60">
                      Patient or Doctor? <button onClick={() => navigate("/auth")} className="text-rose-400 hover:text-rose-300 transition-colors font-medium">Use the main portal</button>
                    </p>
                  </div>
                </div>
              </div>

              {/* Security notice */}
              <div className="flex items-start gap-3 rounded-xl border border-white/5 bg-white/[0.02] p-4">
                <Lock className="h-4 w-4 text-white/60 mt-0.5 flex-shrink-0" />
                <p className="text-xs text-white/60 leading-relaxed">
                  All login attempts are recorded in the audit log. Unauthorized access attempts will trigger a security alert via SNS.
                </p>
              </div>
            </div>
          )}

          {authStep === "mfa-verify" && (
            <div className="space-y-6 animate-fade-in">
              <div className="rounded-2xl border border-white/10 bg-white/[0.03] backdrop-blur-sm overflow-hidden p-8">
                <div className="text-center mb-6">
                  <div className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-rose-500 to-orange-500 mb-5 shadow-lg">
                    <KeyRound className="h-7 w-7 text-white" />
                  </div>
                  <h2 className="font-display text-2xl font-bold text-white mb-1.5">MFA Verification</h2>
                  <p className="text-sm text-white/60">Enter the code from your authenticator app</p>
                </div>

                <div className="space-y-4">
                  <input
                    type="text"
                    aria-label="Six-digit authenticator code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="000000"
                    value={otpValue}
                    onChange={e => setOtpValue(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    maxLength={6}
                    className="w-full h-14 rounded-xl bg-white/5 border border-white/10 px-4 text-center text-2xl text-white font-mono tracking-[0.5em] placeholder:text-white/15 focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-500/40 transition-all"
                    autoFocus
                  />
                  <button
                    onClick={handleMfaVerify}
                    disabled={loading || otpValue.length !== 6}
                    className="w-full h-12 rounded-xl bg-gradient-to-r from-rose-500 to-orange-500 text-white font-semibold text-sm shadow-lg hover:shadow-rose-500/25 hover:-translate-y-0.5 transition-all duration-300 active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Verify & Continue"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
