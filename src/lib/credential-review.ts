import { z } from 'zod';
import contentSource from '@/content/credential-review.json';
import policySource from '@/config/credential-review.json';
import { api, isRejection } from '@/lib/api';
import { readableText } from '@/lib/readable-text';

const text = z.string().trim().min(1);
/** Refusals the doctor service names (protocol constants); each has its own explanation. */
const refusal = z.enum(['REVIEW_CHANGED', 'NOT_WAITING_FOR_REVIEW', 'IDENTITY_NOT_VERIFIED', 'DIPLOMA_MISSING']);
export type ReviewRefusal = z.infer<typeof refusal>;

const { errors, reviewDoctor, unnamedDoctor, noteHint, approvedDescription, rejectedDescription, ...plain } = contentSource;
z.record(z.string(), text).parse(plain);
z.object({ reviewDoctor: text.includes('{name}'), unnamedDoctor: text.includes('{id}'), noteHint: text.includes('{min}').includes('{max}'),
  approvedDescription: text.includes('{name}'), rejectedDescription: text.includes('{name}'), errors: z.object(
    Object.fromEntries(refusal.options.map(code => [code, text])) as Record<ReviewRefusal, typeof text>).strict() })
  .parse({ errors, reviewDoctor, unnamedDoctor, noteHint, approvedDescription, rejectedDescription });
export const reviewContent = contentSource;

export const reviewPolicy = z.object({ noteMinLength: z.number().int().positive(), noteMaxLength: z.number().int().positive() })
  .strict().refine(policy => policy.noteMinLength <= policy.noteMaxLength).parse(policySource);

const optionalText = z.string().nullish();
const listSchema = z.object({ reviews: z.array(z.object({
  doctorId: text, name: optionalText, specialization: optionalText, createdAt: optionalText })) });
const detailSchema = z.object({
  doctorId: text, name: optionalText, email: optionalText, specialization: optionalText, licenseNumber: optionalText,
  verificationStatus: optionalText, isIdentityVerified: z.boolean(), isDiplomaAutoVerified: z.boolean(), extractedText: optionalText,
  // Opened by the administrator, so only a web address is accepted.
  diplomaViewUrl: z.string().url().refine(url => /^https?:\/\//i.test(url)).nullish(), reviewVersion: text,
});
export type WaitingDoctor = z.infer<typeof listSchema>['reviews'][number];
export type CredentialReview = z.infer<typeof detailSchema>;
export type ReviewDecision = 'APPROVE' | 'REJECT';

export const loadWaitingDoctors = async (): Promise<WaitingDoctor[]> => listSchema.parse(await api.get('/doctors/credential-reviews')).reviews;
export const loadCredentialReview = async (doctorId: string): Promise<CredentialReview> => 
  detailSchema.parse(await api.get(`/doctors/credential-reviews/${encodeURIComponent(doctorId)}`));
export const decideCredentialReview = (doctorId: string, decision: ReviewDecision, note: string, reviewVersion: string): Promise<unknown> =>
  api.post(`/doctors/credential-reviews/${encodeURIComponent(doctorId)}`, { decision, note, reviewVersion });

export function reviewRefusal(error: unknown): ReviewRefusal | undefined {
  if (!isRejection(error)) return undefined;
  const code = refusal.safeParse(error.code ?? error.serverReason);
  return code.success ? code.data : undefined;
}

const labels = { protected: contentSource.protected, missing: contentSource.notProvided };
/** A stored name or email for the admin pages: never ciphertext. */
export const shown = (value: unknown): string => readableText(value, labels);
/** Names a doctor in a control or message even when the name itself cannot be shown. */
export const doctorLabel = ({ doctorId, name }: Pick<WaitingDoctor, 'doctorId' | 'name'>): string => {
  const readable = shown(name);
  return readable === labels.protected || readable === labels.missing ? unnamedDoctor.replace('{id}', doctorId) : readable;
};
