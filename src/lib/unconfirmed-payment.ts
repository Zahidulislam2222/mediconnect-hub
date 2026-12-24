import { SESSION_CLEARED_EVENT } from '@/lib/secure-storage';

// Payments for a plan that were sent and may have been taken although nobody confirmed them. Kept for this page load only.
interface Attempt { planId: string; payment?: string }
const open = new Set<Attempt>();
export const hasUnconfirmedPayment = (): boolean => open.size > 0;

/** Ends the doubt after a definite answer. */
export interface PaymentDoubt {
  /** This attempt charged nothing. Earlier attempts, also on the same payment, stay in doubt. */
  notCharged(): void;
  /** The payment itself is still unpaid, which answers every attempt on it. */
  unpaid(): void;
}
/**
 * Call it BEFORE a request that may charge, so that leaving the window meanwhile cannot lose the doubt.
 * `payment` is the client secret of the open payment, when it is known.
 */
export function doubtPayment(planId: string, payment?: string): PaymentDoubt {
  const attempt: Attempt = { planId, payment };
  open.add(attempt);
  return {
    notCharged: () => { open.delete(attempt); },
    unpaid: () => { for (const other of open) if (other === attempt || (payment !== undefined && other.payment === payment)) open.delete(other); },
  };
}
/** The service has one open payment per plan change, so earlier attempts without an answer were attempts on this one. */
export function openPaymentIs(planId: string, payment: string): void {
  for (const attempt of open) if (attempt.planId === planId) attempt.payment ??= payment;
}
/** The service shows the plan as active, so its payments are no longer in doubt. */
export function planConfirmed(planId: string): void {
  for (const attempt of open) if (attempt.planId === planId) open.delete(attempt);
}
if (typeof window !== 'undefined') window.addEventListener(SESSION_CLEARED_EVENT, () => { open.clear(); });
