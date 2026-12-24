// Batch 2 F-a: the date of birth is asked at sign-up, sent once with the new profile, and can be added in Settings.
import type * as ReactRouterDomModule from 'react-router-dom';
import type * as ApiModule from '@/lib/api';
import type * as EnvModule from '@/config/env';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Auth from '@/pages/Auth';
import Settings from '@/pages/Settings';
import { HttpResponseError } from '@/lib/api';
import { birthDateContent as copy, birthDateFieldId, birthDateSettingsLink, isBirthDate, latestBirthDate, storedBirthDate } from '@/lib/birth-date';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), navigate: vi.fn(), toast: vi.fn(), signUp: vi.fn(),
  session: null as null | { id: string; email: string; groups: string[] } }));
vi.mock('react-router-dom', async importOriginal => ({ ...await importOriginal<typeof ReactRouterDomModule>(), useNavigate: () => mocks.navigate }));
vi.mock('aws-amplify/auth', () => ({
  getCurrentUser: async () => { if (!mocks.session) throw Object.assign(new Error('none'), { name: 'UserUnAuthenticatedException' }); return { userId: mocks.session.id }; },
  fetchAuthSession: async () => ({ tokens: { idToken: { payload: { sub: mocks.session?.id, email: mocks.session?.email, name: 'New Person', 'cognito:groups': mocks.session?.groups }, toString: () => 'token' } } }),
  fetchUserAttributes: async () => ({}), signOut: vi.fn(), signUp: mocks.signUp, confirmSignUp: async () => ({}),
  signIn: async ({ username }: { username: string }) => {
    mocks.session = { id: 'new-1', email: username, groups: ['patient'] }; return { isSignedIn: true, nextStep: { signInStep: 'DONE' } };
  },
}));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post, put: mocks.put } }));
vi.mock('@/config/env', async importOriginal => ({ ...await importOriginal<typeof EnvModule>(), publicEnv: () => 'test', isStaticShowcaseBuild: false }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/PublicHeader', () => ({ PublicHeader: () => null }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

beforeEach(() => { localStorage.clear(); mocks.session = null; mocks.signUp.mockResolvedValue({}); mocks.put.mockResolvedValue({}); });
afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); });

describe('the accepted range', () => {
  it.each([['1900-01-01', true], ['1899-12-31', false], ['2001-02-31', false], ['', false], ['01/02/1990', false], ['1990-1-2', false]])('%s: %s', (value, ok) => { expect(isBirthDate(value)).toBe(ok); });
  it('ends today', () => {
    expect(isBirthDate(latestBirthDate())).toBe(true);
    expect(isBirthDate(latestBirthDate(new Date(Date.now() + 2 * 86_400_000)))).toBe(false);
  });
  it.each([['1988-04-12', '1988-04-12'], ['1988-04-12T00:00:00Z', '1988-04-12'], ['phi:abc', ''], [undefined, '']])('reads a stored %s as %s', (stored, shown) => { expect(storedBirthDate(stored)).toBe(shown); });
});

describe('sign-up', () => {
  const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  async function signUpAndIn(signInAs: string) {
    render(<MemoryRouter><Auth /></MemoryRouter>);
    fireEvent.click((await screen.findAllByRole('button', { name: /create|sign up|register/i })).at(-1)!);
    const field = await screen.findByLabelText(copy.optionalLabel);
    expect(field).toHaveAccessibleDescription(copy.whyAtSignUp); expect(field).toHaveAttribute('max', latestBirthDate());
    type('Full Name', 'New Person'); type('Email Address', 'new@example.test'); type('Password', 'Abcdefg1!'); type(copy.optionalLabel, '1990-05-06');
    fireEvent.click(screen.getByRole('checkbox')); fireEvent.click(screen.getByRole('button', { name: 'Create Secure Account' }));
    fireEvent.change(await screen.findByLabelText(/code/i), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /verify account/i }));
    const email = await screen.findByLabelText('Email Address');
    fireEvent.change(email, { target: { value: signInAs } }); type('Password', 'Abcdefg1!');
    mocks.get.mockRejectedValueOnce(new HttpResponseError('404_NOT_FOUND', 404));
    mocks.post.mockResolvedValue({ profile: { patientId: 'new-1', name: 'New Person', isIdentityVerified: true } });
    localStorage.setItem('pending_consent', localStorage.getItem('pending_consent')!.replace('new@example.test', signInAs));
    fireEvent.submit(email.closest('form')!);
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/register-patient', expect.anything()));
    return mocks.post.mock.calls[0][1];
  }
  it('sends the date with the new patient profile', async () => { expect(await signUpAndIn('new@example.test')).toMatchObject({ dob: '1990-05-06' });
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/patient-dashboard'));
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: copy.notKeptTitle }));
  });
  it('never sends it with another person\'s profile', async () => { expect(await signUpAndIn('other@example.test')).not.toHaveProperty('dob'); });
  it('does not ask a doctor', async () => {
    render(<MemoryRouter><Auth /></MemoryRouter>);
    fireEvent.click((await screen.findAllByRole('button', { name: /create|sign up|register/i })).at(-1)!);
    const tab = await screen.findByRole('tab', { name: 'Doctor' }); fireEvent.mouseDown(tab); fireEvent.click(tab);
    await waitFor(() => expect(screen.queryByLabelText(copy.optionalLabel)).toBeNull());
  });
});

describe('Settings', () => {
  async function open(profile: object, hash = '') {
    mocks.session = { id: 'user-1', email: 'user@example.test', groups: ['patient'] }; mocks.get.mockResolvedValue({ name: 'Test Person', ...profile });
    render(<MemoryRouter initialEntries={[{ ...birthDateSettingsLink, hash }]}><Settings /></MemoryRouter>);
    return screen.findByLabelText(copy.label);
  }
  const save = () => fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
  it('focuses the field when a refused purchase sent the patient here, and saves the date', async () => {
    const field = await open({}, `#${birthDateFieldId}`);
    expect(field).toHaveFocus(); expect(field).toHaveAccessibleDescription(copy.whyInSettings);
    fireEvent.change(field, { target: { value: '1990-05-06' } }); save();
    await waitFor(() => expect(mocks.put).toHaveBeenCalledWith('/patients/user-1', expect.objectContaining({ dob: '1990-05-06' })));
  });
  it('shows a stored date and sends none when there is none', async () => {
    expect(await open({ dob: '1988-04-12' })).toHaveValue('1988-04-12'); cleanup();
    expect(await open({})).toHaveValue(''); save();
    await waitFor(() => expect(mocks.put).toHaveBeenCalled());
    expect(mocks.put.mock.calls[0][1]).not.toHaveProperty('dob');
  });
  it('refuses an impossible date', async () => {
    fireEvent.change(await open({}), { target: { value: '1850-01-01' } }); save();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: copy.invalidTitle })));
    expect(mocks.put).not.toHaveBeenCalled();
  });
});
