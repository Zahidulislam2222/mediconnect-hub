// T3-9 / T3-11 (2026-12-12): the subscription page is reachable from patient navigation and says when its status is
// unavailable; the booking form says membership benefits are applied at checkout (never promising a free visit); Stripe
// starts only with a test publishable key unless live mode is configured; doctors see tier and earnings with honest
// empty and unavailable states, never a raw 404 toast.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiNamespace from '@/lib/api';
import { HttpResponseError } from '@/lib/api';
import copy from '@/content/membership';
import paymentModeSource from '@/config/payment-mode.json';

const mocks = vi.hoisted(() => ({
  subscription: {} as Record<string, unknown>, refresh: vi.fn(), toast: vi.fn(), get: vi.fn(), put: vi.fn(),
  payment: vi.fn(), loadStripe: vi.fn(), lifetime: { current: new AbortController() },
}));
vi.mock('@/context/SubscriptionContext', () => ({ useSubscription: () => mocks.subscription }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/lib/api', async original => ({ ...await original<typeof ApiNamespace>(), api: { get: mocks.get, put: mocks.put, post: vi.fn() } }));
vi.mock('@/context/CheckoutContext', () => ({ useCheckout: () => ({ requestPayment: mocks.payment }) }));
vi.mock('@/hooks/use-payment-lifetime', () => ({ usePaymentLifetime: () => mocks.lifetime }));
vi.mock('@stripe/stripe-js/pure', () => ({ loadStripe: mocks.loadStripe }));
vi.mock('@stripe/react-stripe-js', () => ({ Elements: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('@/components/subscription/SubscriptionCheckout', () => ({ SubscriptionCheckout: () => null }));
vi.mock('aws-amplify/auth', () => ({ signOut: async () => {} }));

const baseSubscription = { subscription: null, isLoading: false, error: null, refresh: mocks.refresh,
  isSubscribed: false, discountPercent: 0, planName: 'Free' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.subscription = { ...baseSubscription };
  mocks.lifetime.current = new AbortController();
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('Stripe test-mode guard', () => {
  it('is off by default in configuration', () => expect(paymentModeSource.allowLiveStripe).toBe(false));

  it('accepts only test publishable keys unless live mode is explicitly allowed', async () => {
    const { isPermittedPublishableKey } = await import('@/lib/payment-client');
    expect(isPermittedPublishableKey('pk_test_example')).toBe(true);
    for (const key of ['pk_live_example', 'sk_test_example', 'example']) expect(isPermittedPublishableKey(key)).toBe(false);
    expect(isPermittedPublishableKey('pk_live_example', true)).toBe(true);
    expect(isPermittedPublishableKey('sk_live_example', true)).toBe(false);
  });

  it.each([
    ['a live key', 'pk_live_example', false],
    ['a test key', 'pk_test_example', true],
  ])('with %s, Stripe is %s initialised', async (_name, key, initialised) => {
    vi.resetModules();
    vi.stubEnv('VITE_STRIPE_PUBLISHABLE_KEY', key);
    mocks.loadStripe.mockResolvedValue({ id: 'test-stripe' });
    const { getPaymentClient } = await import('@/lib/payment-client');
    if (initialised) {
      await expect(getPaymentClient()).resolves.toEqual({ id: 'test-stripe' });
      expect(mocks.loadStripe).toHaveBeenCalledExactlyOnceWith(key);
    } else {
      await expect(getPaymentClient()).rejects.toThrow('PAYMENT_SERVICE_UNAVAILABLE');
      expect(mocks.loadStripe).not.toHaveBeenCalled();
    }
  });
});

describe('subscription page', () => {
  it('is linked from patient navigation', async () => {
    const { Sidebar } = await import('@/components/layout/Sidebar');
    render(<MemoryRouter><Sidebar userRole="patient" userName="Test" userAvatar="" onLogout={() => {}} /></MemoryRouter>);
    expect(screen.getByRole('link', { name: new RegExp(copy.navLabel) })).toHaveAttribute('href', '/subscription');
  });

  it('is not linked for doctors', async () => {
    const { Sidebar } = await import('@/components/layout/Sidebar');
    render(<MemoryRouter><Sidebar userRole="doctor" userName="Test" userAvatar="" onLogout={() => {}} /></MemoryRouter>);
    expect(screen.queryByRole('link', { name: new RegExp(copy.navLabel) })).toBeNull();
  });

  it('shows a status-unavailable state, pauses plan changes and offers a retry', async () => {
    mocks.subscription = { ...baseSubscription, error: 'We could not confirm your subscription status. Please try again.' };
    const { default: Subscription } = await import('@/pages/Subscription');
    render(<MemoryRouter><Subscription /></MemoryRouter>);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(copy.statusUnavailableTitle);
    const subscribe = screen.getAllByRole('button', { name: 'Subscribe' });
    expect(subscribe).toHaveLength(2);
    for (const button of subscribe) expect(button).toBeDisabled();
    fireEvent.click(within(alert).getByRole('button', { name: copy.retry }));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it('shows no unavailable state when the status is known, and plans can be chosen', async () => {
    const { default: Subscription } = await import('@/pages/Subscription');
    render(<MemoryRouter><Subscription /></MemoryRouter>);
    expect(screen.queryByText(copy.statusUnavailableTitle)).toBeNull();
    for (const button of screen.getAllByRole('button', { name: 'Subscribe' })) expect(button).toBeEnabled();
  });
});

describe('booking form membership note', () => {
  const doctor = { doctorId: 'test-doctor', name: 'Test Doctor', specialization: 'General Practice', consultationFee: 80 };
  async function openForm(specialization = 'General Practice') {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-09-10T00:00:00Z'));
    mocks.get.mockImplementation(async (path: string) => path.includes('/schedule')
      ? { timezone: 'UTC', schedule: { Monday: '09:00-10:00' } } : { existingBookings: [] });
    const { AppointmentBookingForm } = await import('@/components/appointments/AppointmentBookingForm');
    render(<AppointmentBookingForm doctors={[{ ...doctor, specialization }]} onCancel={() => {}} onSuccess={() => {}} />);
    fireEvent.change(screen.getByLabelText('1. Select Specialty'), { target: { value: specialization } });
    fireEvent.change(screen.getByLabelText('2. Select Doctor'), { target: { value: doctor.doctorId } });
    expect(screen.getByText('$80.00')).toBeInTheDocument();
  }

  it('says the active plan benefits are applied at checkout, without predicting the amount', async () => {
    mocks.subscription = { ...baseSubscription, isSubscribed: true, planName: 'MediConnect Plus', discountPercent: 20,
      subscription: { planId: 'plus', status: 'active', discountPercent: 20, freeGpVisitsRemaining: 0 } };
    await openForm();
    expect(screen.getByText(copy.bookingBenefitsTemplate.replace('{plan}', 'MediConnect Plus'))).toBeInTheDocument();
    expect(screen.queryByText(copy.bookingFreeVisitNote)).toBeNull();
    expect(screen.queryByText('$64.00')).toBeNull();
  });

  it('mentions a free GP visit only as subject to the server', async () => {
    mocks.subscription = { ...baseSubscription, isSubscribed: true, planName: 'MediConnect Premium', discountPercent: 30,
      subscription: { planId: 'premium', status: 'active', discountPercent: 30, freeGpVisitsRemaining: 1 } };
    await openForm();
    expect(screen.getByText(copy.bookingFreeVisitNote)).toBeInTheDocument();
    expect(screen.queryByText(/free visit confirmed|\$0\.00/i)).toBeNull();
  });

  it('does not mention a free GP visit for a doctor who is not a GP', async () => {
    mocks.subscription = { ...baseSubscription, isSubscribed: true, planName: 'MediConnect Premium', discountPercent: 30,
      subscription: { planId: 'premium', status: 'active', discountPercent: 30, freeGpVisitsRemaining: 1 } };
    await openForm('Cardiology');
    expect(screen.queryByText(copy.bookingFreeVisitNote)).toBeNull();
  });

  it('says benefits could not be checked when the status is unavailable', async () => {
    mocks.subscription = { ...baseSubscription, error: 'unavailable' };
    await openForm();
    expect(screen.getByText(copy.bookingStatusUnknown)).toBeInTheDocument();
  });

  it('adds nothing for a patient without a plan', async () => {
    await openForm();
    for (const text of [copy.bookingStatusUnknown, copy.bookingFreeVisitNote]) expect(screen.queryByText(text)).toBeNull();
    expect(screen.queryByText(/benefits are applied/)).toBeNull();
  });
});

describe('doctor earnings', () => {
  const tier = { tier: 'established', doctorPercentage: 80, platformPercentage: 20, consultationFee: 60, rateHistory: [],
    upgradeEligibleTo: null, monthsOnPlatform: 7, rating: 4.8 };
  const serve = (earnings: unknown, tierAnswer: unknown = tier) => mocks.get.mockImplementation(async (path: string) => {
    if (path === '/doctors/me/tier') { if (tierAnswer instanceof Error) throw tierAnswer; return tierAnswer; }
    if (path === '/doctors/me/earnings') { if (earnings instanceof Error) throw earnings; return earnings; }
    throw new Error(`unexpected ${path}`);
  });
  async function renderEarnings() {
    const { DoctorEarnings } = await import('@/components/subscription/DoctorEarnings');
    render(<DoctorEarnings />);
  }

  it.each([
    ['a 404 from a service without these routes', new HttpResponseError('404_NOT_FOUND', 404)],
    ['a 503', new HttpResponseError('EARNINGS_UNAVAILABLE', 503)],
    ['an unrecognised answer', { payouts: 'none' }],
  ])('shows an unavailable state, not a toast, after %s', async (_name, answer) => {
    serve(answer);
    await renderEarnings();
    expect(await screen.findByText(copy.earningsUnavailableTitle)).toBeInTheDocument();
    expect(screen.queryByText(/404/)).toBeNull();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('shows an honest empty state when nothing has been earned yet', async () => {
    serve({ payouts: [], summary: { totalEarnings: 0, totalVisits: 0, periodsCovered: 0, basis: 'booking-ledger-estimate' } });
    await renderEarnings();
    expect(await screen.findByText(copy.earningsEmpty)).toBeInTheDocument();
    expect(screen.getByText(copy.tierEstablished)).toBeInTheDocument();
    expect(screen.getByText(copy.keepTemplate.replace('{percent}', '80'))).toBeInTheDocument();
  });

  it('labels an estimated summary when no payout has been made', async () => {
    serve({ payouts: [], summary: { totalEarnings: 96, totalVisits: 2, periodsCovered: 0, basis: 'booking-ledger-estimate' } });
    await renderEarnings();
    expect(await screen.findByText('$96.00')).toBeInTheDocument();
    expect(screen.getByText(copy.estimateNote)).toBeInTheDocument();
  });

  it('calls the documented routes and shows a rate refusal reason', async () => {
    serve({ payouts: [], summary: null });
    const reason = 'Your account cannot change its consultation rate in its current status.';
    mocks.put.mockRejectedValue(new HttpResponseError(reason, 403, reason));
    await renderEarnings();
    const field = await screen.findByLabelText(copy.rateLabel);
    expect(mocks.get).toHaveBeenCalledWith('/doctors/me/tier');
    expect(mocks.get).toHaveBeenCalledWith('/doctors/me/earnings');
    fireEvent.change(field, { target: { value: '65' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.rateSubmit })); });
    expect(mocks.put).toHaveBeenCalledExactlyOnceWith('/doctors/me/rate', { newRate: 65 });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: copy.rateRejectedTitle, description: reason })));
  });

  it('tells a doctor who is not verified yet when earnings appear, not to try again', async () => {
    serve({ payouts: [], summary: null }, new HttpResponseError('403 Forbidden', 403));
    await renderEarnings();
    expect(await screen.findByText(copy.earningsNotApprovedDescription)).toBeInTheDocument();
    expect(screen.queryByText(copy.earningsUnavailableDescription)).toBeNull();
  });

  it.each(['0', '0.5', '10001', '65.555'])('never sends the rate %s', async value => {
    serve({ payouts: [], summary: null });
    await renderEarnings();
    fireEvent.change(await screen.findByLabelText(copy.rateLabel), { target: { value } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.rateSubmit })); });
    expect(mocks.put).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: copy.rateInvalidTitle }));
  });

  it('shows a saved rate even when reading the card again fails (D-58)', async () => {
    serve({ payouts: [], summary: null }); await renderEarnings();
    fireEvent.change(await screen.findByLabelText(copy.rateLabel), { target: { value: '70' } });
    mocks.put.mockImplementation(async () => { serve(new HttpResponseError('DOWN', 503)); return { newRate: 70 }; });
    fireEvent.click(screen.getByRole('button', { name: copy.rateSubmit }));
    expect(await screen.findByText('$70.00')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: copy.rateSubmit })).toBeDisabled());
    expect(screen.queryByText(copy.earningsUnavailableTitle)).toBeNull();
  });

  it('the unavailable card can be tried again', async () => {
    serve(new HttpResponseError('DOWN', 503)); await renderEarnings();
    const retry = await screen.findByRole('button', { name: copy.retry });
    serve({ payouts: [], summary: null }); fireEvent.click(retry);
    expect(await screen.findByText('$60.00')).toBeInTheDocument();
  });

  it('confirms a rate change only when the service echoes the new rate', async () => {
    serve({ payouts: [], summary: null });
    mocks.put.mockResolvedValueOnce({ message: 'Rate updated', newRate: 70 });
    await renderEarnings();
    fireEvent.change(await screen.findByLabelText(copy.rateLabel), { target: { value: '65' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.rateSubmit })); });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: copy.rateUnconfirmedTitle })));
    // It may be saved all the same: the card reads the stored rate again.
    await waitFor(() => expect(mocks.get.mock.calls.filter(([path]) => path === '/doctors/me/tier')).toHaveLength(2));
  });
});
