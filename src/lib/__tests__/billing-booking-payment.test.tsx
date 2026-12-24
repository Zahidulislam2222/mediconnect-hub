// Batch 3 G8: a booking payment that is still being taken, or paid without a visit, is explained and never offered for payment.
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import Billing from '@/pages/Billing';
import paymentCopy from '@/content/payment';
import { HttpResponseError } from '@/lib/api';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), pay: vi.fn(), toast: vi.fn() }));
vi.mock('@/context/CheckoutContext', () => ({ useCheckout: () => ({ requestPayment: mocks.pay }) }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: async () => ({}), fetchUserAttributes: async () => ({ sub: 'test-patient' }), signOut: async () => {} }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const fee = (billId: string, status: string, extra: object = {}) => ({ billId, patientId: 'test-patient', type: 'BOOKING_FEE', amount: 50, status,
  description: 'Consultation with Dr. Test', createdAt: '2026-12-23T10:00:00Z', ...extra });
async function open(...transactions: object[]) {
  mocks.get.mockImplementation(async (path: string) => path.startsWith('/billing') ? { outstandingBalance: 0, transactions } : { name: 'Test Patient' });
  render(<MemoryRouter><Billing /></MemoryRouter>);
  return within((await screen.findByText('#aaaaaaaa')).closest('.rounded-2xl') as HTMLElement);
}
const labels = [paymentCopy.paymentConfirming, paymentCopy.paymentUnconfirmed, paymentCopy.paidUnderReview];

it.each([
  ['a payment being taken', fee('aaaaaaaa-1', 'PROCESSING'), paymentCopy.paymentConfirming],
  ['a payment whose outcome is unknown', fee('aaaaaaaa-1', 'PROCESSING', { outcomeUnknownAt: '2026-12-23T10:01:00Z' }), paymentCopy.paymentUnconfirmed],
  ['a paid booking that was not saved', fee('aaaaaaaa-1', 'PAID', { reviewReason: 'BOOKING_NOT_SAVED' }), paymentCopy.paidUnderReview],
  ['a payment for a closed visit', fee('aaaaaaaa-1', 'PAID', { reviewReason: 'APPOINTMENT_NOT_PAYABLE' }), paymentCopy.paidUnderReview],
])('explains %s and offers no payment', async (_name, transaction, label) => {
  const row = await open(transaction);
  expect(labels.filter(text => row.queryByText(text))).toEqual([label]);
  expect(row.queryByText('Unpaid')).toBeNull();
  expect(row.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Pay/ })).toBeNull();
});
it('says nothing extra about an ordinary paid booking', async () => {
  const row = await open(fee('aaaaaaaa-1', 'PAID'));
  expect(labels.filter(text => row.queryByText(text))).toEqual([]);
});

// D-35: the list is newest first and paged; the balance covers every bill, including failed ones that may be paid again.
const owed = (transactions: object[], more?: object) => {
  mocks.get.mockImplementation(async (path: string) => {
    if (!path.startsWith('/billing')) return { name: 'Test Patient' };
    if (path.includes('startKey')) throw new HttpResponseError('INVALID_CURSOR', 400, undefined, 'INVALID_CURSOR', 'Service text: reload the list.');
    return { outstandingBalance: 50, transactions, lastEvaluatedKey: more };
  });
  render(<MemoryRouter><Billing /></MemoryRouter>);
};
it('pays the oldest bill, also when its last payment failed, and never one under review', async () => {
  mocks.pay.mockRejectedValue(new Error('User cancelled payment'));
  owed([fee('cccccccc-3', 'PENDING', { amount: 30, createdAt: '2026-12-22T10:00:00Z' }), fee('bbbbbbbb-2', 'FAILED', { amount: 20, createdAt: '2026-12-10T10:00:00Z' }),
    fee('aaaaaaaa-1', 'FAILED', { amount: 10, createdAt: '2026-12-01T10:00:00Z', reviewReason: 'PRESCRIPTION_NOT_PAYABLE' })]);
  fireEvent.click(await screen.findByRole('button', { name: 'Pay Outstanding Balance' }));
  await waitFor(() => expect(mocks.pay).toHaveBeenCalledWith(expect.objectContaining({ amount: 20 })));
  expect(screen.getAllByText('Unpaid')).toHaveLength(2);
});
it('does not say that nothing is owed when the open bill is on a later page, and explains an expired page', async () => {
  owed([fee('aaaaaaaa-1', 'PAID')], { billId: 'aaaaaaaa-1' });
  fireEvent.click(await screen.findByRole('button', { name: 'Pay Outstanding Balance' }));
  expect(mocks.toast).toHaveBeenCalledWith({ title: paymentCopy.billNotLoadedTitle, description: paymentCopy.billNotLoadedDescription });
  fireEvent.click(screen.getByRole('button', { name: 'Load More Activity' }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'Service text: reload the list.' })));
});

it('promises the automatic refund, not a person, for an unknown outcome', () => {
  expect(paymentCopy.paymentUnconfirmed).toMatch(/do not pay again.*refunded automatically.*disappears/i);
  expect(paymentCopy.paymentUnconfirmed).not.toMatch(/support/i);
});
it('treats an entry that disappeared as normal', async () => {
  let transactions = [fee('dddddddd-4', 'PROCESSING', { outcomeUnknownAt: '2026-12-23T10:01:00Z' }), fee('bbbbbbbb-2', 'PENDING', { amount: 20 })];
  mocks.get.mockImplementation(async (path: string) => path.startsWith('/billing') ? { outstandingBalance: 20, transactions } : { name: 'Test Patient' });
  mocks.pay.mockResolvedValue({ id: 'test-method' });
  mocks.post.mockImplementation(async () => { transactions = [fee('bbbbbbbb-2', 'PAID', { amount: 20 })]; return { status: 'succeeded' }; });
  render(<MemoryRouter><Billing /></MemoryRouter>);
  expect(await screen.findByText('#dddddddd')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Pay Outstanding Balance' }));
  await waitFor(() => expect(screen.queryByText('#dddddddd')).toBeNull());
  expect(await screen.findByText('#bbbbbbbb')).toBeInTheDocument();
  expect(mocks.toast.mock.calls.filter(([toast]) => toast.variant === 'destructive')).toEqual([]);
  expect(screen.queryByRole('alert')).toBeNull();
});
it('never says "all caught up" when the bills could not be loaded, and loads them again', async () => {
  let down = true;
  mocks.get.mockImplementation(async (path: string) => {
    if (!path.startsWith('/billing')) return { name: 'Test Patient' };
    if (down) throw new Error('TEST_DOWN');
    return { outstandingBalance: 50, transactions: [fee('aaaaaaaa-1', 'PENDING')] };
  });
  render(<MemoryRouter><Billing /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent(paymentCopy.historyFailed);
  for (const wrong of [/all caught up/i, /No transactions found/, /\$0\.00/]) expect(screen.queryByText(wrong)).toBeNull();
  down = false;
  fireEvent.click(screen.getByRole('button', { name: paymentCopy.historyRetry }));
  expect(await screen.findByText('#aaaaaaaa')).toBeInTheDocument();
  expect(screen.getByText('$50.00', { selector: '.text-4xl' })).toBeInTheDocument();
});
