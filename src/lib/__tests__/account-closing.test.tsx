// A patient whose account is being erased gets 403 { code: 'ACCOUNT_CLOSING', error } for a profile change or an identity
// check: the page shows the text and signs the person out, and the sign-in page says why. A suspended account stays signed in.
import type * as ApiModule from '@/lib/api';
import type * as IdentityVerificationModule from '@/components/auth/IdentityVerification';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Auth from '@/pages/Auth';
import Settings from '@/pages/Settings';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';
import { signInContent } from '@/lib/sign-in-recovery';
import { sessionAccess } from '@/lib/session-identity';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), toast: vi.fn(), signOut: vi.fn(), signedIn: true }));
vi.mock('aws-amplify/auth', () => ({
  getCurrentUser: async () => { if (!mocks.signedIn) throw Object.assign(new Error('none'), { name: 'UserUnAuthenticatedException' }); return { userId: 'patient-1' }; },
  fetchAuthSession: async () => mocks.signedIn ? { tokens: { idToken: { toString: () => 'test-token', payload: { sub: 'patient-1', email: 'p@example.test', 'cognito:groups': ['patient'] } } } } : {},
  fetchUserAttributes: async () => ({ sub: 'patient-1' }), signOut: mocks.signOut, signIn: vi.fn(), signUp: vi.fn(), confirmSignUp: vi.fn(), confirmSignIn: vi.fn(),
  resetPassword: vi.fn(), confirmResetPassword: vi.fn(), resendSignUpCode: vi.fn() }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post, put: mocks.put } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/PublicHeader', () => ({ PublicHeader: () => null }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
// The real card, plus a button that stands for a finished form: this environment cannot scale photos.
vi.mock('@/components/auth/IdentityVerification', async importOriginal => { const { IdentityVerification: Card } = await importOriginal<typeof IdentityVerificationModule>();
  return { IdentityVerification: (props: React.ComponentProps<typeof Card>) => <><Card {...props} /><button type="button" onClick={props.handleSubmitIdentity}>Test identity check</button></> }; });

const TEXT = 'Service text: this account is being closed.';
const closing = () => new HttpResponseError(TEXT, 403, TEXT, 'ACCOUNT_CLOSING');
const suspended = () => new HttpResponseError('ACCOUNT_SUSPENDED', 403, 'ACCOUNT_SUSPENDED', 'ACCOUNT_SUSPENDED', 'Service text: suspended.');
const notice = sessionAccess.refusals['account-closing'];
const open = (path: string) => render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/auth" element={<Auth />} /><Route path="/settings" element={<Settings />} /></Routes></MemoryRouter>);
const toasted = (description: string) => waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive', description })));
beforeEach(() => {
  mocks.signedIn = true;
  mocks.signOut.mockImplementation(async () => { mocks.signedIn = false; });
  mocks.get.mockResolvedValue({ patientId: 'patient-1', name: 'Test Person', email: 'p@example.test', role: 'patient', isIdentityVerified: false });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('signs out after a refused profile change and explains it on the sign-in page', async () => {
  mocks.put.mockRejectedValue(closing());
  open('/settings');
  fireEvent.click(await screen.findByRole('button', { name: 'Save Changes' }));
  await toasted(TEXT);
  expect(await screen.findByText(notice.title)).toBeInTheDocument();
  expect(screen.getByText(notice.description)).toBeInTheDocument();
  expect(mocks.signOut).toHaveBeenCalled();
});
it('signs out after a refused identity check and shows the sign-in page with the reason', async () => {
  mocks.post.mockRejectedValue(closing());
  open('/auth');
  fireEvent.click(await screen.findByRole('button', { name: 'Test identity check' }));
  await toasted(TEXT);
  expect(await screen.findByText(notice.title)).toBeInTheDocument();
  expect(mocks.signOut).toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Test identity check' })).toBeNull();
});
it('keeps a suspended person signed in and shows the message at the identity check', async () => {
  mocks.post.mockRejectedValue(suspended());
  open('/auth');
  fireEvent.click(await screen.findByRole('button', { name: 'Test identity check' }));
  await toasted('Service text: suspended.');
  expect(mocks.signOut).not.toHaveBeenCalled();
  expect(screen.queryByText(notice.title)).toBeNull();
});
it('does not call an identity check without an answer failed, and finds a result that came later', async () => {
  mocks.post.mockRejectedValue(new MutationOutcomeUnknownError());
  open('/auth');
  fireEvent.click(await screen.findByRole('button', { name: 'Test identity check' }));
  expect(await screen.findByText(signInContent.identityUnknownDescription)).toBeInTheDocument();
  expect(screen.queryByText(/Verification Failed/)).toBeNull();
  expect(JSON.stringify(mocks.toast.mock.calls)).not.toMatch(/System Error|unavailable/);
  fireEvent.click(screen.getByRole('button', { name: signInContent.identityCheckResult }));
  expect(await screen.findByText(signInContent.identityStillUnknown)).toBeInTheDocument();
  mocks.get.mockResolvedValue({ patientId: 'patient-1', name: 'Test Person', email: 'p@example.test', role: 'patient', isIdentityVerified: true });
  fireEvent.click(screen.getByRole('button', { name: signInContent.identityCheckResult }));
  expect(await screen.findByText(/Identity Verified/i)).toBeInTheDocument();
  expect(mocks.post).toHaveBeenCalledTimes(1);
});
it('says that the identity check was tried too often', async () => {
  mocks.post.mockRejectedValue(new HttpResponseError('Service text: try again in an hour.', 429, 'Service text: try again in an hour.'));
  open('/auth');
  fireEvent.click(await screen.findByRole('button', { name: 'Test identity check' }));
  await toasted('Service text: try again in an hour.');
  expect(mocks.signOut).not.toHaveBeenCalled();
});
