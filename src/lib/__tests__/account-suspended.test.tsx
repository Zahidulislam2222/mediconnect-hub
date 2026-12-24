// Batch 3 G15 (D-37): the services refuse a suspended patient with 403 { error: 'ACCOUNT_SUSPENDED', message }. The page
// shows that message and leads nowhere else, least of all to identity verification.
import type * as ApiModule from '@/lib/api';
import type * as SecureStorageModule from '@/lib/secure-storage';
import type * as ReactRouterDomModule from 'react-router-dom';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import HealthRecords from '@/pages/HealthRecords';
import Settings from '@/pages/Settings';
import { HttpResponseError, rejectionReason } from '@/lib/api';
import accountTexts from '@/content/account-state.json';
import { accountStateText } from '@/lib/account-state';
import { bookingRefusal } from '@/lib/booking-refusal';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), toast: vi.fn(), navigate: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'patient-1' }), signOut: vi.fn(),
  fetchAuthSession: async () => ({ tokens: { idToken: { toString: () => 'test-token', payload: {} } } }), fetchUserAttributes: async () => ({ sub: 'patient-1' }) }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post, put: mocks.put } }));
vi.mock('@/lib/secure-storage', async importOriginal => ({ ...await importOriginal<typeof SecureStorageModule>(), getUser: () => ({ id: 'patient-1', role: 'patient', name: 'Test Person' }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('react-router-dom', async importOriginal => ({ ...await importOriginal<typeof ReactRouterDomModule>(), useNavigate: () => mocks.navigate }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const MESSAGE = 'Service text: this account is suspended. Contact support.';
const suspended = () => new HttpResponseError('ACCOUNT_SUSPENDED', 403, 'ACCOUNT_SUSPENDED', undefined, MESSAGE);
const shown = () => waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive', description: MESSAGE })));

it('never gives a page the bare code as the reason', () => {
  expect(rejectionReason(suspended())).toBe(MESSAGE);
  expect(rejectionReason(new HttpResponseError('SOME_CODE', 409, 'SOME_CODE'))).toBeUndefined();
  expect(rejectionReason(new HttpResponseError('A sentence.', 409, 'A sentence.'))).toBe('A sentence.');
});
it('explains an account state for which the service sent only the code', () => {
  const imaging = new HttpResponseError('403 Forbidden', 403, undefined, 'ACCOUNT_SUSPENDED');
  expect(accountStateText(imaging)).toBe(accountTexts.ACCOUNT_SUSPENDED);
  expect(accountStateText(new HttpResponseError('403 Forbidden', 403, undefined, 'OTHER_CODE'))).toBeUndefined();
});
it('closes the booking form with the message, because another try cannot help', () => {
  expect(bookingRefusal(suspended())).toEqual({ outcome: 'final', code: 'ACCOUNT_SUSPENDED', message: MESSAGE });
});
it('is shown when the profile is saved', async () => {
  mocks.get.mockResolvedValue({ patientId: 'patient-1', name: 'Test Person' });
  mocks.put.mockRejectedValue(suspended());
  render(<MemoryRouter><Settings /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Save Changes' }));
  await shown();
  expect(mocks.navigate).not.toHaveBeenCalled();
});
it('is shown when a document is uploaded', async () => {
  mocks.get.mockResolvedValue({ patientId: 'patient-1', name: 'Test Person' });
  mocks.post.mockImplementation(async (_path: string, body: { action?: string }) => {
    if (body.action === 'request_upload') throw suspended();
    return [];
  });
  const { container } = render(<MemoryRouter><HealthRecords /></MemoryRouter>);
  const input = await waitFor(() => { const found = container.querySelector<HTMLInputElement>('input[type="file"]:not([accept])'); expect(found).not.toBeNull(); return found!; });
  fireEvent.change(input, { target: { files: [new File(['synthetic'], 'note.pdf', { type: 'application/pdf' })] } });
  await shown();
  expect(mocks.navigate).not.toHaveBeenCalled();
});
