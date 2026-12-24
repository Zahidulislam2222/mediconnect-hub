/** Assistant API client. */
import { z } from 'zod';
import { api } from './api';

const source = z.object({ id: z.string(), title: z.string().trim().min(1) });
/** Only the text is required: an odd optional field must not hide an answer the user is waiting for. */
const answerSchema = z.object({
  message: z.string().trim().min(1),
  sessionId: z.string().min(1).optional().catch(undefined),
  intent: z.string().optional().catch(undefined),
  remaining: z.number().int().nonnegative().optional().catch(undefined),
  sources: z.array(z.unknown()).optional().catch(undefined)
    .transform(list => (list ?? []).flatMap(item => { const parsed = source.safeParse(item); return parsed.success ? [parsed.data] : []; })),
});
export type AssistantAnswer = z.infer<typeof answerSchema>;

/** The service's intent for a message that may describe an emergency; its text is shown as an alert. */
export const EMERGENCY_INTENT = 'emergency';
/** The service's reasons for a 429 that lasts until the end of the day (messages or answer length used up). */
export const DAILY_LIMIT_REASONS: readonly string[] = ['RATE_LIMIT_EXCEEDED', 'TOKEN_LIMIT_EXCEEDED'];

export const chatbotApi = {
  /** A null message asks for the greeting and starts a conversation. */
  sendMessage: async (message: string | null, sessionId?: string, signal?: AbortSignal): Promise<AssistantAnswer> =>
    answerSchema.parse(await api.post('/chatbot/message', { message, sessionId }, { signal })),
};
