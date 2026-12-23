import { z } from 'zod';
import source from '@/content/messages.json';

const text = z.string().trim().min(1);
const withName = text.includes('{name}');
export const messagesContent = z.object({
  pageTitle: text, pageSubtitle: text, searchLabel: text, searchPlaceholder: text, contactsLabel: text, contactsLoading: text,
  noContacts: text, noSearchResults: text, contactsFailed: text, retry: text, roleDoctor: text, rolePatient: text,
  selectTitle: text, selectDescription: text, openAppointments: text, conversationLabel: withName, historyLoading: text,
  historyFailed: text, emptyConversation: withName, connectionLive: text, connectionOpen: text, connectionConnecting: text, connectionOffline: text,
  refresh: text, inputLabel: withName, inputPlaceholder: withName, sendLabel: text, sentByYou: text, sent: text, sending: text,
  notSent: text, notConfirmed: text, sendAgain: text, discard: text, sendFailedTitle: text, sendFailedDescription: withName,
  sendUnconfirmedTitle: text, sendUnconfirmedDescription: withName, unknownContact: text,
  lengthLimit: text.includes('{count}').includes('{max}'), unreadableMessage: text, encryptionNotice: text, backToContacts: text,
}).strict().parse(source);

export const withContactName = (template: string, name: string) => template.split('{name}').join(name);
