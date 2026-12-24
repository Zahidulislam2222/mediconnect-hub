// Patient dashboard: check-in follows the booking contract and a refusal is shown; a failed load is never shown as
// "nothing owed" or "no appointments"; the newest vitals are read from the shape the service sends.
import type * as ApiModule from '@/lib/api';
import type * as ReactRouterDomModule from 'react-router-dom';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PatientDashboard from '@/pages/PatientDashboard';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';
import { appointmentActionContent } from '@/lib/appointment-content';
import { joinText } from '@/lib/appointment-policy';
import copy from '@/content/patient-dashboard.json';

const mocks = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), toast: vi.fn(), navigate: vi.fn(), signOut: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'patient-1' }), signOut: mocks.signOut,
  fetchAuthSession: async () => ({ tokens: { idToken: { toString: () => 'test-token' } } }) }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, put: mocks.put } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('react-router-dom', async importOriginal => ({ ...await importOriginal<typeof ReactRouterDomModule>(), useNavigate: () => mocks.navigate }));

const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const visit = (extra: object = {}) => ({ appointmentId: 'apt-1', doctorId: 'doctor-1', doctorName: 'Dr. Test', status: 'CONFIRMED', timeSlot: inMinutes(5), ...extra });
const answers: Record<string, unknown> = {};
function open(changes: Record<string, unknown> = {}) {
  const all: Record<string, unknown> = { '/doctors': [], '/patients/': { patientId: 'patient-1', name: 'Test Patient' }, '/appointments': { existingBookings: [visit()] },
    '/billing': { outstandingBalance: 12.5 }, '/vitals': { vitals: { heartRate: 71 }, history: [{ heartRate: 71 }] }, ...answers, ...changes };
  mocks.get.mockImplementation(async (path: string) => {
    const value = all[Object.keys(all).find(key => path.startsWith(key))!];
    if (value instanceof Error) throw value;
    return value;
  });
  return render(<MemoryRouter><PatientDashboard /></MemoryRouter>);
}
const joinButton = () => screen.findByRole('button', { name: copy.joinLabel });

beforeEach(() => { vi.resetAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('check-in', () => {
  it('sends only the arrival and opens the visit without a name in the address', async () => {
    mocks.put.mockResolvedValue({});
    open();
    const join = await joinButton();
    fireEvent.click(join); fireEvent.click(join);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/consultation?appointmentId=apt-1'));
    expect(mocks.put.mock.calls).toEqual([['/appointments', { appointmentId: 'apt-1', patientArrived: true }]]);
  });
  it.each([
    [new HttpResponseError('refused', 409, 'The check-in time for this appointment has passed. Please contact support.'), 'The check-in time for this appointment has passed. Please contact support.'],
    [new MutationOutcomeUnknownError(), appointmentActionContent.checkInFailed],
  ])('shows a refusal and does not open the visit', async (error, description) => {
    mocks.put.mockRejectedValue(error);
    open();
    fireEvent.click(await joinButton());
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive', description })));
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it('explains when joining opens instead of offering a button that would be refused', async () => {
    open({ '/appointments': { existingBookings: [visit({ timeSlot: inMinutes(24 * 60) })] } });
    expect(await screen.findByText(joinText.early)).toBeVisible();
    expect(screen.queryByRole('button', { name: copy.joinLabel })).toBeNull();
  });
  it('lets a checked-in patient rejoin long after the start', async () => {
    open({ '/appointments': { existingBookings: [visit({ timeSlot: inMinutes(-90), patientArrived: true })] } });
    expect(await joinButton()).toBeEnabled();
  });
});

describe('truthful data', () => {
  it('shows the newest heart rate and the balance', async () => {
    open();
    expect(await screen.findByText('71')).toBeVisible();
    expect(screen.getByText('$12.50')).toBeVisible();
  });
  it('does not turn a failed load into "$0.00" or an empty schedule', async () => {
    open({ '/billing': new Error('TEST_DOWN'), '/appointments': new Error('TEST_DOWN'), '/vitals': new HttpResponseError('404_NOT_FOUND', 404) });
    expect(await screen.findByText(copy.appointmentsFailed)).toBeVisible();
    expect(screen.getByText(copy.balanceFailed)).toBeVisible();
    expect(screen.queryByText('$0.00')).toBeNull();
    expect(screen.queryByText(copy.noAppointments)).toBeNull();
  });
  it('does not send a patient to the doctor-only monitoring page or claim a connected wearable', async () => {
    open();
    await joinButton();
    expect(screen.queryByText(/wearable/i)).toBeNull();
    for (const button of screen.getAllByRole('button')) if (button.textContent !== copy.joinLabel) fireEvent.click(button);
    for (const [target] of mocks.navigate.mock.calls) expect(target).not.toContain('live-monitoring');
  });
});
