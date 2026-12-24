import { z } from "zod";
import httpDefaults from "./http-defaults.json";
import appointmentRoutes from "./appointment-routing.json";
import symptomRoutes from "./symptom-routing.json";
import pushRoutes from "./push-routing.json";

const applicationPath = z.string().regex(/^\/[A-Za-z0-9/_-]+$/).refine(value => !value.includes('//'));
export const pushRouting = z.object({ patient: applicationPath, doctor: applicationPath }).strict().parse(pushRoutes);

export const symptomRouting = z.object({
  assessment: applicationPath, profile: applicationPath, auth: applicationPath,
}).strict().parse(symptomRoutes);

export const appointmentRouting = z.object({
  page: applicationPath, billing: applicationPath,
  checkIn: applicationPath, cancel: applicationPath, consultation: applicationPath,
  book: applicationPath, availability: applicationPath, doctors: applicationPath, schedule: applicationPath,
}).parse(appointmentRoutes);

export const PUBLIC_ENV_NAMES = [
  "VITE_API_PRIMARY_TIMEOUT_MS",
  "VITE_API_BACKUP_TIMEOUT_MS",
  "VITE_API_AI_TIMEOUT_MS",
  "VITE_API_UPLOAD_TIMEOUT_MS",
  "VITE_API_WRITE_TIMEOUT_MS",
  "VITE_API_PAYMENT_TIMEOUT_MS",
  "VITE_API_ERASURE_TIMEOUT_MS",
  "VITE_ADMIN_SERVICE_URL_EU",
  "VITE_ADMIN_SERVICE_URL_EU_BACKUP",
  "VITE_ADMIN_SERVICE_URL_US",
  "VITE_ADMIN_SERVICE_URL_US_BACKUP",
  "VITE_AWS_REGION_EU",
  "VITE_AWS_REGION_US",
  "VITE_BOOKING_SERVICE_URL_EU",
  "VITE_BOOKING_SERVICE_URL_EU_BACKUP",
  "VITE_BOOKING_SERVICE_URL_US",
  "VITE_BOOKING_SERVICE_URL_US_BACKUP",
  "VITE_COGNITO_CLIENT_ADMIN_EU",
  "VITE_COGNITO_CLIENT_ADMIN_US",
  "VITE_COGNITO_CLIENT_DOCTOR_EU",
  "VITE_COGNITO_CLIENT_DOCTOR_US",
  "VITE_COGNITO_CLIENT_PATIENT_EU",
  "VITE_COGNITO_CLIENT_PATIENT_US",
  "VITE_COGNITO_CLIENT_STAFF_EU",
  "VITE_COGNITO_CLIENT_STAFF_US",
  "VITE_COGNITO_IDENTITY_POOL_ID_EU",
  "VITE_COGNITO_IDENTITY_POOL_ID_US",
  "VITE_COGNITO_USER_POOL_ID_EU",
  "VITE_COGNITO_USER_POOL_ID_US",
  "VITE_COMMUNICATION_SERVICE_URL_EU",
  "VITE_COMMUNICATION_SERVICE_URL_EU_BACKUP",
  "VITE_COMMUNICATION_SERVICE_URL_US",
  "VITE_COMMUNICATION_SERVICE_URL_US_BACKUP",
  "VITE_COMMUNICATION_WS_URL_EU",
  "VITE_COMMUNICATION_WS_URL_US",
  "VITE_DOCTOR_SERVICE_URL_EU",
  "VITE_DOCTOR_SERVICE_URL_EU_BACKUP",
  "VITE_DOCTOR_SERVICE_URL_US",
  "VITE_DOCTOR_SERVICE_URL_US_BACKUP",
  "VITE_MONITORING_SOCKET_URL_US",
  "VITE_MONITORING_SOCKET_URL_EU",
  "VITE_PATIENT_SERVICE_URL",
  "VITE_PATIENT_SERVICE_URL_EU",
  "VITE_PATIENT_SERVICE_URL_EU_BACKUP",
  "VITE_PATIENT_SERVICE_URL_US",
  "VITE_PATIENT_SERVICE_URL_US_BACKUP",
  "VITE_S3_DOCTOR_DATA_BUCKET_EU",
  "VITE_S3_DOCTOR_DATA_BUCKET_US",
  "VITE_S3_EHR_RECORDS_BUCKET_EU",
  "VITE_S3_EHR_RECORDS_BUCKET_US",
  "VITE_S3_PATIENT_DATA_BUCKET_EU",
  "VITE_S3_PATIENT_DATA_BUCKET_US",
  "VITE_SIGN_UP",
  "VITE_STAFF_SERVICE_URL_EU",
  "VITE_STAFF_SERVICE_URL_EU_BACKUP",
  "VITE_STAFF_SERVICE_URL_US",
  "VITE_STAFF_SERVICE_URL_US_BACKUP",
  "VITE_STRAPI_API_URL",
  "VITE_STRIPE_PUBLISHABLE_KEY",
] as const;

