import { Amplify } from 'aws-amplify';
import { signOut } from 'aws-amplify/auth';
import { Hub } from 'aws-amplify/utils';
import { getAwsConfig } from '@/aws-config';
import { configureSignIn } from './configure-sign-in';
import { clearAllSensitive } from './secure-storage';
import { idleSignOutMs } from './session-policy';
import { clientIdFor, forgetSignedInClient, getSignedInClient, isRememberedSessionIdle } from './signed-in-client';
import { removeStoredTokens } from './stored-sign-in-tokens';

/**
 * Restores the app client of the remembered sign-in before Amplify reads its stored tokens (T8-90), and forgets the
 * marker when that client's session signs out. A sign-out under another client (a sign-in page re-pointed Amplify)
 * leaves the remembered session alone, because its tokens are still stored. Tokens of any other client are removed: no
 * page can use, refresh or sign out those. Returns the listener's unsubscribe.
 */
export function restoreSignedInClient(): () => void {
  const marker = getSignedInClient();
  if (marker) {
    try { localStorage.setItem('userRegion', marker.region); } catch { /* Storage may be disabled. */ }
  }
  try {
    configureSignIn(getAwsConfig());
  } catch (error) {
    // A setting missing for the remembered client must not blank the site on every visit: use the patient client.
    if (!marker) throw error;
    forgetSignedInClient();
    configureSignIn(getAwsConfig());
  }
  removeStoredTokens(Amplify.getConfig().Auth?.Cognito?.userPoolClientId);
  return Hub.listen('auth', ({ payload }) => {
    if (payload.event !== 'signedOut') return;
    const current = getSignedInClient();
    if (!current) { removeStoredTokens(); return; }
    let rememberedClientId: string;
    try { rememberedClientId = clientIdFor(current); } catch { forgetSignedInClient(); removeStoredTokens(); return; }
    if (Amplify.getConfig().Auth?.Cognito?.userPoolClientId === rememberedClientId) { forgetSignedInClient(); removeStoredTokens(); }
  });
}

/**
 * Ends a remembered session that was idle longer than the limit while no tab was open (the in-page timer cannot see
 * that time). Call after restoreSignedInClient and before the first render, so no page shows the expired session.
 */
export async function endIdleSession(): Promise<void> {
  if (!isRememberedSessionIdle(idleSignOutMs())) return;
  try { await signOut(); } catch { /* The marker and local data are removed below in any case. */ }
  clearAllSensitive();
  forgetSignedInClient();
  removeStoredTokens();
  configureSignIn(getAwsConfig());
}
