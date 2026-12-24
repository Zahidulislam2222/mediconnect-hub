import { api, isTransientFailure } from '@/lib/api';
import { SESSION_CLEARED_EVENT } from '@/lib/secure-storage';
import { sessionRecovery } from '@/lib/sign-in-recovery';

/** Roles whose account must have an own profile row; admin and staff accounts have none (group and code decide). */
export type ProfileRole = 'patient' | 'doctor';

export const ownProfilePath = (role: ProfileRole, id: string) =>
  `${role === 'doctor' ? '/doctors' : '/patients'}/${encodeURIComponent(id)}`;

/** Reads the own profile, retrying while the service wakes up (a cold start can exceed the client timeout). */
export async function readOwnProfile(role: ProfileRole, id: string): Promise<unknown> {
  const path = ownProfilePath(role, id);
  // Bounded by config: each read already includes the API layer's own failover.
  for (const delay of sessionRecovery.profileReadRetryDelaysMs) {
    try { return await api.get(path); }
    catch (error) {
      if (!isTransientFailure(error)) throw error;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  return api.get(path);
}

// The account whose profile this page load already confirmed, so a token refresh or the step from sign-in to the
// dashboard does not read (and audit-log) it again. In memory only; forgotten whenever the session data is cleared.
let confirmed: string | null = null;
const accountKey = (role: ProfileRole, id: string) => `${role}:${id}`;
export const confirmOwnProfile = (role: ProfileRole, id: string) => { confirmed = accountKey(role, id); };
export const isOwnProfileConfirmed = (role: ProfileRole, id: string) => confirmed === accountKey(role, id);
if (typeof window !== 'undefined') window.addEventListener(SESSION_CLEARED_EVENT, () => { confirmed = null; });
