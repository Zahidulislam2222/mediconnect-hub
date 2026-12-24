import type * as ApiModule from '@/lib/api';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppointmentBookingForm } from '@/components/appointments/AppointmentBookingForm';
import { MemoryRouter } from 'react-router-dom';
import membershipCopy from '@/content/membership';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';
import { bookingContent } from '@/lib/booking-content';
import { clearAllSensitive } from '@/lib/secure-storage';
import { unconfirmedBooking } from '@/lib/unconfirmed-booking';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), payment: vi.fn(), toast: vi.fn(),
  success: vi.fn(), cancel: vi.fn(), lifetime: { current: new AbortController() } }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/context/CheckoutContext', () => ({ useCheckout: () => ({ requestPayment: mocks.payment }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/hooks/use-payment-lifetime', () => ({ usePaymentLifetime: () => mocks.lifetime }));
const doctor = { doctorId: 'test-doctor', name: 'Test Doctor', specialization: 'Test Specialty', consultationFee: 75.5 };

beforeEach(() => {
  vi.clearAllMocks(); mocks.get.mockReset(); mocks.post.mockReset(); mocks.payment.mockReset();
  mocks.lifetime.current = new AbortController();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-09-10T00:00:00Z'));
  mocks.get.mockImplementation(async (path: string) => path.includes('/schedule')
    ? { timezone: 'UTC', schedule: { Monday: '09:00-10:00' } } : { existingBookings: [] });
  mocks.payment.mockResolvedValue({ id: 'test-payment-method' });
  mocks.post.mockResolvedValue({ id: 'test-appointment' });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

async function open(fee: unknown = 75.5, patientId?: string) {
  const view = render(<AppointmentBookingForm doctors={[{ ...doctor, consultationFee: fee }]} onCancel={mocks.cancel} onSuccess={mocks.success} patientId={patientId} />, { wrapper: MemoryRouter });
  fireEvent.change(screen.getByLabelText('1. Select Specialty'), { target: { value: doctor.specialization } });
  fireEvent.change(screen.getByLabelText('2. Select Doctor'), { target: { value: doctor.doctorId } });
  fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-09-14' } });
  await screen.findByRole('option', { name: '09:00' });
  return view;
}
function choose() { fireEvent.change(screen.getByLabelText(/Time Slot/), { target: { value: '2026-09-14T09:00:00.000Z' } }); }
function submit() { fireEvent.submit(screen.getByRole('button', { name: 'Proceed to Payment' }).closest('form')!); }

describe('booking form payment and lifecycle safety', () => {
  it('requires explicit slot selection and sends the verified UTC slot with the exact published fee', async () => {
    await open(); expect(screen.getByText('$75.50')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Proceed to Payment' })).toBeDisabled();
    choose(); submit(); await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
    expect(mocks.payment).toHaveBeenCalledWith(expect.objectContaining({ amount: 75.5 }));
    expect(mocks.post).toHaveBeenCalledWith('/appointments', expect.objectContaining({
      doctorId: 'test-doctor', timeSlot: '2026-09-14T09:00:00.000Z', paymentToken: 'test-payment-method',
    }), { signal: mocks.lifetime.current.signal });
    expect(mocks.success).toHaveBeenCalledTimes(1);
  });
  it.each([null, '', 0, -2, 'invalid'])('does not open payment for an unavailable fee %s', async fee => {
    await open(fee); choose(); submit();
    expect(mocks.payment).not.toHaveBeenCalled(); expect(mocks.post).not.toHaveBeenCalled();
    expect(screen.queryByText('$50.00')).not.toBeInTheDocument();
  });
  it('rejects duplicate submissions while payment selection is pending', async () => {
    mocks.payment.mockImplementation(() => new Promise(() => {})); await open(); choose(); submit(); submit();
    expect(mocks.payment).toHaveBeenCalledTimes(1); expect(screen.getByLabelText('Date')).toBeDisabled();
  });
  it('does not book after unmount while payment selection is pending', async () => {
    let resolve!: (value: { id: string }) => void;
    mocks.payment.mockImplementation(() => new Promise(done => { resolve = done; }));
    const view = await open(); choose(); submit(); view.unmount();
    await act(async () => { resolve({ id: 'test-payment-method' }); });
    expect(mocks.post).not.toHaveBeenCalled(); expect(mocks.success).not.toHaveBeenCalled(); expect(mocks.toast).not.toHaveBeenCalled();
  });
  it('does not book after session invalidation while payment selection is pending', async () => {
    let resolve!: (value: { id: string }) => void;
    mocks.payment.mockImplementation(() => new Promise(done => { resolve = done; }));
    await open(); choose(); submit(); mocks.lifetime.current.abort();
    await act(async () => { resolve({ id: 'test-payment-method' }); });
    expect(mocks.post).not.toHaveBeenCalled(); expect(mocks.success).not.toHaveBeenCalled();
  });
  it('does not replay a booking after an unknown server outcome or expose its raw error', async () => {
    mocks.post.mockRejectedValue(new Error('TEST_PRIVATE_SERVER_ERROR'));
    await open(); choose(); submit(); await waitFor(() => expect(mocks.toast).toHaveBeenCalled()); submit();
    expect(mocks.post).toHaveBeenCalledTimes(1); expect(mocks.payment).toHaveBeenCalledTimes(1);
    expect(mocks.success).not.toHaveBeenCalled(); expect(JSON.stringify(mocks.toast.mock.calls)).not.toContain('TEST_PRIVATE_SERVER_ERROR');
    expect(screen.getByText(/Check your appointments and payment status/)).toBeInTheDocument();
  });
  it('treats a used-up free visit as a definite refusal: says so and lets the patient submit again', async () => {
    mocks.post.mockRejectedValueOnce(new HttpResponseError('refused', 409, undefined, 'FREE_GP_VISIT_UNAVAILABLE'));
    await open(); choose(); submit();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: membershipCopy.bookingFreeVisitUnavailable })));
    expect(screen.queryByText(/Check your appointments and payment status/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Proceed to Payment' })).toBeEnabled());
    submit(); await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['a declined card', new HttpResponseError('Payment Failed', 402, 'Payment Failed', 'CARD_DECLINED', 'Service text: declined.')],
    ['a payment that was not taken', new HttpResponseError('Payment Failed', 402, 'Payment Failed', 'PAYMENT_NOT_TAKEN', 'Service text: not taken.')],
    ['a payment service that is down', new MutationOutcomeUnknownError({ status: 503, code: 'PAYMENT_UNAVAILABLE', message: 'Service text: down.' })],
    ['a time that is taken', new HttpResponseError('taken', 409, 'taken', undefined, 'Service text: taken.')],
  ])('shows the service text after %s and lets the patient go on with another card', async (_label, error) => {
    mocks.post.mockRejectedValueOnce(error);
    await open(); choose(); submit();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringMatching(/^Service text: /) })));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Proceed to Payment' })).toBeEnabled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    mocks.payment.mockResolvedValue({ id: 'another-card' }); submit();
    await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
    expect(mocks.post).toHaveBeenLastCalledWith('/appointments', expect.objectContaining({ paymentToken: 'another-card' }), expect.anything());
  });
  it.each(['SLOT_NOT_AVAILABLE', undefined])('reads the offered times again after a time was refused (%s)', async code => {
    mocks.post.mockRejectedValueOnce(new HttpResponseError('refused', 409, undefined, code, 'Service text: choose another time.'));
    await open(); choose(); const reads = mocks.get.mock.calls.length;
    mocks.get.mockImplementation(async (path: string) => path.includes('/schedule') ? { timezone: 'UTC', schedule: { Monday: '09:00-10:00' } }
      : { existingBookings: [{ status: 'CONFIRMED', timeSlot: '2026-09-14T09:00:00.000Z' }] });
    submit();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'Service text: choose another time.' })));
    await waitFor(() => expect(mocks.get.mock.calls.length).toBeGreaterThan(reads));
    await waitFor(() => expect(screen.queryByRole('option', { name: '09:00' })).not.toBeInTheDocument());
    expect(screen.getByRole('option', { name: '09:30' })).toBeInTheDocument();
    expect(screen.getByLabelText('Date')).toBeEnabled();
  });
  it.each([
    ['an unknown payment outcome', new MutationOutcomeUnknownError({ status: 502, code: 'PAYMENT_OUTCOME_UNKNOWN', message: 'Service text: check Billing.' }), 'Service text: check Billing.'],
    ['an unknown booking outcome', new MutationOutcomeUnknownError({ status: 503, code: 'BOOKING_OUTCOME_UNKNOWN', message: 'Service text: check Appointments.' }), 'Service text: check Appointments.'],
    ['a lost connection', new MutationOutcomeUnknownError(), bookingContent.unknownOutcome],
    ['another server error', new MutationOutcomeUnknownError({ status: 500 }), bookingContent.unknownOutcome],
    ['a gateway time-out', new HttpResponseError('API Error: 408', 408), bookingContent.unknownOutcome],
  ])('stays locked after %s and points to Appointments and Billing', async (_label, error, text) => {
    mocks.post.mockRejectedValueOnce(error);
    await open(); choose(); submit();
    expect(await screen.findByText(text)).toBeInTheDocument(); submit();
    expect(screen.getByRole('link', { name: bookingContent.checkAppointments })).toHaveAttribute('href', '/appointments');
    expect(screen.getByRole('link', { name: bookingContent.checkBilling })).toHaveAttribute('href', '/billing');
    expect(mocks.post).toHaveBeenCalledTimes(1); expect(mocks.payment).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['403', new HttpResponseError('You must complete Photo ID Verification first.', 403, 'You must complete Photo ID Verification first.'), 'You must complete Photo ID Verification first.'],
    ['429', new HttpResponseError('Too many booking attempts.', 429, 'Too many booking attempts.'), 'Too many booking attempts.'],
  ])('keeps the reason of a %s that carries only `error`', async (_status, error, description) => {
    mocks.post.mockRejectedValueOnce(error);
    await open(); choose(); submit();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description })));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Proceed to Payment' })).toBeEnabled());
  });
  it('ends the doubt after a booking the service settled, and lets the patient try again', async () => {
    const text = 'Your payment has been refunded.';
    mocks.post.mockRejectedValueOnce(new MutationOutcomeUnknownError({ status: 500, code: 'BOOKING_NOT_COMPLETED', error: `System Error. ${text}`, message: text }));
    await open(75.5, 'test-patient'); choose(); submit();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: text })));
    const doubt = unconfirmedBooking(); clearAllSensitive();
    expect(doubt).toBeNull();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Proceed to Payment' })).toBeEnabled());
    submit(); await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
  });
  it('claims nothing about a charge when the settled booking comes without a text', async () => {
    mocks.post.mockRejectedValueOnce(new MutationOutcomeUnknownError({ status: 500, code: 'BOOKING_NOT_COMPLETED' }));
    await open(); choose(); submit();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: bookingContent.notCompleted })));
    expect(JSON.stringify(mocks.toast.mock.calls)).not.toMatch(/not been charged/i);
  });
  it('says that the payment was refunded when a 500 says so', async () => {
    const text = 'System Error. Your payment has been refunded.';
    mocks.post.mockRejectedValueOnce(new MutationOutcomeUnknownError({ status: 500, code: text, error: text }));
    await open(); choose(); submit();
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });
  it('never shows a bare code as the reason', async () => {
    mocks.post.mockRejectedValueOnce(new HttpResponseError('SOME_CODE', 429, 'SOME_CODE'));
    await open(); choose(); submit();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: bookingContent.refused })));
  });
  it('shows why a closing account cannot book and offers no retry', async () => {
    mocks.post.mockRejectedValueOnce(new HttpResponseError('403 Forbidden', 403, undefined, 'ACCOUNT_CLOSING', 'Service text: account closing.'));
    await open(); choose(); submit();
    expect(await screen.findByText('Service text: account closing.')).toBeInTheDocument(); submit();
    expect(screen.getByRole('button', { name: 'Proceed to Payment' })).toBeDisabled();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });
  it('ignores success after the requester has left', async () => {
    let resolve!: (value: unknown) => void;
    mocks.post.mockImplementation(() => new Promise(done => { resolve = done; }));
    const view = await open(); choose(); submit(); await waitFor(() => expect(mocks.post).toHaveBeenCalled()); view.unmount();
    await act(async () => { resolve({ id: 'test-appointment' }); });
    expect(mocks.success).not.toHaveBeenCalled(); expect(mocks.toast).not.toHaveBeenCalled();
  });
  it('shows the time in the person\'s own zone when the doctor\'s calendar uses another one', async () => {
    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions');
    const answer = (timeZone: string) => zone.mockReturnValue({ timeZone } as Intl.ResolvedDateTimeFormatOptions);
    answer('Test/Elsewhere'); const view = await open(); choose();
    expect(await screen.findByText(/^In your time zone \(Test\/Elsewhere\): .*2026/)).toBeInTheDocument();
    view.unmount(); answer('UTC'); await open(); choose();
    expect(screen.queryByText(/^In your time zone/)).toBeNull();
    zone.mockRestore();
  });
  it('rejects a selected time that is no longer available after date change', async () => {
    await open(); choose();
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-09-21' } }); submit();
    expect(mocks.payment).not.toHaveBeenCalled();
    await screen.findByRole('option', { name: '09:00' });
    expect(screen.getByRole('button', { name: 'Proceed to Payment' })).toBeDisabled();
  });
  it('ignores an older schedule response after the selected date changes', async () => {
    let complete!: (value: unknown) => void; let scheduleRequests = 0;
    mocks.get.mockImplementation(async (path: string) => {
      if (!path.includes('/schedule')) return { existingBookings: [] };
      if (++scheduleRequests === 1) return new Promise(done => { complete = done; });
      return { timezone: 'UTC', schedule: { Monday: '10:00-11:00' } };
    });
    render(<AppointmentBookingForm doctors={[doctor]} onCancel={mocks.cancel} onSuccess={mocks.success} />, { wrapper: MemoryRouter });
    fireEvent.change(screen.getByLabelText('1. Select Specialty'), { target: { value: doctor.specialization } });
    fireEvent.change(screen.getByLabelText('2. Select Doctor'), { target: { value: doctor.doctorId } });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-09-14' } });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-09-21' } });
    await screen.findByRole('option', { name: '10:00' });
    await act(async () => { complete({ timezone: 'UTC', schedule: { Monday: '09:00-10:00' } }); });
    expect(screen.getByRole('option', { name: '10:00' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '09:00' })).not.toBeInTheDocument();
  });
  it('requires a new review if the listed fee changes while choosing payment details', async () => {
    let complete!: (value: { id: string }) => void;
    mocks.payment.mockImplementation(() => new Promise(done => { complete = done; }));
    const view = await open(); choose(); submit();
    view.rerender(<AppointmentBookingForm doctors={[{ ...doctor, consultationFee: 90 }]} onCancel={mocks.cancel} onSuccess={mocks.success} />);
    await act(async () => { complete({ id: 'test-payment-method' }); });
    expect(mocks.post).not.toHaveBeenCalled(); expect(mocks.success).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringMatching(/fee changed/) }));
  });
  it('does not call a malformed acknowledgement a successful booking', async () => {
    mocks.post.mockResolvedValue({}); await open(); choose(); submit();
    await screen.findByText(/Check your appointments and payment status/);
    expect(mocks.success).not.toHaveBeenCalled(); submit(); expect(mocks.post).toHaveBeenCalledTimes(1);
  });
  it('does not post a missing payment method identifier', async () => {
    mocks.payment.mockResolvedValue({ id: '' }); await open(); choose(); submit();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(mocks.post).not.toHaveBeenCalled(); expect(mocks.success).not.toHaveBeenCalled();
  });
});
