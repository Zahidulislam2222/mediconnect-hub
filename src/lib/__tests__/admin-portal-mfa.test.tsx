// T8-88/T8-89 (2026-12-12): the admin/staff portal must complete sign-in without the identity pool, ask for the
// authenticator code at every sign-in, and never let a password-only session in. Patient code screens offer no skip.
import type * as ApiModule from '@/lib/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type * as RouterModule from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AdminStaffAuth from '@/pages/AdminStaffAuth';
import { MfaManager } from '@/components/auth/MfaManager';
import { ConfirmSignup } from '@/components/auth/ConfirmSignup';
import { VerifiedSession } from '@/context/VerifiedSession';
import { hasMfaAuthentication, stopRememberingThisBrowser } from '@/lib/portal-mfa';
import { signInContent } from '@/lib/sign-in-recovery';
import { SIGNED_IN_CLIENT_KEY, getSignedInClient, rememberSignedInClient } from '@/lib/signed-in-client';

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(), signIn: vi.fn(), fetchSession: vi.fn(), signOut: vi.fn(), confirmSignIn: vi.fn(),
  configure: vi.fn(), navigate: vi.fn(), toast: vi.fn(), setUser: vi.fn(), markAuthenticated: vi.fn(),
  deviceMetadata: vi.fn(), fetch: vi.fn(),
}));
vi.mock('react-router-dom', async importOriginal => ({
  ...await importOriginal<typeof RouterModule>(), useNavigate: () => mocks.navigate,
}));
vi.mock('aws-amplify', () => ({ Amplify: { configure: mocks.configure, getConfig: () => ({}) } }));
vi.mock('aws-amplify/auth', () => ({
  signIn: mocks.signIn, getCurrentUser: mocks.currentUser, fetchAuthSession: mocks.fetchSession,
  signOut: mocks.signOut, confirmSignIn: mocks.confirmSignIn,
}));
vi.mock('aws-amplify/auth/cognito', () => ({
  cognitoUserPoolsTokenProvider: { tokenOrchestrator: { getDeviceMetadata: mocks.deviceMetadata } },
}));
vi.mock('aws-amplify/utils', () => ({ Hub: { listen: () => () => {} } }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(),
  api: { get: async (path: string) => ({ patientId: path.split('/').pop() }), post: vi.fn() } }));
vi.mock('@/lib/secure-storage', () => ({
  setUser: mocks.setUser, getUser: () => null, markAuthenticated: mocks.markAuthenticated, clearAllSensitive: vi.fn(),
  SESSION_CLEARED_EVENT: 'test-session-cleared',
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/config/env', () => ({ optionalCmsUrl: () => undefined,
  publicEnv: (name: string) => `id-${name}`, isStaticShowcaseBuild: false,
  configuredCognitoIssuer: (region: string) => `https://cognito-idp.test-${region.toLowerCase()}.example.com/pool`,
  requestTimeout: () => 5000,
}));

const MFA = ['mfa', 'otp', 'pwd'];
const noSession = () => Object.assign(new Error('TEST_NO_SESSION'), { name: 'UserUnAuthenticatedException' });
const session = (claims: Record<string, unknown>) => ({
  tokens: { idToken: { payload: { sub: 'user-1', exp: 4102444800, email: 'a@example.com', name: 'A', ...claims } },
    accessToken: { toString: () => 'test-access-token' } },
});
const codeStep = { isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_TOTP_CODE' } };
const passwordOnly = { isSignedIn: true, nextStep: { signInStep: 'DONE' } };
const deviceCalls = () => mocks.fetch.mock.calls.filter(([, init]) =>
  (init?.headers as Record<string, string>)?.['X-Amz-Target'] === 'AWSCognitoIdentityProviderService.UpdateDeviceStatus');

/** afterLoad runs once the page's own session check has finished, before the sign-in is submitted. */
async function submitSignIn(afterLoad: () => void = () => {}) {
  render(<MemoryRouter><AdminStaffAuth /></MemoryRouter>);
  const emailField = await screen.findByLabelText('Email Address');
  afterLoad();
  fireEvent.change(emailField, { target: { value: 'a@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-only-value' } });
  fireEvent.click(screen.getByRole('button', { name: /Authenticate/ }));
}
async function enterCode() {
  fireEvent.change(await screen.findByLabelText('Six-digit authenticator code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify & Continue' }));
}

