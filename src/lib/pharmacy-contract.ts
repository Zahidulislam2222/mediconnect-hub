import { z } from 'zod';
import routing from '@/config/pharmacy-routing.json';
import paymentCopy from '@/content/payment';
import { FINISHED_BILL_STATUSES, isPayableBill } from '@/lib/billing-status';

const route = z.string().regex(/^\/[A-Za-z0-9/-]+$/);
export const pharmacyRoutes = z.object({ profile: route, prescriptions: route, billing: route, pay: route, pickup: route, refill: route, denyRefill: route,
  cancelPrescription: z.string().regex(/^\/[A-Za-z0-9/-]+\/\{prescriptionId\}\/[A-Za-z0-9/-]+$/),
}).strict().parse(routing);

export function prescriptionCancellationPath(prescriptionId: string) {
  return pharmacyRoutes.cancelPrescription.replace('{prescriptionId}', encodeURIComponent(z.string().trim().min(1).parse(prescriptionId)));
}

export function prescriptionCancellationFrom(value: unknown, prescriptionId: string) {
  return z.object({ status: z.literal('CANCELLED'), prescriptionId: z.literal(prescriptionId) }).parse(value);
}

// The pharmacy service records a completed pickup as DISPENSED; PICKED_UP is the legacy name for the same state.
// T3-12: the prescriber denies a refill that is still awaiting payment. The service closes the unpaid refill bill and
// returns the prescription to its last dispensed state; only that confirmed answer may change the page.
export function refillDenialFrom(value: unknown, prescriptionId: string) {
  return z.object({ status: z.literal('DISPENSED'), prescriptionId: z.literal(prescriptionId) }).parse(value);
}

// A refill the patient requested that is billed but not yet paid; the prescriber may deny or cancel it, never approve it.
export function isRefillAwaitingPayment(status: unknown) { return status === 'PENDING'; }

export function isDispensed(status: string) { return status === 'DISPENSED' || status === 'PICKED_UP'; }

// A first fill is paid while ISSUED. A refill is PENDING until its own bill is paid, even when it still carries the
// previous fill's PAID flag; the pharmacy service only issues a pickup code once payment makes it READY_FOR_PICKUP.
export function awaitsPayment(rx: { status?: string; paymentStatus?: string }) {
  return rx.status === 'PENDING' || (rx.status === 'ISSUED' && rx.paymentStatus !== 'PAID');
}
const text = z.string().trim().min(1);
const number = z.union([z.number().finite(), z.string().regex(/^\d+(?:\.\d+)?$/).transform(Number)]);
const schema = z.object({
  prescriptionId: text, medication: text, status: text,
  paymentStatus: z.string().optional(), dosage: z.string().optional(), instructions: z.string().optional(),
  timestamp: z.string().optional(), livePrice: number.optional(), price: number.optional(),
  liveStock: z.number().int().nonnegative().optional(), refillsRemaining: z.number().int().nonnegative().optional(),
});
export type Prescription = z.infer<typeof schema>;
export function prescriptionsFrom(value: unknown) {
  const rows = z.object({ prescriptions: z.array(schema) }).parse(value).prescriptions;
  if (new Set(rows.map(row => row.prescriptionId)).size !== rows.length) throw new Error('DUPLICATE_PRESCRIPTION');
  return rows;
}
// Existing pharmacy API protocol. Never manufacture a token from this prefix.
export function pickupFrom(value: unknown, prescriptionId: string) {
  const result = z.object({ qrPayload: z.string().min(1) }).parse(value);
  if (result.qrPayload !== `PICKUP-${prescriptionId}`) throw new Error('INVALID_PICKUP_RESPONSE');
  return result.qrPayload;
}
export function refillAcknowledged(value: unknown) {
  return z.object({ message: z.literal('Refill authorized') }).safeParse(value).success;
}
// Approving a legacy refill request either bills a real refill (PENDING) or, when the previous fill was never
// collected, restores that fill (ISSUED). The status the service returns is the only status the page may show.
// A billed refill waits for payment; a restored fill keeps the payment state of the bill it already has.
const refillApproval = z.discriminatedUnion('status', [
  z.object({ status: z.literal('PENDING') }),
  z.object({ status: z.literal('ISSUED'), paymentStatus: z.enum(['PAID', 'UNPAID']) }),
]);
export function refillApprovalFrom(value: unknown) {
  return refillApproval.parse(value);
}
const bill = z.object({ billId: text, referenceId: text, patientId: text, amount: number, status: text,
  paymentAttemptId: z.unknown().optional(), paymentIntentId: z.unknown().optional(), reviewReason: z.unknown().optional() });
/**
 * The bills of one prescription, never cut into pages by the service (D-35). An older release ignores `referenceId` and
 * answers with a page of all bills, so payableBillFrom still filters and still refuses an incomplete list.
 */
export const prescriptionBillsPath = (prescriptionId: string, patientId: string) =>
  `${pharmacyRoutes.billing}?${new URLSearchParams({ patientId, referenceId: prescriptionId })}`;
export function payableBillFrom(value: unknown, prescriptionId: string, patientId: string) {
  const response = z.object({ transactions: z.array(bill), currency: z.literal('USD'), lastEvaluatedKey: z.unknown().optional() }).parse(value);
  // An incomplete billing list cannot establish a unique payable bill.
  if (response.lastEvaluatedKey != null) throw new Error('INCOMPLETE_BILLING');
  const candidates = response.transactions.filter(row => row.referenceId === prescriptionId && !FINISHED_BILL_STATUSES.includes(row.status));
  if (candidates.length !== 1) throw new Error('AMBIGUOUS_BILL');
  const selected = candidates[0];
  const cents = selected.amount * 100;
  // The service's own rule (payBill): a declined bill keeps its payment, which the next try continues. A started attempt
  // without a payment, or a bill under review, needs a person.
  if (selected.patientId !== patientId || !isPayableBill(selected) || (selected.paymentAttemptId != null && selected.paymentIntentId == null) ||
      !Number.isSafeInteger(Math.round(cents)) || Math.abs(cents - Math.round(cents)) > Number.EPSILON * Math.abs(cents)) {
    throw new Error('BILL_REQUIRES_REVIEW');
  }
  return selected;
}
export function paymentNotice(value: unknown) {
  const parsed = z.object({ status: z.string() }).safeParse(value);
  const status = parsed.success ? parsed.data.status : undefined;
  if (status === 'succeeded') return { title: paymentCopy.succeededTitle, description: paymentCopy.succeededDescription };
  if (status === 'processing' || status === 'requires_capture') return { title: paymentCopy.processingTitle, description: paymentCopy.processingDescription };
  if (status === 'requires_action' || status === 'requires_confirmation') return { title: paymentCopy.actionTitle, description: paymentCopy.actionDescription };
  if (status === 'requires_payment_method' || status === 'canceled') return { title: paymentCopy.failedTitle, description: paymentCopy.failedDescription };
  return { title: paymentCopy.unknownTitle, description: paymentCopy.unknownDescription };
}
