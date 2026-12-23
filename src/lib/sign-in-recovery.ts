import { z } from 'zod';
import content from '@/content/sign-in.json';
import recovery from '@/config/session-recovery.json';

/** Sign-in page copy (Rule 12: maintained outside the page logic). */
export const signInContent = z.object({
  checkingSession: z.string().min(1), serviceStartingTitle: z.string().min(1), serviceStartingDescription: z.string().min(1),
  notCompletedTitle: z.string().min(1), notCompletedDescription: z.string().min(1),
  termsDeclinedTitle: z.string().min(1), termsDeclinedDescription: z.string().min(1),
  termsAcceptedTitle: z.string().min(1), termsAcceptedDescription: z.string().min(1),
  showcaseUnavailableTitle: z.string().min(1), showcaseUnavailableDescription: z.string().min(1),
  showcaseUnavailableAction: z.string().min(1),
  portalCodeRequiredTitle: z.string().min(1), portalCodeRequiredDescription: z.string().min(1),
  portalSessionEndedDescription: z.string().min(1), portalSetupRequiredTitle: z.string().min(1),
  portalSetupRequiredDescription: z.string().min(1), portalAccessDeniedTitle: z.string().min(1),
  portalAccessDeniedDescription: z.string().min(1), portalInvalidCodeTitle: z.string().min(1),
  portalSignInFailedTitle: z.string().min(1),
  portalBrowserResetFailedDescription: z.string().min(1), portalWelcomeTitle: z.string().includes('{name}'),
  portalWelcomeDescription: z.string().includes('{role}'), portalAdminRole: z.string().min(1), portalStaffRole: z.string().min(1),
  identityUnknownTitle: z.string().min(1), identityUnknownDescription: z.string().min(1), identityCheckResult: z.string().min(1),
  identityStillUnknown: z.string().min(1), diplomaUnknownTitle: z.string().min(1), diplomaUnknownDescription: z.string().min(1),
  diplomaOpenDashboard: z.string().min(1),
}).parse(content);

/**
 * Own-profile read retries after sign-in (T8-34). Each read already fails over to a backup URL, so the page retries
 * at most once with a bounded delay; a longer wait would only keep a spinner on screen.
 */
export const sessionRecoverySchema = z.object({
  profileReadRetryDelaysMs: z.array(z.number().int().min(0).max(5000)).max(1),
});
export const sessionRecovery = sessionRecoverySchema.parse(recovery);
