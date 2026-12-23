import { endIdentitySession, type SignOutAnswer } from '@/lib/end-identity-session';
import { clearAllSensitive } from '@/lib/secure-storage';
import { forgetSignedInClient } from '@/lib/signed-in-client';
import { removeStoredTokens } from '@/lib/stored-sign-in-tokens';

export type { SignOutAnswer };
let running: Promise<SignOutAnswer> | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
/** For SigningOutGate: no page is shown meanwhile. */
export const isSessionEnding = (): boolean => running !== null;
export const onSessionEnding = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/**
 * Ends the session in this browser. The person's data goes at once. The sign-in service gets time to end its
 * own session, but only up to the configured limit. Until then no page may open: the sign-in page or a page guard would
 * find the remaining tokens and enter the session again. `leave` goes to the next page.
 * Resolves to 'none' when the service did not answer within the limit.
 */
export function endSession(leave: () => void): Promise<SignOutAnswer> {
  running ??= (async () => {
    const answer = endIdentitySession();
    clearAllSensitive();
    const result = await answer;
    clearAllSensitive(); // A late answer to a page may have stored something meanwhile.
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
/** What a person was told before the sign-out, such as that the account is deleted. */
export interface FinalNotice { title: string; description: string }
/**
 * After a sign-out without an answer. Other requests may still be open too; loading the page again ends them. It also takes
 * a notice off the screen, so the next page shows `final`, or else the doubt about the sign-out.
 */
export function freshPageAfterDoubt(final?: FinalNotice): void {
  try { sessionStorage.setItem(UNCONFIRMED_KEY, JSON.stringify(final ?? null)); } catch { /* Then the notice is lost, not the sign-out. */ }
  window.location.reload();
}
/** Once after such a sign-out: its final notice, or null when there was none. Otherwise undefined. */
export function takeUnconfirmedSignOut(): FinalNotice | null | undefined {
  try {
    const stored = sessionStorage.getItem(UNCONFIRMED_KEY);
    sessionStorage.removeItem(UNCONFIRMED_KEY);
    return stored === null ? undefined : JSON.parse(stored) as FinalNotice | null;
  } catch { return undefined; }
}
