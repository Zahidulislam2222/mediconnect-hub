import type * as ApiModule from '@/lib/api';
import type * as SignInRecoveryModule from '@/lib/sign-in-recovery';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Amplify } from 'aws-amplify';
import { VerifiedSession, VerifiedRole } from '@/context/VerifiedSession';
import { sessionAccess } from '@/lib/session-identity';
import { clearAllSensitive, getUser, SESSION_CLEARED_EVENT, setUser } from '@/lib/secure-storage';
import { confirmOwnProfile } from '@/lib/own-profile';
import { HttpResponseError, MutationOutcomeUnknownError } from '@/lib/api';
import { noteUnconfirmedBooking, unconfirmedBooking } from '@/lib/unconfirmed-booking';
import policy from '@/content/session-policy.json';

const mocks = vi.hoisted(() => ({ session: vi.fn(), signOut: vi.fn(), get: vi.fn(), auth: null as null | ((event: { payload: { event: string; data?: { error: Error } } }) => void) }));
vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: mocks.session, signOut: mocks.signOut }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get } }));
vi.mock('@/lib/sign-in-recovery', async importOriginal => ({ ...await importOriginal<typeof SignInRecoveryModule>(),
  sessionRecovery: { profileReadRetryDelaysMs: [0] } }));
vi.mock('aws-amplify/utils', () => ({ Hub: { listen: (_channel: string, callback: typeof mocks.auth) => { mocks.auth = callback; return () => {}; } } }));
function view() {
  return render(<MemoryRouter initialEntries={['/private']}><Routes>
    <Route path="/auth" element={<p>Authentication required</p>} />
    <Route path="/patient-dashboard" element={<p>Patient route</p>} />
    <Route path="/private" element={<VerifiedSession><VerifiedRole allowedRoles={['admin']}><p>Private administration</p></VerifiedRole></VerifiedSession>} />
  </Routes></MemoryRouter>);
}
function session(groups: string[], expires = Math.floor(Date.now() / 1000) + 60) {
  // Admin and staff sessions must carry the second-factor mark (T8-89); the guard test lives in admin-portal-mfa.test.tsx.
  return { tokens: { idToken: { payload: { sub: 'test-user', exp: expires, 'cognito:groups': groups, amr: ['mfa', 'otp', 'pwd'] } } } };
}
describe('Identity-provider session boundary', () => {
  beforeEach(() => {
    cleanup(); clearAllSensitive(); localStorage.clear(); vi.clearAllMocks();
    mocks.signOut.mockResolvedValue(undefined); mocks.get.mockResolvedValue({ patientId: 'test-user' });
  });
  it.each(['toString', 'constructor', '__proto__'])('rejects unconfigured inherited group %s', async group => {
    mocks.session.mockResolvedValue(session([group]));
    view();
    await screen.findByText('Authentication required');
    expect(getUser()).toBeNull();
    expect(screen.queryByText('Private administration')).not.toBeInTheDocument();
  });
  it('rejects forged persistent auth and admin role data without a provider session', async () => {
    localStorage.setItem('_mc_auth', 'true');
    localStorage.setItem('user', JSON.stringify({ role: 'admin' }));
    mocks.session.mockResolvedValue({});
    view();
    await screen.findByText('Authentication required');
    expect(screen.queryByText('Private administration')).not.toBeInTheDocument();
  });
  it('does not trust the cached role over a current patient identity', async () => {
    setUser({ id: 'test-user', role: 'admin' });
    mocks.session.mockResolvedValue(session(['patient']));
    view();
    await screen.findByText('Patient route');
    expect(getUser().role).toBe('patient');
  });
  it('forgets the previous person when another account signed in, for example in a second tab', async () => {
    setUser({ id: 'patient-1', role: 'patient' });
    noteUnconfirmedBooking({ patientId: 'patient-1', doctorId: 'doctor-1', doctorName: 'Dr. Private', start: '2027-01-04T09:00:00Z' });
    mocks.session.mockResolvedValue(session(['admin']));
    view();
    await screen.findByText('Private administration');
    expect(unconfirmedBooking()).toBeNull();
    expect(getUser().id).toBe('test-user');
  });
  it('a late answer refused for an earlier session does not interrupt the person who is signed in now', async () => {
    mocks.session.mockResolvedValue(session(['admin'])); view(); await screen.findByText('Private administration');
    noteUnconfirmedBooking({ patientId: 'test-user', doctorId: 'doctor-1', doctorName: 'Dr. Test', start: '2027-01-04T09:00:00Z' });
    const failure = (error: Error) => act(async () => { mocks.auth?.({ payload: { event: 'tokenRefresh_failure', data: { error } } }); });
    await failure(Object.assign(new Error('SESSION_ENDED'), { name: 'SessionEndedException' }));
    expect(screen.getByText('Private administration')).toBeInTheDocument(); expect(unconfirmedBooking()).not.toBeNull();
    // Signed out in another tab: the same answer finds no session any more.
    mocks.session.mockResolvedValue({});
    await failure(Object.assign(new Error('SESSION_ENDED'), { name: 'SessionEndedException' }));
    await screen.findByText('Authentication required'); expect(unconfirmedBooking()).toBeNull();
  });
  describe('another tab of the same browser', () => {
    const CLIENT = 'CognitoIdentityServiceProvider.testclient', TOKEN = `${CLIENT}.test-user.refreshToken`;
    const elsewhere = (key: string | null, storageArea = localStorage) => act(async () => { window.dispatchEvent(new StorageEvent('storage', { key, storageArea })); });
    beforeEach(async () => {
      Amplify.configure({ Auth: { Cognito: { userPoolId: 'us-east-1_TESTPOOL', userPoolClientId: 'testclient' } } });
      localStorage.setItem(`${CLIENT}.LastAuthUser`, 'test-user'); localStorage.setItem(TOKEN, 'refresh');
      mocks.session.mockResolvedValue(session(['admin'])); view(); await screen.findByText('Private administration');
    });
    afterEach(() => { Amplify.configure({}); });
    it.each([[TOKEN], [null]])('a sign-out there ends the page here at once (%s)', async key => {
      localStorage.clear(); localStorage.setItem('pending_consent', 'kept');
      const left = vi.fn(); window.addEventListener(SESSION_CLEARED_EVENT, left);
      await elsewhere(key);
      expect(screen.getByText('Authentication required')).toBeInTheDocument(); expect(getUser()).toBeNull();
      expect(left).toHaveBeenCalled(); window.removeEventListener(SESSION_CLEARED_EVENT, left);
      expect(localStorage.getItem('pending_consent')).toBe('kept');
    });
    it('a renewed token, another app client, another key or another storage changes nothing', async () => {
      localStorage.setItem(TOKEN, 'renewed'); await elsewhere(TOKEN);
      localStorage.clear();
      await elsewhere('CognitoIdentityServiceProvider.other.test-user.refreshToken'); await elsewhere('userRegion'); await elsewhere(TOKEN, sessionStorage);
      expect(screen.getByText('Private administration')).toBeInTheDocument(); expect(mocks.session).toHaveBeenCalledTimes(1);
    });
    it('another person signing in there is checked here', async () => {
      localStorage.setItem(`${CLIENT}.LastAuthUser`, 'other'); localStorage.setItem(`${CLIENT}.other.refreshToken`, 'refresh');
      mocks.session.mockResolvedValue(session(['patient'])); await elsewhere(`${CLIENT}.LastAuthUser`);
      await screen.findByText('Patient route');
    });
    it('a new person whose profile is still being created there keeps the session and the accepted sign-up', async () => {
      localStorage.setItem('pending_consent', 'kept');
      localStorage.setItem(`${CLIENT}.LastAuthUser`, 'other'); localStorage.setItem(`${CLIENT}.other.refreshToken`, 'refresh');
      mocks.session.mockResolvedValue(session(['patient'])); mocks.get.mockRejectedValue(new HttpResponseError('404_NOT_FOUND', 404));
      await elsewhere(`${CLIENT}.LastAuthUser`);
      expect(await screen.findByText(sessionAccess.unavailableTitle)).toBeInTheDocument();
      await act(async () => { fireEvent.click(screen.getByText(sessionAccess.retryLabel)); });
      expect(await screen.findByText(sessionAccess.unavailableTitle)).toBeInTheDocument();
      expect(localStorage.getItem(`${CLIENT}.other.refreshToken`)).toBe('refresh'); expect(localStorage.getItem('pending_consent')).toBe('kept');
    });
  });
  it('takes the page of the person before away while the profile of the new person is read', async () => {
    mocks.session.mockResolvedValue(session(['patient']));
    render(<MemoryRouter initialEntries={['/private']}><Routes>
      <Route path="/auth" element={<p>Authentication required</p>} />
      <Route path="/private" element={<VerifiedSession><p>Private page</p></VerifiedSession>} />
    </Routes></MemoryRouter>);
    await screen.findByText('Private page');
    const other = session(['patient']); other.tokens.idToken.payload.sub = 'other-person';
    mocks.session.mockResolvedValue(other); mocks.get.mockReturnValue(new Promise(() => {}));
    act(() => { mocks.auth?.({ payload: { event: 'signedIn' } }); });
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
    expect(getUser()).toBeNull();
    expect(screen.queryByText('Private page')).not.toBeInTheDocument();
    expect(screen.getByText(policy.loading)).toBeInTheDocument();
  });
  it('keeps the data of the same person when the session is refreshed', async () => {
    setUser({ id: 'test-user', role: 'admin' });
    noteUnconfirmedBooking({ patientId: 'test-user', doctorId: 'doctor-1', doctorName: 'Dr. Private', start: '2027-01-04T09:00:00Z' });
    mocks.session.mockResolvedValue(session(['admin']));
    view();
    await screen.findByText('Private administration');
    expect(unconfirmedBooking()).not.toBeNull();
  });
  it('admits the expected provider role and removes private content on local logout', async () => {
    mocks.session.mockResolvedValue(session(['admin']));
    view();
    await screen.findByText('Private administration');
    act(() => clearAllSensitive());
    await screen.findByText('Authentication required');
  });
  it('rejects an expired identity', async () => {
    mocks.session.mockResolvedValue(session(['admin'], 1));
    view();
    await screen.findByText('Authentication required');
  });
  it('discards a deferred session result after sign-out', async () => {
    let complete!: (result: unknown) => void;
    mocks.session.mockReturnValue(new Promise(resolve => { complete = resolve; }));
    view();
    act(() => { mocks.auth?.({ payload: { event: 'signedOut' } }); });
    await act(async () => complete(session(['admin'])));
    await screen.findByText('Authentication required');
    expect(getUser()).toBeNull();
  });
});

