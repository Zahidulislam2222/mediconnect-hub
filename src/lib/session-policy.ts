import { z } from 'zod';
import policy from '@/config/session-policy.json';

/**
 * Idle sign-out (T7-24). The owner chose 24 hours on 2026-12-06 (the old hard-coded 15 minutes signed him out between
 * steps). Bounded to 5 minutes .. 24 hours; a browser timer cannot hold more than about 24.8 days anyway.
 */
export const sessionPolicySchema = z.object({
  idleSignOutMinutes: z.number().int().min(5).max(24 * 60),
  signOutWaitSeconds: z.number().int().min(1).max(30),
  signOutAttempts: z.number().int().min(1).max(5),
  signOutRetryPauseMs: z.number().int().min(50).max(2000),
}).strict();

export const sessionPolicy = sessionPolicySchema.parse(policy);
/** How long a sign-out waits for the sign-in service before this browser ends the session alone. */
export const signOutWaitMs = (value = sessionPolicy) => value.signOutWaitSeconds * 1000;
export const idleSignOutMs = (value = sessionPolicy) => value.idleSignOutMinutes * 60 * 1000;