beforeEach(() => {
  localStorage.removeItem(SIGNED_IN_CLIENT_KEY);
  mocks.currentUser.mockRejectedValue(noSession());
  // Signing out ends the session, as Amplify does: a later device update would have no access token.
  mocks.signOut.mockImplementation(async () => { mocks.fetchSession.mockResolvedValue({ tokens: undefined }); });
  mocks.deviceMetadata.mockResolvedValue({ deviceKey: 'test-device', deviceGroupKey: 'g', randomPassword: 'r' });
  mocks.fetch.mockResolvedValue(new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', mocks.fetch);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('admin portal sign-in', () => {
  it('A1/A2: enters after a correct code, with no identity pool, and stops remembering the browser', async () => {
    mocks.signIn.mockResolvedValueOnce(codeStep);
    mocks.confirmSignIn.mockResolvedValueOnce({ isSignedIn: true });
    await submitSignIn();
    mocks.currentUser.mockResolvedValue({ userId: 'admin-1' });
    mocks.fetchSession.mockResolvedValue(session({ amr: MFA, 'cognito:groups': ['admin'] }));
    await enterCode();
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/admin/dashboard', { replace: true }));
    for (const [config] of mocks.configure.mock.calls) expect(config.Auth.Cognito).not.toHaveProperty('identityPoolId');
    expect(deviceCalls()).toHaveLength(1);
    const [url, init] = deviceCalls()[0];
    expect(url).toBe('https://cognito-idp.test-us.example.com');
    expect(JSON.parse(init.body)).toEqual({ AccessToken: 'test-access-token', DeviceKey: 'test-device', DeviceRememberedStatus: 'not_remembered' });
    expect(mocks.signOut).not.toHaveBeenCalled();
    // T8-90: a reload configures the admin client again, so the session is kept.
    expect(getSignedInClient()).toEqual({ kind: 'admin', region: 'US' });
  });

  it('T8-90: a staff sign-in remembers the staff client of the chosen region, without the identity pool', async () => {
    localStorage.setItem('userRegion', 'US');
    mocks.signIn.mockResolvedValueOnce(codeStep);
    mocks.confirmSignIn.mockResolvedValueOnce({ isSignedIn: true });
    render(<MemoryRouter><AdminStaffAuth /></MemoryRouter>);
    const emailField = await screen.findByLabelText('Email Address');
    fireEvent.click(screen.getByRole('button', { name: /^Staff$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'EU' }));
    fireEvent.change(emailField, { target: { value: 'a@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-only-value' } });
    fireEvent.click(screen.getByRole('button', { name: /Authenticate/ }));
    mocks.currentUser.mockResolvedValue({ userId: 'staff-1' });
    mocks.fetchSession.mockResolvedValue(session({ amr: MFA, 'cognito:groups': ['staff'] }));
    await enterCode();
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/staff/dashboard', { replace: true }));
    expect(getSignedInClient()).toEqual({ kind: 'staff', region: 'EU' });
    expect(localStorage.getItem('userRegion')).toBe('EU');
    const lastConfig = mocks.configure.mock.calls.at(-1)![0];
    expect(lastConfig.Auth.Cognito.userPoolClientId).toBe('id-VITE_COGNITO_CLIENT_STAFF_EU');
    expect(lastConfig.Auth.Cognito).not.toHaveProperty('identityPoolId');
    localStorage.removeItem('userRegion');
  });

  it('T8-90: a reload of the portal page looks for the session under the remembered staff client', async () => {
    rememberSignedInClient({ kind: 'staff', region: 'US' });
    render(<MemoryRouter><AdminStaffAuth /></MemoryRouter>);
    await screen.findByLabelText('Email Address');
    expect(mocks.configure.mock.calls[0][0].Auth.Cognito.userPoolClientId).toBe('id-VITE_COGNITO_CLIENT_STAFF_US');
  });

  it('A2/A3: a password-only sign-in is not let in; the browser is un-remembered and the code is asked', async () => {
    mocks.signIn.mockResolvedValueOnce(passwordOnly).mockResolvedValueOnce(codeStep);
    await submitSignIn(() => {
      mocks.currentUser.mockResolvedValue({ userId: 'admin-1' });
      mocks.fetchSession.mockResolvedValue(session({ amr: ['pwd'], 'cognito:groups': ['admin'] }));
    });
    expect(await screen.findByLabelText('Six-digit authenticator code')).toBeTruthy();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(deviceCalls()).toHaveLength(1);
    expect(mocks.signIn).toHaveBeenCalledTimes(2);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.markAuthenticated).not.toHaveBeenCalled();
    expect(getSignedInClient()).toBeNull();
  });

  it('A2: retries at most once when the code is still skipped', async () => {
    mocks.signIn.mockResolvedValue(passwordOnly);
    mocks.fetch.mockResolvedValue(new Response('{}', { status: 500 }));
    await submitSignIn(() => {
      mocks.currentUser.mockResolvedValue({ userId: 'admin-1' });
      mocks.fetchSession.mockResolvedValue(session({ amr: ['pwd'], 'cognito:groups': ['admin'] }));
    });
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(2));
    expect(mocks.signIn).toHaveBeenCalledTimes(2);
    expect(mocks.navigate).not.toHaveBeenCalled();
    // One message, naming the failed browser reset; no duplicate.
    const codeToasts = mocks.toast.mock.calls.filter(([toast]) => toast.title === signInContent.portalCodeRequiredTitle);
    expect(codeToasts).toHaveLength(1);
    expect(codeToasts[0][0].description).toBe(signInContent.portalBrowserResetFailedDescription);
  });

  it('A3: an existing password-only session on page load is signed out with a message', async () => {
    mocks.currentUser.mockResolvedValue({ userId: 'admin-1' });
    mocks.fetchSession.mockResolvedValue(session({ amr: ['pwd'], 'cognito:groups': ['admin'] }));
    render(<MemoryRouter><AdminStaffAuth /></MemoryRouter>);
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalled());
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: signInContent.portalSessionEndedDescription }));
    expect(await screen.findByLabelText('Email Address')).toBeTruthy();
  });

  it('an existing session that is neither admin nor staff is signed out on page load', async () => {
    mocks.currentUser.mockResolvedValue({ userId: 'patient-1' });
    mocks.fetchSession.mockResolvedValue(session({ amr: MFA, 'cognito:groups': ['patient'] }));
    render(<MemoryRouter><AdminStaffAuth /></MemoryRouter>);
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalled());
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('A4: a wrong or expired code returns to the sign-in form without entering', async () => {
    mocks.signIn.mockResolvedValueOnce(codeStep);
    mocks.confirmSignIn.mockRejectedValueOnce(Object.assign(new Error('Invalid code received for user'), { name: 'CodeMismatchException' }));
    await submitSignIn();
    await enterCode();
    expect(await screen.findByLabelText('Email Address')).toBeTruthy();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive', title: signInContent.portalInvalidCodeTitle }));
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.fetchSession).not.toHaveBeenCalled();
  });

  it('A5: a failure after the code signs out and does not navigate', async () => {
    mocks.signIn.mockResolvedValueOnce(codeStep);
    mocks.confirmSignIn.mockResolvedValueOnce({ isSignedIn: true });
    await submitSignIn();
    mocks.currentUser.mockResolvedValue({ userId: 'admin-1' });
    mocks.fetchSession.mockRejectedValue(new Error('TEST_TOKEN_READ_FAILED'));
    await enterCode();
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalled());
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(await screen.findByLabelText('Email Address')).toBeTruthy();
  });

  it('A5: a coded sign-in without the admin or staff group is signed out', async () => {
    mocks.signIn.mockResolvedValueOnce(codeStep);
    mocks.confirmSignIn.mockResolvedValueOnce({ isSignedIn: true });
    await submitSignIn();
    mocks.currentUser.mockResolvedValue({ userId: 'patient-1' });
    mocks.fetchSession.mockResolvedValue(session({ amr: MFA, 'cognito:groups': ['patient'] }));
    await enterCode();
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalled());
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: signInContent.portalAccessDeniedTitle }));
    expect(getSignedInClient()).toBeNull();
  });

  it('steps this page cannot finish (authenticator setup) get their own message', async () => {
    mocks.signIn.mockResolvedValueOnce({ isSignedIn: false, nextStep: { signInStep: 'CONTINUE_SIGN_IN_WITH_TOTP_SETUP' } });
    await submitSignIn();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: signInContent.portalSetupRequiredTitle })));
    expect(screen.queryByLabelText('Six-digit authenticator code')).toBeNull();
  });

  it('portal and region switches are disabled while a sign-in is in flight', async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.signIn.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await submitSignIn();
    for (const name of [/^Admin$/, /^Staff$/, /^US$/, /^EU$/]) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    finish(codeStep);
    await screen.findByLabelText('Six-digit authenticator code');
  });
});

