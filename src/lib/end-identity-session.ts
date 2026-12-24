import { Amplify } from 'aws-amplify';
import { signOut } from 'aws-amplify/auth';
import { cognitoUserPoolsTokenProvider } from 'aws-amplify/auth/cognito';
import { sessionPolicy, signOutWaitMs } from '@/lib/session-policy';
import { storedRefreshToken, takeStoredSession } from '@/lib/stored-sign-in-tokens';

export type SignOutAnswer = 'confirmed' | 'refused' | 'none';

// Cognito JSON protocol constants, not deployment configuration.
const REVOKE_TOKEN = 'AWSCognitoIdentityProviderService.RevokeToken';
const TOO_MANY_REQUESTS = 429;

/** Rejects when `signal` ends the wait. */
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(new Error('SIGN_OUT_LIMIT')); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
  if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
});

/** Ends the session at the sign-in service. A passing failure is tried again within the limit. */
async function revoke(origin: string, body: string, signal: AbortSignal): Promise<SignOutAnswer> {
  for (let attempt = 1; ; attempt++) {
    const status = await fetch(origin, {
      method: 'POST', credentials: 'omit', redirect: 'error', signal, body,
      headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': REVOKE_TOKEN },
    }).then(response => response.status, () => 0);
    if (signal.aborted) return 'none';
    if (status >= 200 && status < 300) return 'confirmed';
    const passing = status === 0 || status === TOO_MANY_REQUESTS || status >= 500;
    if (!passing || attempt >= sessionPolicy.signOutAttempts) return 'refused';
    try { await pause(sessionPolicy.signOutRetryPauseMs, signal); } catch { return 'none'; }
  }
}

const SESSION_ENDED = 'SessionEndedException';
/** A refused answer may belong to an earlier session, so it says nothing about the one that is stored now. */
export const isRefusedLateRefresh = ({ event, data }: { event: string; data?: unknown }): boolean =>
  event === 'tokenRefresh_failure' && (data as { error?: { name?: unknown } } | undefined)?.error?.name === SESSION_ENDED;
/** For a page that has to drop its work when the session of this browser ends. */
export const endsSession = (payload: { event: string; data?: unknown }): boolean =>
  payload.event === 'signedOut' || (payload.event === 'tokenRefresh_failure' && !isRefusedLateRefresh(payload));
/**
 * Amplify stores the answer of a token refresh whatever happened meanwhile: a late one brings a session back that was signed
 * out, or replaces the session of the next person. An answer is therefore only accepted while the session it belongs to is
 * still the stored one, which also covers a sign-out in another tab. Call once, before the first session is read.
 */
export function refuseLateRefresh(): void {
  const { tokenOrchestrator } = cognitoUserPoolsTokenProvider;
  const refresh = tokenOrchestrator.getTokenRefresher();
  tokenOrchestrator.setTokenRefresher(async input => {
    const answer = await refresh(input);
    const asked = input.authConfig?.Cognito.userPoolClientId;
    if (!asked || asked !== Amplify.getConfig().Auth?.Cognito?.userPoolClientId || storedRefreshToken(asked) !== input.tokens.refreshToken)
      throw Object.assign(new Error('SESSION_ENDED'), { name: SESSION_ENDED });
    return answer;
  });
}

/**
 * Signs out the session of the app client in use. Waits no longer than the configured limit for the service and never throws.
 * Amplify's own signOut hides every error of the request, so a failed sign-out looked confirmed. The request is therefore
 * sent here. The whole session is taken out of the browser first, so closing the page meanwhile leaves nothing; Amplify
 * then has nothing to revoke and only forgets the session. Only a person who asked to sign out is told about a doubt
 * (use-sign-out.ts); the callers that refuse a session or replace a leftover one give their own reason.
 */
export async function endIdentitySession(): Promise<SignOutAnswer> {
  let answer: SignOutAnswer = 'confirmed'; // Without a stored session there is nothing to end.
  const cognito = Amplify.getConfig().Auth?.Cognito;
  const clientId = cognito?.userPoolClientId;
  const refreshToken = clientId ? takeStoredSession(clientId) : null;
  if (cognito && refreshToken) {
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), signOutWaitMs());
    const origin = cognito.userPoolEndpoint ?? `https://cognito-idp.${cognito.userPoolId.split('_')[0]}.amazonaws.com/`;
    answer = await revoke(origin, JSON.stringify({ ClientId: clientId, Token: refreshToken }), limit.signal);
    clearTimeout(timer);
  }
  // Somebody signed in while the service was asked: that session is not ended.
  const current = Amplify.getConfig().Auth?.Cognito?.userPoolClientId;
  if (current && storedRefreshToken(current)) return answer;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([signOut().catch(() => undefined), new Promise<void>(resolve => { timer = setTimeout(resolve, signOutWaitMs()); })]);
  clearTimeout(timer);
  return answer;
}
