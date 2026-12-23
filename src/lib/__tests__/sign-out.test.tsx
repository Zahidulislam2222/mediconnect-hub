// F3, F6: a sign-out never waits for the sign-in service without a limit, and the person's data leaves the screen first.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SigningOutGate } from '@/components/app/SigningOutGate';
import { Toaster } from '@/components/ui/toaster';
import access from '@/content/session-policy.json';
import policy from '@/config/session-policy.json';
import { useSignOut } from '@/hooks/use-sign-out';
import { clearAllSensitive, getUser, setUser } from '@/lib/secure-storage';

const mocks = vi.hoisted(() => ({ signOut: vi.fn() }));
vi.mock('aws-amplify/auth', async importOriginal => ({ ...await importOriginal<typeof import('aws-amplify/auth')>(), signOut: mocks.signOut }));

const TOKEN = 'CognitoIdentityServiceProvider.testclient.person.accessToken';
const notice = access.signOutUnconfirmed;
const limitMs = policy.signOutWaitSeconds * 1000;
function Page() {
  const signOutHere = useSignOut();
  return <><p>Private page of {getUser()?.name}</p><button onClick={() => void signOutHere()}>Leave</button></>;
}
function open(path = '/private') {
  // The notices are mounted before the pages, as in App.tsx: a notice of the first moment would be missed otherwise.
  render(<MemoryRouter initialEntries={[path]}><Toaster /><SigningOutGate><Routes>
    <Route path="/private" element={<Page />} /><Route path="/auth" element={<p>Sign-in page</p>} />
  </Routes></SigningOutGate></MemoryRouter>);
}
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined);
beforeEach(() => { vi.useFakeTimers(); setUser({ id: 'person', name: 'Private Person' }); localStorage.setItem(TOKEN, 'synthetic'); });
afterEach(() => { cleanup(); act(() => clearAllSensitive()); localStorage.clear(); vi.useRealTimers(); vi.clearAllMocks(); });

it('takes the page and the stored data away before the sign-in service answers', async () => {
  let answer!: () => void;
  mocks.signOut.mockReturnValue(new Promise<void>(resolve => { answer = resolve; }));
  await open(); fireEvent.click(screen.getByText('Leave')); await wait(0);
  expect(getUser()).toBeNull();
  expect(screen.queryByText(/Private/)).toBeNull();
  // The sign-in page would find the session that is still ending and enter it again.
  expect(screen.queryByText('Sign-in page')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent(access.signingOut);
  answer(); await wait(0);
  expect(screen.getByText('Sign-in page')).toBeInTheDocument();
  await wait(limitMs * 2);
  expect(screen.queryAllByText(notice)).toHaveLength(0);
});
it('ends in this browser after the limit and says that it was not confirmed', async () => {
  mocks.signOut.mockReturnValue(new Promise(() => {}));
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
it('says the same after a refused sign-out', async () => {
  mocks.signOut.mockRejectedValue(new Error('TEST_REFUSED'));
  await open(); fireEvent.click(screen.getByText('Leave')); await wait(0);
  expect(screen.getByText('Sign-in page')).toBeInTheDocument();
  expect(screen.getAllByText(notice)[0]).toBeInTheDocument();
  expect(reload).not.toHaveBeenCalled();
});
it('removes data that a late answer stored meanwhile', async () => {
  mocks.signOut.mockReturnValue(new Promise(() => {}));
  await open(); fireEvent.click(screen.getByText('Leave')); await wait(0);
  setUser({ id: 'person', name: 'Private Person' });
  await wait(limitMs);
  expect(getUser()).toBeNull();
});