describe('admin pages guard (A3)', () => {
  const renderGuard = () => render(<MemoryRouter initialEntries={['/admin/dashboard']}><Routes>
    <Route path="/admin/dashboard" element={<VerifiedSession><p>Admin page</p></VerifiedSession>} />
    <Route path="/auth" element={<p>Sign-in page</p>} />
    <Route path="/admin-auth" element={<p>Portal sign-in page</p>} />
  </Routes></MemoryRouter>);
  it('refuses an admin session that was not confirmed with a code', async () => {
    mocks.fetchSession.mockResolvedValue(session({ amr: ['pwd'], 'cognito:groups': ['admin'] }));
    renderGuard();
    expect(await screen.findByText('Portal sign-in page')).toBeTruthy();
    expect(screen.queryByText('Admin page')).toBeNull();
    expect(mocks.signOut).toHaveBeenCalled();
  });
  it('lets a code-confirmed admin session in', async () => {
    mocks.fetchSession.mockResolvedValue(session({ amr: MFA, 'cognito:groups': ['admin'] }));
    renderGuard();
    expect(await screen.findByText('Admin page')).toBeTruthy();
  });
  it('does not require a code for patient sessions', async () => {
    mocks.fetchSession.mockResolvedValue(session({ amr: ['pwd'], 'cognito:groups': ['patient'] }));
    renderGuard();
    expect(await screen.findByText('Admin page')).toBeTruthy();
  });
});

