import { getUser } from './secure-storage';
import { publicEnv, optionalBackupUrl, optionalCmsUrl, requestTimeout } from '@/config/env';
import apiErrors from '@/content/api-errors.json';
import { cmsContent } from '@/config/cms';
import { CMS_UPLOAD_PATH_PREFIX } from '@/lib/cms-protocol';


function getServiceConfig(endpoint: string) {
    const userRegion = localStorage.getItem('userRegion') || 'US';

    // ─── SECURE STORAGE FIX: Read user role from encrypted storage ───
    let userRole = '';
    try {
        const user = getUser();
        if (user) {
            userRole = user.role || '';
        }
    } catch (e) {
        console.error("Failed to parse user session for routing");
    }

    const isEU = userRegion === 'EU';
    const isDoctorRole = userRole.toLowerCase() === 'doctor' || userRole.toLowerCase() === 'practitioner';

    let primary = '';
    let backup = '';

    // 🟢 1. SHARED UPLOAD ROUTE (Decision based on Role)
    if (endpoint.startsWith('/upload-scan')) {
        if (isDoctorRole) {
            primary = isEU ? publicEnv("VITE_DOCTOR_SERVICE_URL_EU") : publicEnv("VITE_DOCTOR_SERVICE_URL_US");
            backup = isEU ? optionalBackupUrl("VITE_DOCTOR_SERVICE_URL_EU_BACKUP") : optionalBackupUrl("VITE_DOCTOR_SERVICE_URL_US_BACKUP");
        } else {
            primary = isEU ? publicEnv("VITE_PATIENT_SERVICE_URL_EU") : publicEnv("VITE_PATIENT_SERVICE_URL_US");
            backup = isEU ? optionalBackupUrl("VITE_PATIENT_SERVICE_URL_EU_BACKUP") : optionalBackupUrl("VITE_PATIENT_SERVICE_URL_US_BACKUP");
        }
    }
    // 2a. Public Health ELR → doctor-service
    else if (endpoint.startsWith('/public-health/elr')) {
        primary = isEU ? publicEnv("VITE_DOCTOR_SERVICE_URL_EU") : publicEnv("VITE_DOCTOR_SERVICE_URL_US");
        backup = isEU ? optionalBackupUrl("VITE_DOCTOR_SERVICE_URL_EU_BACKUP") : optionalBackupUrl("VITE_DOCTOR_SERVICE_URL_US_BACKUP");
    }
    // 2b. Referrals + Med Reconciliation → doctor-service
    else if (endpoint.startsWith('/referrals') || endpoint.startsWith('/med-reconciliation')) {
        primary = isEU ? publicEnv("VITE_DOCTOR_SERVICE_URL_EU") : publicEnv("VITE_DOCTOR_SERVICE_URL_US");
        backup = isEU ? optionalBackupUrl("VITE_DOCTOR_SERVICE_URL_EU_BACKUP") : optionalBackupUrl("VITE_DOCTOR_SERVICE_URL_US_BACKUP");
    }
    // 2c. Prior Auth + Eligibility → booking-service
    else if (endpoint.startsWith('/prior-auth') || endpoint.startsWith('/eligibility')) {
        primary = isEU ? publicEnv("VITE_BOOKING_SERVICE_URL_EU") : publicEnv("VITE_BOOKING_SERVICE_URL_US");
        backup = isEU ? optionalBackupUrl("VITE_BOOKING_SERVICE_URL_EU_BACKUP") : optionalBackupUrl("VITE_BOOKING_SERVICE_URL_US_BACKUP");
    }
    // 2. Patient & IoT Service
    else if (
        endpoint.startsWith('/patients') ||
        endpoint.startsWith('/register-patient') ||
        endpoint.startsWith('/public') || endpoint.startsWith('/me') ||
        endpoint.startsWith('/vitals') || endpoint.startsWith('/emergency') || endpoint.startsWith('/stats') || endpoint.startsWith('/search') ||
        endpoint.startsWith('/hl7') || endpoint.startsWith('/allergies') || endpoint.startsWith('/immunizations') ||
        endpoint.startsWith('/public-health') ||
        endpoint.startsWith('/fhir') || endpoint.startsWith('/sdoh') || endpoint.startsWith('/mpi') ||
        endpoint.startsWith('/care-plans') || endpoint.startsWith('/bluebutton')
    ) {
        primary = isEU ? publicEnv("VITE_PATIENT_SERVICE_URL_EU") : publicEnv("VITE_PATIENT_SERVICE_URL_US");
        backup = isEU ? optionalBackupUrl("VITE_PATIENT_SERVICE_URL_EU_BACKUP") : optionalBackupUrl("VITE_PATIENT_SERVICE_URL_US_BACKUP");
    }
    // 3. Doctor & Clinical Service
    else if (
        endpoint.startsWith('/doctors') ||
        endpoint.startsWith('/register-doctor') ||
        endpoint.startsWith('/prescription') || endpoint.startsWith('/prescriptions') ||
        endpoint.startsWith('/pharmacy') || endpoint.startsWith('/ehr') || endpoint.startsWith('/relationships') ||
        endpoint.startsWith('/drugs') || endpoint.startsWith('/terminology') ||
        endpoint.startsWith('/cds-hooks') || endpoint.startsWith('/lab')
    ) {
        primary = isEU ? publicEnv("VITE_DOCTOR_SERVICE_URL_EU") : publicEnv("VITE_DOCTOR_SERVICE_URL_US");
        backup = isEU ? optionalBackupUrl("VITE_DOCTOR_SERVICE_URL_EU_BACKUP") : optionalBackupUrl("VITE_DOCTOR_SERVICE_URL_US_BACKUP");
    }
    // 4. Booking, Billing & Subscription Service
    else if (
        endpoint.startsWith('/appointments') ||
        endpoint.startsWith('/analytics') || endpoint.startsWith('/billing') || endpoint.startsWith('/system') ||
        endpoint.startsWith('/subscriptions')
    ) {
        primary = isEU ? publicEnv("VITE_BOOKING_SERVICE_URL_EU") : publicEnv("VITE_BOOKING_SERVICE_URL_US");
        backup = isEU ? optionalBackupUrl("VITE_BOOKING_SERVICE_URL_EU_BACKUP") : optionalBackupUrl("VITE_BOOKING_SERVICE_URL_US_BACKUP");
    }
    // 5. Communication, AI & Chatbot Service
    else if (
        endpoint.startsWith('/chat') || endpoint.startsWith('/video') ||
        endpoint.startsWith('/ai') || endpoint.startsWith('/chatbot')
    ) {
        primary = isEU ? publicEnv("VITE_COMMUNICATION_SERVICE_URL_EU") : publicEnv("VITE_COMMUNICATION_SERVICE_URL_US");
        backup = isEU ? optionalBackupUrl("VITE_COMMUNICATION_SERVICE_URL_EU_BACKUP") : optionalBackupUrl("VITE_COMMUNICATION_SERVICE_URL_US_BACKUP");
    }
    // 6. Admin Service
    else if (endpoint.startsWith('/api/v1/admin')) {
        primary = isEU ? publicEnv("VITE_ADMIN_SERVICE_URL_EU") : publicEnv("VITE_ADMIN_SERVICE_URL_US");
        backup = isEU ? optionalBackupUrl("VITE_ADMIN_SERVICE_URL_EU_BACKUP") : optionalBackupUrl("VITE_ADMIN_SERVICE_URL_US_BACKUP");
    }
    // 7. Staff Service
    else if (
        endpoint.startsWith('/shifts') || endpoint.startsWith('/tasks') ||
        endpoint.startsWith('/announcements') || endpoint.startsWith('/directory')
    ) {
        primary = isEU ? publicEnv("VITE_STAFF_SERVICE_URL_EU") : publicEnv("VITE_STAFF_SERVICE_URL_US");
        backup = isEU ? optionalBackupUrl("VITE_STAFF_SERVICE_URL_EU_BACKUP") : optionalBackupUrl("VITE_STAFF_SERVICE_URL_US_BACKUP");
    }
    // Fallback
    else {
        primary = isEU ? publicEnv("VITE_PATIENT_SERVICE_URL_EU") : publicEnv("VITE_PATIENT_SERVICE_URL_US");
        backup = isEU ? optionalBackupUrl("VITE_PATIENT_SERVICE_URL_EU_BACKUP") : optionalBackupUrl("VITE_PATIENT_SERVICE_URL_US_BACKUP");
    }

    return { primary, backup };
}

