import { Amplify } from 'aws-amplify';
import { signOut } from 'aws-amplify/auth';
import { Hub } from 'aws-amplify/utils';
import { getAwsConfig } from '@/aws-config';
import { clearAllSensitive } from './secure-storage';
import { idleSignOutMs } from './session-policy';
import { clientIdFor, forgetSignedInClient, getSignedInClient, isRememberedSessionIdle } from './signed-in-client';

/**
 * Restores the app client of the remembered sign-in before Amplify reads its stored tokens (T8-90), and forgets the
 * marker when that client's session signs out. A sign-out under another client (a sign-in page re-pointed Amplify)
 * leaves the remembered session alone, because its tokens are still stored. Returns the listener's unsubscribe.
 */
export function restoreSignedInClient(): () => void {
  const marker = getSignedInClient();
  if (marker) {
    try { localStorage.setItem('userRegion', marker.region); } catch { /* Storage may be disabled. */ }
  }
  try {
    Amplify.configure(getAwsConfig());
  } catch (error) {
    // A setting missing for the remembered client must not blank the site on every visit: use the patient client.
    if (!marker) throw error;
    forgetSignedInClient();
    Amplify.configure(getAwsConfig());
  }
  return Hub.listen('auth', ({ payload }) => {
    if (payload.event !== 'signedOut') return;
    const current = getSignedInClient();
    if (!current) return;
    let rememberedClientId: string;
    try { rememberedClientId = clientIdFor(current); } catch { forgetSignedInClient(); return; }
    if (Amplify.getConfig().Auth?.Cognito?.userPoolClientId === rememberedClientId) forgetSignedInClient();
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
  Amplify.configure(getAwsConfig());
}
