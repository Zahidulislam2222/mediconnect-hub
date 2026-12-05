import { z } from 'zod';
import source from '@/content/messages.json';

const text = z.string().trim().min(1);
export const messagesContent = z.object({
  sendFailedTitle: text, sendFailedDescription: text, sendFailedOtherContact: text.includes('{name}'),
  unknownContact: text, lengthLimit: text.includes('{count}').includes('{max}'), unreadableMessage: text, sendLabel: text,
  sendFailedKeptDraft: text, encryptionNotice: text, backToContacts: text,
}).parse(source);
