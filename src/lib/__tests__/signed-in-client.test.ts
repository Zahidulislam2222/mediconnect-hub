// T8-90 (2026-12-12): a reload configures the app client the session was signed in with, so doctor, admin and staff
// sessions are kept; admin/staff never get the identity pool; the marker is forgotten when that session signs out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, any>,
  listeners: [] as Array<(event: { payload: { event: string } }) => void>,
  signOut: vi.fn(),
}));
vi.mock('aws-amplify/auth', () => ({ signOut: mocks.signOut }));
vi.mock('aws-amplify', () => ({ Amplify: {
  configure: (config: Record<string, any>) => { mocks.config = config; },
  getConfig: () => mocks.config,
} }));
vi.mock('aws-amplify/utils', () => ({ Hub: { listen: (_channel: string, listener: (event: { payload: { event: string } }) => void) => {
  mocks.listeners.push(listener);
  return () => { mocks.listeners = mocks.listeners.filter(item => item !== listener); };
} } }));

type Marker = typeof import('@/lib/signed-in-client');
let SIGNED_IN_CLIENT_KEY: Marker['SIGNED_IN_CLIENT_KEY'];
let clientIdFor: Marker['clientIdFor'];
let forgetSignedInClient: Marker['forgetSignedInClient'];
let getSignedInClient: Marker['getSignedInClient'];
let rememberSignedInClient: Marker['rememberSignedInClient'];
let usesIdentityPool: Marker['usesIdentityPool'];
let getAwsConfig: typeof import('@/aws-config')['getAwsConfig'];
let restoreSignedInClient: typeof import('@/lib/restore-signed-in-client')['restoreSignedInClient'];
let endIdleSession: typeof import('@/lib/restore-signed-in-client')['endIdleSession'];
let marker: Marker;
/** Listeners of the window outlive a test unless they are removed. */
let stops: (() => void)[] = [];

const ENV_NAMES = ['VITE_COGNITO_USER_POOL_ID', 'VITE_COGNITO_IDENTITY_POOL_ID', 'VITE_S3_PATIENT_DATA_BUCKET',
  'VITE_AWS_REGION', 'VITE_COGNITO_CLIENT_PATIENT', 'VITE_COGNITO_CLIENT_DOCTOR', 'VITE_COGNITO_CLIENT_ADMIN',
  'VITE_COGNITO_CLIENT_STAFF'];
/** e.g. VITE_COGNITO_CLIENT_ADMIN + EU -> test-client-admin-eu */
const testValue = (name: string, region: string) =>
  `test-${name.replace(/^VITE_(COGNITO_)?/, '').toLowerCase().replace(/_/g, '-')}-${region.toLowerCase()}`;
const signOutEvent = () => mocks.listeners.forEach(listener => listener({ payload: { event: 'signedOut' } }));

/** The environment boundary reads its values at import, so each test imports fresh modules after stubbing. */
async function load(unset: string[] = []) {
  vi.resetModules();
  for (const region of ['US', 'EU']) for (const name of ENV_NAMES) vi.stubEnv(`${name}_${region}`, testValue(name, region));
  for (const name of unset) vi.stubEnv(name, undefined);
  ({ SIGNED_IN_CLIENT_KEY, clientIdFor, forgetSignedInClient, getSignedInClient, rememberSignedInClient, usesIdentityPool }
    = marker = await import('@/lib/signed-in-client'));
  ({ getAwsConfig } = await import('@/aws-config'));
  const restore = await import('@/lib/restore-signed-in-client');
  endIdleSession = restore.endIdleSession;
  restoreSignedInClient = () => { const stop = restore.restoreSignedInClient(); stops.push(stop); return stop; };
}

beforeEach(async () => {
  localStorage.clear();
  mocks.config = {}; mocks.listeners = []; mocks.signOut.mockReset(); mocks.signOut.mockResolvedValue(undefined);
  await load();
});
afterEach(() => { stops.forEach(stop => stop()); stops = []; vi.unstubAllEnvs(); localStorage.clear(); });

