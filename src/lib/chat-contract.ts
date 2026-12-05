/**
 * Contract for POST /chat/ws-event (communication-service, backend ChatWsEventBody in shared/validation.ts):
 * { type: 'message' | 'typing' | 'read', recipientId, content?, appointmentId? }. The backend drops unlisted keys,
 * so the web must send exactly these field names (T7-22: the old { routeKey, body: { recipientId, text } } shape was
 * rejected on every send).
 */
export const CHAT_MESSAGE_MAX_LENGTH = 10000;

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
