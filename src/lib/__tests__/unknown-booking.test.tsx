// Review R1: after a booking without a definite answer the patient's list is read again, and as long as the visit is not
// in it nobody is led straight to a second payment.
import type * as ApiModule from '@/lib/api';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Appointments from '@/pages/Appointments';
import { appointmentRouting } from '@/config/env';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';
import { bookingContent as copy } from '@/lib/booking-content';
import { clearAllSensitive } from '@/lib/secure-storage';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toast: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ fetchUserAttributes: async () => ({ sub: 'patient-1', name: 'Test' }), signOut: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/context/CheckoutContext', () => ({ useCheckout: () => ({ requestPayment: async () => ({ id: 'test-card' }) }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const monday = new Date(Date.now() + 14 * 86_400_000);
while (monday.getUTCDay() !== 1) monday.setUTCDate(monday.getUTCDate() + 1);
const date = monday.toISOString().slice(0, 10), start = `${date}T09:00:00.000Z`;
const visit = { appointmentId: 'apt-1', doctorId: 'doctor-1', doctorName: 'Dr. Booked', status: 'CONFIRMED', timeSlot: start };
let list: object[];
beforeEach(() => {
  list = [];
  mocks.get.mockImplementation(async (path: string) => path === '/doctors' ? { doctors: [{ doctorId: 'doctor-1', name: 'Dr. Booked', specialization: 'Test', consultationFee: 75 }] }
    : path.includes('/schedule') ? { timezone: 'UTC', schedule: { Monday: '09:00-10:00' } } : path.includes('patientId=') ? { existingBookings: list }
    : path.startsWith('/patients/') ? { name: 'Test' } : { existingBookings: [] });
  mocks.post.mockRejectedValue(new MutationOutcomeUnknownError({ status: 503, code: 'BOOKING_OUTCOME_UNKNOWN', message: 'Service text: check first.' }));
});
afterEach(() => { cleanup(); clearAllSensitive(); vi.clearAllMocks(); });
const reads = () => mocks.get.mock.calls.filter(([path]) => String(path).includes('/appointments?patientId=')).length;
const bookNew = () => screen.findByRole('button', { name: /Book New/ });
const open = async () => { render(<MemoryRouter initialEntries={[appointmentRouting.page]}><Appointments /></MemoryRouter>); await waitFor(() => expect(reads()).toBe(1)); await act(async () => {}); };
async function fillAndSend() {
  await screen.findByRole('option', { name: 'Test' });
  fireEvent.change(screen.getByLabelText(copy.specialty), { target: { value: 'Test' } });
  fireEvent.change(screen.getByLabelText(copy.doctor), { target: { value: 'doctor-1' } });
  fireEvent.change(screen.getByLabelText(copy.date), { target: { value: date } });
  await screen.findByRole('option', { name: '09:00' });
  fireEvent.change(screen.getByLabelText(/Time Slot/), { target: { value: start } });
  fireEvent.submit(screen.getByRole('button', { name: copy.proceed }).closest('form')!);
}
async function bookWithoutAnswer() {
  await open(); fireEvent.click(await bookNew()); await fillAndSend();
  await screen.findByText('Service text: check first.');
  // Read once right away; a visit that appears later needs the read when the form is left.
  await waitFor(() => expect(reads()).toBe(2)); await act(async () => {});
}
const leave = () => fireEvent.click(screen.getByRole('link', { name: copy.checkAppointments }));

