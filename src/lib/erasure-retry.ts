import { z } from 'zod';
import source from '@/content/erasure-retry.json';
import { api, isRejection } from '@/lib/api';

z.record(z.string(), z.string().trim().min(1)).parse(source);
export const erasureContent = source;

const listSchema = z.object({ erasures: z.array(z.object({
  doctorId: z.string().min(1), steps: z.array(z.string()), startedAt: z.string().nullish() })) });
export type IncompleteErasure = z.infer<typeof listSchema>['erasures'][number];

/** The service's refusal when every step has finished meanwhile (protocol constant). */
const NOTHING_TO_RETRY = 'NOTHING_TO_RETRY';
export const loadIncompleteErasures = async (): Promise<IncompleteErasure[]> => listSchema.parse(await api.get('/doctors/erasures/incomplete')).erasures;
export const retryErasure = (doctorId: string): Promise<unknown> => api.post(`/doctors/erasures/${encodeURIComponent(doctorId)}/retry`, {});
export const isNothingToRetry = (error: unknown): boolean => isRejection(error) && (error.code ?? error.serverReason) === NOTHING_TO_RETRY;
