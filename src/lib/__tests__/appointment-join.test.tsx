// Join must follow the booking service's check-in rule (cancellation-policy.ts, recordCheckIn), and the free-visit label
// must follow its specialty rule (shared/subscription.ts).
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JoinVisitButton } from '@/components/appointments/JoinVisitButton';
import { UpcomingAppointments } from '@/components/appointments/UpcomingAppointments';
import { isFreeVisitSpecialty, joinState, joinText } from '@/lib/appointment-policy';

const START = '2026-12-22T12:00:00.000Z';
const at = (minutes: number, ms = 0) => Date.parse(START) + minutes * 60_000 + ms;
const confirmed = { status: 'CONFIRMED', timeSlot: START };
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('join window', () => {
  it.each([
    ['a millisecond before it opens', at(-60, -1), 'early'], ['60 minutes before', at(-60), 'open'], ['at the start', at(0), 'open'],
    ['the last millisecond', at(30, -1), 'open'], ['30 minutes after', at(30), 'closed'],
  ])('is right %s', (_case, now, expected) => {
    expect(joinState(confirmed, now)).toBe(expected);
  });
  it('always lets a checked-in patient rejoin, and anyone join a visit in progress', () => {
    for (const now of [at(-600), at(600)]) {
      expect(joinState({ ...confirmed, patientArrived: true }, now)).toBe('open');
      expect(joinState({ status: 'IN_PROGRESS', timeSlot: START }, now)).toBe('open');
    }
  });
  it.each(['PENDING_PAYMENT', 'COMPLETED', 'CANCELLED', undefined])('does not offer a visit with status %s, checked in or not', status => {
    expect(joinState({ status, timeSlot: START }, at(0))).toBe('notConfirmed');
    expect(joinState({ status, timeSlot: START, patientArrived: true }, at(0))).toBe('notConfirmed');
  });
  it('does not offer a visit whose start time cannot be read', () => {
    expect(joinState({ status: 'CONFIRMED', timeSlot: 'soon' }, at(0))).toBe('notConfirmed');
  });
  it('states the configured minutes in the texts', () => {
    expect(joinText.early).toContain('60 minutes');
    expect(joinText.closed).toContain('30 minutes');
  });
});

describe('Join button', () => {
  it('replaces the text by the button when the window opens, and back when it closes, without a reload', () => {
    vi.useFakeTimers(); vi.setSystemTime(at(-61));
    const onJoin = vi.fn();
    render(<JoinVisitButton appointment={confirmed} label="Join" onJoin={onJoin} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(joinText.early)).toBeVisible();
    act(() => { vi.advanceTimersByTime(75_000); });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(onJoin).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(91 * 60_000); });
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(joinText.closed)).toBeVisible();
  });
});

describe('upcoming list', () => {
  const list = (appointments: unknown[]) => render(<UpcomingAppointments appointments={appointments} doctors={[]} loading={false}
    onJoin={vi.fn()} onCancel={vi.fn()} onReceipt={vi.fn()} />);
  it('offers Join only inside the window', () => {
    vi.useFakeTimers(); vi.setSystemTime(at(-10));
    list([{ ...confirmed, appointmentId: 'a', doctorName: 'Dr. Now' }, { status: 'CONFIRMED', timeSlot: '2026-12-25T12:00:00Z', appointmentId: 'b', doctorName: 'Dr. Later' }]);
    expect(screen.getAllByRole('button', { name: 'Join' })).toHaveLength(1);
    expect(screen.getByText(joinText.early)).toBeVisible();
  });
  it('keeps a visit that runs past midnight joinable', () => {
    vi.useFakeTimers();
    const start = new Date(2026, 11, 22, 23, 50);
    vi.setSystemTime(new Date(2026, 11, 23, 0, 5));
    list([{ status: 'IN_PROGRESS', timeSlot: start.toISOString(), appointmentId: 'a', doctorName: 'Dr. Night' }]);
    expect(screen.getByRole('button', { name: 'Join' })).toBeVisible();
  });
});

describe('free-visit specialty', () => {
  it.each(['general_practice', 'General Practice', 'GP', 'gp', 'G.P.', 'General Practitioner', ' Family-Medicine ', 'Internal Medicine', 'primary care'])(
    'counts "%s", like the booking service', specialty => expect(isFreeVisitSpecialty(specialty)).toBe(true));
  it.each(['Cardiology', 'GPS', '', '   ', null, undefined, 7])('does not count %j', specialty => expect(isFreeVisitSpecialty(specialty)).toBe(false));
});
