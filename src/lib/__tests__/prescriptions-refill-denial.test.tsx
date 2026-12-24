// T3-12 (2026-12-12): a refill the patient requested waits for payment (PENDING). The prescriber sees it in the Refill
// tab with its own badge and may deny it (confirmed, POST deny-refill) or cancel the prescription; never approve it.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import Prescriptions from '@/pages/Prescriptions';
import { pharmacyRoutes } from '@/lib/pharmacy-contract';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';
import type * as ApiNamespace from '@/lib/api';
import copy from '@/content/pharmacy';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), toast: vi.fn() }));
vi.mock('@/lib/api', async original => ({ ...await original<typeof ApiNamespace>(), api: { get: mocks.get, post: mocks.post, put: mocks.put } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'test-doctor' }), fetchAuthSession: async () => ({}), signOut: async () => {} }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</> }));

const pendingRefill = { prescriptionId: 'test-rx', patientId: 'test-patient', medication: 'test-med', dosage: '5ml',
  status: 'PENDING', paymentStatus: 'UNPAID', timestamp: '2026-01-01T00:00:00Z' };
let rows: Record<string, unknown>[] = [];
let bookings: Record<string, unknown>[] = [];

async function openRefills(patient = 'Test Patient') {
  render(<MemoryRouter><Prescriptions /></MemoryRouter>);
  fireEvent.click(await screen.findByText(patient));
  const tab = screen.getByRole('tab', { name: /refill/i });
  fireEvent.mouseDown(tab); fireEvent.click(tab);
  return screen.findByRole('button', { name: copy.denyRefill });
}
async function confirmDenial() {
  fireEvent.click(await openRefills());
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: copy.denyConfirm })); });
}

beforeEach(() => {
  vi.clearAllMocks();
  rows = [pendingRefill];
  bookings = [{ patientId: 'test-patient', patientName: 'Test Patient', date: '2026-01-01' }];
  mocks.get.mockImplementation(async (path: string) => {
    if (path.startsWith('/register-doctor')) return { name: 'Test Doctor' };
    if (path.startsWith('/appointments')) return { existingBookings: bookings };
    if (path.startsWith('/prescription')) return { prescriptions: rows };
    return null;
  });
});
afterEach(cleanup);

