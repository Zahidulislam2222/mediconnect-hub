import { z } from 'zod';
import content from '@/content/consent.json';
import { PENDING_CONSENT_KEY } from '@/lib/secure-storage';

export const consentContent = z.object({ policyVersion: z.string().min(1), missingTitle: z.string(),
  missingDescription: z.string(), signupDescription: z.string(), termsPath: z.string(), privacyPath: z.string(),
}).parse(content);
const preferenceSchema = z.object({ essential: z.literal(true), functional: z.boolean(), analytics: z.boolean(), timestamp: z.string().datetime() });
const acceptanceSchema = z.object({ agreedToTerms: z.literal(true), policyVersion: z.literal(consentContent.policyVersion), timestamp: z.string().datetime() });
// The stored record names the account it was given for, so one person's acceptance never registers another's
// account on a shared browser (T8-32 review). Only the acceptance itself is sent to the API.
const storedAcceptanceSchema = acceptanceSchema.extend({ account: z.string().min(1) });
const accountKey = (email: string) => email.trim().toLowerCase();
export type GdprConsent = z.infer<typeof preferenceSchema>;

export function getGdprConsent(): GdprConsent | null {
  try {
    const value = preferenceSchema.safeParse(JSON.parse(localStorage.getItem('gdpr_consent') ?? 'null'));
    return value.success ? value.data : null;
  } catch { return null; }
}
/** The current terms acceptance recorded on this browser for this account, or null. */
export function getPendingAcceptance(email: string) {
  try {
    const value = storedAcceptanceSchema.safeParse(JSON.parse(localStorage.getItem(PENDING_CONSENT_KEY) ?? 'null'));
    if (!value.success || !email.trim() || value.data.account !== accountKey(email)) return null;
    const { account: _account, ...acceptance } = value.data;
    return acceptance;
  } catch { return null; }
}
export function recordTermsAcceptance(email: string): void {
  if (!email.trim()) throw new Error('TERMS_ACCOUNT_REQUIRED');
  localStorage.setItem(PENDING_CONSENT_KEY, JSON.stringify({ agreedToTerms: true,
    policyVersion: consentContent.policyVersion, timestamp: new Date().toISOString(), account: accountKey(email) }));
}
