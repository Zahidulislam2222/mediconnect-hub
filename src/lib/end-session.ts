import { signOut } from 'aws-amplify/auth';
import { clearAllSensitive } from '@/lib/secure-storage';
import { signOutWaitMs } from '@/lib/session-policy';
import { forgetSignedInClient } from '@/lib/signed-in-client';
import { removeStoredTokens } from '@/lib/stored-sign-in-tokens';

let running: Promise<boolean> | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
/** For SigningOutGate: no page is shown meanwhile. */
export const isSessionEnding = (): boolean => running !== null;
export const onSessionEnding = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

async function askSignInService(): Promise<boolean> {
  try { await signOut(); return true; } catch { return false; }
}

/**
 * Ends the session in this browser. The person's data goes at once. The sign-in service needs the stored tokens to end
 * its own session, so they stay until it answers, but only up to the configured limit. Until then no page may open: the
 * sign-in page or a page guard would find the tokens and enter the session again. `leave` goes to the next page.
 * Resolves to false when the service did not confirm the sign-out.
 */
export function endSession(leave: () => void): Promise<boolean> {
  running ??= (async () => {
    const answer = askSignInService();
    clearAllSensitive();
    let limit: ReturnType<typeof setTimeout> | undefined;
    const confirmed = await Promise.race([answer, new Promise<boolean>(resolve => { limit = setTimeout(() => resolve(false), signOutWaitMs()); })]);
    clearTimeout(limit);
    clearAllSensitive(); // A late answer may have stored something meanwhile.
    forgetSignedInClient();
    removeStoredTokens();
    running = null;
    leave();
    notify();
    return confirmed;
  })();
  notify();
  return running;
}
