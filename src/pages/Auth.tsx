import { errorName } from "@/lib/error-name";
import privacyNotices from '@/content/privacy-notices.json';
import { getPendingAcceptance, recordTermsAcceptance, consentContent } from "@/lib/consent";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useState, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
// AWS Imports
import { Amplify } from 'aws-amplify';
import { signIn, signUp, confirmSignUp, confirmSignIn, getCurrentUser, fetchAuthSession, resetPassword, confirmResetPassword } from 'aws-amplify/auth';
// AWS SDK Imports
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";

import { HeartPulse, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { PublicHeader } from "@/components/PublicHeader";
import { api, HttpResponseError, isTransientFailure, MutationOutcomeUnknownError, rejectionReason } from "@/lib/api";
import { accountClosingState, isAccountClosing } from "@/lib/account-state";
import { configureSignIn } from "@/lib/configure-sign-in";
import { endIdentitySession } from "@/lib/end-identity-session";
import { refusalReason, wantsCredentialUpload } from "@/lib/credential-status";
import { missingPasswordRules, signUpContent, signUpOpen } from "@/lib/sign-up-policy";
import { birthDateContent, isBirthDate } from "@/lib/birth-date";
import { signInContent } from "@/lib/sign-in-recovery";
import { confirmOwnProfile, ownProfilePath, readOwnProfile } from "@/lib/own-profile";
import { identityFromToken, isUnusableSession, sessionAccess, sessionRefusalNotice, sessionRoles } from "@/lib/session-identity";
import { isProfileMissing, verifyOwnProfile } from "@/lib/profile-bootstrap";
import { publicEnv, isProductionBuild, isStaticShowcaseBuild } from "@/config/env";
import { ShowcaseSignInNotice } from "@/components/auth/ShowcaseSignInNotice";
import { getUser, clearAllSensitive, SESSION_CLEARED_EVENT } from "@/lib/secure-storage";
import { forgetOtherPerson, signInAs, storeOwnProfile } from "@/lib/signed-in-person";
import { getAwsConfig, getRegionalResources } from "../aws-config";
import { forgetSignedInClient, getSignedInClient, rememberSignedInClient } from "@/lib/signed-in-client";

// 🟢 CHILD COMPONENTS
import { LoginCard } from "@/components/auth/LoginCard";
import { SignupCard } from "@/components/auth/SignupCard";
import { ConfirmSignup } from "@/components/auth/ConfirmSignup";
import { FirstPassword } from "@/components/auth/FirstPassword";
import { MfaManager } from "@/components/auth/MfaManager";
import { PasswordReset } from "@/components/auth/PasswordReset";
import { IdentityVerification } from "@/components/auth/IdentityVerification";
import { CredentialUpload } from "@/components/auth/CredentialUpload";

const TOO_MANY_REQUESTS = 429;
/** Why an identity or diploma check was refused; the hourly limit of these checks (429) says when to try again. */
const checkRefusal = (error: unknown) => rejectionReason(error)
  ?? (error instanceof HttpResponseError && error.status === TOO_MANY_REQUESTS ? error.serverReason : undefined);

/** The check was sent and no service answered: it may still be running, so it neither failed nor succeeded. */
const isUnanswered = (error: unknown) => error instanceof MutationOutcomeUnknownError && !error.reply?.code;

type AuthStep = "login" | "signup" | "confirm-signup" | "mfa-setup" | "mfa-verify" | "identity" | "diploma-upload" | "forgot-password" | "reset-password" | "new-password";
type Region = "US" | "EU";
/** ok: routed; needs-terms: no profile and no terms acceptance for this account; signout: definite failure;
 * retry-later: the service is still starting; replaced: this person was cleared from the page meanwhile. */
type VerifyOutcome = 'ok' | 'needs-terms' | 'signout' | 'retry-later' | 'replaced';

interface PatientProfile {
  patientId?: string;
  userId?: string;
  id?: string;
  name: string;
  email: string;
  isEmailVerified?: boolean;
  isIdentityVerified?: boolean;
  identityStatus?: string;
  [key: string]: any;
}

interface DoctorProfile {
  doctorId: string;
  name: string;
  email: string;
  isEmailVerified?: boolean;
  isIdentityVerified?: boolean;
  verificationStatus?: string;
  diplomaUrl?: string;
  [key: string]: any;
}

export default function Auth() {
  const navigate = useNavigate();
  const { toast } = useToast();

  // A reload of this page looks for the session under the client it was signed in with (T8-90).
  const [userType, setUserType] = useState<"patient" | "provider">(
    () => getSignedInClient()?.kind === 'doctor' ? 'provider' : 'patient'
  );
  // An admin or staff session is stored under its own client: it is looked for first, before this page points Amplify
  // at the patient or doctor client (T8-43).
  const [portalFirst, setPortalFirst] = useState(() => {
    const kind = getSignedInClient()?.kind;
    return !isStaticShowcaseBuild && (kind === 'admin' || kind === 'staff');
  });
  // Why the page guard ended the last session, if it did.
  const { state: routeState } = useLocation();
  const refusal = sessionRefusalNotice(routeState);
  // A signed-in doctor whose document was rejected came here to upload another one.
  const resubmitting = wantsCredentialUpload(routeState);
  const [uploadReason, setUploadReason] = useState<ReturnType<typeof refusalReason>>(null);
  const [authStep, setAuthStep] = useState<AuthStep>("login");
  const [needsAcceptance, setNeedsAcceptance] = useState(false);
  const [acceptedCurrentTerms, setAcceptedCurrentTerms] = useState(false);
  // Account the terms dialog is for (token email); its acceptance is recorded for that account only.
  const [termsAccount, setTermsAccount] = useState("");
  // The Cognito client configuration the current session was signed in with (see endSession).
  const sessionClient = useRef<ReturnType<typeof Amplify.getConfig> | null>(null);
  // A late result after the user left this page must not navigate or open dialogs.
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [loading, setLoading] = useState(false);
  
  const [selectedRegion, setSelectedRegion] = useState<Region>(
    (localStorage.getItem('userRegion') as Region) || "US"
  );

  const [newPassword, setNewPassword] = useState("");
  const [isCheckingSession, setIsCheckingSession] = useState(!isStaticShowcaseBuild);
  const [imageProcessing, setImageProcessing] = useState(false);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [birthDate, setBirthDate] = useState("");
  // Kept in memory only until this account's first sign-in creates the profile; after a reload it is asked for in Settings.
  const signedUp = useRef<{ email: string; birthDate: string } | null>(null);
  const [otpValue, setOtpValue] = useState("");

  const [selfieImage, setSelfieImage] = useState<string | null>(null);
  const [idImage, setIdImage] = useState<string | null>(null);
  const [gender, setGender] = useState("unknown");
  const [verificationStatus, setVerificationStatus] = useState<"idle" | "verifying" | "success" | "failed" | "unknown">("idle");
  const [diplomaUnanswered, setDiplomaUnanswered] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [diplomaFile, setDiplomaFile] = useState<File | null>(null);
  const [mfaSetupKey, setMfaSetupKey] = useState("");

  useEffect(() => {
    if (portalFirst) return;
    localStorage.setItem('userRegion', selectedRegion);
    const isEU = selectedRegion === 'EU';
    configureSignIn({
      Auth: {
        Cognito: {
          userPoolId: isEU ? publicEnv("VITE_COGNITO_USER_POOL_ID_EU") : publicEnv("VITE_COGNITO_USER_POOL_ID_US"),
          userPoolClientId: isEU 
            ? (userType === 'provider' ? publicEnv("VITE_COGNITO_CLIENT_DOCTOR_EU") : publicEnv("VITE_COGNITO_CLIENT_PATIENT_EU"))
            : (userType === 'provider' ? publicEnv("VITE_COGNITO_CLIENT_DOCTOR_US") : publicEnv("VITE_COGNITO_CLIENT_PATIENT_US")),
          identityPoolId: isEU ? publicEnv("VITE_COGNITO_IDENTITY_POOL_ID_EU") : publicEnv("VITE_COGNITO_IDENTITY_POOL_ID_US"),
        }
      }
    });
  }, [selectedRegion, userType, portalFirst]);

  useEffect(() => {
    // The public static showcase cannot reach the identity service, so it never looks for a session (T7-21).
    if (isStaticShowcaseBuild) return;
    if (portalFirst) void checkPortalSession(); else void checkSession();
  }, [portalFirst]);

  // Counts the persons of this page: an answer for a session that ended meanwhile, perhaps in another tab, is ignored.
  const person = useRef(0);
  // Nothing that person chose, sent or was told stays on this page.
  useEffect(() => {
    const forget = () => {
      person.current++;
      setSelfieImage(null); setIdImage(null); setDiplomaFile(null); setGender("unknown");
      setVerificationStatus("idle"); setStatusMessage(""); setDiplomaUnanswered(false); setUploadReason(null);
      setAuthStep(step => step === 'identity' || step === 'diploma-upload' ? 'login' : step);
    };
    window.addEventListener(SESSION_CLEARED_EVENT, forget);
    return () => window.removeEventListener(SESSION_CLEARED_EVENT, forget);
  }, []);

  /** Sends a usable admin or staff session to its own home page; otherwise forgets it and looks for a normal session. */
  async function checkPortalSession() {
    try {
      configureSignIn(getAwsConfig());
      const session = await fetchAuthSession();
      if (session.tokens) {
        const { role } = identityFromToken(session.tokens.idToken?.payload);
        if (mounted.current) navigate(sessionAccess.home[role], { replace: true });
        return;
      }
      forgetSignedInClient();
    } catch (error) {
      // A session that may not be used here (no second factor, two roles) must not stay behind. When the identity service
      // only could not be reached, the session is kept, as Amplify does, and the next visit of this page looks again.
      if (isUnusableSession(error)) {
        await endIdentitySession();
        clearAuthData();
        forgetSignedInClient();
      }
    }
    if (mounted.current) setPortalFirst(false);
  }

  // ─── SECURE STORAGE FIX: Use encrypted storage, no raw token ───
  const clearAuthData = () => {
    // The acceptance is needed by the next sign-in of the same person; any finished sign-in removes it.
    clearAllSensitive({ keepPendingAcceptance: true });
  };

  /** The terms dialog was closed without accepting; the session already ended when it opened (T8-32). */
  const declineTermsAcceptance = () => {
    setNeedsAcceptance(false);
    setAcceptedCurrentTerms(false);
    setTermsAccount("");
    toast({ title: signInContent.termsDeclinedTitle, description: signInContent.termsDeclinedDescription });
  };

  /** Terms accepted for the account that needed them: the next password sign-in registers it (T8-32). */
  const acceptTermsAndSignInAgain = () => {
    recordTermsAcceptance(termsAccount);
    setNeedsAcceptance(false);
    setAcceptedCurrentTerms(false);
    setTermsAccount("");
    setAuthStep("login");
    setOtpValue("");
    toast({ title: signInContent.termsAcceptedTitle, description: signInContent.termsAcceptedDescription });
  };

  // Region/role choices re-point Amplify, so they wait while a sign-in is in flight (both cards).
  const chooseUserType = (value: "patient" | "provider") => { if (!loading) setUserType(value); };
  const chooseRegion = (value: Region) => { if (!loading) setSelectedRegion(value); };

  /**
   * Ends the Cognito session and local data. The stored tokens are cleared whatever the revoke call does;
   * the revoke itself uses the configured pool, app client and region, so it runs under the configuration the sign-in
   * used, even if the page re-pointed Amplify since (region or role switch). The page's choice is put back only if
   * nothing else configured Amplify while the revoke was pending (another login page may have mounted) (T8-32
   * reviews 4-5).
   */
  const endSession = async () => {
    const owner = sessionClient.current;
    const before = Amplify.getConfig();
    if (owner) configureSignIn(owner);
    const ours = Amplify.getConfig();
    await endIdentitySession();
    if (owner && Amplify.getConfig() === ours) configureSignIn(before);
    sessionClient.current = null;
    clearAuthData();
  };

  /**
   * Loads the signed-in account and routes it. Any outcome other than ok ends the session (except a slow service for a session
   * that was there before), so a half-finished sign-in is never left on a shared device (dashboards accept any Cognito session). A missing terms acceptance
   * opens the terms dialog after sign-out (T8-32); a service that is still starting gets its own message (T8-34).
   * Returns the outcome so callers can reset their step.
   */
  async function checkSession(isFreshLogin: boolean = false): Promise<VerifyOutcome | 'none'> {
    let signedIn = false;
    try {
      if (!isFreshLogin) sessionClient.current = Amplify.getConfig();
      // No stored session is the normal signed-out case. Any other rejection (stored tokens that cannot be refreshed,
      // or a just-completed sign-in that cannot be read) ends that session too, so its tokens do not stay behind.
      let noSession = false;
      const user = await getCurrentUser().catch((error: unknown) => {
        noSession = (error as { name?: string } | null)?.name === 'UserUnAuthenticatedException';
        return null;
      });
      if (!user) {
        if (noSession && !isFreshLogin) clearAuthData(); else await endSession();
        if (isFreshLogin) {
          toast({ variant: "destructive", title: signInContent.notCompletedTitle, description: signInContent.notCompletedDescription });
        }
        return 'none';
      }
      signedIn = true;
      const session = await fetchAuthSession();
      const token = session.tokens?.idToken?.toString();
      if (!token) throw new Error('SESSION_WITHOUT_TOKEN');
      const outcome = await strictVerifyAndRedirect(user.userId, token, isFreshLogin);
      if (outcome === 'replaced') {
        if (isFreshLogin) {
          // The person sees the sign-in form again, so their own session must not stay behind; somebody else's is left alone.
          if ((await getCurrentUser().catch(() => null))?.userId === user.userId) await endSession();
          toast({ variant: "destructive", title: signInContent.notCompletedTitle, description: signInContent.notCompletedDescription });
        }
        return outcome;
      }
      if (outcome === 'retry-later' && !isFreshLogin) {
        // Nobody signed in just now, so a slow service ends nothing: this session may be in a call in another tab. The home
        // page of the role says that the account cannot be read and offers another try or a sign-out.
        const { role } = identityFromToken(session.tokens?.idToken?.payload);
        if (mounted.current) navigate(sessionAccess.home[role], { replace: true });
        return outcome;
      }
      if (outcome !== 'ok') {
        await endSession();
        if (outcome === 'needs-terms') {
          // The dialog itself explains what is missing (no duplicate toast); after leaving the page, a toast does.
          if (mounted.current) setNeedsAcceptance(true);
          else toast({ variant: "destructive", title: consentContent.missingTitle, description: consentContent.missingDescription });
        } else if (outcome === 'retry-later') {
          toast({ variant: "destructive", title: signInContent.serviceStartingTitle, description: signInContent.serviceStartingDescription });
        } else if (isFreshLogin) {
          toast({ variant: "destructive", title: signInContent.notCompletedTitle, description: signInContent.notCompletedDescription });
        }
      }
      return outcome;
    } catch (error) {
      // A session whose token cannot be read or refreshed is ended too, not only forgotten locally.
      if (signedIn) await endSession(); else clearAuthData();
      if (signedIn && isFreshLogin) {
        toast({ variant: "destructive", title: signInContent.notCompletedTitle, description: signInContent.notCompletedDescription });
      }
      return 'none';
    } finally {
      setIsCheckingSession(false);
    }
  }

  const strictVerifyAndRedirect = async (userId: string, token: string, isFreshLogin: boolean = false): Promise<VerifyOutcome> => {
    const asked = person.current;
    try {
      let profile: PatientProfile | DoctorProfile | null = null;
      let roleKey = "";

      const session = await fetchAuthSession();
      const payload = session.tokens?.idToken?.payload;
      // Terms acceptance is bound to the signed-in account: the token's email, never the typed one.
      const tokenEmail = payload?.email?.toString() ?? "";
      const userEmail = tokenEmail || email;
      const userName = payload?.name?.toString() || userEmail.split('@')[0];

      const groups = (payload?.['cognito:groups'] as string[]) || [];
      const roles = sessionRoles(groups);
      // An admin or staff account belongs to the portal and must never be registered here; two roles need support.
      if (roles.size > 1 || roles.has('admin') || roles.has('staff')) return 'signout';
      const isDoctor = roles.has('doctor');

      const role = isDoctor ? 'doctor' : 'patient';
      let data;
      let birthDateLost = false;
      try {
        data = await readOwnProfile(role, userId);
      } catch (error) {
        // Only an explicit missing-profile response permits registration.
        if (!isProfileMissing(error) || !isFreshLogin) throw error;
        // The session may belong to somebody else by now: nobody is registered or asked for terms with it.
        if (asked !== person.current) return 'replaced';
        if (!tokenEmail) return 'signout';
        const consentDetails = getPendingAcceptance(tokenEmail);
        if (!consentDetails) {
          setTermsAccount(tokenEmail);
          return 'needs-terms';
        }
        // Only the person who gave it at sign-up: this page may be signed in to another account by now.
        const sameVisit = signedUp.current?.email === tokenEmail.toLowerCase();
        const dob = !isDoctor && sameVisit ? signedUp.current?.birthDate : "";
        try {
          const response = await api.post(isDoctor ? '/register-doctor' : '/register-patient', {
            name: userName, email: userEmail, role, consentDetails, ...(dob ? { dob } : {}),
          });
          data = response.profile;
          birthDateLost = !isDoctor && !sameVisit;
        } catch (registrationError) {
          // A concurrent registration is successful only after an actual own-profile read.
          if (!(registrationError instanceof HttpResponseError) || registrationError.status !== 409) {
            throw registrationError;
          }
          data = await api.get(ownProfilePath(role, userId));
        }
        verifyOwnProfile(data, userId, role);
      }
      verifyOwnProfile(data, userId, role);
      if (asked !== person.current) return 'replaced';
      // Before the profile is confirmed, because clearing forgets that too. A fresh sign-in also ends a finished sign-up.
      forgetOtherPerson(userId, { always: isFreshLogin });
      // The date typed at sign-up is not stored in the browser, so a reload before the first sign-in loses it.
      if (birthDateLost) toast({ title: birthDateContent.notKeptTitle, description: birthDateContent.notKeptDescription, duration: Infinity });
      confirmOwnProfile(role, userId); // The page guard need not read it again.
      profile = data;
      roleKey = role;

      if (!profile) return 'signout';

      // ─── SECURE STORAGE FIX: Encrypted user data, no raw token ───
      // ORIGINAL: Stored plaintext user JSON + raw access_token in localStorage.
      // FIX: User data encrypted via secure-storage. Token NOT stored at all —
      // fetched fresh from Amplify's fetchAuthSession() on each API call.
      signInAs({
        name: profile.name || userEmail.split('@')[0],
        email: profile.email || userEmail,
        ...profile,
        id: userId,
        role: roleKey
      });
      // The app client this session was signed in with, so a reload keeps it (T8-90).
      rememberSignedInClient({ kind: userType === 'provider' ? 'doctor' : 'patient', region: selectedRegion });

      // NOW we check if they need Identity Verification
      if (roleKey === 'doctor') {
        if (!profile.isIdentityVerified && profile.verificationStatus !== 'APPROVED') {
          setAuthStep('identity');
          setStatusMessage("Identity Verification Required");
          return 'ok';
        }
        // A rejected document stays stored, so it alone must not end the upload step for good.
        const uploadAgain = resubmitting && !isFreshLogin && profile.verificationStatus === 'REJECTED_AUTO';
        if (uploadAgain || (!profile.diplomaUrl && profile.verificationStatus !== 'APPROVED')) {
          setUploadReason(uploadAgain ? refusalReason(profile.verificationStatus, profile.credentialReviewNote) : null);
          setAuthStep('diploma-upload');
          return 'ok';
        }
      } else {
        const isVerified = profile.identityStatus === 'VERIFIED' || profile.isIdentityVerified;
        if (!isVerified) {
          setAuthStep('identity');
          setStatusMessage("Identity Verification Required");
          return 'ok';
        }
      }

      if (mounted.current) navigate(roleKey === 'doctor' ? "/doctor-dashboard" : "/patient-dashboard");
      return 'ok';

    } catch (e) {
      console.error("Verification Error", errorName(e));
      if (asked !== person.current) return 'replaced';
      return isTransientFailure(e) || (!isFreshLogin && e instanceof HttpResponseError && e.status === TOO_MANY_REQUESTS) ? 'retry-later' : 'signout';
    }
  };

  const processImage = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = (event) => {
        const img = new Image();
        img.src = event.target?.result as string;
        img.onload = () => {
          const canvas = document.createElement("canvas");
          const MAX_WIDTH = 800;
          const scaleSize = MAX_WIDTH / img.width;
          canvas.width = MAX_WIDTH;
          canvas.height = img.height * scaleSize;
          const ctx = canvas.getContext("2d");
          ctx?.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/jpeg", 0.7).split(',')[1]);
        };
      };
      reader.onerror = error => reject(error);
    });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>, type: 'selfie' | 'id') => {
    if (e.target.files?.[0]) {
      setImageProcessing(true);
      const asked = person.current;
      try {
        const base64 = await processImage(e.target.files[0]);
        if (asked !== person.current) return;
        type === 'selfie' ? setSelfieImage(base64) : setIdImage(base64);
      } catch (err) {
        toast({ variant: "destructive", title: "Image Error", description: "File too large." });
      } finally {
        setImageProcessing(false);
      }
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      // T8-32: a session left behind (for example while the terms dialog was open) is ended first; signing in
      // always needs the password, and Amplify refuses a new sign-in while one exists.
      sessionClient.current = Amplify.getConfig();
      // Stored tokens that cannot be read (refresh failed) are a leftover session too.
      const leftover = await getCurrentUser().then(() => true,
        (error: unknown) => (error as { name?: string } | null)?.name !== 'UserUnAuthenticatedException');
      if (leftover) await endSession();
      sessionClient.current = Amplify.getConfig();
      await followSignIn(await signIn({ username: email, password }));
    } catch (error: any) {
      toast({ variant: "destructive", title: "Login Failed", description: error.message });
    } finally {
      setLoading(false);
    }
  };

  /** Opens the step the sign-in service asks for next. */
  const followSignIn = async ({ isSignedIn, nextStep }: Pick<Awaited<ReturnType<typeof signIn>>, 'isSignedIn' | 'nextStep'>) => {
      if (isSignedIn) {
        if (await checkSession(true) !== 'ok') { setAuthStep("login"); setNewPassword(""); }
      } else if (nextStep.signInStep === 'CONTINUE_SIGN_IN_WITH_TOTP_SETUP') {
        const setupKey = nextStep.totpSetupDetails?.sharedSecret;
        setMfaSetupKey(setupKey || "");
        setAuthStep("mfa-setup");
      } else if (nextStep.signInStep === 'CONFIRM_SIGN_IN_WITH_TOTP_CODE') {
        setAuthStep("mfa-verify");
      } else if (nextStep.signInStep === 'CONFIRM_SIGN_UP') {
        setAuthStep("confirm-signup");
      } else if (nextStep.signInStep === 'CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED') {
        // The first sign-in of an invited person, with the temporary password.
        setNewPassword("");
        setAuthStep("new-password");
      } else {
        toast({ variant: "destructive", title: signUpContent.unknownStepTitle, description: signUpContent.unknownStepDescription });
      }
  };

  const handleFirstPassword = async () => {
    if (!acceptsPassword(newPassword)) return;
    setLoading(true);
    try {
      const next = await confirmSignIn({ challengeResponse: newPassword });
      setPassword(""); setNewPassword("");
      await followSignIn(next);
    } catch (error: any) {
      toast({ variant: "destructive", title: signUpContent.firstPasswordFailedTitle, description: signUpContent.firstPasswordFailedDescription });
      setPassword(""); setNewPassword(""); setAuthStep("login");
    } finally {
      setLoading(false);
    }
  };

  /** Checked here as well, so the person learns every missing rule at once instead of one per attempt. */
  const acceptsPassword = (value: string): boolean => {
    const missing = missingPasswordRules(value);
    if (missing.length) toast({ variant: "destructive", title: signUpContent.passwordRejectedTitle,
      description: signUpContent.passwordRejectedDescription.replace('{rules}', missing.join(', ')) });
    return missing.length === 0;
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!getPendingAcceptance(email)) {
      toast({ variant: "destructive", title: consentContent.missingTitle, description: consentContent.missingDescription });
      return;
    }
    if (!acceptsPassword(password)) return;
    setLoading(true);
    try {
      await signUp({ username: email, password, options: { userAttributes: { email, name } } });
      signedUp.current = { email: email.trim().toLowerCase(), birthDate: userType === 'patient' && isBirthDate(birthDate) ? birthDate : "" };
      setAuthStep("confirm-signup");
      toast({ title: "Account Created", description: "Check email for verification code." });
    } catch (error: any) {
      toast({ variant: "destructive", title: "Signup Failed", description: error.message });
    } finally {
      setLoading(false);
    }
  };

  const handleVerification = async () => {
    setLoading(true);
    try {
      await confirmSignUp({ username: email, confirmationCode: otpValue });
      toast({ title: "Verified!", description: "You can now log in." });
      setAuthStep("login");
      setOtpValue("");
    } catch (error: any) {
      toast({ variant: "destructive", title: "Verification Failed", description: error.message });
    } finally {
      setLoading(false);
    }
  };

  const handleMfaSetupConfirm = async () => {
    setLoading(true);
    try {
      await confirmSignIn({ challengeResponse: otpValue });
      toast({ title: "MFA Active", description: "Authenticator linked successfully." });
      if (await checkSession(true) !== 'ok') { setAuthStep("login"); setOtpValue(""); }
    } catch (error: any) {
      toast({ variant: "destructive", title: "MFA Error", description: error.message });
    } finally {
      setLoading(false);
    }
  };

  const handleMfaVerifyCode = async () => {
    setLoading(true);
    try {
      await confirmSignIn({ challengeResponse: otpValue });
      if (await checkSession(true) !== 'ok') { setAuthStep("login"); setOtpValue(""); }
    } catch (error: any) {
      toast({ variant: "destructive", title: "Invalid Code", description: "MFA Session expired. Please log in again." });
      setAuthStep("login"); 
      setOtpValue("");
    } finally {
      setLoading(false); 
    }
  };

  const handleForgotPassword = async () => {
    if (!email) { toast({ variant: "destructive", title: "Email Required", description: "Please enter email." }); return; }
    setLoading(true);
    try {
      await resetPassword({ username: email });
      setAuthStep("reset-password");
      toast({ title: "Code Sent", description: "Check your email." });
    } catch (error: any) { toast({ variant: "destructive", title: "Error", description: error.message }); }
    finally { setLoading(false); }
  };

  const handleResetSubmit = async () => {
    if (!acceptsPassword(newPassword)) return;
    setLoading(true);
    try {
      await confirmResetPassword({ username: email, confirmationCode: otpValue, newPassword: newPassword });
      toast({ title: "Success", description: "Password changed. Login." });
      setAuthStep("login"); setPassword(""); setNewPassword(""); setOtpValue("");
    } catch (error: any) { toast({ variant: "destructive", title: "Error", description: error.message }); }
    finally { setLoading(false); }
  };

  const identityConfirmed = () => {
    const asked = person.current;
    setVerificationStatus("success");
    const known = getUser<{ id: string }>();
    if (known) storeOwnProfile(known.id, { isIdentityVerified: true });
    toast({ title: "Verified", description: "Biometrics match." });
    setTimeout(() => { if (asked !== person.current) return; userType === 'provider' ? setAuthStep("diploma-upload") : navigate("/patient-dashboard"); }, 1500);
  };

  /** Looks whether a check that gave no answer in time has succeeded since; sending the photos again would use up a try. */
  const checkIdentityResult = async () => {
    const asked = person.current;
    setLoading(true);
    try {
      const { userId } = await getCurrentUser();
      const profile: any = await api.get(ownProfilePath(userType === 'provider' ? 'doctor' : 'patient', userId));
      if (asked !== person.current) return;
      if (profile?.isIdentityVerified || profile?.identityStatus === 'VERIFIED') identityConfirmed();
      else setStatusMessage(signInContent.identityStillUnknown);
    } catch {
      if (asked === person.current) setStatusMessage(signInContent.identityStillUnknown);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmitIdentity = async () => {
    const asked = person.current;
    setLoading(true);
    setVerificationStatus("verifying");
    setStatusMessage("");
    try {

      const user = await getCurrentUser();
      // Another person may have signed in since the click: these photos are not sent for them.
      if (asked !== person.current) return;
      const payload = { selfieImage, idImage, gender };

      const endpoint = userType === 'provider' 
        ? `/doctors/${user.userId}/verify-identity` 
        : `/patients/${user.userId}/verify-identity`; 

      const data = await api.post(endpoint, payload);
      if (asked !== person.current) return;

      if (data.verified) {
        identityConfirmed();
      } else {
        setVerificationStatus("failed");
        toast({ variant: "destructive", title: "Verification Failed", description: data.message });
      }
    } catch (error) { 
      if (asked !== person.current) return;
      if (isUnanswered(error)) {
        setVerificationStatus("unknown");
        setStatusMessage(signInContent.identityUnknownDescription);
        return;
      }
      setVerificationStatus("failed"); 
      toast({ variant: "destructive", title: "System Error", description: checkRefusal(error) ?? "Service unavailable." }); 
      if (isAccountClosing(error)) {
        await endSession();
        setAuthStep("login");
        navigate("/auth", { replace: true, state: accountClosingState });
      }
    } finally { 
      setLoading(false); 
    }
  };

  const handleDiplomaUpload = async () => {
    if (!diplomaFile) return;
    const asked = person.current;
    setDiplomaUnanswered(false);

    // 🟢 SECURITY FIX 1: Strict File Type & Size Validation (Max 5MB)
    const allowedTypes =['application/pdf', 'image/jpeg', 'image/png'];
    if (!allowedTypes.includes(diplomaFile.type)) {
      toast({ variant: "destructive", title: "Security Block", description: "Only PDF, JPG, and PNG files are permitted." });
      return;
    }
    if (diplomaFile.size > 5 * 1024 * 1024) {
      toast({ variant: "destructive", title: "File Too Large", description: "Maximum file size is 5MB." });
      return;
    }

    setLoading(true);

    try {
      const user = await getCurrentUser();
      const session = await fetchAuthSession();
      if (!session.credentials) throw new Error("No AWS credentials.");

      // 🟢 Confirm the user still exists in the DB (Addresses Question 2)
      const profile = await api.get(userType === 'provider' ? `/doctors/${user.userId}` : `/patients/${user.userId}`);

      const resources = getRegionalResources();
      const targetBucket = resources.buckets.doctor; 
      
      const s3Client = new S3Client({ 
        region: resources.region, 
        credentials: session.credentials 
      });

      const fileExtension = diplomaFile.name.split('.').pop();
      const fileName = `doctor/${user.userId}/diploma.${fileExtension}`;

      const fileBuffer = new Uint8Array(await diplomaFile.arrayBuffer());
      if (asked !== person.current) return; // As above: never one person's document on another one's account.
      
      // 🟢 SECURITY FIX 2: Add metadata tags for AWS Macie / Antivirus tracking
      await s3Client.send(new PutObjectCommand({ 
        Bucket: targetBucket, 
        Key: fileName, 
        Body: fileBuffer, 
        ContentType: diplomaFile.type,
        Tagging: "ScanStatus=Pending" 
      }));

      if (asked !== person.current) return;
      toast({ title: "Scanning", description: "AI is verifying your diploma..." });

      const response = await api.post(`/doctors/${user.userId}/verify-diploma`, { 
        s3Key: fileName, 
        bucketName: targetBucket, 
        // The name on the profile: nothing is typed on this page after a reload or a later sign-in.
        expectedName: profile?.name || getUser()?.name || '' 
      });

      if (asked !== person.current) return;
      if (response.verified) {
        toast({ title: "AI Verified", description: "Credentials accepted. Awaiting final officer approval." });
        navigate("/doctor-dashboard");
      } else {
        toast({ variant: "destructive", title: "Verification Failed", description: response.message });
      }
    } catch (error: any) {
      if (asked !== person.current) return;
      if (isUnanswered(error)) {
        setDiplomaUnanswered(true);
        return;
      }
      console.error("Upload Error:", errorName(error));
      toast({ variant: "destructive", title: "Upload Blocked", description: checkRefusal(error) ?? "Your account could not be verified." });
    } finally {
      setLoading(false);
    }
  };

  const handleSkip = () => {
    // 🟢 SECURITY FIX: Completely disable this button in Production!
    if (isProductionBuild) {
      toast({ variant: "destructive", title: "Action Blocked", description: "This works in development builds only." });
      return;
    }

    const role = userType === 'provider' ? 'doctor' : 'patient';
    // ─── SECURE STORAGE FIX: development mode uses encrypted storage, no raw token ───
    signInAs({
        id: 'demo',
        name: name || "Demo User",
        email: email || "demo@local",
        role,
        isIdentityVerified: true,
        identityStatus: 'VERIFIED',
        verificationStatus: 'APPROVED'
    });
    role === 'doctor' ? navigate("/doctor-dashboard") : navigate("/patient-dashboard");
    toast({ title: "Development Build", description: "Verification bypassed." });
  };

  if (isCheckingSession) return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-4">
        <div className="relative">
          <div className="h-14 w-14 rounded-2xl bg-foreground flex items-center justify-center shadow-md">
            <HeartPulse className="h-7 w-7 text-white" />
          </div>
          <div className="absolute inset-0 rounded-2xl bg-foreground animate-ping opacity-20" />
        </div>
        <Loader2 className="h-6 w-6 animate-spin text-primary" aria-hidden="true" />
        <p role="status" className="text-sm text-muted-foreground">{signInContent.checkingSession}</p>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex overflow-hidden">
      <Dialog open={needsAcceptance} onOpenChange={open => { if (!open) declineTermsAcceptance(); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{consentContent.missingTitle}</DialogTitle>
            <DialogDescription>{consentContent.missingDescription}</DialogDescription></DialogHeader>
          <label className="flex gap-3 items-start">
            <Checkbox checked={acceptedCurrentTerms} onCheckedChange={value => setAcceptedCurrentTerms(value === true)} />
            <span>{consentContent.signupDescription}</span>
          </label>
          <div className="flex gap-4 text-primary underline">
            <a href={consentContent.termsPath} target="_blank" rel="noreferrer">Terms</a>
            <a href={consentContent.privacyPath} target="_blank" rel="noreferrer">Privacy notice</a>
          </div>
          <Button disabled={!acceptedCurrentTerms || !termsAccount} onClick={acceptTermsAndSignInAgain}>Continue</Button>
        </DialogContent>
      </Dialog>
      {!['identity', 'diploma-upload'].includes(authStep) && <PublicHeader />}

      {/* Left Panel — Brand Visual */}
      <div className="hidden lg:flex lg:w-1/2 relative overflow-hidden">
        <div className="absolute inset-0 bg-foreground" />
        <div
          className="absolute inset-0 opacity-[0.03]"
          style={{
            backgroundImage: `linear-gradient(rgba(255,255,255,0.1) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.1) 1px, transparent 1px)`,
            backgroundSize: '64px 64px',
          }}
        />
        <div className="absolute top-1/4 right-1/4 w-72 h-72 bg-blue-500/15 rounded-full blur-[100px]" />
        <div className="absolute bottom-1/4 left-1/3 w-60 h-60 bg-blue-400/10 rounded-full blur-[100px]" />

        <div className="relative z-10 p-16 xl:p-24 flex flex-col justify-between w-full">
          <div>
            <div className="flex items-center gap-3 mb-16">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/15 backdrop-blur-sm border border-white/10">
                <HeartPulse className="h-7 w-7 text-white" />
              </div>
              <span className="font-display text-2xl font-bold text-white">MediConnect</span>
            </div>
            <h1 className="font-display text-4xl xl:text-5xl font-bold text-white mb-6 leading-[1.15]">
              Healthcare at
              <br />Your Fingertips
            </h1>
            <p className="text-lg text-white/70 max-w-md leading-relaxed">
              Explore connected-care workflows using fictional information. Clinical activation and compliance review remain pending.
            </p>
          </div>

          <div className="flex items-center gap-6 text-sm text-white/40">
            <span>{privacyNotices.securityStatus}</span>
            <span className="h-1 w-1 rounded-full bg-white/30" />
            <span>{privacyNotices.privacyStatus}</span>
            <span className="h-1 w-1 rounded-full bg-white/30" />
            <span>{privacyNotices.reviewStatus}</span>
          </div>
        </div>
      </div>

      {/* Right Panel — Auth Forms */}
      <div className="flex-1 flex items-center justify-center p-6 bg-background relative">
        <div className="absolute top-0 right-0 w-80 h-80 bg-primary/3 rounded-full blur-3xl -translate-y-1/2 translate-x-1/3" />
        <div className="w-full max-w-md relative z-10">
          {isStaticShowcaseBuild && (authStep === "login" || authStep === "signup") && <ShowcaseSignInNotice />}

          {refusal && authStep === "login" && (
            <Alert variant="destructive" className="mb-6">
              <AlertTitle>{refusal.title}</AlertTitle>
              <AlertDescription>{refusal.description}</AlertDescription>
            </Alert>
          )}

          {!isStaticShowcaseBuild && authStep === "login" && (
            <LoginCard userType={userType} setUserType={chooseUserType} selectedRegion={selectedRegion} setSelectedRegion={chooseRegion} email={email} setEmail={setEmail} password={password} setPassword={setPassword} loading={loading} handleLogin={handleLogin} setAuthStep={setAuthStep} />
          )}

          {!isStaticShowcaseBuild && authStep === "signup" && signUpOpen() && (
            <SignupCard userType={userType} setUserType={chooseUserType} selectedRegion={selectedRegion} setSelectedRegion={chooseRegion} name={name} setName={setName} email={email} setEmail={setEmail} password={password} setPassword={setPassword} birthDate={birthDate} setBirthDate={setBirthDate} loading={loading} handleSignUp={handleSignUp} setAuthStep={setAuthStep} />
          )}

          {authStep === "confirm-signup" && (
            <ConfirmSignup email={email} otpValue={otpValue} setOtpValue={setOtpValue} handleVerification={handleVerification} loading={loading} />
          )}

          {(authStep === "mfa-setup" || authStep === "mfa-verify") && (
            <MfaManager authStep={authStep} mfaSetupKey={mfaSetupKey} email={email} otpValue={otpValue} setOtpValue={setOtpValue} loading={loading} handleMfaSetupConfirm={handleMfaSetupConfirm} handleMfaVerifyCode={handleMfaVerifyCode} />
          )}

          {(authStep === "forgot-password" || authStep === "reset-password") && (
            <PasswordReset authStep={authStep} email={email} setEmail={setEmail} otpValue={otpValue} setOtpValue={setOtpValue} newPassword={newPassword} setNewPassword={setNewPassword} loading={loading} handleForgotPassword={handleForgotPassword} handleResetSubmit={handleResetSubmit} setAuthStep={setAuthStep} />
          )}

          {authStep === "new-password" && (
            <FirstPassword value={newPassword} onChange={setNewPassword} loading={loading} onSubmit={handleFirstPassword} />
          )}

          {authStep === "identity" && (
            <IdentityVerification selfieImage={selfieImage} idImage={idImage} handleFileChange={handleFileChange} handleSubmitIdentity={handleSubmitIdentity} loading={loading} imageProcessing={imageProcessing} verificationStatus={verificationStatus} statusMessage={statusMessage} onCheckResult={checkIdentityResult} gender={gender} setGender={setGender} handleSkip={isProductionBuild ? undefined : handleSkip} />
          )}

          {authStep === "diploma-upload" && (
            <CredentialUpload diplomaFile={diplomaFile} setDiplomaFile={setDiplomaFile} handleDiplomaUpload={handleDiplomaUpload} loading={loading} handleSkip={isProductionBuild ? undefined : handleSkip}
              refusal={uploadReason} onOpenDashboard={diplomaUnanswered ? () => navigate(sessionAccess.home.doctor) : undefined} onBack={resubmitting ? () => navigate(sessionAccess.home.doctor) : undefined} />
          )}
        </div>
      </div>
    </div>
  );
}
