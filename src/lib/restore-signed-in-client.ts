import { Amplify } from 'aws-amplify';
import { Hub } from 'aws-amplify/utils';
import { getAwsConfig } from '@/aws-config';
import { configureSignIn } from './configure-sign-in';
import { endIdentitySession, refuseLateRefresh } from './end-identity-session';
import { clearAllSensitive } from './secure-storage';
import { idleSignOutMs } from './session-policy';
import { clientIdFor, forgetSignedInClient, getSignedInClient, isRememberedSessionIdle } from './signed-in-client';
import { changeElsewhere, removeStoredTokens } from './stored-sign-in-tokens';

/**
 * Restores the app client of the remembered sign-in before Amplify reads its stored tokens (T8-90), and forgets the
 * marker when that client's session signs out. A sign-out under another client (a sign-in page re-pointed Amplify)
 * leaves the remembered session alone, because its tokens are still stored. Tokens of any other client are removed: no
 * page can use, refresh or sign out those. A sign-out or another person's sign-in in one tab makes every other tab forget its
 * person, on public pages too, where the assistant's conversation would stay. Returns the listeners' unsubscribe.
 */
export function restoreSignedInClient(): () => void {
  refuseLateRefresh();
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
  const onStorage = (event: StorageEvent) => {
    // Only this tab's memory goes; an accepted sign-up in the shared storage belongs to whoever signs in there.
    if (changeElsewhere(event, Amplify.getConfig().Auth?.Cognito?.userPoolClientId)) clearAllSensitive({ keepPendingAcceptance: true });
  };
  window.addEventListener('storage', onStorage);
  const stopListening = Hub.listen('auth', ({ payload }) => {
    if (payload.event !== 'signedOut') return;
    const current = getSignedInClient();
    if (!current) { removeStoredTokens(); return; }
    let rememberedClientId: string;
    try { rememberedClientId = clientIdFor(current); } catch { forgetSignedInClient(); removeStoredTokens(); return; }
    if (Amplify.getConfig().Auth?.Cognito?.userPoolClientId === rememberedClientId) { forgetSignedInClient(); removeStoredTokens(); }
  });
  return () => { window.removeEventListener('storage', onStorage); stopListening(); };
}

/**
 * Ends a remembered session that was idle longer than the limit while no tab was open (the in-page timer cannot see
 * that time). Call after restoreSignedInClient and before the first render, so no page shows the expired session.
 */
export async function endIdleSession(): Promise<void> {
  if (!isRememberedSessionIdle(idleSignOutMs())) return;
  await endIdentitySession();
  clearAllSensitive();
  forgetSignedInClient();
  removeStoredTokens();
  configureSignIn(getAwsConfig());
}
