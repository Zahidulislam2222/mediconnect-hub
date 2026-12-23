import { z } from 'zod';
import source from '@/content/credential-status.json';

const text = z.string().trim().min(1);
const status = z.object({ title: text, description: text, canUpload: z.boolean() }).strict();
export const credentialStatus = z.object({
  statuses: z.object({ REJECTED_AUTO: status, PENDING_OFFICER_APPROVAL: status }).strict(), noteLabel: text, automaticRefusal: text, upload: text, backToDashboard: text,
}).strict().parse(source);

/** What a doctor's verification status means for them, or null when there is nothing to explain. */
export const explainCredentialStatus = (value: unknown): z.infer<typeof status> | null =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(credentialStatus.statuses, value)
    ? credentialStatus.statuses[value as keyof typeof credentialStatus.statuses] : null;

/** Why a document was refused: the reviewer's own words, or that the automatic check did it (it leaves no note). */
export function refusalReason(status: unknown, note: unknown): { label?: string; text: string } | null {
  if (typeof note === 'string' && note.trim()) return { label: credentialStatus.noteLabel, text: note };
  return status === 'REJECTED_AUTO' ? { text: credentialStatus.automaticRefusal } : null;
}

/** Router state that opens the document upload step on the sign-in page for a doctor who is signed in. */
export const uploadCredentialsState = { uploadCredentials: true } as const;
export const wantsCredentialUpload = (state: unknown): boolean =>
  (state as { uploadCredentials?: unknown } | null)?.uploadCredentials === true;
