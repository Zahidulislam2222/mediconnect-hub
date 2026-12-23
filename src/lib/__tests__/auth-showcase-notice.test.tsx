// T7-21: the public static showcase cannot reach Cognito (its CSP allows only itself and the CMS). The sign-in page
// must say sign-in is unavailable there instead of offering a form that fails with "A network error has occurred".
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type * as RouterModule from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Auth from '@/pages/Auth';
import AdminStaffAuth from '@/pages/AdminStaffAuth';
import { signInContent } from '@/lib/sign-in-recovery';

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
  api: { get: mocks.get, post: mocks.post }, HttpResponseError: mocks.HttpResponseError,
  isTransientFailure: (error: unknown) => error instanceof mocks.TransientError,
}));
vi.mock('@/config/session-recovery.json', () => ({ default: { profileReadRetryDelaysMs: [0] } }));
vi.mock('@/lib/secure-storage', () => ({
  setUser: mocks.setUser, getUser: () => null, markAuthenticated: vi.fn(), clearAllSensitive: vi.fn(), SESSION_CLEARED_EVENT: 'test-session-cleared',
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/config/env', () => ({ publicEnv: () => '', isStaticShowcaseBuild: true }));
vi.mock('@/aws-config', () => ({ getRegionalResources: () => ({}), getAwsConfig: () => ({}) }));
vi.mock('@/components/PublicHeader', () => ({ PublicHeader: () => null }));
vi.mock('@/components/auth/LoginCard', () => ({
  LoginCard: ({ handleLogin, setUserType }: { handleLogin: React.FormEventHandler; setUserType: (value: 'patient' | 'provider') => void }) =>
    <form aria-label="Test sign-in" onSubmit={handleLogin}><button type="submit">Submit test sign-in</button>
      <button type="button" onClick={() => setUserType('provider')}>Test switch to provider</button></form>,
}));
vi.mock('@/components/auth/SignupCard', () => ({ SignupCard: () => null }));
vi.mock('@/components/auth/ConfirmSignup', () => ({ ConfirmSignup: () => null }));
vi.mock('@/components/auth/MfaManager', () => ({
  MfaManager: ({ handleMfaVerifyCode }: { handleMfaVerifyCode: () => void }) =>
    <button type="button" onClick={handleMfaVerifyCode}>Test verify code</button>,
}));
vi.mock('@/components/auth/PasswordReset', () => ({ PasswordReset: () => null }));
vi.mock('@/components/auth/IdentityVerification', () => ({ IdentityVerification: () => null }));
vi.mock('@/components/auth/CredentialUpload', () => ({ CredentialUpload: () => null }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('sign-in page on the static showcase', () => {
  it('shows the unavailable notice and a way home instead of the sign-in form', async () => {
    mocks.currentUser.mockRejectedValue(Object.assign(new Error('TEST_NO_SESSION'), { name: 'UserUnAuthenticatedException' }));
    render(<MemoryRouter><Auth /></MemoryRouter>);
    expect(await screen.findByText(signInContent.showcaseUnavailableTitle)).toBeTruthy();
    expect(screen.getByText(signInContent.showcaseUnavailableDescription)).toBeTruthy();
    expect(screen.getByRole('link', { name: signInContent.showcaseUnavailableAction }).getAttribute('href')).toBe('/');
    expect(screen.queryByRole('form', { name: 'Test sign-in' })).toBeNull();
    expect(screen.getByRole('region', { name: signInContent.showcaseUnavailableTitle })).toBeTruthy();
    expect(mocks.signIn).not.toHaveBeenCalled();
    expect(mocks.currentUser).not.toHaveBeenCalled();
  });

  it('shows the same notice instead of the staff and admin sign-in form', async () => {
    mocks.currentUser.mockRejectedValue(Object.assign(new Error('TEST_NO_SESSION'), { name: 'UserUnAuthenticatedException' }));
    const { container } = render(<MemoryRouter><AdminStaffAuth /></MemoryRouter>);
    expect(await screen.findByText(signInContent.showcaseUnavailableTitle)).toBeTruthy();
    expect(container.querySelector('form')).toBeNull();
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(screen.getByRole('region', { name: signInContent.showcaseUnavailableTitle })).toBeTruthy();
    expect(screen.getByRole('link', { name: signInContent.showcaseUnavailableAction }).getAttribute('href')).toBe('/');
    expect(screen.queryByRole('button', { name: 'EU' })).toBeNull();
    expect(screen.queryByText('Sign in with your admin or staff credentials')).toBeNull();
    expect(mocks.signIn).not.toHaveBeenCalled();
    expect(mocks.currentUser).not.toHaveBeenCalled();
  });
});
