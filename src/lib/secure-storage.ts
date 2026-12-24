/**
 * Presentation-state boundary. Profiles stay in memory and are rehydrated only
 * from the current identity-provider session. This is not an authorization API.
 * Legacy public-key/XOR storage has been retired; no token is read or written here.
 */
export const SESSION_CLEARED_EVENT = 'mediconnect:session-cleared';
/** Holds the email of a person who accepted the terms and has not finished signing up. */
export const PENDING_CONSENT_KEY = 'pending_consent';
const LEGACY_KEYS = ['_mc_user', '_mc_auth', 'user', 'access_token'] as const;
let authenticatedHint = false;
let userJson: string | null = null;

function discardLegacyPersistence(): void {
  for (const key of LEGACY_KEYS) {
    try { localStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
    try { sessionStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
  }
}

discardLegacyPersistence();

/** Compatibility hint for rendering only; routes verify an Amplify session. */
export function markAuthenticated(): void {
  discardLegacyPersistence();
  authenticatedHint = true;
}
export function isAuthenticated(): boolean { return authenticatedHint; }
export function clearAuth(): void {
  authenticatedHint = false;
  discardLegacyPersistence();
}
export function setUser(data: unknown): void {
  discardLegacyPersistence();
  userJson = data == null ? null : JSON.stringify(data);
}
export function getUser<T = any>(): T | null {
  discardLegacyPersistence();
  return userJson === null ? null : JSON.parse(userJson) as T;
}
export function clearUser(): void {
  userJson = null;
  discardLegacyPersistence();
}
/** Forgets the person. `keepPendingAcceptance` is only for the sign-in page while the same person finishes signing up. */
export function clearAllSensitive({ keepPendingAcceptance = false } = {}): void {
  clearAuth();
  clearUser();
  if (!keepPendingAcceptance) {
    try { localStorage.removeItem(PENDING_CONSENT_KEY); } catch { /* Storage may be disabled. */ }
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SESSION_CLEARED_EVENT));
}
