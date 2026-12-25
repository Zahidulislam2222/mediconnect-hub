// Batch 3 G4 (D-21): an active member's plan change uses the change-plan route, says what is charged and when, and is
// never sent twice.
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Subscription from '@/pages/Subscription';
import paymentCopy from '@/content/payment';
import { HttpResponseError } from '@/lib/api';
import { clearAllSensitive } from '@/lib/secure-storage';
import { hasUnconfirmedPayment } from '@/lib/unconfirmed-payment';
import { describePlanChange, planChangeContent as copy } from '@/lib/plan-change';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), confirm: vi.fn(), refresh: vi.fn(), accepted: vi.fn(), subscription: {} as Record<string, unknown> }));
vi.mock('aws-amplify/auth', () => ({ signOut: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/payment-client', () => ({ getPaymentClient: async () => ({}) }));
vi.mock('@stripe/react-stripe-js', () => ({ CardElement: () => <p>Card field</p>, Elements: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useStripe: () => ({ confirmCardPayment: mocks.confirm }), useElements: () => ({ getElement: () => ({}) }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('@/context/SubscriptionContext', () => ({ useSubscription: () => ({ isLoading: false, error: null, refresh: mocks.refresh, changeAccepted: mocks.accepted, discountPercent: 0,
  subscription: mocks.subscription, isSubscribed: mocks.subscription.status === 'active', planName: 'MediConnect Plus' }) }));

const CYCLE_END = '2027-01-20T12:00:00.000Z';
const member = (changes = {}) => ({ planId: 'plus', status: 'active', discountPercent: 20, cycleEnd: CYCLE_END, cancelAtPeriodEnd: false, ...changes });
const show = (changes = {}) => { mocks.subscription = member(changes); render(<MemoryRouter><Subscription /></MemoryRouter>); };
const change = describePlanChange('plus', 'premium', CYCLE_END)!;
async function open() {
  show();
  fireEvent.click(screen.getByRole('button', { name: copy.switchPlan }));
  return screen.findByRole('dialog');
}
async function confirm() {
  fireEvent.click(await screen.findByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: change.say('confirm') }));
}
beforeEach(() => { localStorage.clear(); clearAllSensitive(); mocks.refresh.mockResolvedValue(member()); });
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('states the most that is charged today, the later price and when the free visit starts', async () => {
  const dialog = await open();
  expect(dialog).toHaveTextContent('at most $20 before tax');
  expect(dialog).toHaveTextContent(`From ${new Date(CYCLE_END).toLocaleDateString()}: $39 a month`);
  expect(dialog).toHaveTextContent('free GP visit starts with your next billing period');
  expect(screen.getByRole('button', { name: change.say('confirm') })).toBeDisabled();
  expect(mocks.post).not.toHaveBeenCalled();
});
it('says that a cheaper plan charges nothing today', () => {
  expect(describePlanChange('premium', 'plus', CYCLE_END)!.charges.join(' ')).toMatch(/nothing is charged.*credit/i);
});
it('sends one change request, never a new subscription, and reports the new plan', async () => {
  mocks.post.mockResolvedValue({ status: 'processing', requestedPlanId: 'premium', planId: 'plus' });
  mocks.refresh.mockResolvedValue(member({ planId: 'premium' }));
  await open();
  fireEvent.click(await screen.findByRole('checkbox'));
  const button = screen.getByRole('button', { name: change.say('confirm') });
  fireEvent.click(button); fireEvent.click(button);
  expect(await screen.findByText(change.say('changed'))).toBeInTheDocument();
  expect(mocks.post.mock.calls).toEqual([['/subscriptions/upgrade', { newPlanId: 'premium' }]]);
});
it('does not claim the change before the service shows it', async () => {
  mocks.post.mockResolvedValue({ status: 'processing', requestedPlanId: 'premium' });
  await open(); await confirm();
  expect(await screen.findByText(change.say('requested'))).toBeInTheDocument();
  expect(screen.queryByText(change.say('changed'))).toBeNull();
});
it('lets the person pay with another card when the saved one fails', async () => {
  mocks.post.mockResolvedValue({ status: 'payment_required', requestedPlanId: 'premium', clientSecret: 'test_intent_secret' });
  mocks.confirm.mockResolvedValueOnce({ error: { payment_intent: { status: 'requires_payment_method' } } })
    .mockResolvedValueOnce({ paymentIntent: { status: 'succeeded' } });
  await open(); await confirm();
  expect(await screen.findByText(change.say('cardNeeded'))).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: copy.payAndChange }));
  expect(await screen.findByText(change.say('cardDeclined'))).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: copy.payAndChange }));
  expect(await screen.findByText(change.say('requested'))).toBeInTheDocument();
  expect(mocks.post).toHaveBeenCalledTimes(1);
  expect(mocks.confirm.mock.calls.map(call => call[0])).toEqual(['test_intent_secret', 'test_intent_secret']);
  expect(mocks.accepted.mock.calls).toEqual([['premium']]);
});
it('continues the same change after the window was closed at the card step', async () => {
  mocks.post.mockResolvedValueOnce({ status: 'payment_required', requestedPlanId: 'premium', clientSecret: 'test_first_secret' })
    .mockResolvedValueOnce({ status: 'payment_required', requestedPlanId: 'premium', clientSecret: 'test_same_open_payment' });
  mocks.confirm.mockResolvedValueOnce({ paymentIntent: { status: 'succeeded' } });
  await open(); await confirm();
  await screen.findByRole('button', { name: copy.payAndChange });
  fireEvent.click(screen.getByRole('button', { name: change.say('keep') }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  cleanup();
  await open(); await confirm();
  fireEvent.click(await screen.findByRole('button', { name: copy.payAndChange }));
  expect(await screen.findByText(change.say('requested'))).toBeInTheDocument();
  expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
  expect(mocks.confirm.mock.calls.map(call => call[0])).toEqual(['test_same_open_payment']);
});
it('keeps the warning when the same plan is chosen again after a payment without an answer', async () => {
  mocks.post.mockResolvedValue({ status: 'payment_required', requestedPlanId: 'premium', clientSecret: 'test_intent_secret' });
  mocks.confirm.mockResolvedValueOnce({ error: { type: 'api_connection_error' } });
  await open(); await confirm();
  fireEvent.click(await screen.findByRole('button', { name: copy.payAndChange }));
  await screen.findByText(copy.unknown); cleanup();
  const dialog = await open(); await confirm();
  await screen.findByRole('button', { name: copy.payAndChange });
  expect(dialog).toHaveTextContent(change.say('cardNeededUnconfirmed'));
  expect(dialog).not.toHaveTextContent(/did not go through/);
});
it.each([['the card payment', () => mocks.confirm.mockResolvedValueOnce({ error: { type: 'api_connection_error' } })],
  ['the request', () => mocks.post.mockRejectedValueOnce(new Error('network'))]])('a definite decline settles an earlier try whose %s had no answer', async (name, noAnswer) => {
  mocks.post.mockResolvedValue({ status: 'payment_required', requestedPlanId: 'premium', clientSecret: 'test_intent_secret' }); noAnswer();
  await open(); await confirm();
  if (name === 'the card payment') fireEvent.click(await screen.findByRole('button', { name: copy.payAndChange }));
  await screen.findByText(copy.unknown); cleanup();
  expect(hasUnconfirmedPayment()).toBe(true);
  mocks.confirm.mockResolvedValueOnce({ error: { type: 'card_error', payment_intent: { status: 'requires_payment_method' } } });
  const dialog = await open(); await confirm();
  fireEvent.click(await screen.findByRole('button', { name: copy.payAndChange }));
  await waitFor(() => expect(dialog).toHaveTextContent(change.say('cardDeclined')));
  expect(dialog).not.toHaveTextContent(paymentCopy.earlierUnknown);
  expect(hasUnconfirmedPayment()).toBe(false);
});
it.each([['the request', true], ['the card payment', false]])('remembers a change when the page is left during %s', async (_name, request) => {
  const waiting = new Promise(() => {});
  if (request) mocks.post.mockReturnValueOnce(waiting);
  else mocks.confirm.mockReturnValueOnce(waiting);
  mocks.post.mockResolvedValue({ status: 'payment_required', requestedPlanId: 'premium', clientSecret: 'test_intent_secret' });
  await open(); await confirm();
  if (!request) fireEvent.click(await screen.findByRole('button', { name: copy.payAndChange }));
  await waitFor(() => expect(request ? mocks.post : mocks.confirm).toHaveBeenCalledTimes(1));
  cleanup();
  mocks.confirm.mockResolvedValueOnce({ error: { type: 'validation_error', message: 'Your card number is incomplete.' } });
  const dialog = await open(); await confirm();
  fireEvent.click(await screen.findByRole('button', { name: copy.payAndChange }));
  await waitFor(() => expect(dialog).toHaveTextContent('Your card number is incomplete.'));
  expect(dialog).toHaveTextContent(paymentCopy.earlierUnknown); expect(dialog).not.toHaveTextContent(/nothing was/i);
});
it('lets the person correct an incomplete card, because nothing was sent, and continues the same change', async () => {
  mocks.post.mockResolvedValue({ status: 'payment_required', requestedPlanId: 'premium', clientSecret: 'test_intent_secret' });
  mocks.confirm.mockResolvedValueOnce({ error: { type: 'validation_error', code: 'incomplete_number', message: 'Your card number is incomplete.' } })
    .mockResolvedValueOnce({ paymentIntent: { status: 'succeeded' } });
  await open(); await confirm();
  fireEvent.click(await screen.findByRole('button', { name: copy.payAndChange }));
  expect(await screen.findByText(copy.cardInvalid.replace('{reason}', 'Your card number is incomplete.'))).toBeInTheDocument();
  expect(screen.queryByText(copy.unknown)).toBeNull();
  await waitFor(() => expect(screen.getByRole('button', { name: copy.payAndChange })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: copy.payAndChange }));
  expect(await screen.findByText(change.say('requested'))).toBeInTheDocument();
  expect(mocks.post).toHaveBeenCalledTimes(1);
  expect(mocks.confirm.mock.calls.map(call => call[0])).toEqual(['test_intent_secret', 'test_intent_secret']);
});
it('shows the reason of the payment limiter, which comes only in `error`', async () => {
  const reason = 'Fraud Prevention: Too many transactional attempts.';
  mocks.post.mockRejectedValue(new HttpResponseError(reason, 429, reason));
  await open(); await confirm();
  expect(await screen.findByText(reason)).toBeInTheDocument();
});
it('does not say that nothing was charged while an earlier change is unconfirmed', async () => {
  mocks.post.mockRejectedValueOnce(new Error('network')).mockRejectedValueOnce(new HttpResponseError('API Error: 422', 422));
  await open(); await confirm(); await screen.findByText(copy.unknown);
  cleanup();
  const dialog = await open(); await confirm();
  await waitFor(() => expect(dialog).toHaveTextContent(paymentCopy.earlierUnknown));
  expect(dialog).not.toHaveTextContent(copy.refused);
});
it('shows the reason of a refusal and allows another try', async () => {
  mocks.post.mockRejectedValue(new HttpResponseError('PLAN_CHANGE_PENDING', 409, 'PLAN_CHANGE_PENDING', undefined, 'Service text: already waiting.'));
  await open(); await confirm();
  expect(await screen.findByText('Service text: already waiting.')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: change.say('confirm') })).toBeEnabled());
});
it.each([['no answer', new Error('network')], ['a gateway time-out', new HttpResponseError('API Error: 408', 408)]])('offers no second try when the outcome is unknown after %s', async (_name, error) => {
  mocks.post.mockRejectedValue(error);
  await open(); await confirm();
  expect(await screen.findByText(copy.unknown)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: change.say('confirm') })).toBeNull();
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
});
it.each([['a plan that is ending', { cancelAtPeriodEnd: true }, copy.blockedEnding.split('{')[0]], ['an overdue plan', { status: 'past_due' }, copy.blockedPastDue]])(
  'offers no change for %s and says why', (_name, changes, reason) => {
    show(changes);
    expect(screen.queryByRole('button', { name: copy.switchPlan })).toBeNull();
    expect(screen.getByText(text => text.startsWith(reason))).toBeInTheDocument();
  });