describe('doctor refill tab for a refill awaiting payment', () => {
  it('lists it with its badge, Deny and Cancel, and no Approve; it is not an active medication', async () => {
    await openRefills();
    expect(screen.getByText(copy.refillAwaitingPayment)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: copy.cancelPrescription })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /approve/i })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /active/i })).toHaveTextContent('Active (0)');
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('asks for confirmation, and dismissal sends nothing', async () => {
    fireEvent.click(await openRefills());
    expect(screen.getByRole('dialog')).toHaveTextContent(copy.denyConfirmDescription);
    expect(screen.getByRole('dialog')).toHaveTextContent('test-med');
    fireEvent.click(screen.getByRole('button', { name: copy.denyDismiss }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.post).not.toHaveBeenCalled();
    expect(screen.getByText(copy.refillAwaitingPayment)).toBeInTheDocument();
  });

  it('denies through the pharmacy route and removes only a server-confirmed denial', async () => {
    mocks.post.mockResolvedValue({ status: 'DISPENSED', prescriptionId: 'test-rx' });
    await confirmDenial();
    await waitFor(() => expect(screen.queryByText(copy.refillAwaitingPayment)).not.toBeInTheDocument());
    expect(mocks.post).toHaveBeenCalledExactlyOnceWith(pharmacyRoutes.denyRefill, { prescriptionId: 'test-rx' });
    expect(pharmacyRoutes.denyRefill).toBe('/pharmacy/deny-refill');
    expect(mocks.put).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith({ title: copy.deniedTitle, description: copy.deniedTemplate.replace('{medication}', 'test-med') });
    expect(screen.getByRole('tab', { name: /active/i })).toHaveTextContent('Active (0)');
  });

  it.each([403, 409])('keeps the request after a %i refusal and shows the safe reason', async status => {
    const reason = 'Payment for this refill has started. Cancel the prescription instead.';
    mocks.post.mockRejectedValue(new HttpResponseError(reason, status, reason));
    await confirmDenial();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ variant: 'destructive', title: copy.denyRejectedTitle, description: reason }));
    expect(screen.getByText(copy.refillAwaitingPayment)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: copy.denyRefill })).toBeEnabled();
  });

  it.each([[403, '403 Forbidden'], [409, 'API Error: 409']])('never shows a raw %i code', async (status, message) => {
    mocks.post.mockRejectedValue(new HttpResponseError(message, status));
    await confirmDenial();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ variant: 'destructive', title: copy.denyRejectedTitle, description: copy.denyRejectedDescription }));
  });

  it.each([
    ['an outcome the client could not confirm', new MutationOutcomeUnknownError()],
    ['a server failure', new Error('API Error: 500')],
    ['an answer for another prescription', { status: 'DISPENSED', prescriptionId: 'test-other' }],
    ['an answer with another status', { status: 'CANCELLED', prescriptionId: 'test-rx' }],
  ])('keeps %s visible and blocks another action', async (_name, outcome) => {
    if (outcome instanceof Error) mocks.post.mockRejectedValue(outcome); else mocks.post.mockResolvedValue(outcome);
    await confirmDenial();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ variant: 'destructive', title: copy.denyUnconfirmedTitle, description: copy.denyUnconfirmedDescription }));
    expect(screen.getByText(copy.refillAwaitingPayment)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: copy.denyRefill })).toBeDisabled();
    expect(screen.getByRole('button', { name: copy.cancelPrescription })).toBeDisabled();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('can still cancel the whole prescription', async () => {
    mocks.put.mockResolvedValue({ status: 'CANCELLED', prescriptionId: 'test-rx' });
    await openRefills();
    fireEvent.click(screen.getByRole('button', { name: copy.cancelPrescription }));
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: copy.cancelConfirm })); });
    await waitFor(() => expect(screen.queryByText(copy.refillAwaitingPayment)).not.toBeInTheDocument());
    expect(mocks.put).toHaveBeenCalledExactlyOnceWith('/prescriptions/test-rx/cancel', {});
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe('patients listed from prescriptions', () => {
  it('lists a patient who has only a prescription, with the refill count', async () => {
    bookings = [];
    rows = [{ ...pendingRefill, patientName: 'Rx Only Patient' }];
    render(<MemoryRouter><Prescriptions /></MemoryRouter>);
    expect(await screen.findByText('Rx Only Patient')).toBeInTheDocument();
    expect(screen.getByText('1 Refill Req')).toBeInTheDocument();
  });

  it('uses a neutral name when the prescription carries none, and does not duplicate an appointment patient', async () => {
    rows = [pendingRefill, { ...pendingRefill, prescriptionId: 'test-rx-2', patientId: 'test-other' }];
    render(<MemoryRouter><Prescriptions /></MemoryRouter>);
    expect(await screen.findByText(copy.patientUnknown)).toBeInTheDocument();
    expect(screen.getAllByText('Test Patient')).toHaveLength(1);
  });
});

describe('a patient whose name could not be read', () => {
  it.each([['no name', undefined], ['an undecrypted name', 'phi:kms:abc']])('with %s: labelled, and no new prescription can be signed', async (_case, patientName) => {
    bookings = [];
    rows = [{ ...pendingRefill, patientName }];
    await openRefills(copy.patientUnknown);
    expect(document.body).not.toHaveTextContent('phi:');
    expect(screen.getByRole('button', { name: /new prescription/i })).toBeDisabled();
    expect(screen.getByText(copy.patientUnknownPrescribe)).toBeInTheDocument();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('takes a readable name from a prescription when the booking has only an unreadable one', async () => {
    bookings = [{ patientId: 'test-patient', patientName: 'phi:kms:abc', date: '2026-01-01' }];
    rows = [{ ...pendingRefill, patientName: 'Test Patient' }];
    await openRefills('Test Patient');
    expect(screen.getByRole('button', { name: /new prescription/i })).toBeEnabled();
  });
});