export interface ApiRequestOptions {
    signal?: AbortSignal;
    /** A question sent as POST: nothing is stored, so it keeps the short limit of a read. */
    reads?: boolean;
}
export const api = {
    get: (endpoint: string, options?: ApiRequestOptions) => request(endpoint, 'GET', undefined, options),
    post: (endpoint: string, body: any, options?: ApiRequestOptions) => request(endpoint, 'POST', body, options),
    put: (endpoint: string, body: any, options?: ApiRequestOptions) => request(endpoint, 'PUT', body, options),
    delete: (endpoint: string, body?: any, options?: ApiRequestOptions) => request(endpoint, 'DELETE', body, options),
};

class RetryableReadError extends Error {}
/** What a service said in its own error reply: a machine-readable code and a text written for the person who acted. */
export interface ServiceReply { status: number; code?: string; message?: string; error?: string }
/** A write answered with a 5xx by the service itself. */
class UnavailableWriteError extends RetryableReadError {
    constructor(readonly reply: ServiceReply) { super(`API Error: ${reply.status}`); }
}
const textOf = (value: unknown): string | undefined => typeof value === 'string' && value.trim() !== '' ? value : undefined;
/** Services name their refusals in `code`, or in `error` when there is no `code`. */
const replyOf = (status: number, body: any): ServiceReply => ({ status, code: textOf(body?.code) ?? textOf(body?.error), message: textOf(body?.message), error: textOf(body?.error) });
/**
 * The service did not answer definitely: a read timed out, failed in transport or got a 5xx, or a write's outcome is
 * unknown. A scale-to-zero service that is still starting looks like this, so the caller may keep state and retry.
 */
