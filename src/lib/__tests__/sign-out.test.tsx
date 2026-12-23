// F3, F6: a sign-out never waits for the sign-in service without a limit, and the person's data leaves the screen first.
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SigningOutGate } from '@/components/app/SigningOutGate';
import { Toaster } from '@/components/ui/toaster';
import access from '@/content/session-policy.json';
import policy from '@/config/session-policy.json';
import { useSignOut } from '@/hooks/use-sign-out';
import { useToast } from '@/hooks/use-toast';
import { configureSignIn } from '@/lib/configure-sign-in';
import { endIdentitySession, endsSession, refuseLateRefresh } from '@/lib/end-identity-session';
import type { FinalNotice } from '@/lib/end-session';
import { fetchAuthSession } from 'aws-amplify/auth';
import { clearAllSensitive, getUser, setUser } from '@/lib/secure-storage';

// The real sign-in library; only the network is replaced. A replaced signOut could not show that Amplify hides a failed
// request (D-55, 2026-12-24).
type Reply = () => Promise<Response>;
let requests: { url: string; target: string; body: unknown; signal?: AbortSignal | null }[] = [];
let reply: Reply;
const status = (code: number): Reply => async () => new Response('{}', { status: code });
const never = new Promise<Response>(() => {});
const network = (input: RequestInfo | URL, init?: RequestInit) => {
  const { signal } = init ?? {};
  requests.push({ url: String(input), target: new Headers(init?.headers).get('x-amz-target') ?? '', body: JSON.parse(String(init?.body)), signal });
  return Promise.race([reply(), new Promise<Response>((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))]);
};

