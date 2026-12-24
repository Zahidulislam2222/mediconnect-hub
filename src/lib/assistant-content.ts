import { z } from 'zod';
import source from '@/content/assistant.json';
import settings from '@/config/assistant.json';

const text = z.string().trim().min(1);
export const assistantContent = z.object({
  openLabel: text, title: text, closeLabel: text, restartLabel: text, stopLabel: text, sendLabel: text, inputLabel: text,
  placeholder: text, logLabel: text, aiNotice: text, greeting: text, youLabel: text, assistantLabel: text, writing: text,
  stopped: text, restarted: text, remaining: text.includes('{count}'), sourcesTitle: text, emergencyTitle: text,
  limitReached: text, tooManyRequests: text, refused: text, signedOut: text, unavailable: text, contactPrompt: text, contactLabel: text,
}).strict().parse(source);

/** Must not exceed the limit the assistant service enforces (chatbot.controller.ts, MAX_MESSAGE_LENGTH * 3). */
export const assistantSettings = z.object({ messageMaxLength: z.number().int().positive().max(1500) }).strict().parse(settings);
