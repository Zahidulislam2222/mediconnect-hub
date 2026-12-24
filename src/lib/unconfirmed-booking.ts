import { isClosedAppointment } from '@/lib/appointment-policy';
import { SESSION_CLEARED_EVENT } from '@/lib/secure-storage';

/** A booking that was sent and may have been paid, although the service gave no definite answer. */
export interface UnconfirmedBooking { patientId: string; doctorId: string; doctorName: string; start: string }

// Kept while this page is loaded, so that a look at Billing does not lose the warning. Nothing is written to the browser.
let open: UnconfirmedBooking[] = [];
export const unconfirmedBookings = (): UnconfirmedBooking[] => open;
/** The oldest one, or null. */
export const unconfirmedBooking = (): UnconfirmedBooking | null => open[0] ?? null;
const isSame = (a: UnconfirmedBooking, b: UnconfirmedBooking) => a.patientId === b.patientId && a.doctorId === b.doctorId && Date.parse(a.start) === Date.parse(b.start);
/**
 * Call it BEFORE the booking is sent, so that leaving the page meanwhile cannot lose the doubt. The returned function ends
 * the doubt after a definite answer; one that an earlier attempt for the same time left behind stays.
 */
export function noteUnconfirmedBooking(booking: UnconfirmedBooking): () => void {
  if (open.some(known => isSame(known, booking))) return () => undefined;
  open = [...open, booking];
  return () => bookingConfirmed(booking);
}
/** The visit was seen in the patient's list, or its request got a definite answer. */
export function bookingConfirmed(booking: UnconfirmedBooking): void { open = open.filter(known => !isSame(known, booking)); }
if (typeof window !== 'undefined') window.addEventListener(SESSION_CLEARED_EVENT, () => { open = []; });

/** True when the patient's list shows the visit. A cancelled one at the same time is an older visit, not this booking. */
export const isInList = (booking: UnconfirmedBooking, appointments: { doctorId?: unknown; timeSlot?: unknown; status?: unknown }[]): boolean =>
  appointments.some(visit => visit.doctorId === booking.doctorId && Date.parse(String(visit.timeSlot)) === Date.parse(booking.start) && !isClosedAppointment(visit));
