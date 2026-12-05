import { beforeEach, describe, expect, it } from 'vitest';
import { consentContent, getGdprConsent, getPendingAcceptance, recordTermsAcceptance } from '../consent';

describe('Explicit consent evidence', () => {
  beforeEach(() => localStorage.clear());
  it.each(['true', '{}', '{"essential":true,"functional":true,"analytics":true}', 'invalid'])('does not invent permissions from %s', value => {
    localStorage.setItem('gdpr_consent', value);
    expect(getGdprConsent()).toBeNull();
  });
  it('preserves an explicit refusal of optional processing', () => {
    const value = { essential: true, functional: false, analytics: false, timestamp: new Date().toISOString() };
    localStorage.setItem('gdpr_consent', JSON.stringify(value));
    expect(getGdprConsent()).toEqual(value);
  });
  it('requires recorded terms acceptance independently of cookie preferences', () => {
    expect(getPendingAcceptance('person@example.test')).toBeNull();
    recordTermsAcceptance('person@example.test');
    expect(getPendingAcceptance('person@example.test')?.agreedToTerms).toBe(true);
    expect(getGdprConsent()).toBeNull();
  });
  it('binds an acceptance to its account and sends only the acceptance itself', () => {
    recordTermsAcceptance(' Person@Example.test ');
    expect(getPendingAcceptance('person@example.TEST')).toEqual(expect.not.objectContaining({ account: expect.anything() }));
    expect(getPendingAcceptance('person@example.test')?.agreedToTerms).toBe(true);
    expect(getPendingAcceptance('someone-else@example.test')).toBeNull();
    expect(getPendingAcceptance('')).toBeNull();
  });
  it('ignores an unbound acceptance stored by an older release', () => {
    localStorage.setItem('pending_consent', JSON.stringify({ agreedToTerms: true, policyVersion: consentContent.policyVersion, timestamp: new Date().toISOString() }));
    expect(getPendingAcceptance('person@example.test')).toBeNull();
  });
  it('refuses to record an acceptance without an account', () => {
    expect(() => recordTermsAcceptance('  ')).toThrow('TERMS_ACCOUNT_REQUIRED');
  });
});
