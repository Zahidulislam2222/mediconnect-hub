// Real Amplify library and browser storage; only the Cognito HTTP service is replaced. The mocked test in
// signed-in-client.test.ts could not see that Amplify keeps its token store on the first configured app client.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Amplify } from 'aws-amplify';
import { fetchAuthSession, signIn, signOut } from 'aws-amplify/auth';
import { cognitoUserPoolsTokenProvider } from 'aws-amplify/auth/cognito';
import { Amplify as AmplifyCore } from '@aws-amplify/core';

type Kind = 'patient' | 'doctor' | 'admin' | 'staff';
type Region = 'US' | 'EU';
const ACCOUNTS = (['US', 'EU'] as Region[]).flatMap(region => (['patient', 'doctor', 'admin', 'staff'] as Kind[]).map(kind => [kind, region] as const));
const client = (kind: Kind, region: Region) => `client${kind}${region}`.toLowerCase();
const pool = (region: Region) => region === 'EU' ? 'eu-central-1_TESTPOOL' : 'us-east-1_TESTPOOL';
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const jwt = (claims: object) => `${encode({ alg: 'none' })}.${encode(claims)}.signature`;
const tokenKeys = () => Object.keys(localStorage).filter(key => /accessToken|idToken|refreshToken|LastAuthUser/.test(key));
let requests: { target: string; body: Record<string, any> }[] = [];
let lifetime = 3600;

const json = (body: object) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/x-amz-json-1.1' } }));
function cognito(input: RequestInfo | URL, init?: RequestInit) {
  const headers = new Headers(init?.headers); const body = JSON.parse(String(init?.body));
  const target = headers.get('x-amz-target')?.split('.').at(-1) ?? '';
  requests.push({ target, body });
  // The identity pool behind patient and doctor sessions (Amplify asks it for storage credentials).
  if (target === 'GetId') return json({ IdentityId: 'test:identity' });
  if (target === 'GetCredentialsForIdentity') return json({ IdentityId: 'test:identity', Credentials: { AccessKeyId: 'synthetic', SecretKey: 'synthetic', SessionToken: 'synthetic', Expiration: Date.now() / 1000 + 3600 } });
  const now = Math.floor(Date.now() / 1000); const id = String(body.ClientId); const region = id.endsWith('eu') ? 'EU' : 'US';
  const claims = { sub: 'user-1', username: 'user-1', iss: `https://cognito-idp.${pool(region).split('_')[0]}.amazonaws.com/${pool(region)}`, iat: now, exp: now + lifetime };
  const answer = target === 'RevokeToken' ? {} : { AuthenticationResult: {
    AccessToken: jwt({ ...claims, client_id: id, token_use: 'access' }), IdToken: jwt({ ...claims, aud: id, token_use: 'id' }),
    RefreshToken: 'refresh-token', ExpiresIn: lifetime, TokenType: 'Bearer' }, ChallengeParameters: {} };
  void input;
  return json(answer);
}

/** A new page load: Amplify's in-memory state is gone, the browser storage stays. */
async function loadPage() {
  (AmplifyCore as unknown as { libraryOptions: object }).libraryOptions = {};
  vi.resetModules();
  const { restoreSignedInClient } = await import('@/lib/restore-signed-in-client');
  stopListening?.();
  stopListening = restoreSignedInClient();
  return { ...await import('@/lib/configure-sign-in'), ...await import('@/lib/signed-in-client') };
}
let stopListening: (() => void) | undefined;
const portalConfig = (kind: Kind, region: Region) => ({ Auth: { Cognito: { userPoolId: pool(region), userPoolClientId: client(kind, region) } } });

async function signInAs(kind: Kind, region: Region) {
  const page = await loadPage();
  page.configureSignIn(portalConfig(kind, region)); // What the sign-in pages do when a role or region is chosen.
  await signIn({ username: 'person@example.test', password: 'synthetic', options: { authFlowType: 'USER_PASSWORD_AUTH' } });
  page.rememberSignedInClient({ kind, region });
}

beforeEach(() => {
  localStorage.clear(); requests = []; lifetime = 3600;
  for (const region of ['US', 'EU'] as Region[]) {
    vi.stubEnv(`VITE_COGNITO_USER_POOL_ID_${region}`, pool(region));
    vi.stubEnv(`VITE_COGNITO_IDENTITY_POOL_ID_${region}`, `${pool(region).split('_')[0]}:00000000-0000-4000-8000-000000000000`);
    for (const name of ['VITE_S3_PATIENT_DATA_BUCKET', 'VITE_AWS_REGION']) vi.stubEnv(`${name}_${region}`, `test-${region}`);
    for (const kind of ['patient', 'doctor', 'admin', 'staff'] as Kind[]) vi.stubEnv(`VITE_COGNITO_CLIENT_${kind.toUpperCase()}_${region}`, client(kind, region));
  }
  vi.stubGlobal('fetch', vi.fn(cognito));
});
afterEach(() => { stopListening?.(); stopListening = undefined; vi.unstubAllEnvs(); vi.unstubAllGlobals(); localStorage.clear(); });

