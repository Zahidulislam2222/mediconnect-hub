/**
 * Contract for POST /chat/ws-event (communication-service, backend ChatWsEventBody in shared/validation.ts):
 * { type: 'message' | 'typing' | 'read', recipientId, content?, appointmentId? }. The backend drops unlisted keys,
 * so the web must send exactly these field names (T7-22: the old { routeKey, body: { recipientId, text } } shape was
 * rejected on every send).
 */
/** Protocol constant: must equal ChatWsEventBody content .max(10000) in the backend shared/validation.ts. */
export const CHAT_MESSAGE_MAX_LENGTH = 10000;

/** Prefix of a value encrypted by the backend's encryptPHI; such a value must never be shown as message text. */
const ENCRYPTED_VALUE_PREFIX = 'phi:';

export interface ChatMessagePayload {
    type: 'message';
    recipientId: string;
    content: string;
}

/** Builds the send payload, or returns null when there is nothing valid to send. */
export function buildChatMessagePayload(recipientId: string | null | undefined, text: string): ChatMessagePayload | null {
    const content = text.trim();
    const recipient = recipientId?.trim();
    if (!recipient || !content || content.length > CHAT_MESSAGE_MAX_LENGTH) return null;
    return { type: 'message', recipientId: recipient, content };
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
    if (typeof message.text === 'string' && message.text && !message.text.startsWith(ENCRYPTED_VALUE_PREFIX)) return message.text;
    const fhirText = message.resource?.payload?.[0]?.contentString;
    if (typeof fhirText === 'string' && fhirText && !fhirText.startsWith(ENCRYPTED_VALUE_PREFIX)) return fhirText;
    return null;
}