export type PublicEnvironmentName = (typeof PUBLIC_ENV_NAMES)[number];

// Keep every Vite access statically analyzable so production builds replace the
// values at compile time. Application code consumes only publicEnv().
const rawPublicEnvironment: Record<PublicEnvironmentName, unknown> = {
  VITE_API_PRIMARY_TIMEOUT_MS: import.meta.env.VITE_API_PRIMARY_TIMEOUT_MS,
  VITE_API_BACKUP_TIMEOUT_MS: import.meta.env.VITE_API_BACKUP_TIMEOUT_MS,
  VITE_API_AI_TIMEOUT_MS: import.meta.env.VITE_API_AI_TIMEOUT_MS,
  VITE_API_UPLOAD_TIMEOUT_MS: import.meta.env.VITE_API_UPLOAD_TIMEOUT_MS,
  VITE_API_WRITE_TIMEOUT_MS: import.meta.env.VITE_API_WRITE_TIMEOUT_MS,
  VITE_API_PAYMENT_TIMEOUT_MS: import.meta.env.VITE_API_PAYMENT_TIMEOUT_MS,
  VITE_API_ERASURE_TIMEOUT_MS: import.meta.env.VITE_API_ERASURE_TIMEOUT_MS,
  VITE_ADMIN_SERVICE_URL_EU: import.meta.env.VITE_ADMIN_SERVICE_URL_EU,
  VITE_ADMIN_SERVICE_URL_EU_BACKUP: import.meta.env.VITE_ADMIN_SERVICE_URL_EU_BACKUP,
  VITE_ADMIN_SERVICE_URL_US: import.meta.env.VITE_ADMIN_SERVICE_URL_US,
  VITE_ADMIN_SERVICE_URL_US_BACKUP: import.meta.env.VITE_ADMIN_SERVICE_URL_US_BACKUP,
  VITE_AWS_REGION_EU: import.meta.env.VITE_AWS_REGION_EU,
  VITE_AWS_REGION_US: import.meta.env.VITE_AWS_REGION_US,
  VITE_BOOKING_SERVICE_URL_EU: import.meta.env.VITE_BOOKING_SERVICE_URL_EU,
  VITE_BOOKING_SERVICE_URL_EU_BACKUP: import.meta.env.VITE_BOOKING_SERVICE_URL_EU_BACKUP,
  VITE_BOOKING_SERVICE_URL_US: import.meta.env.VITE_BOOKING_SERVICE_URL_US,
  VITE_BOOKING_SERVICE_URL_US_BACKUP: import.meta.env.VITE_BOOKING_SERVICE_URL_US_BACKUP,
  VITE_COGNITO_CLIENT_ADMIN_EU: import.meta.env.VITE_COGNITO_CLIENT_ADMIN_EU,
  VITE_COGNITO_CLIENT_ADMIN_US: import.meta.env.VITE_COGNITO_CLIENT_ADMIN_US,
  VITE_COGNITO_CLIENT_DOCTOR_EU: import.meta.env.VITE_COGNITO_CLIENT_DOCTOR_EU,
  VITE_COGNITO_CLIENT_DOCTOR_US: import.meta.env.VITE_COGNITO_CLIENT_DOCTOR_US,
  VITE_COGNITO_CLIENT_PATIENT_EU: import.meta.env.VITE_COGNITO_CLIENT_PATIENT_EU,
  VITE_COGNITO_CLIENT_PATIENT_US: import.meta.env.VITE_COGNITO_CLIENT_PATIENT_US,
  VITE_COGNITO_CLIENT_STAFF_EU: import.meta.env.VITE_COGNITO_CLIENT_STAFF_EU,
  VITE_COGNITO_CLIENT_STAFF_US: import.meta.env.VITE_COGNITO_CLIENT_STAFF_US,
  VITE_COGNITO_IDENTITY_POOL_ID_EU: import.meta.env.VITE_COGNITO_IDENTITY_POOL_ID_EU,
  VITE_COGNITO_IDENTITY_POOL_ID_US: import.meta.env.VITE_COGNITO_IDENTITY_POOL_ID_US,
  VITE_COGNITO_USER_POOL_ID_EU: import.meta.env.VITE_COGNITO_USER_POOL_ID_EU,
  VITE_COGNITO_USER_POOL_ID_US: import.meta.env.VITE_COGNITO_USER_POOL_ID_US,
  VITE_COMMUNICATION_SERVICE_URL_EU: import.meta.env.VITE_COMMUNICATION_SERVICE_URL_EU,
  VITE_COMMUNICATION_SERVICE_URL_EU_BACKUP: import.meta.env.VITE_COMMUNICATION_SERVICE_URL_EU_BACKUP,
  VITE_COMMUNICATION_SERVICE_URL_US: import.meta.env.VITE_COMMUNICATION_SERVICE_URL_US,
  VITE_COMMUNICATION_SERVICE_URL_US_BACKUP: import.meta.env.VITE_COMMUNICATION_SERVICE_URL_US_BACKUP,
  VITE_COMMUNICATION_WS_URL_EU: import.meta.env.VITE_COMMUNICATION_WS_URL_EU,
  VITE_COMMUNICATION_WS_URL_US: import.meta.env.VITE_COMMUNICATION_WS_URL_US,
  VITE_DOCTOR_SERVICE_URL_EU: import.meta.env.VITE_DOCTOR_SERVICE_URL_EU,
  VITE_DOCTOR_SERVICE_URL_EU_BACKUP: import.meta.env.VITE_DOCTOR_SERVICE_URL_EU_BACKUP,
  VITE_DOCTOR_SERVICE_URL_US: import.meta.env.VITE_DOCTOR_SERVICE_URL_US,
  VITE_DOCTOR_SERVICE_URL_US_BACKUP: import.meta.env.VITE_DOCTOR_SERVICE_URL_US_BACKUP,
  VITE_MONITORING_SOCKET_URL_US: import.meta.env.VITE_MONITORING_SOCKET_URL_US,
  VITE_MONITORING_SOCKET_URL_EU: import.meta.env.VITE_MONITORING_SOCKET_URL_EU,
  VITE_PATIENT_SERVICE_URL: import.meta.env.VITE_PATIENT_SERVICE_URL,
  VITE_PATIENT_SERVICE_URL_EU: import.meta.env.VITE_PATIENT_SERVICE_URL_EU,
  VITE_PATIENT_SERVICE_URL_EU_BACKUP: import.meta.env.VITE_PATIENT_SERVICE_URL_EU_BACKUP,
  VITE_PATIENT_SERVICE_URL_US: import.meta.env.VITE_PATIENT_SERVICE_URL_US,
  VITE_PATIENT_SERVICE_URL_US_BACKUP: import.meta.env.VITE_PATIENT_SERVICE_URL_US_BACKUP,
  VITE_S3_DOCTOR_DATA_BUCKET_EU: import.meta.env.VITE_S3_DOCTOR_DATA_BUCKET_EU,
  VITE_S3_DOCTOR_DATA_BUCKET_US: import.meta.env.VITE_S3_DOCTOR_DATA_BUCKET_US,
  VITE_S3_EHR_RECORDS_BUCKET_EU: import.meta.env.VITE_S3_EHR_RECORDS_BUCKET_EU,
  VITE_S3_EHR_RECORDS_BUCKET_US: import.meta.env.VITE_S3_EHR_RECORDS_BUCKET_US,
  VITE_S3_PATIENT_DATA_BUCKET_EU: import.meta.env.VITE_S3_PATIENT_DATA_BUCKET_EU,
  VITE_S3_PATIENT_DATA_BUCKET_US: import.meta.env.VITE_S3_PATIENT_DATA_BUCKET_US,
  VITE_SIGN_UP: import.meta.env.VITE_SIGN_UP,
  VITE_STAFF_SERVICE_URL_EU: import.meta.env.VITE_STAFF_SERVICE_URL_EU,
  VITE_STAFF_SERVICE_URL_EU_BACKUP: import.meta.env.VITE_STAFF_SERVICE_URL_EU_BACKUP,
  VITE_STAFF_SERVICE_URL_US: import.meta.env.VITE_STAFF_SERVICE_URL_US,
  VITE_STAFF_SERVICE_URL_US_BACKUP: import.meta.env.VITE_STAFF_SERVICE_URL_US_BACKUP,
  VITE_STRAPI_API_URL: import.meta.env.VITE_STRAPI_API_URL,
  VITE_STRIPE_PUBLISHABLE_KEY: import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY,
};

