/**
 * API Layer Unit Tests
 * ====================
 * Tests the service URL routing logic that directs requests to the correct
 * backend microservice based on URL prefix. Also verifies region header inclusion.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// ─── Mock AWS Amplify ───────────────────────────────────────────────────
vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: vi.fn().mockResolvedValue({
    tokens: {
      idToken: { toString: () => 'mock-cognito-id-token' },
    },
  }),
}));

// ─── Mock secure-storage ────────────────────────────────────────────────
vi.mock('../secure-storage', () => ({
  getUser: vi.fn().mockReturnValue({ role: 'patient' }),
}));

// ─── Stub VITE env vars for service URLs ────────────────────────────────
const SERVICE_URLS = {
  VITE_API_PRIMARY_TIMEOUT_MS: '25',
  VITE_API_BACKUP_TIMEOUT_MS: '25',
  VITE_API_AI_TIMEOUT_MS: '500',
  VITE_API_UPLOAD_TIMEOUT_MS: '900',
  VITE_API_PAYMENT_TIMEOUT_MS: '700',
  VITE_API_WRITE_TIMEOUT_MS: '600',
  VITE_API_ERASURE_TIMEOUT_MS: '800',
  VITE_PATIENT_SERVICE_URL_US: 'https://patient.us.example.com',
  VITE_PATIENT_SERVICE_URL_EU: 'https://patient.eu.example.com',
  VITE_PATIENT_SERVICE_URL_US_BACKUP: 'https://patient.us.backup.example.com',
  VITE_PATIENT_SERVICE_URL_EU_BACKUP: 'https://patient.eu.backup.example.com',
  VITE_DOCTOR_SERVICE_URL_US: 'https://doctor.us.example.com',
  VITE_DOCTOR_SERVICE_URL_EU: 'https://doctor.eu.example.com',
  VITE_DOCTOR_SERVICE_URL_US_BACKUP: 'https://doctor.us.backup.example.com',
  VITE_DOCTOR_SERVICE_URL_EU_BACKUP: 'https://doctor.eu.backup.example.com',
  VITE_BOOKING_SERVICE_URL_US: 'https://booking.us.example.com',
  VITE_BOOKING_SERVICE_URL_EU: 'https://booking.eu.example.com',
  VITE_BOOKING_SERVICE_URL_US_BACKUP: 'https://booking.us.backup.example.com',
  VITE_BOOKING_SERVICE_URL_EU_BACKUP: 'https://booking.eu.backup.example.com',
  VITE_COMMUNICATION_SERVICE_URL_US: 'https://comm.us.example.com',
  VITE_COMMUNICATION_SERVICE_URL_EU: 'https://comm.eu.example.com',
  VITE_COMMUNICATION_SERVICE_URL_US_BACKUP: 'https://comm.us.backup.example.com',
  VITE_COMMUNICATION_SERVICE_URL_EU_BACKUP: 'https://comm.eu.backup.example.com',
  VITE_ADMIN_SERVICE_URL_US: 'https://admin.us.example.com',
  VITE_ADMIN_SERVICE_URL_EU: 'https://admin.eu.example.com',
  VITE_ADMIN_SERVICE_URL_US_BACKUP: 'https://admin.us.backup.example.com',
  VITE_ADMIN_SERVICE_URL_EU_BACKUP: 'https://admin.eu.backup.example.com',
  VITE_STAFF_SERVICE_URL_US: 'https://staff.us.example.com',
  VITE_STAFF_SERVICE_URL_EU: 'https://staff.eu.example.com',
  VITE_STAFF_SERVICE_URL_US_BACKUP: 'https://staff.us.backup.example.com',
  VITE_STAFF_SERVICE_URL_EU_BACKUP: 'https://staff.eu.backup.example.com',
  VITE_STORAGE_CIPHER_KEY: 'test-key',
};

for (const [key, value] of Object.entries(SERVICE_URLS)) {
  vi.stubEnv(key, value);
}

// ─── Mock global fetch ──────────────────────────────────────────────────
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// Import AFTER mocking
const { api, isTransientFailure, rejectionReason, serviceMessage } = await import('../api');

describe('API Service URL Routing', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ success: true }),
    });
    localStorage.setItem('userRegion', 'US');
  });

  // ─── Patient Service Routes ─────────────────────────────────────────
  it('routes /patients to patient-service', async () => {
    await api.get('/patients/123');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://patient.us.example.com/patients/123',
      expect.any(Object)
    );
  });

  it('routes /register-patient to patient-service', async () => {
    await api.post('/register-patient', { email: 'test@test.com' });
    expect(mockFetch).toHaveBeenCalledWith(
      'https://patient.us.example.com/register-patient',
      expect.any(Object)
    );
  });

  it('routes /allergies to patient-service', async () => {
    await api.get('/allergies');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://patient.us.example.com/allergies',
      expect.any(Object)
    );
  });

  it('routes /fhir to patient-service', async () => {
    await api.get('/fhir/metadata');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://patient.us.example.com/fhir/metadata',
      expect.any(Object)
    );
  });

  it('routes /care-plans to patient-service', async () => {
    await api.get('/care-plans');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://patient.us.example.com/care-plans',
      expect.any(Object)
    );
  });

  // ─── Doctor Service Routes ──────────────────────────────────────────
  it('routes /doctors to doctor-service', async () => {
    await api.get('/doctors/456');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://doctor.us.example.com/doctors/456',
      expect.any(Object)
    );
  });

  it('routes /prescriptions to doctor-service', async () => {
    await api.get('/prescriptions');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://doctor.us.example.com/prescriptions',
      expect.any(Object)
    );
  });

  it('routes /drugs to doctor-service', async () => {
    await api.get('/drugs/rxnorm/search?term=aspirin');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://doctor.us.example.com/drugs/rxnorm/search?term=aspirin',
      expect.any(Object)
    );
  });

  it('routes /cds-hooks to doctor-service', async () => {
    await api.get('/cds-hooks/services');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://doctor.us.example.com/cds-hooks/services',
      expect.any(Object)
    );
  });

  it('routes /referrals to doctor-service', async () => {
    await api.post('/referrals', { patientId: 'p-123' });
    expect(mockFetch).toHaveBeenCalledWith(
      'https://doctor.us.example.com/referrals',
      expect.any(Object)
    );
  });

  it('routes /public-health/elr to doctor-service (not patient-service)', async () => {
    await api.get('/public-health/elr');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://doctor.us.example.com/public-health/elr',
      expect.any(Object)
    );
  });

  // ─── Booking Service Routes ─────────────────────────────────────────
  it('routes /appointments to booking-service', async () => {
    await api.get('/appointments?patientId=p-123');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://booking.us.example.com/appointments?patientId=p-123',
      expect.any(Object)
    );
  });

  it('routes /billing to booking-service', async () => {
    await api.get('/billing?patientId=p-123');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://booking.us.example.com/billing?patientId=p-123',
      expect.any(Object)
    );
  });

  it('routes /prior-auth to booking-service', async () => {
    await api.post('/prior-auth', { patientId: 'p-123' });
    expect(mockFetch).toHaveBeenCalledWith(
      'https://booking.us.example.com/prior-auth',
      expect.any(Object)
    );
  });

  // ─── Communication Service Routes ───────────────────────────────────
  it('routes /chat to communication-service', async () => {
    await api.get('/chat/history');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://comm.us.example.com/chat/history',
      expect.any(Object)
    );
  });

  it('routes /video to communication-service', async () => {
    await api.post('/video/session', { appointmentId: 'apt-123' });
    expect(mockFetch).toHaveBeenCalledWith(
      'https://comm.us.example.com/video/session',
      expect.any(Object)
    );
  });

  it('routes /ai to communication-service', async () => {
    await api.post('/ai/symptom-check', { text: 'headache' });
    expect(mockFetch).toHaveBeenCalledWith(
      'https://comm.us.example.com/ai/symptom-check',
      expect.any(Object)
    );
  });

  // ─── Admin Service Routes ──────────────────────────────────────────
  it('routes /api/v1/admin to admin-service', async () => {
    await api.get('/api/v1/admin/users');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://admin.us.example.com/api/v1/admin/users',
      expect.any(Object)
    );
  });

  // ─── Staff Service Routes ──────────────────────────────────────────
  it('routes /shifts to staff-service', async () => {
    await api.get('/shifts');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://staff.us.example.com/shifts',
      expect.any(Object)
    );
  });

  it('routes /tasks to staff-service', async () => {
    await api.get('/tasks');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://staff.us.example.com/tasks',
      expect.any(Object)
    );
  });

  it('routes /announcements to staff-service', async () => {
    await api.get('/announcements');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://staff.us.example.com/announcements',
      expect.any(Object)
    );
  });
});

describe('API Region Header', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ success: true }),
    });
  });

  it('includes x-user-region header set to US', async () => {
    localStorage.setItem('userRegion', 'US');
    await api.get('/patients/123');
    const callArgs = mockFetch.mock.calls[0];
    expect(callArgs[1].headers['x-user-region']).toBe('US');
  });

  it('includes x-user-region header set to EU', async () => {
    localStorage.setItem('userRegion', 'EU');
    await api.get('/patients/123');
    const callArgs = mockFetch.mock.calls[0];
    expect(callArgs[1].headers['x-user-region']).toBe('EU');
  });

  it('includes Authorization Bearer token from Cognito', async () => {
    localStorage.setItem('userRegion', 'US');
    await api.get('/patients/123');
    const callArgs = mockFetch.mock.calls[0];
    expect(callArgs[1].headers['Authorization']).toBe('Bearer mock-cognito-id-token');
  });
});

describe('API EU Region Routing', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ success: true }),
    });
    localStorage.setItem('userRegion', 'EU');
  });

  it('routes to EU patient-service URL when region is EU', async () => {
    await api.get('/patients/123');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://patient.eu.example.com/patients/123',
      expect.any(Object)
    );
  });

  it('routes to EU doctor-service URL when region is EU', async () => {
    await api.get('/doctors/456');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://doctor.eu.example.com/doctors/456',
      expect.any(Object)
    );
  });

  it('routes to EU booking-service URL when region is EU', async () => {
    await api.get('/appointments?patientId=p-123');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://booking.eu.example.com/appointments?patientId=p-123',
      expect.any(Object)
    );
  });
});

describe('API Failover', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    localStorage.setItem('userRegion', 'US');
  });

  it.each(['post', 'put', 'delete'] as const)('never replays %s on an ambiguous server error', async (method) => {
    mockFetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });
    await expect(api[method]('/appointments', { id: 'test-appointment' })).rejects.toThrow();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the service\'s own code and text of a failed write, and still calls the outcome unknown', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({ error: 'Payment Failed', code: 'PAYMENT_UNAVAILABLE', message: 'Try later.' }) });
    const error = await api.post('/appointments', {}).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: 'OUTCOME_UNKNOWN', reply: { status: 503, code: 'PAYMENT_UNAVAILABLE', message: 'Try later.' } });
    expect(isTransientFailure(error)).toBe(true); expect(serviceMessage(error)).toBe('Try later.');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a code in "error"', 503, { error: 'ASSISTANT_UNAVAILABLE', message: 'Call 112.' }, 'Call 112.'],
    ['a gateway text without a code', 503, { message: 'Service Unavailable' }, undefined],
    ['a refusal with a text', 403, { error: 'IDENTITY_NOT_VERIFIED', message: 'Call 911.' }, 'Call 911.'],
    ['a refusal without a text', 403, { error: 'Forbidden' }, undefined],
    ['a missing item with a text', 404, { message: 'Doctor is unavailable.' }, 'Doctor is unavailable.'],
  ])('finds the text for the user in %s', async (_label, status, body, text) => {
    mockFetch.mockResolvedValue({ ok: false, status, json: async () => body });
    expect(serviceMessage(await api.post('/appointments', {}).catch((reason: unknown) => reason))).toBe(text);
  });

  it.each(['post', 'put', 'delete'] as const)('never replays %s after a transport failure', async (method) => {
    mockFetch.mockRejectedValue(new TypeError('test network failure'));
    await expect(api[method]('/appointments', { id: 'test-appointment' })).rejects.toThrow();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it.each([400, 401, 403, 404, 409, 429])('does not fail over GET on HTTP %s', async (status) => {
    mockFetch.mockResolvedValue({ ok: false, status, json: async () => ({}) });
    await expect(api.get('/appointments')).rejects.toThrow();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('does not replay a successful response with malformed JSON', async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => { throw new SyntaxError('test invalid JSON'); } });
    await expect(api.get('/appointments')).rejects.toThrow();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('fails over GET once without crossing the selected region', async () => {
    localStorage.setItem('userRegion', 'EU');
    mockFetch.mockRejectedValueOnce(new TypeError('test network failure'))
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ source: 'backup' }) });
    await expect(api.get('/appointments')).resolves.toEqual({ source: 'backup' });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1][0]).toBe('https://booking.eu.backup.example.com/appointments');
  });

  it('fails over to backup on 5xx response', async () => {
    mockFetch
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: () => Promise.resolve({ error: 'Internal Server Error' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ success: true, source: 'backup' }),
      });

    const result = await api.get('/patients/123');
    expect(result).toEqual({ success: true, source: 'backup' });
    // Should have made 2 calls: primary (failed) + backup
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1][0]).toBe('https://patient.us.backup.example.com/patients/123');
  });
});

describe('Full response deadlines and uncertain writes', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    localStorage.setItem('userRegion', 'EU');
    vi.useFakeTimers();
  });
  afterEach(() => { vi.useRealTimers(); });

  it('times out a stalled successful body and permits a same-region read fallback', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => new Promise(() => {}) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ source: 'backup' }) });
    let result: unknown;
    const request = api.get('/appointments').then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(100);
    expect(result).toEqual({ source: 'backup' });
    await request;
    expect(mockFetch.mock.calls[1][0]).toBe('https://booking.eu.backup.example.com/appointments');
    expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it.each(['/chatbot/message', '/ai/symptom-check'])('gives %s the time a model needs, and no more', async path => {
    mockFetch.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve({ ok: true, status: 200, json: async () => ({ reply: 'late' }) }), 400)));
    let result: unknown;
    const request = api.post(path, {}).catch(error => error).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(450);
    await request;
    expect(result).toEqual({ reply: 'late' });
    mockFetch.mockImplementation(() => new Promise(() => {}));
    let failure: unknown;
    const stalled = api.post(path, {}).catch(error => { failure = error; });
    await vi.advanceTimersByTimeAsync(600);
    await stalled;
    expect(failure).toMatchObject({ code: 'OUTCOME_UNKNOWN' });
  });

  // D-51: the service goes on after the page gave up, so a person lost one of ten tries, or stored a scan twice.
  it.each([
    ['/patients/test-user/verify-identity', 500], ['/doctors/test-user/verify-identity', 500], ['/doctors/test-user/verify-diploma', 500], ['/upload-scan', 900],
    ['/appointments', 700], ['/billing/pay', 700], ['/subscriptions/create', 700], ['/subscriptions/upgrade', 700], ['/subscriptions/cancel', 700],
    ['/patients/test-user', 600], ['/doctors/me/rate', 600], ['/prescription', 600], ['/ehr', 600],
  ])('waits for a slow answer of %s, gives up after its own limit and never sends it twice', async (path, limit) => {
    mockFetch.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve({ ok: true, status: 200, json: async () => ({ verified: true }) }), limit - 50)));
    let result: unknown;
    const request = api.post(path, {}).catch(error => error).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(limit);
    await request;
    expect(result).toEqual({ verified: true });
    mockFetch.mockReset(); mockFetch.mockImplementation(() => new Promise(() => {}));
    let failure: unknown;
    const stalled = api.post(path, {}).catch(error => { failure = error; });
    await vi.advanceTimersByTimeAsync(limit + 2000);
    await stalled;
    expect(failure).toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('waits long enough for an account deletion, gives up after its own limit and never sends it twice', async () => {
    mockFetch.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve({ ok: true, status: 200, json: async () => ({ status: 'ERASED_WITH_RETENTION' }) }), 750)));
    const finished = api.delete('/me').catch(error => error);
    await vi.advanceTimersByTimeAsync(800);
    expect(await finished).toEqual({ status: 'ERASED_WITH_RETENTION' });
    mockFetch.mockReset(); mockFetch.mockImplementation(() => new Promise(() => {}));
    const stalled = api.delete('/me').catch(error => error);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await stalled).toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it.each([['an emergency alert, so the person soon learns whom to call,', '/emergency', undefined], ['a question sent as POST', '/ehr', { reads: true }]] as const)('%s keeps the short limit', async (_name, path, options) => {
    mockFetch.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve({ ok: true, status: 200, json: async () => ({}) }), 200)));
    let failure: unknown;
    const request = api.post(path, {}, options).catch(error => { failure = error; });
    await vi.advanceTimersByTimeAsync(300);
    await request;
    expect(failure).toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('settles a stalled write body as outcome unknown without replay', async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: () => new Promise(() => {}) });
    let failure: unknown;
    const request = api.post('/billing/pay', { billId: 'test-bill' }).catch(error => { failure = error; });
    await vi.advanceTimersByTimeAsync(800);
    expect(failure).toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    await request;
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('does not bypass a known authorization denial when its error body stalls', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 403, json: () => new Promise(() => {}) });
    let failure: unknown;
    const request = api.get('/appointments').catch(error => { failure = error; });
    await vi.advanceTimersByTimeAsync(100);
    expect(failure).toBeInstanceOf(Error);
    await request;
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('labels an unreadable write acknowledgement as outcome unknown', async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => { throw new SyntaxError('test-invalid-json'); } });
    await expect(api.post('/billing/pay', { billId: 'test-bill' })).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('rejection reasons', () => {
  beforeEach(() => { mockFetch.mockReset(); localStorage.setItem('userRegion', 'US'); });

  it.each([400, 403, 409])('keeps the reason a %i reply gives', async status => {
    mockFetch.mockResolvedValue({ ok: false, status, json: async () => ({ error: 'test-reason' }) });
    await expect(api.post('/prescriptions/test', {})).rejects.toMatchObject({ status, message: 'test-reason', serverReason: 'test-reason' });
  });

  it.each([400, 403, 409])('offers the %i reason to the user', async status => {
    mockFetch.mockResolvedValue({ ok: false, status, json: async () => ({ error: 'test-reason' }) });
    expect(rejectionReason(await api.post('/prescriptions/test', {}).catch(error => error))).toBe('test-reason');
  });

  it('reads the code the imaging service sends in "detail", but not a sentence', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 403, json: async () => ({ detail: 'ACCOUNT_SUSPENDED' }) });
    await expect(api.post('/prescriptions/test', {})).rejects.toMatchObject({ status: 403, code: 'ACCOUNT_SUSPENDED' });
    mockFetch.mockResolvedValue({ ok: false, status: 403, json: async () => ({ detail: 'Not allowed here' }) });
    expect((await api.post('/prescriptions/test', {}).catch(error => error)).code).toBeUndefined();
  });

  it.each([422, 429])('keeps a %i reason away from the user', async status => {
    mockFetch.mockResolvedValue({ ok: false, status, json: async () => ({ error: 'test-reason' }) });
    const failure = await api.post('/prescriptions/test', {}).catch(error => error);
    expect(failure.serverReason).toBe('test-reason');
    expect(rejectionReason(failure)).toBeUndefined();
  });

  it.each([
    ['an empty body', 409, async () => ({})],
    ['an unreadable body', 400, async () => { throw new SyntaxError('test-invalid-json'); }],
    ['a non-text reason', 409, async () => ({ error: { code: 'test' } })],
  ])('never invents a reason from %s', async (_name, status, json) => {
    mockFetch.mockResolvedValue({ ok: false, status, json });
    const failure = await api.post('/prescriptions/test', {}).catch(error => error);
    expect(failure).toMatchObject({ status, message: `API Error: ${status}` });
    expect(failure.serverReason).toBeUndefined();
  });
});