describe('signed-in client marker', () => {
  it('remembers, reads and forgets only kind and region', () => {
    expect(getSignedInClient()).toBeNull();
    rememberSignedInClient({ kind: 'staff', region: 'EU' });
    expect(JSON.parse(localStorage.getItem(SIGNED_IN_CLIENT_KEY)!)).toEqual({ kind: 'staff', region: 'EU' });
    expect(getSignedInClient()).toEqual({ kind: 'staff', region: 'EU' });
    forgetSignedInClient();
    expect(getSignedInClient()).toBeNull();
  });

  it.each(['not json', '{"kind":"root","region":"US"}', '{"kind":"admin","region":"APAC"}',
    '{"kind":"admin","region":"US","token":"x"}', 'null'])('removes a malformed marker %s instead of trusting it', raw => {
    localStorage.setItem(SIGNED_IN_CLIENT_KEY, raw);
    expect(getSignedInClient()).toBeNull();
    expect(localStorage.getItem(SIGNED_IN_CLIENT_KEY)).toBeNull();
  });

  it('refuses to write an invalid marker', () => {
    expect(() => rememberSignedInClient({ kind: 'root' as never, region: 'US' })).toThrow();
    expect(localStorage.getItem(SIGNED_IN_CLIENT_KEY)).toBeNull();
  });

  it('maps each kind and region to its own app client; only patient and doctor use the identity pool', () => {
    expect(clientIdFor({ kind: 'patient', region: 'US' })).toBe('test-client-patient-us');
    expect(clientIdFor({ kind: 'doctor', region: 'EU' })).toBe('test-client-doctor-eu');
    expect(clientIdFor({ kind: 'admin', region: 'US' })).toBe('test-client-admin-us');
    expect(clientIdFor({ kind: 'staff', region: 'EU' })).toBe('test-client-staff-eu');
    expect(['patient', 'doctor', 'admin', 'staff'].map(kind => usesIdentityPool(kind as never))).toEqual([true, true, false, false]);
  });
});

describe('Amplify configuration from the marker', () => {
  it('without a marker uses the patient client of the stored region, as before', () => {
    localStorage.setItem('userRegion', 'EU');
    const cognito = getAwsConfig().Auth!.Cognito as unknown as Record<string, unknown>;
    expect(cognito.userPoolClientId).toBe('test-client-patient-eu');
    expect(cognito.identityPoolId).toBe('test-identity-pool-id-eu');
  });

  it('reads only the patient names without a marker (other clients may be unset)', async () => {
    await load(['VITE_COGNITO_CLIENT_ADMIN_US', 'VITE_COGNITO_CLIENT_STAFF_US', 'VITE_COGNITO_CLIENT_DOCTOR_US']);
    expect((getAwsConfig().Auth!.Cognito as unknown as Record<string, unknown>).userPoolClientId).toBe('test-client-patient-us');
  });

  it('a doctor marker configures the doctor client with the identity pool', () => {
    rememberSignedInClient({ kind: 'doctor', region: 'US' });
    const cognito = getAwsConfig().Auth!.Cognito as unknown as Record<string, unknown>;
    expect(cognito.userPoolClientId).toBe('test-client-doctor-us');
    expect(cognito.identityPoolId).toBe('test-identity-pool-id-us');
  });

  it.each(['admin', 'staff'] as const)('a %s marker configures its portal client with no identity pool or storage', kind => {
    localStorage.setItem('userRegion', 'US');
    rememberSignedInClient({ kind, region: 'EU' });
    const config = getAwsConfig();
    expect(config.Auth!.Cognito).not.toHaveProperty('identityPoolId');
    expect((config.Auth!.Cognito as unknown as Record<string, unknown>).userPoolClientId).toBe(`test-client-${kind}-eu`);
    expect((config.Auth!.Cognito as unknown as Record<string, unknown>).userPoolId).toBe('test-user-pool-id-eu');
    expect(config).not.toHaveProperty('Storage');
  });
});

