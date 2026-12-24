// The confirmation step behind export and erasure calls a service route that does not exist yet (Phase 7 route check):
// the page must say so and must not ask for a password that can lead nowhere.
import type * as ApiModule from '@/lib/api';
import type * as SecureStorageModule from '@/lib/secure-storage';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import privacyNotices from '@/content/privacy-notices.json';
import Settings from '@/pages/Settings';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';
import { nativeMfaContent } from '@/lib/cognito-native-auth';

const mocks = vi.hoisted(() => ({ get: vi.fn(), remove: vi.fn(), toast: vi.fn(), signOut: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: async () => ({ userId: 'user-1' }), fetchAuthSession: async () => ({}), fetchUserAttributes: async () => ({}) }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, delete: mocks.remove } }));
vi.mock('@/lib/secure-storage', async importOriginal => ({ ...await importOriginal<typeof SecureStorageModule>(), getUser: () => ({ role: 'patient', name: 'Test Person' }) }));
vi.mock('@/hooks/use-sign-out', () => ({ useSignOut: () => mocks.signOut }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const stepUp = () => new HttpResponseError(nativeMfaContent.stepUpCode, 403, nativeMfaContent.stepUpCode, nativeMfaContent.stepUpCode);
async function open() {
  mocks.get.mockImplementation(async (path: string) => {
    if (path === '/me/export') throw stepUp();
    return { name: 'Test Person' };
  });
  mocks.remove.mockRejectedValue(stepUp());
  render(<MemoryRouter><Settings /></MemoryRouter>);
  return screen.findByRole('button', { name: /export/i });
}
const expectHonestAnswer = async () => {
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ variant: 'destructive', title: nativeMfaContent.unavailableTitle, description: nativeMfaContent.unavailableDescription }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByLabelText(nativeMfaContent.passwordLabel)).toBeNull();
  expect(mocks.signOut).not.toHaveBeenCalled();
};

beforeEach(() => { vi.stubGlobal('confirm', () => true); });
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it('explains an approved erasure that has to wait, and signs nobody out', async () => {
  await open();
  mocks.remove.mockResolvedValue({ status: 'REVIEW_REQUIRED', approved: true, requestId: 'request-1', retryAfterSeconds: 421 });
  fireEvent.click(screen.getByRole('button', { name: /delete/i }));
  // It stays on the page: a short notice would be gone long before the minutes are over.
  expect(await screen.findByText(privacyNotices.approvedWaitingTitle)).toBeInTheDocument();
  expect(screen.getByText(/in about 8 minutes/)).toHaveTextContent(/choose Delete My Account again/);
  expect(mocks.signOut).not.toHaveBeenCalled();
});
it.each([
  ['some steps are not finished', new MutationOutcomeUnknownError({ status: 503, code: 'ERASURE_INCOMPLETE' }), privacyNotices.erasureUnfinishedDescription],
  ['it is already running', new HttpResponseError('API Error: 409', 409), privacyNotices.erasureRunningDescription],
  ['no answer came in time', new MutationOutcomeUnknownError(), privacyNotices.erasureUnknownDescription],
])('does not say that a deletion failed when %s', async (_name, error, text) => {
  await open(); mocks.remove.mockRejectedValue(error);
  fireEvent.click(screen.getByRole('button', { name: /delete/i }));
  expect(await screen.findByText(text)).toBeInTheDocument();
  expect(mocks.toast).not.toHaveBeenCalled(); expect(mocks.signOut).not.toHaveBeenCalled();
  expect(mocks.remove).toHaveBeenCalledTimes(1);
});
it.each([
  ['had no answer', () => mocks.remove.mockRejectedValueOnce(new MutationOutcomeUnknownError())],
  ['was not finished', () => mocks.remove.mockRejectedValueOnce(new MutationOutcomeUnknownError({ status: 503, code: 'ERASURE_INCOMPLETE' }))],
  ['is still running', () => mocks.remove.mockRejectedValueOnce(new HttpResponseError('API Error: 409', 409))],
])('does not say after a refusal that nothing changed when an earlier deletion %s', async (_name, first) => {
  await open(); mocks.remove.mockRejectedValue(new HttpResponseError('API Error: 403', 403)); first();
  const button = screen.getByRole('button', { name: /delete/i });
  // Twice refused: the earlier deletion stays open as long as nothing settles it.
  for (const calls of [1, 2, 3]) {
    fireEvent.click(button);
    await waitFor(() => { expect(mocks.remove).toHaveBeenCalledTimes(calls); expect(button).toBeEnabled(); });
  }
  expect(screen.queryByText(privacyNotices.erasureRefusedDescription)).toBeNull();
  expect(screen.getByText(privacyNotices.erasureRefusedInDoubtDescription)).toBeInTheDocument();
});
it('says that nothing changed when the only deletion was refused', async () => {
  await open(); mocks.remove.mockRejectedValue(new HttpResponseError('API Error: 403', 403));
  fireEvent.click(screen.getByRole('button', { name: /delete/i }));
  expect(await screen.findByText(privacyNotices.erasureRefusedDescription)).toBeInTheDocument();
});
it('sends one deletion while the first is running', async () => {
  await open(); mocks.remove.mockReturnValue(new Promise(() => {}));
  const button = screen.getByRole('button', { name: /delete/i });
  fireEvent.click(button); fireEvent.click(button);
  expect(mocks.remove).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(button).toBeDisabled());
});
const request = { requestId: 'request-1', state: 'REVIEW_REQUIRED' };
const approval = (minutesAgo: number, changes = {}) => ({ requestId: 'request-1', decision: 'APPROVED', reviewedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), ...changes });
it.each([
  ['approved a moment ago', { erasure: request, erasureApproval: approval(3) }, privacyNotices.approvedWaitingTitle],
  ['approved long ago', { erasure: request, erasureApproval: approval(60) }, privacyNotices.approvedReadyTitle],
  ['stopped half-way', { erasure: { ...request, state: 'RETRY_REQUIRED' }, erasureApproval: approval(60) }, privacyNotices.erasureUnfinishedTitle],
  ['finished', { erasure: { ...request, state: 'COMPLETED' }, status: 'ERASED_WITH_RETENTION' }, privacyNotices.erasureCompletedTitle],
  ['refused or for another request', { erasure: request, erasureApproval: approval(3, { decision: 'REJECTED' }) }, null],
  ['on legal hold', { erasure: request, erasureApproval: approval(3), legalHold: true }, null],
])('shows after a reload that the erasure is %s', async (_name, profile, title) => {
  mocks.get.mockImplementation(async () => ({ name: 'Test Person', ...profile }));
  render(<MemoryRouter><Settings /></MemoryRouter>);
  await screen.findByDisplayValue('Test Person');
  if (title) expect(await screen.findByText(title)).toBeInTheDocument();
  else expect(screen.queryByText(/^Erasure (approved|started)/)).toBeNull();
});

describe('an action that needs the missing confirmation step', () => {
  it('says so for an export', async () => {
    fireEvent.click(await open());
    await expectHonestAnswer();
  });
  it('says so for a patient erasure', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: /delete/i }));
    await expectHonestAnswer();
  });
});
