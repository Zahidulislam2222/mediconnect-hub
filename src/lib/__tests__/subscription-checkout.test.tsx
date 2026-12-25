import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import membershipCopy from '@/content/membership';
import paymentCopy from '@/content/payment';
import { HttpResponseError } from '@/lib/api';
import { clearAllSensitive } from '@/lib/secure-storage';
import { hasUnconfirmedPayment } from '@/lib/unconfirmed-payment';
import { SubscriptionCheckout } from '@/components/subscription/SubscriptionCheckout';

const mocks = vi.hoisted(() => ({ create: vi.fn(), confirm: vi.fn(), status: vi.fn(), toast: vi.fn(), refresh: vi.fn(), paid: vi.fn() }));
import type * as SubscriptionNamespace from '@/lib/subscription';
type SubscriptionModule = typeof SubscriptionNamespace;
vi.mock('@/lib/subscription', async importOriginal => ({ ...await importOriginal<SubscriptionModule>(),
  subscriptionApi: { create: mocks.create, getStatus: mocks.status },
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
const STARTING = membershipCopy.startingTitle.replace('{plan}', 'MediConnect Plus');
vi.mock('@/context/SubscriptionContext', () => ({ useSubscription: () => ({ refresh: mocks.refresh, paymentWentThrough: mocks.paid }) }));
vi.mock('@stripe/react-stripe-js', () => ({ CardElement: () => <p>Test payment field</p>,
  useStripe: () => ({ confirmCardPayment: mocks.confirm }), useElements: () => ({ getElement: () => ({}) }),
}));
function open() {
  const view = render(<MemoryRouter><SubscriptionCheckout planId="plus" isOpen onClose={() => {}} /></MemoryRouter>);
  for (const input of screen.getAllByRole('checkbox')) fireEvent.click(input);
  return view;
}
describe('Subscription provider status and activation', () => {
  beforeEach(() => {
    cleanup(); localStorage.clear(); clearAllSensitive(); vi.clearAllMocks();
    mocks.create.mockResolvedValue({ clientSecret: 'test-key' });
    mocks.confirm.mockResolvedValue({ paymentIntent: { status: 'succeeded' } });
    mocks.status.mockResolvedValue({ status: 'active', planId: 'plus' });
    mocks.refresh.mockImplementation(() => mocks.status());
  });
  it('does not claim activation before the server confirms entitlement', async () => {
    mocks.status.mockResolvedValue({ status: 'incomplete', planId: 'plus' });
    open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: STARTING })));
  });
  it('only announces activation for the selected server-confirmed plan', async () => {
    mocks.status.mockResolvedValue({ status: 'active', planId: 'plus' });
    open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Subscription active' })));
  });
  it('does not confirm a payment if checkout closes during subscription creation', async () => {
    let complete!: (value: unknown) => void;
    mocks.create.mockReturnValue(new Promise(resolve => { complete = resolve; }));
    const view = open();
    fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    view.unmount();
    await act(async () => complete({ clientSecret: 'test-key' }));
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });
  it('does not treat an absent error as a successful payment', async () => {
    mocks.confirm.mockResolvedValue({});
    open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Subscription activation pending' })));
    expect(mocks.status).not.toHaveBeenCalled();
  });
  it.each(['processing', 'requires_capture', undefined])('does not create another subscription after uncertain confirmation %s', async status => {
    mocks.confirm.mockResolvedValue(status ? { paymentIntent: { status } } : {});
    open(); const submit = screen.getByRole('button', { name: /Subscribe -/ });
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Subscription activation pending' })));
    await act(async () => fireEvent.click(submit));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(submit).toBeDisabled();
  });
  it('does not announce activation if shared status confirmation fails', async () => {
    mocks.status.mockResolvedValue({ status: 'active', planId: 'plus' });
    mocks.refresh.mockResolvedValue(false);
    open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: STARTING })));
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Subscription active' }));
  });

  it.each(['create', 'confirm'] as const)('does not initiate again after an ambiguous %s exception', async stage => {
    mocks[stage].mockRejectedValueOnce(new Error('test-provider-unavailable'));
    open(); const submit = screen.getByRole('button', { name: /Subscribe -/ });
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    await act(async () => fireEvent.click(submit));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).toHaveBeenCalledTimes(stage === 'create' ? 0 : 1);
    expect(submit).toBeDisabled();
  });

  it('reuses the same server payment attempt after an explicit card decline', async () => {
    mocks.confirm.mockResolvedValueOnce({ error: { type: 'card_error',
      payment_intent: { status: 'requires_payment_method' } } });
    mocks.status.mockResolvedValue({ status: 'active', planId: 'plus' });
    open(); const submit = screen.getByRole('button', { name: /Subscribe -/ });
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(submit).toBeEnabled();
    await act(async () => fireEvent.click(submit));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
    expect(mocks.confirm.mock.calls.map(call => call[0])).toEqual(['test-key', 'test-key']);
  });
  it('lets the person correct an incomplete card, because nothing was sent', async () => {
    mocks.confirm.mockResolvedValueOnce({ error: { type: 'validation_error', code: 'incomplete_number', message: 'Your card number is incomplete.' } });
    open(); const submit = screen.getByRole('button', { name: /Subscribe -/ });
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: paymentCopy.cardInvalidTitle, description: 'Your card number is incomplete. Nothing was sent or charged.' })));
    expect(submit).toBeEnabled();
    await act(async () => fireEvent.click(submit));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.confirm.mock.calls.map(call => call[0])).toEqual(['test-key', 'test-key']);
  });
  it('does not start another subscription after a gateway time-out', async () => {
    mocks.create.mockRejectedValueOnce(new HttpResponseError('API Error: 408', 408));
    open(); const submit = screen.getByRole('button', { name: /Subscribe -/ });
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    expect(submit).toBeDisabled();
    // No card was sent, so no payment may be in doubt.
    expect(hasUnconfirmedPayment()).toBe(false);
    expect(mocks.toast.mock.calls[0][0]).toMatchObject({ title: paymentCopy.subscriptionUnknownTitle, description: paymentCopy.subscriptionUnknownDescription });
  });
  it('shows the reason of the payment limiter, which comes only in `error`', async () => {
    const reason = 'Fraud Prevention: Too many transactional attempts.';
    mocks.create.mockRejectedValueOnce(new HttpResponseError(reason, 429, reason));
    open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(reason);
  });
  it.each([
    ['a card typo', () => mocks.confirm.mockResolvedValueOnce({ error: { type: 'validation_error', message: 'Your card number is incomplete.' } })],
    ['a refusal without a reason', () => mocks.create.mockRejectedValueOnce(new HttpResponseError('API Error: 422', 422))],
  ])('does not say that nothing was charged after %s when an earlier payment is unconfirmed', async (_name, fail) => {
    mocks.confirm.mockRejectedValueOnce(new Error('test-provider-unavailable'));
    const first = open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: paymentCopy.unknownTitle })));
    first.unmount(); mocks.toast.mockClear(); fail();
    open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining(paymentCopy.earlierUnknown) })));
    expect(JSON.stringify(mocks.toast.mock.calls)).not.toMatch(/nothing was/i);
  });
  it.each([['the same payment', 'test-key', false], ['another payment', 'other-key', true]])('a definite decline of %s settles the earlier try: %s', async (_name, clientSecret, inDoubt) => {
    mocks.confirm.mockResolvedValueOnce({ error: { type: 'api_connection_error' } });
    const first = open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1)); first.unmount();
    expect(hasUnconfirmedPayment()).toBe(true);
    mocks.create.mockResolvedValueOnce({ clientSecret });
    mocks.confirm.mockResolvedValueOnce({ error: { type: 'card_error', payment_intent: { status: 'requires_payment_method' } } });
    open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(2));
    expect(hasUnconfirmedPayment()).toBe(inDoubt);
    expect(String(mocks.toast.mock.calls[1][0].description).includes(paymentCopy.earlierUnknown)).toBe(inDoubt);
  });
  it('a card typo does not settle an earlier try on the same payment', async () => {
    mocks.confirm.mockResolvedValueOnce({ error: { type: 'api_connection_error' } });
    const first = open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1)); first.unmount();
    mocks.confirm.mockResolvedValueOnce({ error: { type: 'validation_error', message: 'Your card number is incomplete.' } });
    open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(2));
    expect(hasUnconfirmedPayment()).toBe(true);
  });
  const leftWhilePaying = async (answer: unknown) => {
    let finish!: (value: unknown) => void;
    mocks.confirm.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const first = open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    first.unmount(); await act(async () => finish(answer));
    mocks.confirm.mockResolvedValueOnce({ error: { type: 'validation_error', message: 'Your card number is incomplete.' } });
    open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    return String(mocks.toast.mock.calls.at(-1)![0].description);
  };
  it('remembers a payment that was running when the window was left', async () => {
    const text = await leftWhilePaying({ error: { type: 'api_connection_error' } });
    expect(text).toContain(paymentCopy.earlierUnknown); expect(text).not.toMatch(/nothing was/i);
  });
  it('drops the doubt when the definite answer comes after the window was left', async () => {
    expect(await leftWhilePaying({ error: { payment_intent: { status: 'requires_payment_method' } } })).toMatch(/nothing was/i);
  });
  it('passes an abortable lifetime and ignores refresh completion after checkout unmount', async () => {
    mocks.status.mockResolvedValue({ status: 'active', planId: 'plus' });
    let finish!: (value: boolean) => void;
    mocks.refresh.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const view = open(); fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
    const signal = mocks.refresh.mock.calls[0][0] as AbortSignal;
    expect(signal.aborted).toBe(false);
    view.unmount(); expect(signal.aborted).toBe(true);
    await act(async () => finish(true)); expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('prevents another payment attempt when successful payment has unconfirmed shared status', async () => {
    mocks.status.mockResolvedValue({ status: 'active', planId: 'plus' });
    mocks.refresh.mockResolvedValue(false);
    open(); const submit = screen.getByRole('button', { name: /Subscribe -/ });
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
    await act(async () => fireEvent.click(submit));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(submit).toBeDisabled();
  });

});
