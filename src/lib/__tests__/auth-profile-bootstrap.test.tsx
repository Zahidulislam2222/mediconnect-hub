import type * as SecureStorageModule from '@/lib/secure-storage';
import { SESSION_CLEARED_EVENT } from '@/lib/secure-storage';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type * as RouterModule from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Auth from '@/pages/Auth';
import { getPendingAcceptance, recordTermsAcceptance } from '@/lib/consent';
import { getSignedInClient, rememberSignedInClient } from '@/lib/signed-in-client';
import { sessionAccess } from '@/lib/session-identity';
import { birthDateContent } from '@/lib/birth-date';

const mocks = vi.hoisted(() => ({
  get: vi.fn(), post: vi.fn(), currentUser: vi.fn(), signIn: vi.fn(), fetchSession: vi.fn(),
  setUser: vi.fn(), navigate: vi.fn(), toast: vi.fn(), signOut: vi.fn(), configure: vi.fn(), confirmSignIn: vi.fn(), amplify: { config: {} as unknown, signedOutWith: [] as unknown[] },
  HttpResponseError: class extends Error {
    constructor(message: string, readonly status: number) { super(message); }
  },
  TransientError: class extends Error {},
}));
vi.mock('react-router-dom', async importOriginal => ({
  ...await importOriginal<typeof RouterModule>(), useNavigate: () => mocks.navigate,
}));
vi.mock('aws-amplify', () => ({ Amplify: {
  configure: (config: unknown) => { mocks.configure(config); mocks.amplify.config = config; },
  getConfig: () => mocks.amplify.config,
} }));
vi.mock('aws-amplify/auth', () => ({
  signIn: mocks.signIn, getCurrentUser: mocks.currentUser, fetchAuthSession: mocks.fetchSession,
  signOut: mocks.signOut, signUp: vi.fn(), confirmSignUp: vi.fn(), confirmSignIn: mocks.confirmSignIn,
  resetPassword: vi.fn(), confirmResetPassword: vi.fn(),
}));
vi.mock('@/lib/api', () => ({
  api: { get: mocks.get, post: mocks.post }, HttpResponseError: mocks.HttpResponseError, MutationOutcomeUnknownError: class extends Error {}, isRejection: () => false, rejectionReason: () => undefined,
  isTransientFailure: (error: unknown) => error instanceof mocks.TransientError,
}));
vi.mock('@/config/session-recovery.json', () => ({ default: { profileReadRetryDelaysMs: [0] } }));
vi.mock('@/lib/secure-storage', async importOriginal => ({ ...await importOriginal<typeof SecureStorageModule>(),
  setUser: mocks.setUser, getUser: () => null, markAuthenticated: vi.fn(),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/config/env', () => ({ publicEnv: () => '', isStaticShowcaseBuild: false, isProductionBuild: true }));
vi.mock('@/aws-config', () => ({ getRegionalResources: () => ({}), getAwsConfig: () => ({ test: 'portal client' }) }));
vi.mock('@/components/PublicHeader', () => ({ PublicHeader: () => null }));
vi.mock('@/components/auth/LoginCard', () => ({
  LoginCard: ({ handleLogin, setUserType }: { handleLogin: React.FormEventHandler; setUserType: (value: 'patient' | 'provider') => void }) =>
    <form aria-label="Test sign-in" onSubmit={handleLogin}><button type="submit">Submit test sign-in</button>
      <button type="button" onClick={() => setUserType('provider')}>Test switch to provider</button></form>,
}));
vi.mock('@/components/auth/FirstPassword', () => ({ FirstPassword: ({ value, onChange, onSubmit }: { value: string; onChange: (value: string) => void; onSubmit: () => void }) =>
  <form aria-label="Test first password" onSubmit={event => { event.preventDefault(); onSubmit(); }}><input aria-label="Test new password" value={value} onChange={event => onChange(event.target.value)} /></form> }));
vi.mock('@/components/auth/SignupCard', () => ({ SignupCard: () => null }));
vi.mock('@/components/auth/ConfirmSignup', () => ({ ConfirmSignup: () => null }));
vi.mock('@/components/auth/MfaManager', () => ({
  MfaManager: ({ handleMfaVerifyCode }: { handleMfaVerifyCode: () => void }) =>
    <button type="button" onClick={handleMfaVerifyCode}>Test verify code</button>,
}));
vi.mock('@/components/auth/PasswordReset', () => ({ PasswordReset: () => null }));
vi.mock('@/components/auth/IdentityVerification', () => ({
  IdentityVerification: ({ gender, setGender, verificationStatus, handleSubmitIdentity }: { gender: string; setGender: (value: string) => void; verificationStatus: string; handleSubmitIdentity: () => void }) =>
    <div><p>Test identity step: {gender}, {verificationStatus}</p><button type="button" onClick={() => setGender('male')}>Test choose</button>
      <button type="button" onClick={handleSubmitIdentity}>Test send pictures</button></div>,
}));
vi.mock('@/components/auth/CredentialUpload', () => ({ CredentialUpload: () => null }));

const TEST_EMAIL = 'test-user@example.test';
/** What Amplify's getCurrentUser rejects with when no session is stored. */
const noSession = (message = 'TEST_NO_SESSION') => Object.assign(new Error(message), { name: 'UserUnAuthenticatedException' });
const OWN_PROFILE = { patientId: 'test-user', doctorId: 'test-user',
  name: 'Test person', email: 'test-user@example.test', isIdentityVerified: true, verificationStatus: 'APPROVED' };

function signedInAs(role: 'patient' | 'doctor') {
  mocks.fetchSession.mockResolvedValue({ tokens: { idToken: {
    payload: { sub: 'test-user', email: TEST_EMAIL, name: 'Test person', 'cognito:groups': [role], exp: Math.floor(Date.now() / 1000) + 60 },
    toString: () => 'test-token',
  } } });
}

/** A session already present when the page opens (reload): the mount-time check handles it. */
async function openWithSession(role: 'patient' | 'doctor') {
  mocks.currentUser.mockResolvedValue({ userId: 'test-user' });
  signedInAs(role);
  render(<MemoryRouter><Auth /></MemoryRouter>);
  await waitFor(() => expect(mocks.get).toHaveBeenCalled());
}

/** Submits sign-in and returns once the own-profile read has started (it may still be pending). */
async function loginPending(role: 'patient' | 'doctor') {
  mocks.currentUser.mockRejectedValueOnce(noSession('TEST_NO_INITIAL_SESSION')).mockRejectedValueOnce(noSession('TEST_NO_SESSION'))
    .mockResolvedValue({ userId: 'test-user' });
  signedInAs(role);
  const view = render(<MemoryRouter><Auth /></MemoryRouter>);
  fireEvent.submit(await screen.findByRole('form', { name: 'Test sign-in' }));
  await waitFor(() => expect(mocks.get).toHaveBeenCalled());
  return view;
}

async function login(role: 'patient' | 'doctor', leftoverSession = false) {
  // First read: the mount-time session check; second: the Sign In handler's leftover-session check.
  mocks.currentUser.mockRejectedValueOnce(noSession('TEST_NO_INITIAL_SESSION'));
  if (leftoverSession) mocks.currentUser.mockResolvedValueOnce({ userId: 'test-user' });
  else mocks.currentUser.mockRejectedValueOnce(noSession('TEST_NO_SESSION'));
  mocks.currentUser.mockResolvedValue({ userId: 'test-user' });
  mocks.fetchSession.mockResolvedValue({ tokens: { idToken: {
    payload: { sub: 'test-user', email: 'test-user@example.test', name: 'Test person', 'cognito:groups': [role] },
    toString: () => 'test-token',
  } } });
  render(<MemoryRouter><Auth /></MemoryRouter>);
  fireEvent.submit(await screen.findByRole('form', { name: 'Test sign-in' }));
  await waitFor(() => expect(mocks.get).toHaveBeenCalled());
  await waitFor(() => expect(mocks.toast.mock.calls.length + mocks.navigate.mock.calls.length + mocks.signOut.mock.calls.length).toBeGreaterThan(0));
}

describe.each(['patient', 'doctor'] as const)('Profile bootstrap for %s', role => {
  beforeEach(() => {
    vi.clearAllMocks(); mocks.get.mockReset(); mocks.post.mockReset(); mocks.currentUser.mockReset();
    localStorage.clear(); recordTermsAcceptance(TEST_EMAIL);
    mocks.signIn.mockResolvedValue({ isSignedIn: true, nextStep: { signInStep: 'DONE' } });
    mocks.amplify.signedOutWith = [];
    mocks.signOut.mockImplementation(async () => { mocks.amplify.signedOutWith.push(mocks.amplify.config); });
    mocks.post.mockResolvedValue({ profile: { patientId: 'test-user', doctorId: 'test-user',
      name: 'Test person', email: 'test-user@example.test', isIdentityVerified: true, verificationStatus: 'APPROVED' } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it.each([401, 403, 410, 429])('does not register after HTTP %s', async status => {
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('TEST_PROFILE_READ_FAILED', status));
    await login(role);
    expect(mocks.post).not.toHaveBeenCalled(); expect(mocks.setUser).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it('says at the first sign-in after a reload that a date of birth typed at sign-up is not saved', async () => {
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('TEST_NOT_FOUND', 404));
    const cleared = vi.fn(); window.addEventListener(SESSION_CLEARED_EVENT, cleared);
    await login(role); await waitFor(() => expect(mocks.setUser).toHaveBeenCalled());
    window.removeEventListener(SESSION_CLEARED_EVENT, cleared);
    expect(mocks.post).toHaveBeenCalledTimes(1);
    // Clearing takes every notice off the screen, so this one has to come after it.
    if (role === 'patient') expect(mocks.toast.mock.invocationCallOrder.at(-1)).toBeGreaterThan(cleared.mock.invocationCallOrder.at(-1)!);
    const said = mocks.toast.mock.calls.filter(([message]) => message.title === birthDateContent.notKeptTitle);
    expect(said).toHaveLength(role === 'patient' ? 1 : 0);
  });
  it('a fresh sign-in ends a finished sign-up and what was left of it', async () => {
    mocks.get.mockResolvedValue(OWN_PROFILE);
    expect(getPendingAcceptance(TEST_EMAIL)).not.toBeNull();
    await login(role);
    await waitFor(() => expect(mocks.setUser).toHaveBeenCalled());
    expect(getPendingAcceptance(TEST_EMAIL)).toBeNull();
  });
  it('does not register after a 5xx, timeout or transport failure (all arrive as transient)', async () => {
    mocks.get.mockRejectedValue(new mocks.TransientError('TEST_NETWORK_FAILURE'));
    await login(role); expect(mocks.post).not.toHaveBeenCalled(); expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it.each([{}, { error: 'TEST_INVALID_BODY' }, { patientId: 'other-user', doctorId: 'other-user' }])(
    'rejects malformed or foreign profiles without registration', async profile => {
      mocks.get.mockResolvedValue(profile);
      await login(role); expect(mocks.post).not.toHaveBeenCalled(); expect(mocks.setUser).not.toHaveBeenCalled();
      expect(mocks.navigate).not.toHaveBeenCalled();
    });
  it('registers after explicit404 with fresh login and recorded consent', async () => {
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('TEST_NOT_FOUND', 404));
    await login(role);
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post.mock.calls[0][0]).toBe(role === 'patient' ? '/register-patient' : '/register-doctor');
    // The stored record names its account; only the acceptance itself is sent.
    expect(Object.keys(mocks.post.mock.calls[0][1].consentDetails).sort()).toEqual(['agreedToTerms', 'policyVersion', 'timestamp']);
    expect(mocks.navigate).toHaveBeenCalledWith(role === 'patient' ? '/patient-dashboard' : '/doctor-dashboard');
  });
  it('reads the existing own profile without registering', async () => {
    mocks.get.mockResolvedValue({ patientId: 'test-user', doctorId: 'test-user',
      name: 'Test person', email: 'test-user@example.test', isIdentityVerified: true, verificationStatus: 'APPROVED' });
    await login(role); expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith(role === 'patient' ? '/patient-dashboard' : '/doctor-dashboard');
    // T8-90: the marker names the app client used (the patient tab here), so a reload finds the session.
    expect(getSignedInClient()).toEqual({ kind: 'patient', region: 'US' });
  });
  it('does not register a missing profile without current consent', async () => {
    localStorage.removeItem('pending_consent');
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('TEST_NOT_FOUND', 404));
    await login(role);
    expect(mocks.post).not.toHaveBeenCalled(); expect(mocks.setUser).not.toHaveBeenCalled();
  });
  it('re-reads the own profile after a registration conflict', async () => {
    mocks.get.mockRejectedValueOnce(new mocks.HttpResponseError('TEST_NOT_FOUND', 404))
      .mockResolvedValue({ patientId: 'test-user', doctorId: 'test-user', isIdentityVerified: true, verificationStatus: 'APPROVED' });
    mocks.post.mockRejectedValue(new mocks.HttpResponseError('TEST_CONFLICT', 409));
    await login(role);
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expect(mocks.navigate).toHaveBeenCalledWith(role === 'patient' ? '/patient-dashboard' : '/doctor-dashboard');
  });
  it('rejects a foreign profile after a registration conflict', async () => {
    mocks.get.mockRejectedValueOnce(new mocks.HttpResponseError('TEST_NOT_FOUND', 404))
      .mockResolvedValue({ patientId: 'other-user', doctorId: 'other-user' });
    mocks.post.mockRejectedValue(new mocks.HttpResponseError('TEST_CONFLICT', 409));
    await login(role);
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expect(mocks.setUser).not.toHaveBeenCalled(); expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it('rejects an invalid registration response and preserves pending consent', async () => {
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('TEST_NOT_FOUND', 404));
    mocks.post.mockResolvedValue({ profile: { patientId: 'other-user', doctorId: 'other-user' } });
    await login(role);
    expect(mocks.setUser).not.toHaveBeenCalled(); expect(mocks.navigate).not.toHaveBeenCalled();
    expect(localStorage.getItem('pending_consent')).not.toBeNull();
  });
  // T8-34: a cold-starting service gets one bounded retry, then a clear message; the session never lingers.
  it('retries a transient own-profile failure and completes sign-in', async () => {
    mocks.get.mockRejectedValueOnce(new mocks.TransientError('TEST_TIMEOUT')).mockResolvedValue(OWN_PROFILE);
    await login(role);
    expect(mocks.get).toHaveBeenCalledTimes(2); expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith(role === 'patient' ? '/patient-dashboard' : '/doctor-dashboard');
  });
  it('signs out with a service-starting message when the service stays unavailable', async () => {
    mocks.get.mockRejectedValue(new mocks.TransientError('TEST_TIMEOUT'));
    await login(role);
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expect(mocks.post).not.toHaveBeenCalled(); expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.setUser).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Service is starting' }));
  });
  it('signs out with a not-completed message after a definite profile refusal', async () => {
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('TEST_FORBIDDEN', 403));
    await login(role);
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Sign-in not completed' }));
    expect(getSignedInClient()).toBeNull();
  });
  // T8-32: no session is kept for the terms dialog; the acceptance is bound to the account that needed it.
  it('signs out and asks for terms when this account has none', async () => {
    localStorage.removeItem('pending_consent');
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('TEST_NOT_FOUND', 404));
    await login(role);
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    expect(mocks.post).not.toHaveBeenCalled(); expect(mocks.setUser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(getPendingAcceptance(TEST_EMAIL)?.agreedToTerms).toBe(true);
    expect(mocks.signIn).toHaveBeenCalledTimes(1); expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Terms accepted' }));
    expect(dialog).toBeDefined();
  });
  it('forgets whoever used this page before, just before the new person is stored', async () => {
    const cleared = vi.fn(); window.addEventListener(SESSION_CLEARED_EVENT, cleared);
    mocks.get.mockResolvedValue(OWN_PROFILE);
    await login(role);
    await waitFor(() => expect(mocks.setUser).toHaveBeenCalled());
    window.removeEventListener(SESSION_CLEARED_EVENT, cleared);
    expect(cleared).toHaveBeenCalled();
    expect(cleared.mock.invocationCallOrder.at(-1)!).toBeLessThan(mocks.setUser.mock.invocationCallOrder[0]);
    expect(localStorage.getItem('pending_consent')).toBeNull();
  });
  it('records nothing when the terms dialog is dismissed', async () => {
    localStorage.removeItem('pending_consent');
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('TEST_NOT_FOUND', 404));
    await login(role);
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Terms not accepted' })));
    expect(localStorage.getItem('pending_consent')).toBeNull(); expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });
  it('does not register with another account terms acceptance', async () => {
    recordTermsAcceptance('someone-else@example.test');
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('TEST_NOT_FOUND', 404));
    await login(role);
    await screen.findByRole('dialog');
    expect(mocks.post).not.toHaveBeenCalled(); expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });
  it('a slow service does not end a session that was there before: the home page of the role offers another try', async () => {
    mocks.get.mockRejectedValue(new mocks.TransientError('TEST_TIMEOUT'));
    await openWithSession(role);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith(sessionAccess.home[role], { replace: true }));
    expect(mocks.signOut).not.toHaveBeenCalled(); expect(mocks.setUser).not.toHaveBeenCalled();
  });
  it('a limited profile service does not end it either', async () => {
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('TEST_LIMIT', 429));
    await openWithSession(role);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith(sessionAccess.home[role], { replace: true }));
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  describe('when the session ends in another tab', () => {
    const ended = () => act(async () => { window.dispatchEvent(new Event(SESSION_CLEARED_EVENT)); });
    const unverified = { ...OWN_PROFILE, isIdentityVerified: false, verificationStatus: 'NONE' };
    it('the identity step goes, with the choice and the result of that person', async () => {
      mocks.get.mockResolvedValue(unverified); await openWithSession(role);
      await screen.findByText('Test identity step: unknown, idle');
      mocks.post.mockRejectedValue(new mocks.HttpResponseError('TEST_REFUSED', 400));
      fireEvent.click(screen.getByText('Test choose')); fireEvent.click(screen.getByText('Test send pictures'));
      await screen.findByText('Test identity step: male, failed');
      await ended();
      expect(screen.queryByText(/Test identity step/)).toBeNull();
      // The next person signs in on the same page.
      mocks.currentUser.mockRejectedValueOnce(noSession()).mockResolvedValue({ userId: 'test-user' });
      fireEvent.submit(screen.getByRole('form', { name: 'Test sign-in' }));
      expect(await screen.findByText('Test identity step: unknown, idle')).toBeInTheDocument();
    });
    it('an answer to the pictures that comes later opens nothing', async () => {
      mocks.get.mockResolvedValue(unverified); await openWithSession(role); await screen.findByText(/Test identity step/);
      let answer: (value: unknown) => void = () => {}; mocks.post.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
      fireEvent.click(screen.getByText('Test send pictures')); await waitFor(() => expect(mocks.post).toHaveBeenCalled());
      await ended(); mocks.toast.mockClear();
      await act(async () => { answer({ verified: true }); });
      expect(mocks.toast).not.toHaveBeenCalled(); expect(screen.getByRole('form', { name: 'Test sign-in' })).toBeInTheDocument();
    });
    it.each([['somebody else', 'other-user', 0], ['the same person', 'test-user', 1]])('a first sign-in is not registered with the session of %s', async (_who, stored, ended_) => {
      let refuse: (error: unknown) => void = () => {}; mocks.get.mockImplementation(() => new Promise((_resolve, reject) => { refuse = reject; }));
      await loginPending(role); await ended(); mocks.signOut.mockClear();
      mocks.currentUser.mockResolvedValue({ userId: stored });
      await act(async () => { refuse(new mocks.HttpResponseError('TEST_NOT_FOUND', 404)); });
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Sign-in not completed' })));
      expect(mocks.post).not.toHaveBeenCalled(); expect(mocks.setUser).not.toHaveBeenCalled(); expect(mocks.signOut).toHaveBeenCalledTimes(ended_);
    });
    it('a profile that is read later is not taken over and ends nobody else\'s session', async () => {
      let answer: (value: unknown) => void = () => {}; mocks.get.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
      await openWithSession(role); await ended();
      await act(async () => { answer(OWN_PROFILE); });
      expect(mocks.setUser).not.toHaveBeenCalled(); expect(mocks.navigate).not.toHaveBeenCalled(); expect(mocks.signOut).not.toHaveBeenCalled();
    });
  });
  it('ends a reloaded session after a definite refusal without a sign-in message', async () => {
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('TEST_FORBIDDEN', 403));
    await openWithSession(role);
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Sign-in not completed' }));
  });
  it('ends a leftover session before signing in again with the password', async () => {
    mocks.get.mockResolvedValue(OWN_PROFILE);
    await login(role, true);
    expect(mocks.signOut).toHaveBeenCalledTimes(1); expect(mocks.signIn).toHaveBeenCalledTimes(1);
    expect(mocks.signOut.mock.invocationCallOrder[0]).toBeLessThan(mocks.signIn.mock.invocationCallOrder[0]);
    expect(mocks.navigate).toHaveBeenCalledWith(role === 'patient' ? '/patient-dashboard' : '/doctor-dashboard');
  });
  // T8-32 review 3: a sign-in in flight cannot re-point Amplify at another app client.
  it('keeps the region and role fixed while a sign-in is in flight', async () => {
    let finish: (value: unknown) => void = () => undefined;
    mocks.get.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await loginPending(role);
    const configured = mocks.configure.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Test switch to provider' }));
    expect(mocks.configure.mock.calls.length).toBe(configured);
    finish(OWN_PROFILE);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalled());
  });
  it('returns from the MFA step to sign-in when the account cannot be loaded', async () => {
    mocks.signIn.mockResolvedValue({ isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_TOTP_CODE' } });
    mocks.confirmSignIn.mockResolvedValue({ isSignedIn: true });
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('TEST_FORBIDDEN', 403));
    mocks.currentUser.mockRejectedValueOnce(noSession('TEST_NO_INITIAL_SESSION')).mockRejectedValueOnce(noSession('TEST_NO_SESSION'))
      .mockResolvedValue({ userId: 'test-user' });
    signedInAs(role);
    render(<MemoryRouter><Auth /></MemoryRouter>);
    fireEvent.submit(await screen.findByRole('form', { name: 'Test sign-in' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Test verify code' }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('form', { name: 'Test sign-in' })).toBeDefined();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it('does not navigate after the user has left the page', async () => {
    let finish: (value: unknown) => void = () => undefined;
    mocks.get.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const view = await loginPending(role);
    view.unmount();
    finish(OWN_PROFILE);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it('ends a fresh sign-in whose token cannot be read, with a message', async () => {
    mocks.currentUser.mockRejectedValueOnce(noSession('TEST_NO_INITIAL_SESSION')).mockRejectedValueOnce(noSession('TEST_NO_SESSION'))
      .mockResolvedValue({ userId: 'test-user' });
    mocks.fetchSession.mockResolvedValue({ tokens: undefined });
    render(<MemoryRouter><Auth /></MemoryRouter>);
    fireEvent.submit(await screen.findByRole('form', { name: 'Test sign-in' }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Sign-in not completed' }));
    expect(mocks.get).not.toHaveBeenCalled();
  });
  // T8-32 review 4/5: the revoke call runs under the configuration the sign-in used (Amplify clears the stored tokens
  // under its boot-time client regardless; this mock only records which configuration was active).
  it('revokes with the sign-in configuration even if Amplify was re-pointed meanwhile', async () => {
    let fail: (error: unknown) => void = () => undefined;
    mocks.get.mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    await loginPending(role);
    const signInClient = mocks.amplify.config;
    const otherClient = { Auth: { Cognito: { userPoolClientId: 'test-other-client' } } };
    mocks.amplify.config = otherClient; // e.g. another login page configured its own client
    fail(new mocks.HttpResponseError('TEST_FORBIDDEN', 403));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    expect(mocks.amplify.signedOutWith[0]).toBe(signInClient);
    expect(mocks.amplify.config).toBe(otherClient); // the page's current choice is restored
  });
  it('does not overwrite a configuration another page set while the revoke was pending', async () => {
    let fail: (error: unknown) => void = () => undefined;
    mocks.get.mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    await loginPending(role);
    const staffClient = { Auth: { Cognito: { userPoolClientId: 'test-staff-client' } } };
    let revoked: () => void = () => undefined;
    mocks.signOut.mockImplementation(() => new Promise<void>(resolve => { revoked = resolve; }));
    fail(new mocks.HttpResponseError('TEST_FORBIDDEN', 403));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    mocks.amplify.config = staffClient; // e.g. the staff sign-in page mounted and configured its client
    revoked();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(mocks.amplify.config).toBe(staffClient);
  });
  it('ends a reloaded session whose stored tokens cannot be refreshed', async () => {
    mocks.currentUser.mockRejectedValue(new Error('TEST_NETWORK'));
    render(<MemoryRouter><Auth /></MemoryRouter>);
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Sign-in not completed' }));
  });
  it('leaves nothing to end when no session is stored', async () => {
    mocks.currentUser.mockRejectedValue(noSession());
    render(<MemoryRouter><Auth /></MemoryRouter>);
    await screen.findByRole('form', { name: 'Test sign-in' });
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  it('ends a fresh sign-in whose account cannot be read, with a message', async () => {
    mocks.currentUser.mockRejectedValueOnce(noSession('TEST_NO_INITIAL_SESSION')).mockRejectedValueOnce(noSession())
      .mockRejectedValue(new Error('TEST_NETWORK'));
    signedInAs(role);
    render(<MemoryRouter><Auth /></MemoryRouter>);
    fireEvent.submit(await screen.findByRole('form', { name: 'Test sign-in' }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Sign-in not completed' }));
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it('binds terms to the token email: without one it neither registers nor asks', async () => {
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('TEST_NOT_FOUND', 404));
    mocks.currentUser.mockRejectedValueOnce(noSession('TEST_NO_INITIAL_SESSION')).mockRejectedValueOnce(noSession())
      .mockResolvedValue({ userId: 'test-user' });
    mocks.fetchSession.mockResolvedValue({ tokens: { idToken: {
      payload: { sub: 'test-user', name: 'Test person', 'cognito:groups': [role] }, toString: () => 'test-token',
    } } });
    render(<MemoryRouter><Auth /></MemoryRouter>);
    fireEvent.submit(await screen.findByRole('form', { name: 'Test sign-in' }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    expect(mocks.post).not.toHaveBeenCalled(); expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Sign-in not completed' }));
  });
});

describe('signed-in client marker (T8-90)', () => {
  beforeEach(() => {
    vi.clearAllMocks(); mocks.get.mockReset(); mocks.currentUser.mockReset(); localStorage.clear();
    mocks.signIn.mockResolvedValue({ isSignedIn: true, nextStep: { signInStep: 'DONE' } });
    mocks.signOut.mockResolvedValue(undefined);
  });
  afterEach(() => { cleanup(); localStorage.clear(); });

  it('a provider sign-in remembers the doctor client', async () => {
    mocks.get.mockResolvedValue(OWN_PROFILE);
    mocks.currentUser.mockRejectedValueOnce(noSession('TEST_NO_INITIAL_SESSION')).mockRejectedValueOnce(noSession())
      .mockResolvedValue({ userId: 'test-user' });
    signedInAs('doctor');
    render(<MemoryRouter><Auth /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Test switch to provider' }));
    fireEvent.submit(screen.getByRole('form', { name: 'Test sign-in' }));
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/doctor-dashboard'));
    expect(getSignedInClient()).toEqual({ kind: 'doctor', region: 'US' });
  });

  it('a reload of the sign-in page starts on the remembered doctor client', async () => {
    localStorage.setItem('mediconnect:signed-in-client', JSON.stringify({ kind: 'doctor', region: 'US' }));
    mocks.currentUser.mockRejectedValue(noSession());
    render(<MemoryRouter><Auth /></MemoryRouter>);
    await screen.findByRole('form', { name: 'Test sign-in' });
    // publicEnv is mocked to '', so the chosen client shows as the doctor branch through the configured tab.
    expect(mocks.configure).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Test switch to provider' }));
    // Already on the provider tab: switching to it again does not re-point Amplify.
    expect(mocks.configure).toHaveBeenCalledTimes(1);
  });
});

describe('session left by the admin and staff portal, and refused sessions (T8-43)', () => {
  const token = (groups: string[], amr: string[] = ['pwd', 'mfa']) => ({ tokens: { idToken: {
    payload: { sub: 'test-user', email: TEST_EMAIL, exp: Date.now() / 1000 + 600, amr, 'cognito:groups': groups }, toString: () => 'test-token' } } });
  beforeEach(() => {
    vi.clearAllMocks(); for (const mock of [mocks.get, mocks.post, mocks.currentUser, mocks.fetchSession]) mock.mockReset();
    localStorage.clear(); mocks.signOut.mockResolvedValue(undefined); mocks.currentUser.mockRejectedValue(noSession());
    mocks.signIn.mockResolvedValue({ isSignedIn: true, nextStep: { signInStep: 'DONE' } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

  it.each(['admin', 'staff'] as const)('sends a signed-in %s who opens this page to the own home, under the portal client', async role => {
    rememberSignedInClient({ kind: role, region: 'US' });
    mocks.fetchSession.mockResolvedValue(token([role]));
    render(<MemoryRouter><Auth /></MemoryRouter>);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith(sessionAccess.home[role], { replace: true }));
    expect(mocks.configure.mock.calls).toEqual([[{ test: 'portal client' }]]);
    expect(getSignedInClient()?.kind).toBe(role);
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it.each([['without a second factor', ['pwd'], ['admin']], ['of an account with two roles', ['pwd', 'mfa'], ['admin', 'doctor']]])(
    'ends a portal session %s and shows the normal sign-in', async (_case, amr, groups) => {
      rememberSignedInClient({ kind: 'admin', region: 'US' });
      mocks.fetchSession.mockResolvedValue(token(groups, amr));
      render(<MemoryRouter><Auth /></MemoryRouter>);
      await waitFor(() => expect(mocks.currentUser).toHaveBeenCalled());
      expect(await screen.findByRole('form', { name: 'Test sign-in' })).toBeInTheDocument();
      expect(mocks.signOut).toHaveBeenCalledTimes(1);
      expect(mocks.navigate).not.toHaveBeenCalled();
      expect(getSignedInClient()).toBeNull();
    });
  it('keeps a portal session when the identity service cannot be reached, and shows the normal sign-in', async () => {
    rememberSignedInClient({ kind: 'admin', region: 'US' });
    mocks.fetchSession.mockRejectedValue(Object.assign(new Error('A network error has occurred.'), { name: 'NetworkError' }));
    render(<MemoryRouter><Auth /></MemoryRouter>);
    expect(await screen.findByRole('form', { name: 'Test sign-in' })).toBeInTheDocument();
    await waitFor(() => expect(mocks.currentUser).toHaveBeenCalled());
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(getSignedInClient()?.kind).toBe('admin');
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it('forgets a portal marker without a session and continues with the patient client', async () => {
    rememberSignedInClient({ kind: 'staff', region: 'US' });
    mocks.fetchSession.mockResolvedValue({});
    render(<MemoryRouter><Auth /></MemoryRouter>);
    await waitFor(() => expect(mocks.currentUser).toHaveBeenCalled());
    expect(getSignedInClient()).toBeNull();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.configure).toHaveBeenLastCalledWith(expect.objectContaining({ Auth: expect.anything() }));
  });
  it.each([['admin'], ['staff'], ['patient', 'doctor']])('never registers a patient or doctor profile for groups %s', async (...groups) => {
    recordTermsAcceptance(TEST_EMAIL);
    mocks.get.mockRejectedValue(new mocks.HttpResponseError('404_NOT_FOUND', 404));
    mocks.fetchSession.mockResolvedValue(token(groups));
    mocks.currentUser.mockReset().mockRejectedValueOnce(noSession()).mockRejectedValueOnce(noSession()).mockResolvedValue({ userId: 'test-user' });
    render(<MemoryRouter><Auth /></MemoryRouter>);
    fireEvent.submit(await screen.findByRole('form', { name: 'Test sign-in' }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    expect(mocks.post).not.toHaveBeenCalled(); expect(mocks.get).not.toHaveBeenCalled(); expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it('says why the page guard ended the session', async () => {
    render(<MemoryRouter initialEntries={[{ pathname: '/auth', state: { sessionRefused: 'profile-missing' } }]}><Auth /></MemoryRouter>);
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent(sessionAccess.refusals['profile-missing'].title);
    expect(notice).toHaveTextContent(sessionAccess.refusals['profile-missing'].description);
  });
});

describe('first sign-in of an invited person', () => {
  const NEW_PASSWORD_STEP = { isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED' } };
  beforeEach(() => {
    vi.clearAllMocks(); mocks.get.mockReset(); mocks.currentUser.mockReset(); mocks.confirmSignIn.mockReset(); localStorage.clear();
    mocks.currentUser.mockRejectedValue(noSession()); mocks.signIn.mockResolvedValue(NEW_PASSWORD_STEP);
  });
  afterEach(cleanup);
  const submit = async () => { render(<MemoryRouter><Auth /></MemoryRouter>); fireEvent.submit(await screen.findByRole('form', { name: 'Test sign-in' })); };
  const choose = async (value: string) => {
    fireEvent.change(await screen.findByLabelText('Test new password'), { target: { value } });
    fireEvent.submit(screen.getByRole('form', { name: 'Test first password' }));
  };
  it('asks for an own password and goes on to the authenticator', async () => {
    mocks.confirmSignIn.mockResolvedValue({ isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_TOTP_CODE' } });
    await submit(); await choose('weak'); expect(mocks.confirmSignIn).not.toHaveBeenCalled();
    await choose('Synthetic-1'); expect(await screen.findByRole('button', { name: 'Test verify code' })).toBeVisible();
    expect(mocks.confirmSignIn).toHaveBeenCalledWith({ challengeResponse: 'Synthetic-1' });
  });
  it('starts again when the service refuses it, and never stays silent about a step it does not know', async () => {
    mocks.confirmSignIn.mockRejectedValue(new Error('TEST_REFUSED')); await submit(); await choose('Synthetic-1');
    expect(await screen.findByRole('form', { name: 'Test sign-in' })).toBeVisible(); expect(mocks.toast).toHaveBeenCalled(); cleanup();
    mocks.toast.mockClear(); mocks.signIn.mockResolvedValue({ isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_CUSTOM_CHALLENGE' } });
    await submit(); await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' })));
  });
});
