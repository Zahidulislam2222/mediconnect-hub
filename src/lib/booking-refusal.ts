import { ACCOUNT_CLOSING, ACCOUNT_SUSPENDED } from '@/lib/account-state';
import { isRejection, MutationOutcomeUnknownError, refusalSentence, sentenceOf } from '@/lib/api';

/**
 * retry: nothing was booked and the money is settled, so the patient may try again; final: this account can no longer book;
 * unknown: a charge or booking may exist, so the form stays locked.
 */
export interface BookingRefusal { outcome: 'retry' | 'final' | 'unknown'; code?: string; message?: string }

// Booking service codes (protocol constants).
const ACCOUNT_CLOSED_FOR_BOOKING = [ACCOUNT_CLOSING, ACCOUNT_SUSPENDED];
const PAYMENT_UNAVAILABLE = 'PAYMENT_UNAVAILABLE';
/** The service gave the booking up and says in `message` what happens to the money. */
export const BOOKING_NOT_COMPLETED = 'BOOKING_NOT_COMPLETED';
const SETTLED = [PAYMENT_UNAVAILABLE, BOOKING_NOT_COMPLETED];

/** Without the sentences about a charge: they are about the refused request and would seem to be about an earlier one too. */
export const withoutChargeClaim = (text: string): string => text.replace(/[^.!?]*\bcharged\b[^.!?]*[.!?]\s*/gi, '').trim();

export function bookingRefusal(error: unknown): BookingRefusal {
  const message = refusalSentence(error);
  if (isRejection(error)) {
    // Most refusals carry `code`; a suspended account (403) names it in `error`.
    const code = error.code ?? error.serverReason;
    return { outcome: code !== undefined && ACCOUNT_CLOSED_FOR_BOOKING.includes(code) ? 'final' : 'retry', code, message };
  }
  const reply = error instanceof MutationOutcomeUnknownError ? error.reply : undefined;
  // Some replies carry only `error`, for example a 500 which says that the payment was refunded.
  return { outcome: reply?.code !== undefined && SETTLED.includes(reply.code) ? 'retry' : 'unknown', code: reply?.code, message: message ?? sentenceOf(reply?.error) };
}
