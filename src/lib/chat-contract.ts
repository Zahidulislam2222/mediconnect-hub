/**
 * Contract for POST /chat/ws-event (communication-service, backend ChatWsEventBody in shared/validation.ts):
 * { type: 'message' | 'typing' | 'read', recipientId, content?, appointmentId?, messageId? }. The backend drops unlisted keys,
 * so the web must send exactly these field names (T7-22: the old { routeKey, body: { recipientId, text } } shape was
 * rejected on every send).
 */
/** Protocol constant: must equal ChatWsEventBody content .max(10000) in the backend shared/validation.ts. */
export const CHAT_MESSAGE_MAX_LENGTH = 10000;

/** A value encrypted by the backend's encryptPHI ("phi:aes1:..." or legacy "phi:kms:...", backend isPhiCiphertext);
 * such a value must never be shown as message text. Plain text that merely starts with "phi:" is shown. */
const ENCRYPTED_VALUE = /^phi:(?:aes1|kms):/;

export interface ChatMessagePayload {
    type: 'message';
    recipientId: string;
    content: string;
    /** Chosen once per message and repeated on every resend, so the service stores the message once (T8-56). */
    messageId: string;
}

/** Refusal code: this id was already used for a different message; nothing was stored. */
export const MESSAGE_ID_REUSED = 'MESSAGE_ID_REUSED';
export const newMessageId = (): string => crypto.randomUUID();

/** Builds the send payload, or returns null when there is nothing valid to send. */
export function buildChatMessagePayload(recipientId: string | null | undefined, text: string, messageId: string): ChatMessagePayload | null {
    const content = text.trim();
    const recipient = recipientId?.trim();
    if (!recipient || !content || content.length > CHAT_MESSAGE_MAX_LENGTH) return null;
    return { type: 'message', recipientId: recipient, content, messageId };
}

interface ChatHistoryItem {
    text?: unknown;
    resource?: { payload?: Array<{ contentString?: unknown }> };
}

/**
 * The text to show for a chat item. History rows carry the decrypted text in `text`; the FHIR copy in
 * resource.payload[0].contentString is stored encrypted, so it is only a fallback and never shown while encrypted.
 * Returns null when there is no readable text.
 */
export function chatMessageText(message: ChatHistoryItem): string | null {
    if (typeof message.text === 'string' && message.text && !ENCRYPTED_VALUE.test(message.text)) return message.text;
    const fhirText = message.resource?.payload?.[0]?.contentString;
    if (typeof fhirText === 'string' && fhirText && !ENCRYPTED_VALUE.test(fhirText)) return fhirText;
    return null;
}