it('reads the list again, so a visit that was booked after all is shown', async () => {
  await bookWithoutAnswer(); list = [visit]; leave();
  expect(await screen.findByText(/Dr\. Booked/)).toBeInTheDocument();
  fireEvent.click(await bookNew());
  expect(screen.queryByText(copy.unconfirmedTitle)).toBeNull();
  expect(screen.getByRole('button', { name: copy.proceed })).toBeInTheDocument();
});
it('warns before a new payment while the visit is not in the list, also after another page was open', async () => {
  await bookWithoutAnswer(); leave();
  fireEvent.click(await bookNew());
  expect(await screen.findByRole('alert')).toHaveTextContent(copy.unconfirmedTitle);
  expect(screen.queryByRole('button', { name: copy.proceed })).toBeNull();
  cleanup(); mocks.get.mockClear(); await open(); fireEvent.click(await bookNew());
  expect(await screen.findByRole('alert')).toHaveTextContent('Dr. Booked');
  const before = reads();
  list = [visit]; fireEvent.click(screen.getByRole('button', { name: copy.unconfirmedCheck }));
  await waitFor(() => expect(reads()).toBe(before + 1));
  await waitFor(() => expect(screen.queryByText(copy.unconfirmedTitle)).toBeNull());
});
it('does not take an older cancelled visit at the same time for the new one', async () => {
  await bookWithoutAnswer(); list = [{ ...visit, status: 'CANCELLED' }]; leave();
  await waitFor(() => expect(reads()).toBeGreaterThan(1)); await act(async () => {});
  fireEvent.click(await bookNew());
  expect(await screen.findByRole('alert')).toHaveTextContent(copy.unconfirmedTitle);
});
it('lets the patient go on after the warning, and tells nothing to the next person on this browser', async () => {
  await bookWithoutAnswer(); leave();
  fireEvent.click(await bookNew());
  fireEvent.click(await screen.findByRole('button', { name: copy.unconfirmedBookAnyway }));
  expect(screen.getByRole('button', { name: copy.proceed })).toBeInTheDocument();
  // Leaving the form does not make the first booking less open.
  fireEvent.click(screen.getByRole('button', { name: copy.cancel }));
  fireEvent.click(await bookNew());
  expect(await screen.findByRole('alert')).toHaveTextContent(copy.unconfirmedTitle);
  cleanup(); clearAllSensitive(); mocks.get.mockClear(); await open(); fireEvent.click(await bookNew());
  expect(screen.queryByText(copy.unconfirmedTitle)).toBeNull();
});
it('warns about a booking that was running when the page was left', async () => {
  mocks.post.mockReturnValue(new Promise(() => {}));
  await open(); fireEvent.click(await bookNew()); await fillAndSend();
  await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
  cleanup(); mocks.get.mockClear(); await open(); fireEvent.click(await bookNew());
  expect(await screen.findByRole('alert')).toHaveTextContent(copy.unconfirmedTitle);
});
it('has no doubt left after a refusal of the only booking', async () => {
  mocks.post.mockRejectedValue(new HttpResponseError('refused', 402));
  await open(); fireEvent.click(await bookNew()); await fillAndSend();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: copy.refused })));
  fireEvent.click(screen.getByRole('button', { name: copy.cancel })); fireEvent.click(await bookNew());
  expect(screen.queryByText(copy.unconfirmedTitle)).toBeNull();
});
it.each([['without a text', undefined], ['with the text of the service', 'Your card was declined. You have not been charged.']])(
  'a refused second booking %s does not sound as if the first one was free', async (_name, reason) => {
  await bookWithoutAnswer(); leave(); fireEvent.click(await bookNew());
  fireEvent.click(await screen.findByRole('button', { name: copy.unconfirmedBookAnyway }));
  mocks.toast.mockClear(); mocks.post.mockRejectedValue(new HttpResponseError('refused', 402, reason, 'CARD_DECLINED', reason));
  await fillAndSend(); await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
  const text = String(mocks.toast.mock.calls[0][0].description);
  expect(text).toContain(copy.refusedInDoubt.split('{reason}')[1].trim());
  expect(text).not.toMatch(/you have not been charged/i);
  // The first booking stays in doubt.
  fireEvent.click(screen.getByRole('button', { name: copy.cancel })); fireEvent.click(await bookNew());
  expect(await screen.findByRole('alert')).toHaveTextContent(copy.unconfirmedTitle);
});