export function isTransientFailure(error: unknown): boolean {
    return error instanceof RetryableReadError || error instanceof MutationOutcomeUnknownError;
}
export class HttpResponseError extends Error {
    /**
     * serverReason is the text the reply body carried; it is absent when the client had to describe the failure.
     * code is the service's machine-readable refusal code, when its reply carried one as text.
     * explanation is the reply's `message` field, which the services write for the user.
     */
    constructor(message: string, readonly status: number, readonly serverReason?: string, readonly code?: string, readonly explanation?: string) { super(message); }
}

// Only these refusals carry a reason written for the person who acted; other 4xx replies are transport codes.
const REASONED_REJECTION_STATUSES = [400, 403, 409];
/** A time-out answered by a gateway: the service may still have finished the request. */
const REQUEST_TIMEOUT = 408;
/** The service definitely refused the request (4xx), so nothing was applied. */
export function isRejection(error: unknown): error is HttpResponseError {
    return error instanceof HttpResponseError && error.status >= 400 && error.status < 500 && error.status !== REQUEST_TIMEOUT;
}
const CODE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/;
/** The service's own reason for a refusal, when it gave one meant for the user: its `message` when `error` is only a code. */
export function rejectionReason(error: unknown): string | undefined {
    if (!isRejection(error) || !REASONED_REJECTION_STATUSES.includes(error.status)) return undefined;
    return error.serverReason && CODE.test(error.serverReason) ? error.explanation : error.serverReason;
}
/** A reply's `error` when it is a sentence for the user; services also use that field for bare codes. */
export const sentenceOf = (text: string | undefined): string | undefined => text !== undefined && !CODE.test(text) ? text : undefined;

/** The next page of a list can no longer be continued; the list has to be read again from the start. */
export const isExpiredCursor = (error: unknown): boolean => isRejection(error) && error.code === 'INVALID_CURSOR';

export class MutationOutcomeUnknownError extends Error {
    readonly code = 'OUTCOME_UNKNOWN';
    /** The service's own 5xx reply, if there was one. Only a code that promises it makes the outcome certain. */
    constructor(readonly reply?: ServiceReply) { super(apiErrors.outcomeUnknown); }
}
/**
 * The text a service wrote for the user about a failed request. A 5xx text counts only with the service's own code:
 * a gateway's "Service Unavailable" explains nothing.
 */
export function serviceMessage(error: unknown): string | undefined {
    if (error instanceof HttpResponseError) return error.explanation;
    return error instanceof MutationOutcomeUnknownError && error.reply?.code ? error.reply.message : undefined;
}

/** Why a request was refused, for the person who acted: some services put it in `message`, others only in `error`. */
export function refusalSentence(error: unknown): string | undefined {
    return serviceMessage(error) ?? (isRejection(error) ? sentenceOf(error.serverReason) : undefined);
}