describe.each(ACCOUNTS)('%s signed in in %s', (kind, region) => {
  it('stores the tokens under its own app client, finds and refreshes the session after a reload, and signs out completely', async () => {
    await signInAs(kind, region);
    expect(tokenKeys().length).toBeGreaterThan(0);
    expect(tokenKeys().every(key => key.startsWith(`CognitoIdentityServiceProvider.${client(kind, region)}.`))).toBe(true);

    await loadPage();
    expect(Amplify.getConfig().Auth?.Cognito?.userPoolClientId).toBe(client(kind, region));
    expect((await fetchAuthSession()).tokens?.accessToken.payload.client_id).toBe(client(kind, region));

    requests = [];
    expect((await fetchAuthSession({ forceRefresh: true })).tokens?.accessToken).toBeDefined();
    expect(requests.flatMap(({ body }) => body.ClientId ?? [])).toEqual([client(kind, region)]);

    await signOut();
    await vi.waitFor(() => expect(tokenKeys()).toEqual([]));
  });
});

it('a page load installs the refusal of a late token refresh', async () => {
  await signInAs('patient', 'US'); await loadPage();
  let answer!: () => void; const real = cognito;
  vi.stubGlobal('fetch', (input: RequestInfo, init?: RequestInit) => new Promise(resolve => { answer = () => resolve(real(input, init)); }));
  const refresh = fetchAuthSession({ forceRefresh: true }).catch(() => undefined);
  await vi.waitFor(() => expect(answer).toBeDefined());
  for (const key of tokenKeys()) localStorage.removeItem(key); // Signed out, here or in another tab.
  answer(); await refresh;
  expect(tokenKeys()).toEqual([]);
});

describe('tokens left by earlier releases', () => {
  /** What the released version stored: the tokens of `kind` under the patient client. */
  async function misplacedSession(kind: Kind) {
    await signInAs(kind, 'US');
    for (const key of Object.keys(localStorage).filter(item => item.startsWith('CognitoIdentityServiceProvider.'))) {
      localStorage.setItem(key.replace(client(kind, 'US'), client('patient', 'US')), localStorage.getItem(key)!);
      localStorage.removeItem(key);
    }
    expect(tokenKeys().length).toBeGreaterThan(0);
  }
  it.each(['doctor', 'admin', 'staff'] as Kind[])('removes %s tokens stored under the patient client', async kind => {
    await misplacedSession(kind); await loadPage();
    expect(tokenKeys()).toEqual([]);
  });
  it('removes them also when no sign-in is remembered', async () => {
    await misplacedSession('staff'); localStorage.removeItem('mediconnect:signed-in-client'); await loadPage();
    expect(tokenKeys()).toEqual([]);
  });
  it('keeps a valid patient session that is not remembered, and the keys that let Cognito recognise the device', async () => {
    await signInAs('patient', 'US'); localStorage.removeItem('mediconnect:signed-in-client');
    const device = `CognitoIdentityServiceProvider.${client('staff', 'US')}.user-1.deviceKey`;
    localStorage.setItem(device, 'device'); await loadPage();
    expect((await fetchAuthSession()).tokens).toBeDefined();
    expect(localStorage.getItem(device)).toBe('device');
  });
  it('leaves only the newest account signed in when two were used in one browser', async () => {
    await signInAs('patient', 'US'); await signInAs('admin', 'EU');
    expect(tokenKeys().every(key => key.includes(`.${client('admin', 'EU')}.`))).toBe(true);
  });
});

it('no other file configures Amplify directly', () => {
  const root = path.resolve(process.cwd(), 'src');
  const direct = readdirSync(root, { recursive: true, encoding: 'utf8' }).map(file => file.replace(/\\/g, '/'))
    .filter(file => /\.tsx?$/.test(file) && !file.includes('.test.') && /\bAmplify\s*\.\s*configure\s*\(/.test(readFileSync(path.join(root, file), 'utf8')));
  expect(direct).toEqual(['lib/configure-sign-in.ts']);
});
void cognitoUserPoolsTokenProvider;
