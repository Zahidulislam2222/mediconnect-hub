import { z } from 'zod';
import { publicEnv } from '@/config/env';
import { removeStoredTokens } from './stored-sign-in-tokens';

/**
 * Which Cognito app client the current browser session was signed in with (T8-90, 2026-12-12).
 *
 * Amplify stores tokens under the app client id, so a reload must configure the same client the sign-in used;
 * otherwise doctor, admin and staff reloads find no session and land on the sign-in page. The marker holds no token
 * or personal data: only the client kind and the region.
 */
export const SIGNED_IN_CLIENT_KEY = 'mediconnect:signed-in-client';
/** When this browser last saw activity in the remembered session (a time only; no personal data). */
export const LAST_ACTIVITY_KEY = 'mediconnect:last-activity';
const ACTIVITY_WRITE_INTERVAL_MS = 60_000;

const markerSchema = z.object({
  kind: z.enum(['patient', 'doctor', 'admin', 'staff']),
  region: z.enum(['US', 'EU']),
}).strict();

export type SignedInClient = z.infer<typeof markerSchema>;
export type SignedInClientKind = SignedInClient['kind'];

/**
 * Written only after a sign-in fully succeeded (the portal or profile checks passed). The region comes from storage, so
 * anything but EU means US, as in getAwsConfig: an odd stored value must not turn a good sign-in into a failure.
 * One browser holds one session, so the tokens of an earlier sign-in with another app client are removed.
 */
export function rememberSignedInClient(client: { kind: SignedInClientKind; region: string }): void {
  const parsed = markerSchema.parse({ kind: client.kind, region: client.region === 'EU' ? 'EU' : 'US' });
  try {
    localStorage.setItem(SIGNED_IN_CLIENT_KEY, JSON.stringify(parsed));
    localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
  } catch { /* Storage may be disabled. */ }
  let clientId: string;
  try { clientId = clientIdFor(parsed); } catch { return; } // A missing setting is reported where the client is used.
  removeStoredTokens(clientId);
}

/** Notes activity of the remembered session, at most once a minute, so the idle limit also holds across a reload. */
export function noteSessionActivity(now = Date.now()): void {
  try {
    if (localStorage.getItem(SIGNED_IN_CLIENT_KEY) === null) return;
    const last = Number(localStorage.getItem(LAST_ACTIVITY_KEY));
    if (last > 0 && now >= last && now - last < ACTIVITY_WRITE_INTERVAL_MS) return;
    localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
  } catch { /* Storage may be disabled. */ }
}

/** True when the remembered session has been idle longer than the limit. An unreadable time counts as expired. */
export function isRememberedSessionIdle(limitMs: number, now = Date.now()): boolean {
  try {
    if (localStorage.getItem(SIGNED_IN_CLIENT_KEY) === null) return false;
    const last = Number(localStorage.getItem(LAST_ACTIVITY_KEY));
    return !(last > 0) || now - last > limitMs;
  } catch { return false; }
}

/** The remembered client, or null. A malformed marker is removed, never trusted. */
export function getSignedInClient(): SignedInClient | null {
  let raw: string | null = null;
  try { raw = localStorage.getItem(SIGNED_IN_CLIENT_KEY); } catch { return null; }
  if (raw === null) return null;
  try {
    const parsed = markerSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch { /* fall through */ }
  forgetSignedInClient();
  return null;
}

export function forgetSignedInClient(): void {
  try {
    localStorage.removeItem(SIGNED_IN_CLIENT_KEY);
    localStorage.removeItem(LAST_ACTIVITY_KEY);
  } catch { /* Storage may be disabled. */ }
}

/** Reads only the one environment name the client needs. */
export function clientIdFor({ kind, region }: SignedInClient): string {
  const eu = region === 'EU';
  switch (kind) {
    case 'doctor': return eu ? publicEnv('VITE_COGNITO_CLIENT_DOCTOR_EU') : publicEnv('VITE_COGNITO_CLIENT_DOCTOR_US');
    case 'admin': return eu ? publicEnv('VITE_COGNITO_CLIENT_ADMIN_EU') : publicEnv('VITE_COGNITO_CLIENT_ADMIN_US');
    case 'staff': return eu ? publicEnv('VITE_COGNITO_CLIENT_STAFF_EU') : publicEnv('VITE_COGNITO_CLIENT_STAFF_US');
    default: return eu ? publicEnv('VITE_COGNITO_CLIENT_PATIENT_EU') : publicEnv('VITE_COGNITO_CLIENT_PATIENT_US');
  }
}

/** The identity pool trusts only the patient and doctor app clients; admin/staff must never receive AWS credentials. */
export function usesIdentityPool(kind: SignedInClientKind): boolean {
  return kind === 'patient' || kind === 'doctor';
}