async function fetchWithTimeout(url: string, options: RequestInit, timeoutMs: number, consume?: (response: Response) => Promise<unknown>) {
    const caller = options.signal;
    caller?.throwIfAborted();
    const controller = new AbortController();
    let onAbort: (() => void) | undefined;
    const cancelled = new Promise<never>((_resolve, reject) => {
        if (caller) {
            onAbort = () => { controller.abort(); reject(caller.reason); };
            caller.addEventListener('abort', onAbort, { once: true });
        }
    });
    let status: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
            // A known 4xx must not become a failover-eligible transport error.
            reject(status !== undefined && status >= 400 && status < 500
                ? new HttpResponseError(`API Error: ${status}`, status)
                : new RetryableReadError(apiErrors.requestTimeout));
            controller.abort();
        }, timeoutMs);
    });
    const read = async () => {
        let response: Response;
        try {
            caller?.throwIfAborted();
            response = await fetch(url, { ...options, signal: controller.signal });
        } catch {
            caller?.throwIfAborted();
            throw new RetryableReadError('REQUEST_TRANSPORT_FAILED');
        }
        caller?.throwIfAborted();
        status = response.status;
        if (status >= 500 && status < 600) {
            // A failed write is never repeated, so its reply is read; a failed read moves on to the backup at once.
            if (options.method !== 'GET' && !consume) throw new UnavailableWriteError(replyOf(status, await response.json().catch(() => undefined)));
            controller.abort();
            throw new RetryableReadError(`API Error: ${status}`);
        }
        // Keep the deadline active through body consumption and JSON parsing.
        return consume ? await consume(response) : await handleResponse(response);
    };
    try {
        return await Promise.race([read(), deadline, cancelled]);
    } finally {
        clearTimeout(timer);
        if (onAbort) caller?.removeEventListener('abort', onAbort);
    }
}

/**
 * Work goes on in the service after the page gave up, so a write needs a limit longer than the service's own (D-51), also
 * when the service is only starting (D-56). An emergency alert keeps the short limit: the person has to be told soon that it
 * is not confirmed and whom to call.
 */
function timeoutSetting(endpoint: string, method: string, reads = false) {
    if (endpoint.startsWith('/upload-scan')) return 'VITE_API_UPLOAD_TIMEOUT_MS';
    if (method === 'DELETE' && endpoint === '/me') return 'VITE_API_ERASURE_TIMEOUT_MS';
    if (method !== 'GET' && ['/appointments', '/billing', '/subscriptions'].some(prefix => endpoint.startsWith(prefix))) return 'VITE_API_PAYMENT_TIMEOUT_MS';
    // It waits until every service has answered, also the ones that start on demand.
    if (endpoint.endsWith('/system/health-check')) return 'VITE_API_WRITE_TIMEOUT_MS';
    const usesModel = ['/ai', '/chatbot'].some(prefix => endpoint.startsWith(prefix))
        || ['/verify-identity', '/verify-diploma'].some(suffix => endpoint.endsWith(suffix));
    if (usesModel) return 'VITE_API_AI_TIMEOUT_MS';
    return method === 'GET' || reads || endpoint === '/emergency' ? 'VITE_API_PRIMARY_TIMEOUT_MS' : 'VITE_API_WRITE_TIMEOUT_MS';
}

