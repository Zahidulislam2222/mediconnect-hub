import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { PastAppointments } from '@/components/appointments/PastAppointments';

afterEach(cleanup);
it.each([['IN_PROGRESS', 'In progress'], ['CANCELLED_NO_SHOW', 'Missed'], [undefined, 'Completed'], ['SOMETHING_NEW', 'Status unknown']])('shows %s as a word', (status, word) => {
  render(<PastAppointments appointments={[{ appointmentId: 'a', doctorId: 'd', status, timeSlot: '2020-01-01T10:00:00Z' }]} doctors={[]} loading={false} onReceipt={() => undefined} />);
  expect(screen.getByText(word)).toBeInTheDocument(); if (status) expect(document.body.textContent).not.toContain(status);
});
