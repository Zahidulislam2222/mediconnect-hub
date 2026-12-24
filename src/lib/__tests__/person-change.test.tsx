// Second review M2, m2, m8: nothing of one person stays for the next one on this browser.
import type * as AmplifyAuthModule from 'aws-amplify/auth';
import type * as PortalMfaModule from '@/lib/portal-mfa';
import type * as EnvModule from '@/config/env';
import type * as ApiModule from '@/lib/api';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatWidget } from '@/components/chat/ChatWidget';
import { Toaster } from '@/components/ui/toaster';
import { toast } from '@/hooks/use-toast';
import AdminStaffAuth from '@/pages/AdminStaffAuth';
import PatientRecords from '@/pages/PatientRecords';
import { assistantContent } from '@/lib/assistant-content';
import { getPendingAcceptance, recordTermsAcceptance } from '@/lib/consent';
import { clearAllSensitive, getUser, setUser } from '@/lib/secure-storage';
import { noteUnconfirmedBooking, unconfirmedBooking } from '@/lib/unconfirmed-booking';

const mocks = vi.hoisted(() => ({ session: null as null | object, signOut: vi.fn(), post: vi.fn(), get: vi.fn() }));
vi.mock('aws-amplify/auth', async importOriginal => ({ ...await importOriginal<typeof AmplifyAuthModule>(),
  getCurrentUser: async () => { if (!mocks.session) throw new Error('TEST_NO_SESSION'); return { userId: 'staff-1' }; },
  fetchAuthSession: async () => mocks.session ?? {}, signOut: mocks.signOut, signIn: async () => ({ isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_TOTP_CODE' } }),
  confirmSignIn: async () => { mocks.session = tokens(['staff']); return { isSignedIn: true }; } }));
vi.mock('@/lib/portal-mfa', async importOriginal => ({ ...await importOriginal<typeof PortalMfaModule>(), stopRememberingThisBrowser: async () => true }));
vi.mock('@/config/env', async importOriginal => ({ ...await importOriginal<typeof EnvModule>(), isStaticShowcaseBuild: false,
  publicEnv: (name: string) => name.includes('USER_POOL_ID') ? 'us-east-1_Test' : name }));
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof ApiModule>(), api: { get: mocks.get, post: mocks.post } }));
vi.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ onLogout }: { onLogout: () => void }) => <button onClick={onLogout}>Test sign out</button> }));

const tokens = (groups: string[]) => ({ tokens: { idToken: { payload: { sub: 'staff-1', email: 'staff@example.test', name: 'Staff Person', amr: ['mfa', 'otp', 'pwd'], 'cognito:groups': groups } } } });
const SECRET = 'My private question';
beforeEach(() => {
  mocks.session = null; mocks.signOut.mockImplementation(async () => { mocks.session = null; });
  mocks.post.mockResolvedValue({ message: 'Assistant answer', sessionId: 'session-1' }); mocks.get.mockResolvedValue({ existingBookings: [] });
});
afterEach(() => { cleanup(); act(() => clearAllSensitive()); localStorage.clear(); vi.clearAllMocks(); });

/** A patient who asked the assistant something, has a booking in doubt, an open emergency notice and a recorded acceptance. */
async function patientWasHere() {
  setUser({ id: 'patient-1', role: 'patient', name: 'Patient Person' });
  noteUnconfirmedBooking({ patientId: 'patient-1', doctorId: 'doctor-1', doctorName: 'Dr. Private', start: '2027-01-04T09:00:00Z' });
  recordTermsAcceptance('patient@example.test');
  act(() => { toast({ title: 'Alert not confirmed for Patient Person', duration: Infinity }); });
  fireEvent.click(await screen.findByRole('button', { name: assistantContent.openLabel }));
  await screen.findByText('Assistant answer');
  fireEvent.change(screen.getByRole('textbox', { name: assistantContent.inputLabel }), { target: { value: SECRET } });
  fireEvent.keyDown(screen.getByRole('textbox', { name: assistantContent.inputLabel }), { key: 'Enter' });
  fireEvent.submit(screen.getByRole('textbox', { name: assistantContent.inputLabel }).closest('form') ?? document.body);
  await screen.findByText(SECRET);
}
function nothingIsLeft() {
  expect(screen.queryByText(SECRET)).toBeNull();
  expect(screen.queryByText('Alert not confirmed for Patient Person')).toBeNull();
  expect(unconfirmedBooking()).toBeNull();
  expect(localStorage.getItem('pending_consent')).toBeNull();
}
const portal = () => render(<MemoryRouter initialEntries={['/admin-auth']}><AdminStaffAuth /><ChatWidget /><Toaster /></MemoryRouter>);

