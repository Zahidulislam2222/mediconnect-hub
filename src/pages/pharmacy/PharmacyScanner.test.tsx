// The pickup page records a dispensing (POST /pharmacy/fulfill). It must send the code unchanged, ask first, show only
// what the service returned, and never claim a result it does not have.
import type * as ApiModule from '@/lib/api';
import type * as SecureStorageModule from '@/lib/secure-storage';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PharmacyScanner from '@/pages/pharmacy/PharmacyScanner';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';
import copy from '@/content/pickup-scan.json';

const mocks = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { post: mocks.post } }));
vi.mock('@/lib/secure-storage', async importOriginal => ({ ...await importOriginal<typeof SecureStorageModule>(), getUser: () => ({ name: 'Dr. Test' }) }));
vi.mock('@/hooks/use-sign-out', () => ({ useSignOut: () => vi.fn() }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const CODE = 'PICKUP-0a1b2c3d-aaaa-bbbb-cccc-0123456789ab';
const enter = (value: string) => {
  fireEvent.change(screen.getByRole('textbox', { name: copy.inputLabel }), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: copy.submit }));
};
const confirm = async () => fireEvent.click(await screen.findByRole('button', { name: copy.confirm }));

beforeEach(() => { mocks.post.mockReset(); render(<MemoryRouter><PharmacyScanner /></MemoryRouter>); });
afterEach(cleanup);

describe('recording a pickup', () => {
  it('asks before it records, and sends the code exactly as issued', async () => {
    mocks.post.mockResolvedValue({ prescription: { medication: 'Testamol', dosage: '5 mg', patientName: 'Pat Example', doctorName: 'Dr. Sample', dispensedAt: '2026-12-22T10:00:00Z', status: 'DISPENSED' } });
    enter(`  ${CODE} `);
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(copy.confirmDescription);
    expect(mocks.post).not.toHaveBeenCalled();
    await confirm();
    expect(await screen.findByText(copy.recordedTitle)).toBeVisible();
    expect(mocks.post.mock.calls).toEqual([['/pharmacy/fulfill', { token: CODE }]]);
    for (const text of ['Testamol', '5 mg', 'Pat Example', 'Dr. Sample']) expect(screen.getByText(text)).toBeVisible();
  });
  it('records nothing when the clinician declines', async () => {
    enter(CODE);
    fireEvent.click(await screen.findByRole('button', { name: copy.dismiss }));
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('says what the service did not return instead of filling it in', async () => {
    mocks.post.mockResolvedValue({ prescription: { medication: 'Testamol', status: 'DISPENSED' } });
    enter(CODE); await confirm();
    await screen.findByText('Testamol');
    expect(screen.getAllByText(copy.notRecorded)).toHaveLength(4);
  });
  it.each([
    [new HttpResponseError('x', 409, 'This prescription was already dispensed or changed.'), 'This prescription was already dispensed or changed.'],
    [new HttpResponseError('404_NOT_FOUND', 404), copy.rejected],
    [new MutationOutcomeUnknownError(), copy.unconfirmed],
  ])('announces a failure and shows no recorded result', async (error, message) => {
    mocks.post.mockRejectedValue(error);
    enter(CODE); await confirm();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(message));
    expect(screen.queryByText(copy.recordedTitle)).toBeNull();
  });
  it('does not claim success for an answer without a dispensed prescription', async () => {
    mocks.post.mockResolvedValue({ message: 'ok' });
    enter(CODE); await confirm();
    expect(await screen.findByRole('alert')).toHaveTextContent(copy.unconfirmed);
  });
  it('refuses text that is not a pickup code without calling the service', () => {
    enter('RX-2026-ABCD');
    expect(screen.getByRole('alert')).toHaveTextContent(copy.invalidCode);
    expect(screen.getByRole('textbox', { name: copy.inputLabel })).toHaveAttribute('aria-invalid', 'true');
    expect(mocks.post).not.toHaveBeenCalled();
  });
});