const nonEmpty = z.string().trim().min(1);
const timeoutSchema = z.coerce.number().int().positive().max(2147483647);

export function requestTimeout(name: keyof typeof httpDefaults): number {
  const result = timeoutSchema.safeParse(rawPublicEnvironment[name] ?? httpDefaults[name]);
  if (!result.success) throw new Error(`Invalid request timeout configuration: ${name}`);
  return result.data;
}
const serviceUrlNames = new Set<PublicEnvironmentName>(
  PUBLIC_ENV_NAMES.filter((name) => name.includes("_URL")),
);

export function publicEnv(name: PublicEnvironmentName): string {
  const raw = rawPublicEnvironment[name];
  const schema = serviceUrlNames.has(name) ? nonEmpty.url() : nonEmpty;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Missing or invalid public configuration: ${name}`);
  }
  return parsed.data;
}

/** Whether people can register themselves. Must match the user pools. A connected build needs the value; local work without one is open. */
export function signUpSetting(): 'open' | 'closed' {
  const result = z.enum(['open', 'closed']).safeParse(rawPublicEnvironment.VITE_SIGN_UP || 'open');
  if (!result.success) throw new Error('Invalid public configuration: VITE_SIGN_UP');
  return result.data;
}

/** Backup service endpoints are optional; nonblank configuration is still validated. */
export function optionalBackupUrl(name: Extract<PublicEnvironmentName, `${string}_URL_${string}_BACKUP`>): string {
  const raw = rawPublicEnvironment[name];
  if (raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return '';
  return publicEnv(name);
}

// Cognito issuer construction is owned by the environment boundary.
export function configuredCognitoIssuer(region: 'US' | 'EU'): string {
  const awsRegion = publicEnv(region === 'EU' ? 'VITE_AWS_REGION_EU' : 'VITE_AWS_REGION_US');
  const pool = publicEnv(region === 'EU' ? 'VITE_COGNITO_USER_POOL_ID_EU' : 'VITE_COGNITO_USER_POOL_ID_US');
  return `https://cognito-idp.${awsRegion}.amazonaws.com/${pool}`;
}

