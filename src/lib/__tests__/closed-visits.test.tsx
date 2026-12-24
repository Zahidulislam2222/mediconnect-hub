// Batch 3 G2 (D-19) and G6 (D-26): finished and missed visits are over: no Cancel, no Join, not counted.
import type * as ApiModule from '@/lib/api';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { PastAppointments } from '@/components/appointments/PastAppointments';
import { UpcomingAppointments } from '@/components/appointments/UpcomingAppointments';
import DoctorDashboard from '@/pages/DoctorDashboard';
import copy from '@/content/doctor-dashboard.json';
import { appointmentActionContent } from '@/lib/appointment-content';
import { isClosedAppointment } from '@/lib/appointment-policy';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ signOut: vi.fn(), getCurrentUser: async () => ({ userId: 'doctor-1' }),
  fetchAuthSession: async () => ({ tokens: { idToken: { toString: () => 'test-token' } } }) }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get } }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('@/components/subscription/DoctorEarnings', () => ({ DoctorEarnings: () => null }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const noon = new Date();
noon.setHours(12, 0, 0, 0);
const visit = (id: string, status: string, fhir: string, patientArrived = false) => ({ appointmentId: id, patientId: `p-${id}`,
  patientName: `Patient ${id}`, doctorName: `Dr. ${id}`, timeSlot: noon.toISOString(), status, patientArrived,
  resource: { status: fhir, start: noon.toISOString() } });
// The statuses the booking service sends, with the FHIR status it puts beside each.
const closed = [visit('done', 'COMPLETED', 'fulfilled', true), visit('missed', 'CANCELLED_NO_SHOW', 'noshow'),
  visit('fault', 'CANCELLED_DOCTOR_FAULT', 'cancelled'), visit('gone', 'CANCELLED', 'cancelled')];
const booked = visit('booked', 'CONFIRMED', 'booked');

it('knows a closed visit by either status', () => {
  expect(closed.every(isClosedAppointment)).toBe(true);
  expect(closed.map(({ resource }) => ({ resource })).every(isClosedAppointment)).toBe(true);
  expect([booked, visit('now', 'IN_PROGRESS', 'arrived', true)].some(isClosedAppointment)).toBe(false);
});
it('keeps a missed visit out of Upcoming and shows it as missed in the history', () => {
  const props = { appointments: [...closed, booked], doctors: [], onReceipt: vi.fn() };
  const { unmount } = render(<UpcomingAppointments {...props} loading={false} onJoin={vi.fn()} onCancel={vi.fn()} />);
  expect(screen.getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
  expect(screen.queryByText('Dr. missed')).toBeNull();
  unmount();
  render(<PastAppointments {...props} />);
  expect(screen.getByText('Dr. missed')).toBeInTheDocument();
  expect(screen.getByText(appointmentActionContent.missedStatus)).toBeInTheDocument();
});
it("leaves finished and missed visits out of the doctor's day and its counts", async () => {
  mocks.get.mockImplementation(async (path: string) => path.startsWith('/appointments')
    ? { existingBookings: [...closed, booked] } : { doctorId: 'doctor-1', name: 'Dr. Test' });
  render(<MemoryRouter><DoctorDashboard /></MemoryRouter>);
  expect(await screen.findAllByRole('button', { name: /^Join/ })).toHaveLength(1);
  const count = (label: string) => within(screen.getByText(label).parentElement!).getByRole('heading').textContent;
  expect([count(copy.visitsToday), count(copy.checkedIn)]).toEqual(['1', '0']);
});
