// G4: the real subscription context reports "loading" while the status is read again after a payment. The page must keep
// its open payment window then: a window that is closed and opened afresh forgets what was sent and offers to pay again.
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import Subscription from '@/pages/Subscription';
import { SubscriptionProvider } from '@/context/SubscriptionContext';
import { MutationOutcomeUnknownError } from '@/lib/api';
import paymentCopy from '@/content/payment';
import { describePlanChange, planChangeContent as copy } from '@/lib/plan-change';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), confirm: vi.fn(), toast: vi.fn(), identity: { id: 'patient-1', role: 'patient' } }));
vi.mock('aws-amplify/auth', () => ({ signOut: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/context/VerifiedSession', () => ({ useVerifiedSession: () => mocks.identity }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/lib/payment-client', () => ({ getPaymentClient: async () => ({}) }));
vi.mock('@stripe/react-stripe-js', () => ({ CardElement: () => <p>Card field</p>, Elements: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useStripe: () => ({ confirmCardPayment: mocks.confirm }), useElements: () => ({ getElement: () => ({}) }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const status = (planId: string) => ({ planId, status: 'active', discountPercent: 0, freeGpVisitsRemaining: 0, familyMembers: [], cycleEnd: '2027-01-20T12:00:00.000Z', cancelAtPeriodEnd: false });
/** Like a network: an answer never arrives in the same tick, so the page really shows its loading state in between. */
const later = <T,>(value: T) => new Promise<T>(resolve => setTimeout(() => resolve(value), 20));
const change = describePlanChange('plus', 'premium', '2027-01-20T12:00:00.000Z')!;
const show = (planId: () => string) => {
  mocks.get.mockImplementation(() => later(status(planId())));
  render(<MemoryRouter><SubscriptionProvider><Subscription /></SubscriptionProvider></MemoryRouter>);
};
async function agreeAndChange() {
  fireEvent.click(await screen.findByRole('button', { name: copy.switchPlan }));
  fireEvent.click(await screen.findByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: change.say('confirm') }));
}

it('keeps the plan-change window and its result while the status is read again', async () => {
  let plan = 'plus'; show(() => plan);
  mocks.post.mockImplementation(async () => { plan = 'premium'; return { status: 'processing', requestedPlanId: 'premium' }; });
  await agreeAndChange();
  expect(await screen.findByText(change.say('changed'))).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: change.say('confirm') })).toBeNull();
  expect(mocks.post).toHaveBeenCalledTimes(1);
});
it('offers no second change after an unknown outcome', async () => {
  show(() => 'plus');
  mocks.post.mockRejectedValue(new MutationOutcomeUnknownError());
  await agreeAndChange();
  expect(await screen.findByText(copy.unknown)).toBeInTheDocument();
  await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
  await later(null); await later(null);
  expect(screen.getByText(copy.unknown)).toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).toBeNull();
});
it('closes the checkout after a paid membership instead of offering to buy it again', async () => {
  let plan = 'free'; show(() => plan);
  mocks.post.mockResolvedValue({ clientSecret: 'test_intent_secret' });
  mocks.confirm.mockImplementation(async () => { plan = 'premium'; return { paymentIntent: { status: 'succeeded' } }; });
  fireEvent.click((await screen.findAllByRole('button', { name: /upgrade|subscribe|choose|get/i })).at(-1)!);
  await screen.findByRole('dialog');
  for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
  fireEvent.click(screen.getByRole('button', { name: /^(subscribe|pay)/i }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: paymentCopy.subscriptionActiveTitle })));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(mocks.post).toHaveBeenCalledTimes(1);
});