async function request(endpoint: string, method: string, body?: any, options?: ApiRequestOptions) {
    options?.signal?.throwIfAborted();
    // 🟢 PROFESSIONAL FIX: Support binary file uploads (FormData) vs JSON
    const isFormData = body instanceof FormData;
    const headers: HeadersInit = isFormData ? {} : { 'Content-Type': 'application/json' };
    
    try {
        const { fetchAuthSession } = await import('aws-amplify/auth');
        options?.signal?.throwIfAborted();
        const session = await fetchAuthSession();
        const token = session.tokens?.idToken?.toString();
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const userRegion = localStorage.getItem('userRegion') || 'US';
        headers['x-user-region'] = userRegion;
    } catch (e) {
        // Guest mode
    }
    // Authentication retrieval can outlive navigation or signout. Recheck before dispatch.
    options?.signal?.throwIfAborted();

    const { primary, backup } = getServiceConfig(endpoint);
    if (!primary) throw new Error("Primary URL missing");

    const cleanEndpoint = endpoint.replace(/^\//, '');
    const primaryUrl = `${primary.replace(/\/$/, '')}/${cleanEndpoint}`;
    
    const primaryTimeout = requestTimeout(timeoutSetting(endpoint, method, options?.reads));

    const fetchOptions = {
        method,
        headers,
        body: isFormData ? body : (body ? JSON.stringify(body) : undefined), 
        signal: options?.signal,
    };

    try {
        return await fetchWithTimeout(primaryUrl, fetchOptions, primaryTimeout);
    } catch (error: unknown) {
        if (method !== 'GET') {
            if (error instanceof HttpResponseError) throw error;
            // A timeout, malformed acknowledgement, or 5xx can follow a committed write.
            throw new MutationOutcomeUnknownError(error instanceof UnavailableWriteError ? error.reply : undefined);
        }
        options?.signal?.throwIfAborted();
        if (backup && error instanceof RetryableReadError) {
            const backupUrl = `${backup.replace(/\/$/, '')}/${cleanEndpoint}`;
            return await fetchWithTimeout(backupUrl, fetchOptions, requestTimeout('VITE_API_BACKUP_TIMEOUT_MS'));
        }
        throw error;
    }
}

async function handleResponse(response: Response) {
    if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        const reason = [errorData?.error, errorData?.message].find((value): value is string => typeof value === 'string' && value.trim() !== '');
        // The imaging service (FastAPI) names its refusals in `detail`.
        const detail = typeof errorData?.detail === 'string' && CODE.test(errorData.detail) ? errorData.detail : undefined;
        const code = typeof errorData?.code === 'string' ? errorData.code : detail;
        const explanation = textOf(errorData?.message);

        if (response.status === 404) throw new HttpResponseError("404_NOT_FOUND", response.status, undefined, undefined, explanation);
        
        if (response.status === 401) throw new HttpResponseError("401 Unauthorized", response.status, undefined, undefined, explanation);

        if (response.status === 403) throw new HttpResponseError(reason ?? "403 Forbidden", response.status, reason, code, explanation);

        throw new HttpResponseError(reason ?? `API Error: ${response.status}`, response.status, reason, code, explanation);
    }
    return await response.json();
}

function cmsUrl(path: string) {
        const base = optionalCmsUrl();
        if (!base) throw new Error('CMS_UNCONFIGURED');
        const decoded = decodeURIComponent(path.split('?')[0]);
        if (!decoded.startsWith('/') || decoded.startsWith('//') || decoded.includes('\\') ||
            decoded.split('/').some(part => part === '..' || part === '.')) throw new Error('INVALID_CMS_PATH');
        const origin = new URL(base);
        const url = new URL(path, origin);
        if (url.origin !== origin.origin || url.username || url.password) throw new Error('INVALID_CMS_ORIGIN');
        return url;
}

/** Public editorial CMS is a separate trust boundary: no application authentication. */
export const cmsApi = {
    get: async (path: string, options?: ApiRequestOptions): Promise<unknown> => {
        options?.signal?.throwIfAborted();
        return fetchWithTimeout(cmsUrl(path).href, { method: 'GET', headers: { Accept: 'application/json' },
            credentials: 'omit', redirect: 'error', signal: options?.signal }, requestTimeout('VITE_API_PRIMARY_TIMEOUT_MS'));
    },
    media: async (source: string, options?: ApiRequestOptions): Promise<Blob> => {
        options?.signal?.throwIfAborted();
        const origin = cmsUrl('/');
        const candidate = new URL(source, origin);
        if (candidate.origin !== origin.origin || candidate.username || candidate.password) throw new Error('INVALID_CMS_MEDIA');
        const url = cmsUrl(candidate.pathname + candidate.search);
        if (!url.pathname.startsWith(CMS_UPLOAD_PATH_PREFIX)) throw new Error('INVALID_CMS_MEDIA');
        const value = await fetchWithTimeout(url.href, { method: 'GET', credentials: 'omit', redirect: 'error',
            signal: options?.signal }, requestTimeout('VITE_API_PRIMARY_TIMEOUT_MS'), async response => {
            if (!response.ok || response.redirected) throw new Error('CMS_MEDIA_UNAVAILABLE');
            const blob = await response.blob();
            if (!cmsContent.mediaMimeTypes.includes(blob.type) || blob.size > cmsContent.mediaMaxBytes) throw new Error('INVALID_CMS_MEDIA');
            return blob;
        });
        if (!(value instanceof Blob)) throw new Error('INVALID_CMS_MEDIA');
        return value;
    },
};
