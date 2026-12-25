import { z } from 'zod';
import source from './membership.json';

const text = z.string().trim().min(1);
const keys = ['navLabel', 'pageTitle', 'pageSubtitle', 'statusUnavailableTitle', 'statusUnavailableDescription', 'retry',
  'currentPlan', 'payForPlan', 'unpaidTitle', 'unpaidDescription', 'startingTitle', 'startingDescription', 'startingSlowDescription', 'changingTitle', 'changingDescription', 'changingSlowDescription', 'checkAgain', 'pastDueTitle', 'pastDueDescription', 'manageBilling',
  'bookingBenefitsTemplate', 'bookingFreeVisitNote', 'bookingFreeVisitUnavailable', 'bookingStatusUnknown', 'earningsTitle', 'earningsUnavailableTitle',
  'earningsUnavailableDescription', 'earningsNotApprovedTitle', 'earningsNotApprovedDescription', 'earningsEmpty', 'tierTitle', 'tierNew', 'tierEstablished', 'tierTop', 'keepTemplate',
  'perVisit', 'upgradeTemplate', 'rateLabel', 'rateSubmit', 'rateRules', 'rateInvalidTitle', 'rateInvalidDescription',
  'rateUpdatedTitle', 'rateUpdatedTemplate', 'rateRejectedTitle', 'rateRejectedDescription', 'rateUnconfirmedTitle',
  'rateUnconfirmedDescription', 'summaryTitle', 'totalEarnings', 'totalVisits', 'payPeriods', 'payoutsTitle',
  'visitsTemplate', 'payoutPending', 'payoutPaid', 'payoutFailed', 'estimateNote', 'earningsLoading'] as const;

const membershipContent = z.object(Object.fromEntries(keys.map(key => [key, text])) as Record<typeof keys[number], typeof text>)
  .strict().parse(source);
export default membershipContent;
