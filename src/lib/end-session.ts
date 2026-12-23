import { signOut } from 'aws-amplify/auth';
import { clearAllSensitive } from '@/lib/secure-storage';
import { signOutWaitMs } from '@/lib/session-policy';
import { forgetSignedInClient } from '@/lib/signed-in-client';
import { removeStoredTokens } from '@/lib/stored-sign-in-tokens';

export type SignOutAnswer = 'confirmed' | 'refused' | 'none';
let running: Promise<SignOutAnswer> | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
/** For SigningOutGate: no page is shown meanwhile. */
export const isSessionEnding = (): boolean => running !== null;
export const onSessionEnding = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

async function askSignInService(): Promise<SignOutAnswer> {
  try { await signOut(); return 'confirmed'; } catch { return 'refused'; }
}

/**
 * Ends the session in this browser. The person's data goes at once. The sign-in service needs the stored tokens to end
 * its own session, so they stay until it answers, but only up to the configured limit. Until then no page may open: the
 * sign-in page or a page guard would find the tokens and enter the session again. `leave` goes to the next page.
 * Resolves to 'none' when the service did not answer within the limit.
 */
export function endSession(leave: () => void): Promise<SignOutAnswer> {
  running ??= (async () => {
    const answer = askSignInService();
    clearAllSensitive();
    let limit: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([answer, new Promise<SignOutAnswer>(resolve => { limit = setTimeout(() => resolve('none'), signOutWaitMs()); })]);
    clearTimeout(limit);
    clearAllSensitive(); // A late answer may have stored something meanwhile.
    forgetSignedInClient();
    removeStoredTokens();
    running = null;
    leave();
    notify();
    return result;
  })();
  notify();
  return running;
}

const UNCONFIRMED_KEY = 'mediconnect:sign-out-unconfirmed';
/**
 * After a sign-out without an answer. The request may still be open, and its late answer would sign out whoever signed in
 * meanwhile; loading the page again ends it. The notice is shown after that.
 */
export function freshPageAfterDoubt(): void {
  try { sessionStorage.setItem(UNCONFIRMED_KEY, '1'); } catch { /* Then the notice is lost, not the sign-out. */ }
  window.location.reload();
}
/** True once after such a sign-out. */
export function takeUnconfirmedSignOut(): boolean {
  try {
    const found = sessionStorage.getItem(UNCONFIRMED_KEY) !== null;
    sessionStorage.removeItem(UNCONFIRMED_KEY);
    return found;
  } catch { return false; }
}