it('patient, then the portal, then a staff sign-in', async () => {
  portal(); await screen.findByLabelText('Email Address');
  await patientWasHere();
  // Only looking at the portal ends nothing.
  expect(unconfirmedBooking()).not.toBeNull();
  fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: 'staff@example.test' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-only-value' } });
  fireEvent.click(screen.getByRole('button', { name: /Authenticate/ }));
  fireEvent.change(await screen.findByLabelText('Six-digit authenticator code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify & Continue' }));
  await waitFor(() => expect(getUser()?.role).toBe('staff'));
  nothingIsLeft();
  // The notice itself, and for a moment also its announcement for screen readers.
  expect(screen.getAllByText(/Welcome, Staff Person/)[0]).toBeInTheDocument();
});
it.each([['a session without a code', () => { const session = tokens(['staff']); session.tokens.idToken.payload.amr = ['pwd']; return session; }], ['a session of another kind', () => tokens(['patient'])]])(
  'clears when the portal ends %s', async (_name, session) => {
  noteUnconfirmedBooking({ patientId: 'patient-1', doctorId: 'doctor-1', doctorName: 'Dr. Private', start: '2027-01-04T09:00:00Z' });
  setUser({ id: 'patient-1', role: 'patient' });
  mocks.session = session(); portal();
  await waitFor(() => expect(mocks.signOut).toHaveBeenCalled());
  await waitFor(() => expect(unconfirmedBooking()).toBeNull());
  expect(getUser()).toBeNull();
});
it('clears after the sign-out on the records page, also when the sign-out call fails', async () => {
  noteUnconfirmedBooking({ patientId: 'patient-1', doctorId: 'doctor-1', doctorName: 'Dr. Private', start: '2027-01-04T09:00:00Z' });
  mocks.signOut.mockRejectedValue(new Error('TEST_OFFLINE'));
  render(<MemoryRouter><PatientRecords /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Test sign out' }));
  await waitFor(() => expect(unconfirmedBooking()).toBeNull());
});
it('keeps a message that explains the sign-out itself', () => {
  render(<Toaster />);
  act(() => { toast({ title: 'Erasure stages completed', keepAfterSignOut: true }); });
  act(() => clearAllSensitive());
  expect(screen.getByText('Erasure stages completed')).toBeInTheDocument();
});
it('keeps an acceptance only while the same person finishes signing up', () => {
  recordTermsAcceptance('patient@example.test');
  clearAllSensitive({ keepPendingAcceptance: true });
  expect(getPendingAcceptance('patient@example.test')).not.toBeNull();
  clearAllSensitive();
  expect(localStorage.getItem('pending_consent')).toBeNull();
});

const root = path.resolve('src');
const sources = (readdirSync(root, { recursive: true }) as string[]).filter(file => /\.tsx?$/.test(file) && !/\.test\./.test(file))
  .map(file => ({ file, text: readFileSync(path.join(root, file), 'utf8') }));
it('every file that signs somebody out also clears their data', () => {
  expect(sources.filter(({ text }) => /\bawait endIdentitySession\(\)|= endIdentitySession\(\)/.test(text) && !/clearAllSensitive\(/.test(text)).map(({ file }) => file)).toEqual([]);
});
it('only one file asks the sign-in library to sign out, because the library hides a failure (D-55)', () => {
  const users = (pattern: RegExp) => sources.filter(({ text }) => pattern.test(text)).map(({ file }) => file.replace(/\\/g, '/')).sort();
  expect(sources.filter(({ text }) => /\bsignOut\b/.test(text.match(/import \{[^}]*\} from ['"]aws-amplify\/auth['"]/g)?.join() ?? ''))
    .map(({ file }) => file.replace(/\\/g, '/'))).toEqual(['lib/end-identity-session.ts']);
  // Pages end a session through the shared hook; these handle a session that was refused, left over or idle at the start.
  expect(users(/import \{[^}]*\bendIdentitySession\b/)).toEqual(['context/VerifiedSession.tsx', 'lib/end-session.ts',
    'lib/restore-signed-in-client.ts', 'pages/AdminStaffAuth.tsx', 'pages/Auth.tsx']);
});
it('no page writes a raw error into the console, where it can hold personal data', () => {
  // Every use must be a direct call with fixed texts and errorName(...) only: no value, no template with values, no `.catch(console.error)`.
  const allowed = /^console\.\w+\(\s*(?:(?:'[^'\n]*'|"[^"\n]*"|errorName\(\w+(?:\.\w+)*\))\s*,?\s*)*\)/;
  const uses = sources.flatMap(({ file, text }) => [...text.replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/[^\n]*/g, '').matchAll(/\bconsole\b[\s\S]{0,300}/g)].map(([use]) => ({ file, use })));
  expect(uses.length).toBeGreaterThan(10);
  expect(uses.filter(({ use }) => !allowed.test(use)).map(({ file, use }) => `${file}: ${use.split('\n')[0]}`)).toEqual([]);
});
it('no source claims users, ratings or cover that nobody measured', () => {
  expect(sources.filter(({ text }) => /50,000\+|App Rating|24\/7 Care/.test(text)).map(({ file }) => file)).toEqual([]);
});
