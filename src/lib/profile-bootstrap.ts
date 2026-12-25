import { HttpResponseError } from '@/lib/api';

/** The service answered that there is nothing under this address (404), which is not a failure. */
export const isMissing = (error: unknown): boolean => error instanceof HttpResponseError && error.status === 404;
export const isProfileMissing = isMissing;

export function verifyOwnProfile(value: unknown, subject: string, role: 'patient' | 'doctor'): void {
  const field = role === 'patient' ? 'patientId' : 'doctorId';
  if (!subject || !value || typeof value !== 'object' || Array.isArray(value)
    || (value as Record<string, unknown>)[field] !== subject
    || 'error' in value) {
    throw new Error('INVALID_PROFILE_RESPONSE');
  }
}
