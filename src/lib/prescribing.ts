import { z } from 'zod';
import source from '@/config/prescribing-policy.json';
import { isRejection, MutationOutcomeUnknownError, rejectionReason, serviceMessage } from './api';

/** The clinical service refuses more refills than this on one prescription; keep both the same. */
export const { maxRefills } = z.object({ maxRefills: z.number().int().positive() }).strict().parse(source);

/** The number of refills typed by the doctor, or null when it is not a whole number the service accepts. */
export function refillsFrom(value: string): number | null {
  const text = value.trim();
  return /^\d{1,3}$/.test(text) && Number(text) <= maxRefills ? Number(text) : null;
}

/**
 * Why a prescription was not signed, or null when that is not certain. The service signs nothing when it answers 4xx,
 * and answers 503 only before signing (a name, permission or safety check could not run).
 */
export function notSignedReason(error: unknown): { safety: boolean; text?: string } | null {
  if (isRejection(error)) return { safety: error.status === 409, text: serviceMessage(error) ?? rejectionReason(error) };
  const reply = error instanceof MutationOutcomeUnknownError ? error.reply : undefined;
  return reply?.status === 503 && reply.error ? { safety: false, text: reply.message ?? reply.error } : null;
}
