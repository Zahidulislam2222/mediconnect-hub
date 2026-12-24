import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { Amplify } from 'aws-amplify';
import { fetchAuthSession } from 'aws-amplify/auth';
import { Hub } from 'aws-amplify/utils';
import { Button } from '@/components/ui/button';
import { useSignOut } from '@/hooks/use-sign-out';
import { HttpResponseError, isTransientFailure } from '@/lib/api';
import { endIdentitySession, endsSession, isRefusedLateRefresh } from '@/lib/end-identity-session';
import { confirmOwnProfile, isOwnProfileConfirmed, readOwnProfile } from '@/lib/own-profile';
import { isProfileMissing, verifyOwnProfile } from '@/lib/profile-bootstrap';
import { clearAllSensitive, getUser, SESSION_CLEARED_EVENT } from '@/lib/secure-storage';
import { checksOf, forgetOtherPerson, signInAs } from '@/lib/signed-in-person';
import { changeElsewhere } from '@/lib/stored-sign-in-tokens';
import { identityFromToken, sessionAccess, type SessionIdentity, type SessionRefusal } from '@/lib/session-identity';

const SessionContext = createContext<SessionIdentity | null>(null);
export const useVerifiedSession = () => useContext(SessionContext);

const TOO_MANY_REQUESTS = 429;
/** The profile question stays open: the session is neither accepted nor ended. */
const isUnanswered = (error: unknown) => isTransientFailure(error)
  || (error instanceof HttpResponseError && error.status === TOO_MANY_REQUESTS);

type View = 'checking' | 'unavailable' | 'settled';

/** UI access boundary. API services must independently verify tokens and authorization. */
export function VerifiedSession({ children }: { children: ReactNode }) {
  const [identity, setIdentity] = useState<SessionIdentity | null>(null);
  const [view, setView] = useState<View>('checking');
  // Where a refused session goes: the portal sign-in for a missing second factor (T8-89), else the sign-in page with the reason.
  const [refused, setRefused] = useState<'mfa' | SessionRefusal | null>(null);
  const check = useRef<() => void>(() => undefined);
  useEffect(() => {
    let mounted = true;
    let generation = 0;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let mayBeNew = false; // For "try again": the last check was about a person who came from another tab.
    const invalidate = () => {
      generation++;
      clearTimeout(expiry);
      if (mounted) { setIdentity(null); setView('settled'); }
    };
    /** Ends the identity-provider session before leaving, so the sign-in page does not send it straight back here. */
    const refuse = async (reason: 'mfa' | SessionRefusal) => {
      setRefused(reason);
      setIdentity(null);
      setView('checking');
      await endIdentitySession();
      invalidate(); clearAllSensitive();
    };
    /** `elsewhere`: another tab changed the person and may still be creating the profile, so that session is not ended here. */
    const refresh = async (elsewhere = false) => {
      mayBeNew = elsewhere;
      let current = ++generation;
      const stale = () => !mounted || generation !== current;
      try {
        const session = await fetchAuthSession();
        if (stale()) return;
        const payload = session.tokens?.idToken?.payload;
        const next = identityFromToken(payload);
        const { id, role, expires } = next;
        if (forgetOtherPerson(id)) {
          // Clearing also invalidates this check, which goes on with the new person.
          current = ++generation;
          setView('checking');
        }
        let checks = {};
        // A valid sign-in is not enough: a patient or doctor needs an own profile of that role (T8-43).
        if ((role === 'patient' || role === 'doctor') && !isOwnProfileConfirmed(role, id)) {
          const profile = await readOwnProfile(role, id);
          if (stale()) return;
          verifyOwnProfile(profile, id, role);
          confirmOwnProfile(role, id);
          checks = checksOf(profile);
        }
        const previous = getUser();
        signInAs({ ...(previous?.id === id ? previous : {}), ...checks, id, role,
          name: typeof payload?.name === 'string' ? payload.name : sessionAccess.unknownName });
        setRefused(null);
        setIdentity(next);
        setView('settled');
        clearTimeout(expiry);
        expiry = setTimeout(() => { invalidate(); clearAllSensitive(); }, Math.min(expires * 1000 - Date.now(), 2147483647));
      } catch (error) {
        if (stale()) return;
        const code = error instanceof Error ? error.message : '';
        if (isUnanswered(error) || (elsewhere && isProfileMissing(error))) { setIdentity(null); setView('unavailable'); }
        else if (code === 'MFA_REQUIRED') void refuse('mfa');
        else if (code === 'AMBIGUOUS_ROLE') void refuse('account-roles');
        else if (isProfileMissing(error)) void refuse('profile-missing');
        else if (code === 'INVALID_PROFILE_RESPONSE' || error instanceof HttpResponseError) void refuse('profile-unreadable');
        else { invalidate(); clearAllSensitive(); }
      }
    };
    check.current = () => { setView('checking'); void refresh(mayBeNew); };
    window.addEventListener(SESSION_CLEARED_EVENT, invalidate);
    const unsubscribe = Hub.listen('auth', ({ payload }) => {
      if (endsSession(payload)) { invalidate(); clearAllSensitive(); }
      if (payload.event === 'signedIn' || payload.event === 'tokenRefresh' || isRefusedLateRefresh(payload)) void refresh();
    });
    // A sign-out in one tab ends the pages of all tabs, also a running video call (public pages: restore-signed-in-client.ts).
    const onStorage = (event: StorageEvent) => {
      const change = changeElsewhere(event, Amplify.getConfig().Auth?.Cognito?.userPoolClientId);
      if (change === 'ended') { invalidate(); clearAllSensitive({ keepPendingAcceptance: true }); }
      if (change === 'person') { clearAllSensitive({ keepPendingAcceptance: true }); setView('checking'); void refresh(true); }
    };
    window.addEventListener('storage', onStorage);
    void refresh();
    return () => {
      window.removeEventListener('storage', onStorage);
      mounted = false; generation++; clearTimeout(expiry); unsubscribe();
      window.removeEventListener(SESSION_CLEARED_EVENT, invalidate);
    };
  }, []);
  const leave = useSignOut(sessionAccess.loginPath);

  if (view === 'checking') return <p role="status" className="p-8 text-muted-foreground">{sessionAccess.loading}</p>;
  if (view === 'unavailable') {
    return (
      <main className="mx-auto max-w-lg space-y-4 p-8">
        <h1 className="text-xl font-semibold">{sessionAccess.unavailableTitle}</h1>
        <p role="alert" className="text-muted-foreground">{sessionAccess.unavailableDescription}</p>
        <div className="flex gap-3">
          <Button onClick={() => check.current()}>{sessionAccess.retryLabel}</Button>
          <Button variant="outline" onClick={() => void leave()}>{sessionAccess.signOutLabel}</Button>
        </div>
      </main>
    );
  }
  if (!identity) {
    if (refused === 'mfa') return <Navigate to={sessionAccess.mfaLoginPath} replace state={{ portalSessionEnded: true }} />;
    return <Navigate to={sessionAccess.loginPath} replace state={refused ? { sessionRefused: refused } : undefined} />;
  }
  return <SessionContext.Provider value={identity}>{children}</SessionContext.Provider>;
}

export function VerifiedRole({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) {
  const identity = useVerifiedSession();
  if (!identity) return <Navigate to={sessionAccess.loginPath} replace />;
  if (!allowedRoles.includes(identity.role)) return <Navigate to={sessionAccess.home[identity.role]} replace />;
  return <>{children}</>;
}