describe('restoring the client on page load', () => {
  it('sets the region from the marker before configuring, then keeps the session on reload', () => {
    localStorage.setItem('userRegion', 'US');
    rememberSignedInClient({ kind: 'admin', region: 'EU' });
    restoreSignedInClient();
    expect(localStorage.getItem('userRegion')).toBe('EU');
    expect(mocks.config.Auth.Cognito.userPoolClientId).toBe('test-client-admin-eu');
  });

  it('forgets the marker when the remembered client signs out', () => {
    rememberSignedInClient({ kind: 'doctor', region: 'US' });
    restoreSignedInClient();
    signOutEvent();
    expect(getSignedInClient()).toBeNull();
  });

  it('keeps the marker when another client signs out (a sign-in page re-pointed Amplify)', () => {
    rememberSignedInClient({ kind: 'staff', region: 'US' });
    restoreSignedInClient();
    mocks.config = { Auth: { Cognito: { userPoolClientId: 'test-client-patient-us' } } };
    signOutEvent();
    expect(getSignedInClient()).toEqual({ kind: 'staff', region: 'US' });
  });

  it('ignores other auth events', () => {
    rememberSignedInClient({ kind: 'admin', region: 'US' });
    restoreSignedInClient();
    mocks.listeners.forEach(listener => listener({ payload: { event: 'tokenRefresh' } }));
    expect(getSignedInClient()).not.toBeNull();
  });

  it('a sign-out or another person in another tab clears this tab on every page, and an accepted sign-up stays', () => {
    const stop = restoreSignedInClient(), cleared = vi.fn();
    window.addEventListener('mediconnect:session-cleared', cleared);
    const prefix = 'CognitoIdentityServiceProvider.test-client-patient-us';
    const elsewhere = (name: string) => window.dispatchEvent(new StorageEvent('storage', { key: `${prefix}.${name}`, storageArea: localStorage }));
    localStorage.setItem('pending_consent', 'kept');
    localStorage.setItem(`${prefix}.LastAuthUser`, 'b'); localStorage.setItem(`${prefix}.b.refreshToken`, 'token');
    elsewhere('b.refreshToken'); elsewhere('b.accessToken'); expect(cleared).not.toHaveBeenCalled();
    elsewhere('LastAuthUser'); expect(cleared).toHaveBeenCalledTimes(1);
    localStorage.removeItem(`${prefix}.b.refreshToken`);
    elsewhere('b.refreshToken'); expect(cleared).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem('pending_consent')).toBe('kept');
    stop(); elsewhere('b.refreshToken'); expect(cleared).toHaveBeenCalledTimes(2);
    window.removeEventListener('mediconnect:session-cleared', cleared);
  });
});

describe('idle limit across a reload', () => {
  const limit = 24 * 60 * 60_000;
  const idleFor = (ms: number) => localStorage.setItem(marker.LAST_ACTIVITY_KEY, String(Date.now() - ms));

  it('ends a session that was idle longer than the limit while no tab was open, before the first page', async () => {
    rememberSignedInClient({ kind: 'doctor', region: 'US' });
    idleFor(limit + 1000);
    restoreSignedInClient();
    await endIdleSession();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(getSignedInClient()).toBeNull();
    expect(localStorage.getItem(marker.LAST_ACTIVITY_KEY)).toBeNull();
    expect(mocks.config.Auth.Cognito.userPoolClientId).toBe('test-client-patient-us');
  });

  it('also forgets the session when the sign-out call fails', async () => {
    rememberSignedInClient({ kind: 'admin', region: 'EU' });
    idleFor(limit + 1000);
    mocks.signOut.mockRejectedValue(new Error('offline'));
    restoreSignedInClient();
    await endIdleSession();
    expect(getSignedInClient()).toBeNull();
  });

  it('treats an unreadable activity time as expired', async () => {
    rememberSignedInClient({ kind: 'doctor', region: 'US' });
    localStorage.setItem(marker.LAST_ACTIVITY_KEY, 'not a time');
    await endIdleSession();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('keeps a recently active session, and does nothing for a visitor', async () => {
    await endIdleSession();
    rememberSignedInClient({ kind: 'doctor', region: 'US' });
    idleFor(limit - 60_000);
    await endIdleSession();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(getSignedInClient()).toEqual({ kind: 'doctor', region: 'US' });
  });

  it('notes activity at most once a minute and only for a signed-in session', () => {
    marker.noteSessionActivity(1_000_000);
    expect(localStorage.getItem(marker.LAST_ACTIVITY_KEY)).toBeNull();
    rememberSignedInClient({ kind: 'staff', region: 'US' });
    localStorage.setItem(marker.LAST_ACTIVITY_KEY, '1000000');
    marker.noteSessionActivity(1_059_999);
    expect(localStorage.getItem(marker.LAST_ACTIVITY_KEY)).toBe('1000000');
    marker.noteSessionActivity(1_060_000);
    expect(localStorage.getItem(marker.LAST_ACTIVITY_KEY)).toBe('1060000');
  });
});

describe('robust start', () => {
  it('a missing setting for the remembered client falls back to the patient client instead of a blank site', async () => {
    rememberSignedInClient({ kind: 'admin', region: 'US' });
    await load(['VITE_COGNITO_CLIENT_ADMIN_US']);
    restoreSignedInClient();
    expect(mocks.config.Auth.Cognito.userPoolClientId).toBe('test-client-patient-us');
    expect(getSignedInClient()).toBeNull();
  });

  it('an odd stored region counts as US and never turns a good sign-in into a failure', () => {
    rememberSignedInClient({ kind: 'doctor', region: 'us-east-1' });
    expect(getSignedInClient()).toEqual({ kind: 'doctor', region: 'US' });
  });
});
