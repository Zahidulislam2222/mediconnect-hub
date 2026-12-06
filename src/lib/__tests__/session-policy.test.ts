import { describe, expect, it } from 'vitest';
import { idleSignOutMs, sessionPolicy, sessionPolicySchema } from '@/lib/session-policy';

describe('idle sign-out policy (T7-24)', () => {
  it('uses the owner-chosen 24 hours', () => {
    expect(sessionPolicy.idleSignOutMinutes).toBe(1440);
    expect(idleSignOutMs()).toBe(24 * 60 * 60 * 1000);
  });
  it('rejects values outside 5 minutes .. 24 hours and unknown keys', () => {
    for (const bad of [{ idleSignOutMinutes: 4 }, { idleSignOutMinutes: 1441 }, { idleSignOutMinutes: 15.5 }, {}, { idleSignOutMinutes: 15, extra: 1 }]) {
      expect(sessionPolicySchema.safeParse(bad).success).toBe(false);
    }
  });
});
