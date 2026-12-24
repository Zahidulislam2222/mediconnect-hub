import paymentCopy from '@/content/payment';

/** Ledger statuses the booking service lets a patient pay (its shared/billing-status.ts); FAILED means the last try failed. */
export const PAYABLE_BILL_STATUSES: readonly string[] = ['PENDING', 'DUE', 'UNPAID', 'FAILED'];
/** Bills that are finished: paid, withdrawn or given back. They never stand in the way of the open one (D-40). */
export const FINISHED_BILL_STATUSES: readonly string[] = ['PAID', 'CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED'];
/** Why a paid booking fee has no visit (ledger constants of the booking service). */
const PAID_WITHOUT_VISIT = ['BOOKING_NOT_SAVED', 'APPOINTMENT_NOT_PAYABLE'];

export interface BillRow { billId?: string; amount?: unknown; status?: unknown; outcomeUnknownAt?: unknown; reviewReason?: unknown }

/** The rule the service uses for the outstanding balance: a bill under review had money captured, so it is never offered. */
export const isPayableBill = (row: BillRow): boolean => PAYABLE_BILL_STATUSES.includes(String(row.status)) && row.reviewReason === undefined && Number(row.amount) > 0;

/** What to say about a booking payment that is still being taken, or that was taken without a visit. Neither is owed. */
export function bookingPaymentNote(row: BillRow): string | null {
  if (row.status === 'PROCESSING') return row.outcomeUnknownAt ? paymentCopy.paymentUnconfirmed : paymentCopy.paymentConfirming;
  return row.status === 'PAID' && PAID_WITHOUT_VISIT.includes(String(row.reviewReason)) ? paymentCopy.paidUnderReview : null;
}
