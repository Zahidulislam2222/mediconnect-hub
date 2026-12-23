import { z } from 'zod';
import policySource from '@/content/session-policy.json';
import { hasMfaAuthentication } from '@/lib/portal-mfa';

const text = z.string().trim().min(1);
const path = z.string().startsWith('/');
const roleSchema = z.enum(['patient', 'doctor', 'admin', 'staff']);
const notice = z.object({ title: text, description: text }).strict();

export const sessionAccess = z.object({
  loading: text, unknownName: text, loginPath: path, defaultRole: roleSchema,
  groups: z.record(z.string(), roleSchema), home: z.object({ patient: path, doctor: path, admin: path, staff: path }).strict(),
  // Roles whose session must have been confirmed with a second factor (T8-89).
  mfaRoles: z.array(roleSchema), mfaLoginPath: path,
  unavailableTitle: text, unavailableDescription: text, retryLabel: text, signOutLabel: text,
  signingOut: text, signOutUnconfirmed: text, idleMessage: text,
  refusals: z.object({ 'profile-missing': notice, 'profile-unreadable': notice, 'account-roles': notice, 'account-closing': notice }).strict(),
}).strict().parse(policySource);

export type SessionRole = z.infer<typeof roleSchema>;
export type SessionRefusal = keyof typeof sessionAccess.refusals;
export interface SessionIdentity { id: string; role: SessionRole; expires: number }

/** The site roles behind a token's groups; unknown groups give none. */
export function sessionRoles(groups: readonly string[]): Set<SessionRole> {
  return new Set(groups.flatMap(group => Object.prototype.hasOwnProperty.call(sessionAccess.groups, group) ? [sessionAccess.groups[group]] : []));
}

const UNUSABLE_SESSION_CODES = ['MFA_REQUIRED', 'AMBIGUOUS_ROLE', 'INVALID_SESSION'];
/** True for the refusals of identityFromToken; false when the token could not even be read. */
export const isUnusableSession = (error: unknown): boolean => error instanceof Error && UNUSABLE_SESSION_CODES.includes(error.message);

/** Who a token says is signed in. Throws MFA_REQUIRED, AMBIGUOUS_ROLE or INVALID_SESSION when it cannot be used. */
export function identityFromToken(payload: Record<string, unknown> | undefined, now = Date.now()): SessionIdentity {
  const id = payload?.sub;
  const expires = payload?.exp;
  const groups = payload?.['cognito:groups'] ?? [];
  if (typeof id !== 'string' || !id || typeof expires !== 'number' || expires * 1000 <= now
    || !Array.isArray(groups) || groups.some(group => typeof group !== 'string')) {
    throw new Error('INVALID_SESSION');
  }
  const roles = sessionRoles(groups);
  if (roles.size > 1 || (groups.length > 0 && roles.size === 0)) throw new Error('AMBIGUOUS_ROLE');
  const role = roles.values().next().value ?? sessionAccess.defaultRole;
  if (sessionAccess.mfaRoles.includes(role) && !hasMfaAuthentication(payload)) throw new Error('MFA_REQUIRED');
  return { id, role, expires };
}

/** The explanation for a session the page guard refused, from the state it sent to the sign-in page. */
export function sessionRefusalNotice(state: unknown): z.infer<typeof notice> | null {
  const reason = (state as { sessionRefused?: unknown } | null)?.sessionRefused;
  return typeof reason === 'string' && Object.prototype.hasOwnProperty.call(sessionAccess.refusals, reason)
    ? sessionAccess.refusals[reason as SessionRefusal] : null;
}

/** The advice is too long for a passing notice, and the sign-in page clears once more when it opens. */
export const unconfirmedSignOutNotice = { title: sessionAccess.signOutUnconfirmed, variant: 'destructive' as const, keepAfterSignOut: true, duration: Infinity };
