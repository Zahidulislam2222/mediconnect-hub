// Found live on 2026-12-25: until the provider's message arrived, a paid plan was shown as "not paid yet" with an offer to pay again.
// The real shared membership state runs here; only the service, the provider and the session are replaced.
import type * as ApiModule from '@/lib/api';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import copy from '@/content/membership';
import activation, { activationSchema } from '@/config/membership-activation';
import paymentCopy from '@/content/payment';
import { describePlanChange } from '@/lib/plan-change';
import Subscription from '@/pages/Subscription';
import { SubscriptionProvider } from '@/context/SubscriptionContext';
import { SESSION_CLEARED_EVENT } from '@/lib/secure-storage';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toast: vi.fn(), confirm: vi.fn(), identity: { id: 'test-user', role: 'patient', expires: 2000000000 } }));
vi.mock('aws-amplify/auth', () => ({ signOut: vi.fn() }));
vi.mock('aws-amplify/utils', () => ({ Hub: { listen: () => () => undefined } }));
vi.mock('@/context/VerifiedSession', () => ({ useVerifiedSession: () => mocks.identity }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/lib/payment-client', () => ({ getPaymentClient: async () => ({}) }));
vi.mock('@stripe/react-stripe-js', () => ({ CardElement: () => <p>Card</p>, Elements: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useStripe: () => ({ confirmCardPayment: mocks.confirm }), useElements: () => ({ getElement: () => ({}) }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const plan = (status: string, planId = 'plus') => ({ planId, status, discountPercent: 20, freeGpVisitsRemaining: 0, familyMembers: [], cycleStart: '', cycleEnd: '', cancelAtPeriodEnd: false });
const title = copy.startingTitle.replace('{plan}', 'MediConnect Plus');
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const click = (element: HTMLElement) => act(async () => { fireEvent.click(element); await vi.advanceTimersByTimeAsync(0); });
const paid = { paymentIntent: { status: 'succeeded' } };

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); localStorage.clear(); mocks.get.mockReset().mockResolvedValue(plan('none', 'free')); mocks.post.mockResolvedValue({ clientSecret: 'pi_test_secret', subscriptionId: 'sub_test' }); mocks.confirm.mockReset().mockResolvedValue(paid); });
afterEach(() => { act(() => { window.dispatchEvent(new Event(SESSION_CLEARED_EVENT)); }); cleanup(); vi.useRealTimers(); });

const app = () => <MemoryRouter><SubscriptionProvider><Link to="/">Plans</Link><Link to="/other">Elsewhere</Link>
  <Routes><Route path="/" element={<Subscription />} /><Route path="/other" element={<p>Another page</p>} /></Routes></SubscriptionProvider></MemoryRouter>;
async function show() { const view = render(app()); await pass(0); return view; }
async function pay(after: () => unknown) {
  const view = await show();
  await click(screen.getAllByRole('button', { name: 'Subscribe' })[0]);
  for (const box of screen.getAllByRole('checkbox')) await click(box);
  mocks.get.mockImplementation(async () => after());
  await click(screen.getByRole('button', { name: /Subscribe -/ }));
  return view;
}
const noSecondPayment = () => {
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText(copy.unpaidDescription)).toBeNull();
  expect(screen.queryByRole('button', { name: copy.payForPlan })).toBeNull();
  for (const button of screen.queryAllByRole('button', { name: 'Subscribe' })) expect(button).toBeDisabled();
};

describe('after a payment that went through', () => {
  it('says that the plan is starting, offers no second payment, and shows the plan once the service has it', async () => {
    let now = plan('incomplete');
    await pay(() => now);
    expect(screen.getByText(title)).toBeInTheDocument(); noSecondPayment();
    await pass(activation.checkEveryMs); expect(screen.getByText(title)).toBeInTheDocument();
    now = plan('active'); await pass(activation.checkEveryMs);
    expect(screen.queryByText(title)).toBeNull(); expect(screen.getByRole('button', { name: copy.currentPlan })).toBeDisabled();
    expect(mocks.toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: paymentCopy.subscriptionActiveTitle }));
    const calls = mocks.get.mock.calls.length; await pass(activation.checkForMs); expect(mocks.get.mock.calls.length).toBe(calls);
  });
  it('shows no such notice when the plan is active at once', async () => {
    await pay(() => plan('active'));
    expect(screen.queryByRole('dialog')).toBeNull(); expect(screen.queryByText(title)).toBeNull();
  });
  it('still knows it after the person left the page and came back', async () => {
    await pay(() => plan('incomplete'));
    await click(screen.getByText('Elsewhere')); expect(screen.getByText('Another page')).toBeInTheDocument();
    await pass(activation.checkEveryMs); await click(screen.getByText('Plans'));
    expect(screen.getByText(title)).toBeInTheDocument(); noSecondPayment();
  });
  it('knows it also when the window was closed while the provider was still working', async () => {
    let answer!: (value: typeof paid) => void;
    mocks.confirm.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    await pay(() => plan('incomplete'));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }); await pass(0);
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => { answer(paid); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText(title)).toBeInTheDocument(); noSecondPayment();
  });
  it('closes the window and keeps checking when the first status answer fails, without an alarm', async () => {
    let fails = true;
    await pay(() => { if (fails) throw new Error('TEST_DOWN'); return plan('active'); });
    expect(screen.getByText(title)).toBeInTheDocument(); noSecondPayment();
    await pass(activation.checkEveryMs); expect(screen.queryByText(copy.statusUnavailableTitle)).toBeNull();
    fails = false; await pass(activation.checkEveryMs); expect(screen.queryByText(title)).toBeNull();
  });
  it('asks one question at a time and uses an answer that took longer than the pause', async () => {
    let open = 0, most = 0, first = true;
    await pay(() => {
      if (first) { first = false; return plan('incomplete'); }
      open += 1; most = Math.max(most, open);
      return new Promise(resolve => setTimeout(() => { open -= 1; resolve(plan('active')); }, activation.checkEveryMs * 3));
    });
    await pass(activation.checkEveryMs * 4 + 10);
    expect(most).toBe(1); expect(screen.queryByText(title)).toBeNull();
  });
  it('ends the checks after a while, still asks for no second payment, and can be asked to check again', async () => {
    let now = plan('incomplete');
    await pay(() => now);
    expect(screen.queryByRole('button', { name: copy.checkAgain })).toBeNull();
    await pass(activation.checkForMs + activation.checkEveryMs * 2);
    expect(screen.getByText(copy.startingSlowDescription)).toBeInTheDocument(); noSecondPayment();
    const calls = mocks.get.mock.calls.length; await pass(activation.checkForMs); expect(mocks.get.mock.calls.length).toBe(calls);
    await click(screen.getByRole('button', { name: copy.checkAgain })); await pass(0);
    expect(mocks.get.mock.calls.length).toBe(calls + 1); expect(screen.getByText(copy.startingDescription)).toBeInTheDocument();
    expect(document.activeElement).toContainElement(screen.getByText(title));
    now = plan('active'); await pass(activation.checkEveryMs); expect(screen.queryByText(title)).toBeNull();
  });
  it('forgets it when the session ends, and asks nothing more', async () => {
    await pay(() => plan('incomplete'));
    act(() => { window.dispatchEvent(new Event(SESSION_CLEARED_EVENT)); });
    expect(screen.queryByText(title)).toBeNull();
    const calls = mocks.get.mock.calls.length; await pass(activation.checkForMs); expect(mocks.get.mock.calls.length).toBe(calls);
  });
  it('still knows it when the sign-in of the same person is renewed meanwhile', async () => {
    const view = await pay(() => plan('incomplete'));
    mocks.identity = { ...mocks.identity, expires: mocks.identity.expires + 3600 };
    view.rerender(app()); await pass(0);
    expect(screen.getByText(title)).toBeInTheDocument(); noSecondPayment();
  });
  it('forgets it for another person', async () => {
    const view = await pay(() => plan('incomplete'));
    const before = mocks.identity;
    mocks.identity = { ...before, id: 'other-user' };
    view.rerender(app()); await pass(0);
    expect(screen.queryByText(title)).toBeNull();
    mocks.identity = before;
  });
  it.each([['says "incomplete"', () => plan('incomplete')], ['fails', () => { throw new Error('TEST_DOWN'); }]])('keeps the plan when the older, slower answer %s', async (_, late) => {
    let first = true;
    await pay(() => {
      if (!first) return plan('active');
      first = false;
      return new Promise((resolve, reject) => setTimeout(() => { try { resolve(late()); } catch (error) { reject(error); } }, activation.checkEveryMs + 1000));
    });
    // Second by second: one long step would let React join all the answers into one update.
    for (let second = 0; second < 12; second += 1) await pass(1000);
    expect(screen.queryByText(copy.unpaidDescription)).toBeNull(); expect(screen.queryByText(copy.statusUnavailableTitle)).toBeNull();
    expect(screen.getByRole('button', { name: copy.currentPlan })).toBeDisabled();
  });
  it('closes a second payment window when the payment of the first one goes through', async () => {
    let answer!: (value: typeof paid) => void;
    mocks.confirm.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    await pay(() => plan('incomplete'));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }); await pass(0);
    await click(screen.getAllByRole('button', { name: 'Subscribe' })[0]);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(async () => { answer(paid); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText(title)).toBeInTheDocument(); noSecondPayment();
  });
});
describe('after a plan change that was accepted', () => {
  const change = describePlanChange('plus', 'premium', '')!;
  let now = plan('active');
  async function accept() {
    now = plan('active');
    mocks.get.mockImplementation(async () => now);
    mocks.post.mockResolvedValue({ status: 'processing', requestedPlanId: 'premium' });
    await show();
    await click(screen.getByRole('button', { name: change.say('switchPlan') }));
    await click(screen.getByRole('checkbox')); await click(screen.getByRole('button', { name: change.say('confirm') }));
    expect(screen.getByText(change.say('requested'))).toBeInTheDocument();
  }
  it('waits for the new plan, offers no second change, and shows it once the service has it', async () => {
    await accept(); await click(screen.getByRole('button', { name: change.say('close') }));
    expect(screen.getByText(copy.changingTitle.replace('{plan}', 'MediConnect Premium'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: change.say('switchPlan') })).toBeDisabled();
    now = plan('active', 'premium'); await pass(activation.checkEveryMs);
    expect(screen.queryByText(copy.changingDescription)).toBeNull();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });
  it('says so in the open window when the new plan starts', async () => {
    await accept(); now = plan('active', 'premium'); await pass(activation.checkEveryMs);
    expect(screen.getByText(change.say('changed'))).toBeInTheDocument(); expect(screen.queryByText(change.say('requested'))).toBeNull();
  });
  it('still shows a payment that failed for the change, with the way to billing', async () => {
    await accept(); await click(screen.getByRole('button', { name: change.say('close') }));
    now = plan('past_due'); await pass(activation.checkEveryMs);
    expect(screen.getByText(copy.pastDueDescription)).toBeInTheDocument(); expect(screen.getByRole('button', { name: copy.manageBilling })).toBeEnabled();
  });
});
it('refuses settings that would let the checks run without an end', () => {
  expect(activationSchema.safeParse({ checkEveryMs: 3000 }).success).toBe(false);
  expect(activationSchema.safeParse({ checkEveryMs: 0, checkForMs: 90000 }).success).toBe(false);
});