/** CMS is optional until a configured integration actually uses it. */
export function optionalCmsUrl(): string | undefined {
  const raw = rawPublicEnvironment.VITE_STRAPI_API_URL;
  if (raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return undefined;
  return publicEnv('VITE_STRAPI_API_URL');
}

export const isProductionBuild = import.meta.env.MODE === 'production' || import.meta.env.PROD;

/** The public static showcase release (deploy/shared-vps/vite.showcase.config.ts) serves the app with a CSP that only
 * allows its own origin and the CMS, so sign-in and every backend call are unreachable there by design. */
export const isStaticShowcaseBuild =
  typeof __MEDICONNECT_STATIC_SHOWCASE__ !== 'undefined' && __MEDICONNECT_STATIC_SHOWCASE__ === true;

/** Subscription UI may be imported without enabling Stripe. */
export function optionalStripePublishableKey(): string | undefined {
  const raw = rawPublicEnvironment.VITE_STRIPE_PUBLISHABLE_KEY;
  if (raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return undefined;
  return publicEnv('VITE_STRIPE_PUBLISHABLE_KEY');
}

/** Native step-up uses only the configured issuer and the current token's configured audience. */
export function configuredNativeMfaProvider(issuer: unknown, audience: unknown) {
  if (typeof issuer !== 'string' || typeof audience !== 'string') throw new Error('NATIVE_MFA_CONFIGURATION_UNAVAILABLE');
  for (const region of ['US', 'EU'] as const) {
    if (issuer !== configuredCognitoIssuer(region)) continue;
    const clients = region === 'EU'
      ? [publicEnv('VITE_COGNITO_CLIENT_PATIENT_EU'), publicEnv('VITE_COGNITO_CLIENT_DOCTOR_EU'), publicEnv('VITE_COGNITO_CLIENT_ADMIN_EU')]
      : [publicEnv('VITE_COGNITO_CLIENT_PATIENT_US'), publicEnv('VITE_COGNITO_CLIENT_DOCTOR_US'), publicEnv('VITE_COGNITO_CLIENT_ADMIN_US')];
    if (clients.includes(audience)) return { origin: new URL(issuer).origin, clientId: audience };
  }
  throw new Error('NATIVE_MFA_CONFIGURATION_UNAVAILABLE');
}
