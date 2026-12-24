// Batch 2 F-a, F-b, F-c: an unpaid plan can be paid again, a refused purchase says why, and nothing is sold that does not exist.
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import plans from '@/content/subscription-plans.json';
import copy from '@/content/membership';
import paymentCopy from '@/content/payment';
import Subscription from '@/pages/Subscription';
import { HttpResponseError } from '@/lib/api';
import { birthDateContent } from '@/lib/birth-date';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toast: vi.fn(), confirm: vi.fn(), subscription: {} as Record<string, unknown> }));
vi.mock('aws-amplify/auth', () => ({ signOut: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/lib/payment-client', () => ({ getPaymentClient: async () => ({}) }));
vi.mock('@stripe/react-stripe-js', () => ({ CardElement: () => <p>Card</p>, Elements: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useStripe: () => ({ confirmCardPayment: mocks.confirm }), useElements: () => ({ getElement: () => ({}) }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('@/context/SubscriptionContext', () => ({ useSubscription: () => ({ isLoading: false, error: null, refresh: async () => mocks.subscription, discountPercent: 0,
  subscription: mocks.subscription, isSubscribed: mocks.subscription.status === 'active', planName: 'MediConnect Plus' }) }));

const open = (status: string, planId = 'plus') => { mocks.subscription = { planId, status, discountPercent: 20, cycleEnd: '', cancelAtPeriodEnd: false }; render(<MemoryRouter><Subscription /></MemoryRouter>); };
beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('sells neither family sharing nor priority booking', () => { expect(JSON.stringify(plans)).not.toMatch(/family|priority|early access/i); });

describe('the plan cards', () => {
  it('offer paying again for a plan whose first payment failed', async () => {
    open('incomplete');
    expect(screen.getByText(copy.unpaidTitle.replace('{plan}', 'MediConnect Plus'))).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: copy.currentPlan })).toHaveLength(1); // the free plan
    fireEvent.click(screen.getByRole('button', { name: copy.payForPlan }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('MediConnect Plus');
  });
  it('keep an active plan as the current one', () => {
    open('active');
    expect(screen.getByRole('button', { name: copy.currentPlan })).toBeDisabled();
    expect(screen.queryByRole('button', { name: copy.payForPlan })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Switch Plan' })).toHaveLength(1);
  });
  it('let a person buy a plan that has ended', () => { open('cancelled'); expect(screen.getAllByRole('button', { name: 'Subscribe' })).toHaveLength(2); });
  it('send a person whose renewal failed to the billing portal', async () => {
    mocks.get.mockResolvedValue({ url: 'https://billing.example.test/session' });
    const tab = vi.spyOn(window, 'open').mockReturnValue(null);
    open('past_due'); fireEvent.click(screen.getByRole('button', { name: copy.manageBilling }));
    await waitFor(() => expect(tab).toHaveBeenCalledWith('https://billing.example.test/session', '_blank', 'noopener,noreferrer')); tab.mockRestore();
  });
});

describe('a refused purchase', () => {
  async function buy(error: Error) {
    mocks.post.mockRejectedValueOnce(error); open('none', 'free');
    fireEvent.click(screen.getAllByRole('button', { name: 'Subscribe' })[0]);
    for (const box of await screen.findAllByRole('checkbox')) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: /Subscribe -/ }));
  }
  it('for a missing date of birth links to that field and can be tried again', async () => {
    await buy(new HttpResponseError('AGE_UNVERIFIED', 403, 'AGE_UNVERIFIED', undefined, 'Service text: date of birth needed.'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Service text: date of birth needed.');
    expect(screen.getByRole('link', { name: birthDateContent.addLink })).toHaveAttribute('href', '/patient/settings#date-of-birth');
    expect(screen.getByRole('button', { name: /Subscribe -/ })).toBeEnabled();
    expect(mocks.confirm).not.toHaveBeenCalled();
  });
  it('for another reason shows the service text without that link', async () => {
    await buy(new HttpResponseError('MINIMUM_AGE_REQUIRED', 403, 'MINIMUM_AGE_REQUIRED', undefined, 'Service text: too young.'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Service text: too young.');
    expect(screen.queryByRole('link', { name: birthDateContent.addLink })).toBeNull();
  });
  it('without an answer to the start stays locked and speaks of no payment, because no card was sent', async () => {
    await buy(new Error('network'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: paymentCopy.subscriptionUnknownTitle })));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: paymentCopy.subscriptionUnknownTitle })).toBeDisabled();
  });
});