/** T8-43: a valid sign-in is not enough; the account needs an own profile of the role it signed in with. */
describe('Own-profile boundary', () => {
  const home = { patient: '/patient-dashboard', doctor: '/doctor-dashboard', admin: '/admin/dashboard', staff: '/staff/dashboard' } as const;
  type Role = keyof typeof home;
  const Where = () => { const { pathname, state } = useLocation(); return <p data-testid="where">{pathname} {JSON.stringify(state)}</p>; };
  function open(path: string) {
    const page = (role: Role) => <VerifiedSession><VerifiedRole allowedRoles={[role]}><p>{role} page</p></VerifiedRole></VerifiedSession>;
    return render(<MemoryRouter initialEntries={[path]}><Where /><Routes>
      <Route path="/auth" element={<p>Sign in</p>} /><Route path="/admin-auth" element={<p>Portal sign in</p>} />
      {(Object.keys(home) as Role[]).map(role => <Route key={role} path={home[role]} element={page(role)} />)}
    </Routes></MemoryRouter>);
  }
  const own = { patient: { patientId: 'test-user' }, doctor: { doctorId: 'test-user' } };
  const missing = () => new HttpResponseError('404_NOT_FOUND', 404);
  const unavailable = () => new MutationOutcomeUnknownError(); // one of the two errors isTransientFailure accepts
  beforeEach(() => {
    cleanup(); clearAllSensitive(); localStorage.clear(); vi.resetAllMocks(); mocks.signOut.mockResolvedValue(undefined);
  });

  it.each(['patient', 'doctor'] as const)('admits a %s whose own profile exists, reading it once', async role => {
    mocks.session.mockResolvedValue(session([role])); mocks.get.mockResolvedValue(own[role]);
    open(home[role]);
    await screen.findByText(`${role} page`);
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(mocks.get).toHaveBeenCalledWith(`/${role}s/test-user`);
    await act(async () => { mocks.auth?.({ payload: { event: 'tokenRefresh' } }); });
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(screen.getByText(`${role} page`)).toBeVisible();
  });
  it('knows after a page reload whether the photo ID check is open, so every page can say why data is refused', async () => {
    mocks.session.mockResolvedValue(session(['patient'])); mocks.get.mockResolvedValue({ ...own.patient, isIdentityVerified: false, address: 'Test Street 1' });
    open(home.patient);
    await screen.findByText('patient page');
    expect(getUser()).toMatchObject({ id: 'test-user', role: 'patient', isIdentityVerified: false }); expect(getUser()).not.toHaveProperty('address');
  });
  it.each(['admin', 'staff'] as const)('admits a confirmed %s without a profile read: those roles have no profile', async role => {
    mocks.session.mockResolvedValue(session([role]));
    open(home[role]);
    await screen.findByText(`${role} page`);
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it.each(['patient', 'doctor'] as const)('never shows a %s page without a profile, ends the session and says why', async role => {
    mocks.session.mockResolvedValue(session([role])); mocks.get.mockRejectedValue(missing());
    open(home[role]);
    await screen.findByText('Sign in');
    expect(screen.queryByText(`${role} page`)).toBeNull();
    expect(screen.getByTestId('where')).toHaveTextContent('"sessionRefused":"profile-missing"');
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(getUser()).toBeNull();
  });
  it('refuses an account without a group, which counts as a patient, when it has no patient profile', async () => {
    mocks.session.mockResolvedValue(session([])); mocks.get.mockRejectedValue(missing());
    open(home.patient);
    await screen.findByText('Sign in');
  });
  it.each([
    ['another person', { patientId: 'someone-else' }], ['a doctor row', { doctorId: 'test-user' }], ['an empty answer', null],
  ])('refuses a patient whose profile answer is %s', async (_case, value) => {
    mocks.session.mockResolvedValue(session(['patient'])); mocks.get.mockResolvedValue(value);
    open(home.patient);
    await screen.findByText('Sign in');
    expect(screen.getByTestId('where')).toHaveTextContent('"sessionRefused":"profile-unreadable"');
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });
  it('shows nothing private while the profile is being checked', async () => {
    mocks.session.mockResolvedValue(session(['patient'])); mocks.get.mockReturnValue(new Promise(() => undefined));
    open(home.patient);
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(screen.queryByText('patient page')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(policy.loading);
    expect(getUser()).toBeNull();
  });
  it('keeps the session when the service does not answer, says so and admits after a retry', async () => {
    mocks.session.mockResolvedValue(session(['doctor'])); mocks.get.mockRejectedValue(unavailable());
    open(home.doctor);
    expect(await screen.findByRole('alert')).toHaveTextContent(policy.unavailableDescription);
    expect(screen.queryByText('doctor page')).toBeNull();
    expect(mocks.signOut).not.toHaveBeenCalled();
    mocks.get.mockResolvedValue(own.doctor);
    fireEvent.click(screen.getByRole('button', { name: policy.retryLabel }));
    await screen.findByText('doctor page');
  });
  it('offers sign-out while the service does not answer', async () => {
    mocks.session.mockResolvedValue(session(['patient'])); mocks.get.mockRejectedValue(unavailable());
    open(home.patient);
    localStorage.setItem('CognitoIdentityServiceProvider.testclient.person.accessToken', 'synthetic');
    fireEvent.click(await screen.findByRole('button', { name: policy.signOutLabel }));
    await screen.findByText('Sign in');
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('CognitoIdentityServiceProvider.testclient.person.accessToken')).toBeNull();
  });
  it('drops a profile answer that arrives after sign-out', async () => {
    let finish!: (value: unknown) => void;
    mocks.session.mockResolvedValue(session(['patient'])); mocks.get.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    open(home.patient);
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    act(() => { mocks.auth?.({ payload: { event: 'signedOut' } }); });
    await act(async () => finish(own.patient));
    expect(screen.queryByText('patient page')).toBeNull();
    expect(getUser()).toBeNull();
  });
  it('does not read the profile again right after a sign-in that already confirmed it, and forgets that on sign-out', async () => {
    confirmOwnProfile('patient', 'test-user');
    mocks.session.mockResolvedValue(session(['patient'])); mocks.get.mockResolvedValue(own.patient);
    const first = open(home.patient);
    await screen.findByText('patient page');
    expect(mocks.get).not.toHaveBeenCalled();
    first.unmount();
    act(() => clearAllSensitive());
    open(home.patient);
    await screen.findByText('patient page');
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });
  it.each((Object.keys(home) as Role[]).flatMap(role => (Object.keys(home) as Role[]).filter(other => other !== role).map(other => [role, other] as const)))(
    'sends a %s who opens a %s link to the own home page', async (role, other) => {
      mocks.session.mockResolvedValue(session([role])); mocks.get.mockResolvedValue({ patientId: 'test-user', doctorId: 'test-user' });
      open(home[other]);
      await screen.findByText(`${role} page`);
      expect(screen.getByTestId('where')).toHaveTextContent(home[role]);
      expect(screen.queryByText(`${other} page`)).toBeNull();
    });
});
