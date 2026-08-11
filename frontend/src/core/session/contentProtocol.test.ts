import { describe, expect, it } from "vitest";
import {
  ContentReplayGuard,
  createContentEnvelope,
  MAX_CHAT_CHARACTERS,
  parseContentEnvelope,
  validateChatPayload,
  validateOneTimeSecretPayload,
} from "./contentProtocol";

const sessionId = "session_test_123";

describe("unified session content protocol", () => {
  it("parses every supported message type through one versioned envelope", () => {
    const types = ["fileMetadata", "fileChunk", "text", "clipboard", "image", "chat", "transferRequest", "transferAccept", "transferReject", "oneTimeSecret", "control", "acknowledgement", "cancel", "error"] as const;
    for (const type of types) {
      const requestId = crypto.randomUUID();
      const payload = type === "chat" || type === "oneTimeSecret" ? { encoding: "aes-256-gcm+json", iv: "A".repeat(16), ciphertext: "A".repeat(22) }
        : type === "fileChunk" ? { transferId: requestId, sequence: 0, byteLength: 32 }
        : type === "transferAccept" || type === "transferReject" ? { requestId }
          : type === "acknowledgement" ? { acknowledgedMessageId: requestId }
            : type === "error" ? { code: "TEST", message: "safe" }
              : { value: "safe" };
      const envelope = createContentEnvelope(sessionId, type, payload);
      expect(parseContentEnvelope(JSON.stringify(envelope), sessionId).type).toBe(type);
    }
  });

  it("rejects unknown versions, types, malformed payloads, stale sessions, and duplicates", () => {
    const valid = createContentEnvelope(sessionId, "control", { action: "ping" });
    expect(() => parseContentEnvelope(JSON.stringify({ ...valid, protocolVersion: 99 }), sessionId)).toThrow();
    expect(() => parseContentEnvelope(JSON.stringify({ ...valid, type: "html" }), sessionId)).toThrow();
    expect(() => parseContentEnvelope(JSON.stringify(valid), "another_session")).toThrow();
    expect(() => parseContentEnvelope(JSON.stringify({ ...valid, timestamp: 1 }), sessionId)).toThrow();
    const replay = new ContentReplayGuard();
    replay.accept(valid.messageId);
    expect(() => replay.accept(valid.messageId)).toThrow("Duplicate");
  });

  it("enforces chat and one-time-secret size and expiry limits", () => {
    expect(validateChatPayload({ text: "hello", sentAt: Date.now() }).text).toBe("hello");
    expect(() => validateChatPayload({ text: "x".repeat(MAX_CHAT_CHARACTERS + 1), sentAt: Date.now() })).toThrow();
    expect(validateOneTimeSecretPayload({ secret: "code", expiresAt: Date.now() + 1_000 }).secret).toBe("code");
    expect(() => validateOneTimeSecretPayload({ secret: "code", expiresAt: Date.now() - 1 })).toThrow("expired");
  });
});