describe('portal MFA helpers', () => {
  it('accepts only a token whose amr lists mfa', () => {
    expect(hasMfaAuthentication({ amr: MFA })).toBe(true);
    for (const payload of [{ amr: ['pwd'] }, { amr: 'mfa' }, { amr: ['mfa', 1] }, {}, null, undefined]) {
      expect(hasMfaAuthentication(payload)).toBe(false);
    }
  });
  it('does nothing without a tracked device or session, and reports a refused update', async () => {
    mocks.fetchSession.mockResolvedValue(session({ amr: MFA }));
    mocks.deviceMetadata.mockResolvedValueOnce(null);
    expect(await stopRememberingThisBrowser('EU')).toBe(false);
    mocks.fetchSession.mockResolvedValue({ tokens: undefined });
    expect(await stopRememberingThisBrowser('EU')).toBe(false);
    expect(mocks.fetch).not.toHaveBeenCalled();
    mocks.fetchSession.mockResolvedValue(session({ amr: MFA }));
    mocks.fetch.mockResolvedValueOnce(new Response('{}', { status: 400 }));
    await expect(stopRememberingThisBrowser('EU')).rejects.toThrow('DEVICE_STATUS_NOT_UPDATED');
    expect(mocks.fetch.mock.calls[0][0]).toBe('https://cognito-idp.test-eu.example.com');
  });
});

describe('patient code screens (A7)', () => {
  const common = { email: 'a@example.com', otpValue: '', setOtpValue: vi.fn(), loading: false };
  it('MFA code and MFA setup screens offer no skip', () => {
    for (const authStep of ['mfa-verify', 'mfa-setup'] as const) {
      render(<MfaManager {...common} authStep={authStep} mfaSetupKey="TESTKEY" handleMfaSetupConfirm={vi.fn()} handleMfaVerifyCode={vi.fn()} />);
      expect(screen.queryByText(/Skip Verification/i)).toBeNull();
      cleanup();
    }
  });
  it('email confirmation screen offers no skip', () => {
    render(<ConfirmSignup {...common} handleVerification={vi.fn()} />);
    expect(screen.queryByText(/Skip Verification/i)).toBeNull();
  });
});
