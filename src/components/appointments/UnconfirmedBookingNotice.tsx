import { Button } from '@/components/ui/button';
import { bookingContent as copy } from '@/lib/booking-content';
import type { UnconfirmedBooking } from '@/lib/unconfirmed-booking';

/** Stands between "Book New" and a second payment while an earlier booking has no definite answer. */
export function UnconfirmedBookingNotice({ booking, checking, onCheck, onBookAnyway }: {
  booking: UnconfirmedBooking; checking: boolean; onCheck: () => void; onBookAnyway: () => void }) {
  return (
    <div role="alert" className="space-y-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
      <p className="font-semibold">{copy.unconfirmedTitle}</p>
      <p>{copy.unconfirmedText.replace('{doctor}', booking.doctorName).replace('{time}', new Date(booking.start).toLocaleString())}</p>
      <div className="flex flex-wrap gap-3">
        <Button size="sm" disabled={checking} onClick={onCheck}>{copy.unconfirmedCheck}</Button>
        <Button size="sm" variant="outline" onClick={onBookAnyway}>{copy.unconfirmedBookAnyway}</Button>
      </div>
    </div>
  );
}
