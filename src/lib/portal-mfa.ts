// Admin/staff portal sign-in must always prove a fresh authenticator code (T8-88/T8-89, 2026-12-12).
// The user pool remembers every browser without asking (DeviceOnlyRememberedOnUserPrompt=false) and a remembered
// browser skips the code: the token then asserts only a password (amr ["pwd"]) and the backend refuses sensitive
// actions with MFA_STEP_UP_REQUIRED. The portal therefore marks its browser "not remembered" after every sign-in:
// the device stays tracked (token refresh keeps working) but can no longer skip the code.
import { fetchAuthSession } from 'aws-amplify/auth';
import { cognitoUserPoolsTokenProvider } from 'aws-amplify/auth/cognito';
import { configuredCognitoIssuer, requestTimeout } from '@/config/env';

// Cognito JSON protocol constants, not deployment configuration.
const UPDATE_DEVICE_STATUS = 'AWSCognitoIdentityProviderService.UpdateDeviceStatus';
const NOT_REMEMBERED = 'not_remembered';
// OIDC "amr" value Cognito sets when the sign-in included a second factor.
const MFA_METHOD = 'mfa';

/** True only when the ID token says the sign-in used a second factor. */
export function hasMfaAuthentication(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) return false;
  const amr = (payload as { amr?: unknown }).amr;
  return Array.isArray(amr) && amr.every(method => typeof method === 'string') && amr.includes(MFA_METHOD);
}

/**
 * Marks the signed-in browser as not remembered in Cognito, so its next sign-in asks for the code. Returns false when
 * there is nothing to update (no session or no tracked device); throws when Cognito refuses or does not answer.
 */
export async function stopRememberingThisBrowser(region: 'US' | 'EU'): Promise<boolean> {
  const [session, device] = await Promise.all([
    fetchAuthSession(), cognitoUserPoolsTokenProvider.tokenOrchestrator.getDeviceMetadata(),
  ]);
  const accessToken = session.tokens?.accessToken?.toString();
  if (!accessToken || !device?.deviceKey) return false;
  const response = await fetch(new URL(configuredCognitoIssuer(region)).origin, {
    method: 'POST', credentials: 'omit', redirect: 'error',
    headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': UPDATE_DEVICE_STATUS },
    body: JSON.stringify({ AccessToken: accessToken, DeviceKey: device.deviceKey, DeviceRememberedStatus: NOT_REMEMBERED }),
    signal: AbortSignal.timeout(requestTimeout('VITE_API_PRIMARY_TIMEOUT_MS')),
  });
  if (!response.ok) throw new Error('DEVICE_STATUS_NOT_UPDATED');
  return true;
}
