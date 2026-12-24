// Batch 2 F-e: refills are ordered on purpose, and the doctor learns why a prescription was not signed.
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import copy from '@/content/pharmacy';
import { controlLabels } from '@/lib/control-labels';
import Prescriptions from '@/pages/Prescriptions';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), toast: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post, put: mocks.put } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'test-doctor' }), fetchAuthSession: async () => ({}), signOut: async () => {} }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

async function open() {
  render(<MemoryRouter><Prescriptions /></MemoryRouter>);
  fireEvent.click(await screen.findByText('Test Patient'));
  fireEvent.click(await screen.findByRole('button', { name: /new prescription|prescribe/i }));
  fireEvent.change(screen.getByPlaceholderText('e.g. Amoxicillin'), { target: { value: 'Examplomycin' } });
  fireEvent.change(screen.getByPlaceholderText('e.g. 500mg'), { target: { value: '5mg' } });
}
const refills = () => screen.getByLabelText(copy.refillsAllowed);
const sign = () => screen.getByRole('button', { name: /Sign & Issue/ });
beforeEach(() => {
  mocks.get.mockImplementation(async (path: string) => path.startsWith('/register-doctor') ? { name: 'Test Doctor' }
    : path.startsWith('/appointments') ? { existingBookings: [{ patientId: 'test-patient', patientName: 'Test Patient', date: '2026-01-01' }] } : { prescriptions: [] });
  mocks.post.mockResolvedValue({ prescriptionId: 'rx-1' });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('refills', () => {
  it('are none unless the doctor orders them', async () => {
    await open(); expect(refills()).toHaveValue(0); fireEvent.click(sign());
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/prescription', expect.objectContaining({ refills: 0 })));
  });
  it('are sent as the number ordered', async () => {
    await open(); fireEvent.change(refills(), { target: { value: '12' } }); fireEvent.click(sign());
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/prescription', expect.objectContaining({ refills: 12 })));
  });
  it.each(['13', '1.5', '-1', ''])('%s is not sent', async value => {
    await open(); fireEvent.change(refills(), { target: { value } }); fireEvent.click(sign());
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: copy.refillsInvalidTitle })));
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe('a form that was not sent', () => {
  it('is empty for the next patient', async () => {
    mocks.get.mockImplementation(async (path: string) => path.startsWith('/register-doctor') ? { name: 'Test Doctor' }
      : path.startsWith('/appointments') ? { existingBookings: ['Test Patient', 'Other Patient'].map(patientName => ({ patientId: patientName, patientName, date: '2026-01-01' })) } : { prescriptions: [] });
    await open(); fireEvent.change(refills(), { target: { value: '3' } });
    fireEvent.change(screen.getByPlaceholderText(/Take twice daily/), { target: { value: 'With food' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(await screen.findByRole('button', { name: controlLabels.backToPatients }));
    fireEvent.click(await screen.findByText('Other Patient'));
    fireEvent.click(await screen.findByRole('button', { name: /new prescription/i }));
    expect(screen.getByPlaceholderText('e.g. Amoxicillin')).toHaveValue('');
    expect(screen.getByPlaceholderText('e.g. 500mg')).toHaveValue('');
    expect(screen.getByPlaceholderText(/Take twice daily/)).toHaveValue('');
    expect(refills()).toHaveValue(0);
  });
  it('cannot be left while it is being signed, so a late answer never reaches another patient', async () => {
    let finish!: (value: unknown) => void;
    mocks.post.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await open(); fireEvent.click(sign());
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    finish({ prescriptionId: 'rx-1' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('a prescription that was not signed', () => {
  it.each([
    ['another doctor\'s patient', new HttpResponseError('Only an approved doctor who treats this patient can prescribe.', 403, 'Only an approved doctor who treats this patient can prescribe.'), /Only an approved doctor/],
    ['a safety check that could not run', new MutationOutcomeUnknownError({ status: 503, code: 'A safety check could not run, so nothing was signed.', error: 'A safety check could not run, so nothing was signed.' }), /A safety check could not run/],
    ['an allergy', new HttpResponseError('Patient allergy conflict detected', 409, 'Patient allergy conflict detected', undefined, 'Documented allergy.'), /CRITICAL SAFETY ALERT.*Documented allergy\./],
  ])('because of %s says so and can be corrected', async (_label, error, text) => {
    mocks.post.mockRejectedValueOnce(error); await open(); fireEvent.click(sign());
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    await waitFor(() => expect(sign()).toBeEnabled());
  });
  it('for certain is not sent twice, and closing reads the list again', async () => {
    mocks.post.mockRejectedValueOnce(new MutationOutcomeUnknownError({ status: 500, error: 'The prescription request failed' })); await open(); fireEvent.click(sign());
    expect(await screen.findByRole('alert')).toHaveTextContent(copy.signUnconfirmedDescription);
    expect(sign()).toBeDisabled();
    const reads = mocks.get.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(mocks.get.mock.calls.length).toBeGreaterThan(reads));
  });
});
