import { describe, expect, it } from 'vitest';
import { sessionRecovery, sessionRecoverySchema, signInContent } from '../sign-in-recovery';

describe('sign-in recovery configuration (T8-34)', () => {
  it('ships one bounded retry and complete copy', () => {
    expect(sessionRecovery.profileReadRetryDelaysMs.length).toBeLessThanOrEqual(1);
    expect(signInContent.serviceStartingTitle).not.toBe('');
  });
  it.each([[[1000, 1000]], [[6000]], [[-1]], [['3000']]])('rejects unbounded or malformed delays %j', delays => {
    expect(sessionRecoverySchema.safeParse({ profileReadRetryDelaysMs: delays }).success).toBe(false);
  });
});
