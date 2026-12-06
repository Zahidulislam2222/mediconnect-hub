import { z } from 'zod';
import policy from '@/config/session-policy.json';

/**
 * Idle sign-out (T7-24). The owner chose 24 hours on 2026-12-06 (the old hard-coded 15 minutes signed him out between
 * steps). Bounded to 5 minutes .. 24 hours; a browser timer cannot hold more than about 24.8 days anyway.
 */
export const sessionPolicySchema = z.object({
  idleSignOutMinutes: z.number().int().min(5).max(24 * 60),
}).strict();

export const sessionPolicy = sessionPolicySchema.parse(policy);
export const idleSignOutMs = (value = sessionPolicy) => value.idleSignOutMinutes * 60 * 1000;
