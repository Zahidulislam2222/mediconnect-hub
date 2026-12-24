/**
 * Amplify's stored tokens (protocol constants): "<prefix>.<app client>.<user>.<name>" and "<prefix>.<app client>.LastAuthUser".
 * Device keys are not matched: they hold no session, and Amplify keeps them after a sign-out too.
 */
const TOKEN_KEY = /^CognitoIdentityServiceProvider\.([^.]+)\.(?:.+\.)?(accessToken|idToken|refreshToken|clockDrift|signInDetails|oauthMetadata|LastAuthUser)$/;

export function storedRefreshToken(clientId: string): string | null {
  try {
    const prefix = `CognitoIdentityServiceProvider.${clientId}`;
    return localStorage.getItem(`${prefix}.${localStorage.getItem(`${prefix}.LastAuthUser`)}.refreshToken`);
  } catch { return null; }
}
/**
 * What another tab did to the session of this app client. The browser sends the storage event only to the other tabs, and
 * may send it late, so the stored state decides and not the event.
 */
export function changeElsewhere(event: StorageEvent, clientId: string | undefined): 'ended' | 'person' | null {
  if (event.storageArea !== localStorage || !clientId) return null;
  const match = event.key === null ? null : TOKEN_KEY.exec(event.key);
  const cleared = event.key === null;
  if (!cleared && (match?.[1] !== clientId || (match[2] !== 'refreshToken' && match[2] !== 'LastAuthUser'))) return null;
  if (storedRefreshToken(clientId) === null) return 'ended';
  return cleared || match?.[2] === 'LastAuthUser' ? 'person' : null;
}
/** Takes the stored session of this app client out of the browser and returns its refresh token. */
export function takeStoredSession(clientId: string): string | null {
  const refreshToken = storedRefreshToken(clientId);
  try {
    for (const key of Object.keys(localStorage)) if (TOKEN_KEY.exec(key)?.[1] === clientId) localStorage.removeItem(key);
  } catch { /* Storage may be disabled. */ }
  return refreshToken;
}

/** The app client an access token was issued to, or undefined when it cannot be read. */
function issuedTo(token: string | null): string | undefined {
  try {
    const payload = (token ?? '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const client: unknown = JSON.parse(atob(payload)).client_id;
    return typeof client === 'string' ? client : undefined;
  } catch { return undefined; }
}

/**
 * Removes stored sign-in tokens, except those of the app client in use. Tokens under that client which were issued to
 * another one are removed too: earlier releases stored doctor, admin and staff tokens under the patient client, where
 * they cannot be refreshed or signed out.
 */
export function removeStoredTokens(keepClientId?: string): void {
  try {
    const stored = Object.keys(localStorage).flatMap(key => {
      const match = TOKEN_KEY.exec(key);
      return match ? [{ key, client: match[1], name: match[2] }] : [];
    });
    const misplaced = stored.some(({ key, client, name }) => {
      if (client !== keepClientId || name !== 'accessToken') return false;
      const owner = issuedTo(localStorage.getItem(key));
      return owner !== undefined && owner !== client;
    });
    for (const { key, client } of stored) if (misplaced || client !== keepClientId) localStorage.removeItem(key);
  } catch { /* Storage may be disabled. */ }
}
