import { z } from 'zod';
import copy from '@/content/admin-audit.json';
import { api } from '@/lib/api';

export const auditContent = copy;

const text = z.unknown().optional().transform(value => typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value));
/** The Node services write `patientId` and `details`, the admin service `targetId` and `description`. */
const entry = z.object({ timestamp: text, actorId: text, action: text, region: text, details: text, description: text, patientId: text, targetId: text })
  .transform(({ details, description, patientId, targetId, ...rest }) => ({ ...rest, summary: details || description, person: patientId || targetId }));
export type AuditEntry = z.infer<typeof entry>;

const answer = z.object({ logs: z.array(entry), lastEvaluatedKey: z.record(z.string(), z.unknown()).nullish(),
  /** false = the service could not read everything. Older releases do not send it, and then nothing is claimed. */
  complete: z.boolean().optional() });
export type AuditPage = z.infer<typeof answer>;
export type AuditCursor = NonNullable<AuditPage['lastEvaluatedKey']>;

const AUDIT_LOGS = '/api/v1/admin/audit/logs';
const PAGE_SIZE = 50;

export async function loadAuditPage(filter: { action: string; actorId: string }, cursor?: AuditCursor | null): Promise<AuditPage> {
  const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (filter.action) query.set('action', filter.action);
  if (filter.actorId.trim()) query.set('actor_id', filter.actorId.trim());
  // The cursor is an object; the service expects it back as JSON.
  if (cursor) query.set('start_key', JSON.stringify(cursor));
  return answer.parse(await api.get(`${AUDIT_LOGS}?${query}`));
}
export const loadAuditTrail = async (userId: string): Promise<AuditPage> =>
  answer.parse(await api.get(`${AUDIT_LOGS}/user/${encodeURIComponent(userId)}`));