const PREFIX = 'CognitoIdentityServiceProvider.testclient';
/** Amplify itself ends a session only when its token has an `origin_jti`, as real ones do. */
const jwt = (claims: object) => ['{}', JSON.stringify(claims), 'x'].map(part => btoa(part)).join('.');
const TOKEN = `${PREFIX}.person.accessToken`;
const stored = () => Object.keys(localStorage).filter(key => key.startsWith('Cognito'));
const notice = access.signOutUnconfirmed;
const limitMs = policy.signOutWaitSeconds * 1000;
function Page({ final }: { final?: FinalNotice }) {
  const signOutHere = useSignOut('/auth', undefined, final);
  return <><p>Private page of {getUser()?.name}</p><button onClick={() => void signOutHere()}>Leave</button></>;
}
function open(path = '/private', final?: FinalNotice) {
  // The notices are mounted before the pages, as in App.tsx: a notice of the first moment would be missed otherwise.
  render(<MemoryRouter initialEntries={[path]}><Toaster /><SigningOutGate><Routes>
    <Route path="/private" element={<Page final={final} />} /><Route path="/auth" element={<p>Sign-in page</p>} />
  </Routes></SigningOutGate></MemoryRouter>);
}
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined);
beforeAll(refuseLateRefresh); // As restoreSignedInClient does before the first page.
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('fetch', network); requests = []; reply = status(200);
  configureSignIn({ Auth: { Cognito: { userPoolId: 'us-east-1_TEST', userPoolClientId: 'testclient' } } });
  setUser({ id: 'person', name: 'Private Person' });
  localStorage.setItem(`${PREFIX}.LastAuthUser`, 'person');
  localStorage.setItem(TOKEN, jwt({ sub: 'person', client_id: 'testclient', origin_jti: 'test-session', exp: Date.now() / 1000 + 3600 })); localStorage.setItem(`${PREFIX}.person.refreshToken`, 'synthetic-refresh');
});
// A notice outlives the pages on purpose, so the next notice takes its place and goes with the session.
const forgetNotices = () => { const empty = renderHook(() => useToast()); act(() => { empty.result.current.toast({ title: '' }); clearAllSensitive(); }); empty.unmount(); };
afterEach(() => { cleanup(); forgetNotices(); act(() => clearAllSensitive()); localStorage.clear(); sessionStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('takes the page and the stored data away before the sign-in service answers', async () => {
  let answer!: () => void;
  reply = () => new Promise(resolve => { answer = () => resolve(new Response('{}')); });
  await open(); fireEvent.click(screen.getByText('Leave')); await wait(0);
  expect(getUser()).toBeNull();
  expect(screen.queryByText(/Private/)).toBeNull();
  // The sign-in page would find the session that is still ending and enter it again.
  expect(screen.queryByText('Sign-in page')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent(access.signingOut);
  expect(requests).toMatchObject([{ url: 'https://cognito-idp.us-east-1.amazonaws.com/', target: 'AWSCognitoIdentityProviderService.RevokeToken',
    body: { ClientId: 'testclient', Token: 'synthetic-refresh' } }]);
  answer(); await wait(0);
  expect(stored()).toEqual([]); expect(requests).toHaveLength(1);
  expect(screen.getByText('Sign-in page')).toBeInTheDocument();
  await wait(limitMs * 2);
  expect(screen.queryAllByText(notice)).toHaveLength(0);
});
it('ends in this browser after the limit and says that it was not confirmed', async () => {
  reply = () => never;
  await open(); fireEvent.click(screen.getByText('Leave'));
  await wait(limitMs - 1);
  expect(screen.queryByText('Sign-in page')).toBeNull();
  await wait(1);
  expect(screen.getByText('Sign-in page')).toBeInTheDocument();
  expect(localStorage.getItem(TOKEN)).toBeNull();
  // The request is still open. Its late answer would sign out the next person, so the page is loaded again, which ends it.
  expect(reload).toHaveBeenCalledTimes(1);
  cleanup(); open('/auth');
  // The real sign-in page clears once more when it opens.
  act(() => clearAllSensitive()); await wait(limitMs * 5);
  expect(screen.getAllByText(notice)[0]).toBeInTheDocument();
  cleanup(); open('/auth'); await wait(0);
  expect(sessionStorage.length).toBe(0);
});
it.each([
  ['an error of the service', status(500), policy.signOutAttempts],
  ['too many requests', status(429), policy.signOutAttempts],
  ['no connection', async () => { throw new TypeError('Failed to fetch'); }, policy.signOutAttempts],
  ['a refusal, which is not asked again', status(400), 1],
] as [string, Reply, number][])('says the same after %s', async (_name, answer, attempts) => {
  reply = answer;
  await open(); expect(screen.queryAllByText(notice)).toHaveLength(0);
  fireEvent.click(screen.getByText('Leave')); await wait(limitMs - 1);
  expect(screen.getByText('Sign-in page')).toBeInTheDocument();
  expect(screen.getAllByText(notice)[0]).toBeInTheDocument();
  expect(requests).toHaveLength(attempts);
  expect(stored()).toEqual([]);
  expect(reload).not.toHaveBeenCalled();
});
it('is confirmed when a second attempt works', async () => {
  let failed = false;
  reply = () => failed ? status(200)() : (failed = true, status(503)());
  await open(); fireEvent.click(screen.getByText('Leave')); await wait(limitMs);
  expect(screen.getByText('Sign-in page')).toBeInTheDocument();
  expect(requests).toHaveLength(2); expect(screen.queryAllByText(notice)).toHaveLength(0);
});
it('keeps the limit when only the last attempt gets no answer, and ends the open request', async () => {
  reply = () => requests.length >= policy.signOutAttempts ? never : status(500)();
  await open(); fireEvent.click(screen.getByText('Leave')); await wait(limitMs);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(requests.at(-1)?.signal?.aborted).toBe(true);
});
it.each([['a refused', status(400), 0], ['an unanswered', () => never, limitMs]] as [string, Reply, number][])(
  'shows after %s sign-out only that the account is deleted, when it is', async (_name, answer, ms) => {
    reply = answer; const final = { title: 'Account Deleted', description: 'Your identity has been erased.' };
    open('/private', final);
    const told = renderHook(() => useToast()); act(() => { told.result.current.toast({ ...final, keepAfterSignOut: true }); });
    fireEvent.click(screen.getByText('Leave')); await wait(ms);
    if (reload.mock.calls.length) { cleanup(); forgetNotices(); open('/auth'); await wait(0); }
    expect(screen.getAllByText('Your identity has been erased.')[0]).toBeInTheDocument();
    expect(screen.queryAllByText(notice)).toHaveLength(0);
  });
it('leaves nothing in the browser when the page is closed before the answer', async () => {
  reply = () => never; void endIdentitySession(); await wait(0);
  expect(requests).toHaveLength(1); expect(stored()).toEqual([]);
});
const refreshed = () => {
  const claims = { sub: 'person', client_id: 'testclient', origin_jti: 'test-session', iat: Date.now() / 1000, exp: Date.now() / 1000 + 3600 };
  return new Response(JSON.stringify({ AuthenticationResult: { AccessToken: jwt(claims), IdToken: jwt(claims), RefreshToken: 'synthetic-refresh', ExpiresIn: 3600 } }));
};
/** A refresh that is still under way; the sign-in service answers it and the sign-out when the test says so. */
function openRefresh() {
  const answers: { refresh: () => void; signOut: () => void } = { refresh: () => {}, signOut: () => {} };
  reply = () => new Promise(resolve => {
    if (requests.at(-1)!.target.endsWith('RevokeToken')) answers.signOut = () => resolve(new Response('{}')); else answers.refresh = () => resolve(refreshed());
  });
  return { answers, refresh: fetchAuthSession({ forceRefresh: true }).then(() => 'accepted', () => 'refused') };
}
const chooseClient = (userPoolClientId: string) => configureSignIn({ Auth: { Cognito: { userPoolId: 'us-east-1_TEST', userPoolClientId } } });
it.each([['during', false], ['after', true]])('a token refresh answered %s the sign-out brings nothing back and asks nothing more', async (_name, after) => {
  const { answers, refresh } = openRefresh(); await wait(0);
  expect(requests).toHaveLength(1);
  const ending = endIdentitySession(); await wait(0);
  for (const step of after ? ['signOut', 'refresh'] as const : ['refresh', 'signOut'] as const) { answers[step](); await wait(0); }
  expect(await ending).toBe('confirmed'); await refresh;
  expect(stored()).toEqual([]); expect(requests).toHaveLength(2);
});
it('a late token refresh is not stored under another app client chosen meanwhile', async () => {
  const { answers, refresh } = openRefresh(); await wait(0);
  const ending = endIdentitySession(); await wait(0); answers.signOut(); await ending;
  chooseClient('otherclient'); answers.refresh(); await wait(0); await refresh;
  expect(stored()).toEqual([]);
});
it('a token refresh is not stored under another app client when a sign-in page has chosen that one', async () => {
  const { answers, refresh } = openRefresh(); await wait(0); const before = stored();
  chooseClient('otherclient'); answers.refresh(); await wait(0);
  expect(await refresh).toBe('refused'); expect(stored()).toEqual(before);
});
it('a late token refresh does not replace the session of the next person', async () => {
  const { answers, refresh } = openRefresh(); await wait(0);
  const ending = endIdentitySession(); await wait(0); answers.signOut(); await ending;
  const next = { [`${PREFIX}.LastAuthUser`]: 'next', [`${PREFIX}.next.accessToken`]: 'next-access', [`${PREFIX}.next.refreshToken`]: 'next-refresh' };
  for (const [key, value] of Object.entries(next)) localStorage.setItem(key, value);
  answers.refresh(); await wait(0); await refresh;
  expect(Object.fromEntries(stored().map(key => [key, localStorage.getItem(key)]))).toEqual(next);
});
it('an ordinary token refresh is still stored', async () => {
  const { answers, refresh } = openRefresh(); await wait(0); const before = localStorage.getItem(TOKEN);
  await wait(1000); answers.refresh(); await wait(0);
  expect(await refresh).toBe('accepted'); expect(localStorage.getItem(TOKEN)).not.toBe(before);
});
it('takes the first session away when another app client is chosen meanwhile, and leaves a new sign-in alone', async () => {
  let answer!: () => void; reply = () => new Promise(resolve => { answer = () => resolve(new Response('{}')); });
  const ending = endIdentitySession(); await wait(0);
  chooseClient('otherclient'); const other = 'CognitoIdentityServiceProvider.otherclient';
  localStorage.setItem(`${other}.LastAuthUser`, 'next'); localStorage.setItem(`${other}.next.refreshToken`, 'next-refresh');
  answer(); await wait(0);
  expect(await ending).toBe('confirmed');
  expect(stored().sort()).toEqual([`${other}.LastAuthUser`, `${other}.next.refreshToken`]);
});
it.each([['signedOut', undefined, true], ['tokenRefresh_failure', { error: new Error('expired') }, true], ['tokenRefresh_failure', undefined, true],
  ['tokenRefresh_failure', { error: Object.assign(new Error(), { name: 'SessionEndedException' }) }, false], ['tokenRefresh', undefined, false]] as [string, unknown, boolean][])(
  'the event %s with %s ends the work of a page: %s', (event, data, ends) => { expect(endsSession({ event, data })).toBe(ends); });
it('asks nothing when no session is stored', async () => {
  localStorage.clear();
  expect(await endIdentitySession()).toBe('confirmed'); expect(requests).toEqual([]);
});
it('removes data that a late answer stored meanwhile', async () => {
  reply = () => never;
  await open(); fireEvent.click(screen.getByText('Leave')); await wait(0);
  setUser({ id: 'person', name: 'Private Person' });
  await wait(limitMs);
  expect(getUser()).toBeNull();
});
