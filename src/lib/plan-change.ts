import { z } from 'zod';
import source from '@/content/plan-change.json';
import { subscriptionPlans } from '@/content/subscription-plans';
import { subscriptionApi, type PlanId } from '@/lib/subscription';

z.record(z.string(), z.string().trim().min(1)).parse(source);
export const planChangeContent = source;

const money = (amount: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD',
  minimumFractionDigits: Number.isInteger(amount) ? 0 : 2 }).format(amount);
const day = (iso?: string) => {
  const date = new Date(iso ?? '');
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString() : source.nextBillingDate;
};

export type PaidPlanId = Exclude<PlanId, 'free'>;
/**
 * What a change costs, in words. The service charges the prorated difference at once and applies the plan after payment;
 * it gives no exact amount in advance, so the text states the most it can be (the difference for a whole period).
 */
export function describePlanChange(fromId: PlanId, toId: PlanId, cycleEnd?: string) {
  const from = subscriptionPlans.find(plan => plan.id === fromId);
  const to = subscriptionPlans.find(plan => plan.id === toId);
  if (!from || !to || from.id === to.id || from.id === 'free' || to.id === 'free') return null;
  const values: Record<string, string> = { from: from.name, to: to.name, fromPrice: money(from.price), toPrice: money(to.price),
    difference: money(Math.abs(to.price - from.price)), date: day(cycleEnd), discount: String(to.discountPercent) };
  const say = (key: keyof typeof source) => source[key].replace(/\{(\w+)\}/g, (token, name: string) => values[name] ?? token);
  return { say, planId: to.id as PaidPlanId, charges: [say(to.price > from.price ? 'upgradeToday' : 'downgradeToday'), say('later'),
    say(to.id === 'premium' ? 'benefitsPremium' : 'benefitsPlus')] };
}

/** Why the plan cannot be changed now, or null. An overdue plan is refused by the service; an ending one would be charged and still end. */
export function planChangeBlocked(subscription: { status?: string; cancelAtPeriodEnd?: boolean; cycleEnd?: string } | null | undefined): string | null {
  if (subscription?.status === 'past_due') return source.blockedPastDue;
  if (subscription?.status === 'active' && subscription.cancelAtPeriodEnd) return source.blockedEnding.replace('{date}', day(subscription.cycleEnd));
  return null;
}

const answerSchema = z.object({ status: z.enum(['processing', 'payment_required']), requestedPlanId: z.string(),
  clientSecret: z.string().trim().min(1).optional() });
export async function requestPlanChange(planId: PaidPlanId) {
  const answer = answerSchema.parse(await subscriptionApi.upgrade(planId));
  if (answer.requestedPlanId !== planId) throw new Error('PLAN_CHANGE_ANSWER_MISMATCH');
  return answer;
}
