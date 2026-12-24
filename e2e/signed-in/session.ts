import type { Page } from '@playwright/test';
import { loadEnv } from 'vite';
import { apiReply, person, type Role } from './data';

/**
 * Signed-in browser sessions with synthetic people only. The real App, guards and Amplify code run; every request
 * that leaves the local test server is answered here, so nothing reaches Cognito, AWS or a MediConnect service.
 * The tokens are unsigned test values: a real service would refuse them.
 */
// The client ids must be the ones the page under test was built with; PLAYWRIGHT_VITE_MODE names a non-default mode.
const env = { ...loadEnv(process.env.PLAYWRIGHT_VITE_MODE ?? 'development', process.cwd(), 'VITE_'), ...process.env };
const clientNames: Record<Role, string> = {
  patient: 'VITE_COGNITO_CLIENT_PATIENT_US', doctor: 'VITE_COGNITO_CLIENT_DOCTOR_US',
  admin: 'VITE_COGNITO_CLIENT_ADMIN_US', staff: 'VITE_COGNITO_CLIENT_STAFF_US',
};
/** The page under test itself: the local test server, or the pages bundled in the Windows app. */
const ownHosts = ['127.0.0.1', 'localhost', 'tauri.localhost'];
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (claims: object) => `${encode({ alg: 'none', typ: 'JWT' })}.${encode(claims)}.${encode({ test: true })}`;

export interface SessionOptions {
  role: Role;
  /** Overrides for one request: return undefined to use the default synthetic answer. */
  reply?: (request: { method: string; path: string; query: URLSearchParams; body: unknown }) => { status?: number; body: unknown } | undefined | Promise<{ status?: number; body: unknown } | undefined>;
  /** Cognito groups in the token; defaults to the role's own group. */
  groups?: string[];
  /** Opens the site without a session; `role` then only names whose data the services return. */
  signedOut?: boolean;
  /** Leaves the cookie question open, as on a first visit. */
  firstVisit?: boolean;
  /** Answers one Cognito user-pool call, for a test that signs in or up; undefined uses the default answer. */
  cognito?: (target: string, body: Record<string, any>) => { status?: number; body: unknown } | undefined;
}

/** Amplify names the identity-pool login after the issuer and refuses a token without one. */
const issuerOf = (poolId: string) => `https://cognito-idp.${poolId.split('_')[0]}.amazonaws.com/${poolId}`;
export const clientIdOf = (role: Role, region: 'US' | 'EU'): string => env[clientNames[role].replace(/US$/, region)] ?? '';
/** Unsigned tokens in the shape Cognito returns after a sign-in with an authenticator code. */
export function syntheticTokens(role: Role, clientId: string) {
  const now = Math.floor(Date.now() / 1000); const { id, name, email } = person[role];
  const region = clientId === clientIdOf(role, 'EU') ? 'EU' : 'US';
  const claims = { iss: issuerOf(env[`VITE_COGNITO_USER_POOL_ID_${region}`] ?? ''), sub: id, 'cognito:username': id, 'cognito:groups': [role], name, email, amr: ['mfa', 'otp', 'pwd'], auth_time: now, iat: now, exp: now + 3600 };
  return { AuthenticationResult: { IdToken: token({ ...claims, aud: clientId, token_use: 'id' }), AccessToken: token({ ...claims, client_id: clientId, username: id, token_use: 'access' }),
    RefreshToken: 'synthetic-refresh-token', ExpiresIn: 3600, TokenType: 'Bearer' }, ChallengeParameters: {} };
}

export async function openSignedIn(page: Page, options: SessionOptions) {
  const { role } = options;
  const clientId = env[clientNames[role]];
  if (!clientId) throw new Error(`${clientNames[role]} is not configured for the browser tests`);
  const poolId = env.VITE_COGNITO_USER_POOL_ID_US;
  if (!poolId) throw new Error('VITE_COGNITO_USER_POOL_ID_US is not configured for the browser tests');
  const iss = issuerOf(poolId);
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: person[role].id, 'cognito:username': person[role].id, 'cognito:groups': options.groups ?? [role],
    name: person[role].name, email: person[role].email, iss, aud: clientId, token_use: 'id', amr: ['mfa', 'otp', 'pwd'],
    auth_time: now, iat: now, exp: now + 3600 };
  const prefix = `CognitoIdentityServiceProvider.${clientId}`;
  const stored: Record<string, string> = {
    [`${prefix}.LastAuthUser`]: claims.sub,
    [`${prefix}.${claims.sub}.idToken`]: token(claims),
    [`${prefix}.${claims.sub}.accessToken`]: token({ ...claims, token_use: 'access', client_id: clientId, username: claims.sub, origin_jti: 'synthetic-session' }),
    [`${prefix}.${claims.sub}.refreshToken`]: 'synthetic-refresh-token',
    [`${prefix}.${claims.sub}.clockDrift`]: '0',
    'mediconnect:signed-in-client': JSON.stringify({ kind: role, region: 'US' }),
    'mediconnect:last-activity': String(Date.now()),
    userRegion: 'US',
    gdpr_consent: JSON.stringify({ essential: true, functional: false, analytics: false, timestamp: new Date().toISOString() }),
  };
  await page.addInitScript(values => {
    // Only the first load of the tab is seeded, so a later sign-out stays signed out across a reload.
    if (sessionStorage.getItem('synthetic-session')) return;
    sessionStorage.setItem('synthetic-session', 'seeded');
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
  }, options.firstVisit ? {} : options.signedOut ? { gdpr_consent: stored.gdpr_consent } : stored);

  const unanswered: string[] = [];
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  await page.route(url => !ownHosts.includes(url.hostname), async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (body: unknown, status = 200) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (/^cognito-(idp|identity)\./.test(url.hostname)) {
      const target = request.headers()['x-amz-target'] ?? '';
      const own = options.cognito?.(target.split('.').at(-1) ?? '', request.postDataJSON() ?? {});
      if (own) return json(own.body, own.status ?? 200);
      if (target.endsWith('.GetId')) return json({ IdentityId: 'us-east-1:00000000-0000-4000-8000-000000000000' });
      if (target.endsWith('.GetCredentialsForIdentity')) return json({ IdentityId: 'us-east-1:00000000-0000-4000-8000-000000000000',
        Credentials: { AccessKeyId: 'SYNTHETIC', SecretKey: 'synthetic', SessionToken: 'synthetic', Expiration: now + 3600 } });
      if (target.endsWith('.GetUser')) return json({ Username: claims.sub, UserAttributes: [
        { Name: 'sub', Value: claims.sub }, { Name: 'name', Value: claims.name }, { Name: 'email', Value: claims.email }] });
      return json({});
    }
    let body: unknown;
    try { body = request.postDataJSON(); } catch { body = undefined; }
    const call = { method: request.method(), path: url.pathname, query: url.searchParams, body };
    const answer = await options.reply?.(call) ?? apiReply(call, role);
    if (!answer) { unanswered.push(`${call.method} ${call.path}`); return json({ error: 'No synthetic answer' }, 404); }
    return json(answer.body, answer.status ?? 200);
  });
  await page.routeWebSocket(url => !ownHosts.includes(url.hostname), socket => socket.close());
  return { unanswered };
}
