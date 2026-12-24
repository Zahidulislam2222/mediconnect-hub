import { describe, expect, it } from "vitest";
import { buildChatMessagePayload, chatMessageText, newMessageId, CHAT_MESSAGE_MAX_LENGTH } from "./chat-contract";

describe("chat message payload (POST /chat/ws-event, backend ChatWsEventBody)", () => {
    it("uses the backend field names: type, recipientId, content", () => {
        expect(buildChatMessagePayload("doctor-1", "  Hello doctor  ", "id-12345")).toEqual({
            type: "message", recipientId: "doctor-1", content: "Hello doctor", messageId: "id-12345",
        });
    });

    it("never sends the old rejected shape", () => {
        const payload = buildChatMessagePayload("doctor-1", "Hello", "id-12345") as unknown as Record<string, unknown>;
        expect(Object.keys(payload).sort()).toEqual(["content", "messageId", "recipientId", "type"]);
        expect(payload).not.toHaveProperty("routeKey");
        expect(payload).not.toHaveProperty("body");
        expect(payload).not.toHaveProperty("text");
    });

    it("sends nothing without a recipient or text, or over the backend length limit", () => {
        expect(buildChatMessagePayload(null, "Hello", "id-12345")).toBeNull();
        expect(buildChatMessagePayload("  ", "Hello", "id-12345")).toBeNull();
        expect(buildChatMessagePayload("doctor-1", "   ", "id-12345")).toBeNull();
        expect(buildChatMessagePayload("doctor-1", "x".repeat(CHAT_MESSAGE_MAX_LENGTH + 1), "id-12345")).toBeNull();
        expect(buildChatMessagePayload("doctor-1", "x".repeat(CHAT_MESSAGE_MAX_LENGTH), "id-12345")).not.toBeNull();
    });
});

describe("message id", () => {
    it("fits the service's format and is new for every message", () => {
        const ids = Array.from({ length: 20 }, newMessageId);
        for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
        expect(new Set(ids).size).toBe(20);
    });
});

describe("chat message display text", () => {
    it("prefers the decrypted text and never returns an encrypted value", () => {
        expect(chatMessageText({ text: "Hello", resource: { payload: [{ contentString: "phi:aes1:k:CIPHER" }] } })).toBe("Hello");
        expect(chatMessageText({ text: "phi:aes1:k:CIPHER", resource: { payload: [{ contentString: "phi:kms:CIPHER" }] } })).toBeNull();
        expect(chatMessageText({ resource: { payload: [{ contentString: "Plain FHIR text" }] } })).toBe("Plain FHIR text");
        expect(chatMessageText({})).toBeNull();
        expect(chatMessageText({ text: "phi: question about my dosage" })).toBe("phi: question about my dosage");
    });
});
