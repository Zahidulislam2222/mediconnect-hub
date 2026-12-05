import { describe, expect, it } from "vitest";
import { buildChatMessagePayload, CHAT_MESSAGE_MAX_LENGTH } from "./chat-contract";

describe("chat message payload (POST /chat/ws-event, backend ChatWsEventBody)", () => {
    it("uses the backend field names: type, recipientId, content", () => {
        expect(buildChatMessagePayload("doctor-1", "  Hello doctor  ")).toEqual({
            type: "message", recipientId: "doctor-1", content: "Hello doctor",
        });
    });

    it("never sends the old rejected shape", () => {
        const payload = buildChatMessagePayload("doctor-1", "Hello") as unknown as Record<string, unknown>;
        expect(Object.keys(payload).sort()).toEqual(["content", "recipientId", "type"]);
        expect(payload).not.toHaveProperty("routeKey");
        expect(payload).not.toHaveProperty("body");
        expect(payload).not.toHaveProperty("text");
    });

    it("sends nothing without a recipient or text, or over the backend length limit", () => {
        expect(buildChatMessagePayload(null, "Hello")).toBeNull();
        expect(buildChatMessagePayload("  ", "Hello")).toBeNull();
        expect(buildChatMessagePayload("doctor-1", "   ")).toBeNull();
        expect(buildChatMessagePayload("doctor-1", "x".repeat(CHAT_MESSAGE_MAX_LENGTH + 1))).toBeNull();
        expect(buildChatMessagePayload("doctor-1", "x".repeat(CHAT_MESSAGE_MAX_LENGTH))).not.toBeNull();
    });
});
