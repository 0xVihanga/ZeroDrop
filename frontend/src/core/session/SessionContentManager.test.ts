import { beforeAll, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import { generateEncryptionKey } from "../crypto/cryptoService";
import { SessionContentManager } from "./SessionContentManager";
import type { SessionContentEnvelope } from "./contentProtocol";

beforeAll(() => {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  Object.defineProperty(globalThis, "btoa", { value: (value: string) => Buffer.from(value, "binary").toString("base64"), configurable: true });
  Object.defineProperty(globalThis, "atob", { value: (value: string) => Buffer.from(value, "base64").toString("binary"), configurable: true });
});

describe("temporary secure chat", () => {
  it("encrypts, delivers, acknowledges, deduplicates, and clears session-only messages", async () => {
    const key = await generateEncryptionKey();
    const senderWire: SessionContentEnvelope[] = [];
    const receiverWire: SessionContentEnvelope[] = [];
    const sender = new SessionContentManager({ sessionId: "chat_session", key, send: (message) => senderWire.push(message) });
    const receiver = new SessionContentManager({ sessionId: "chat_session", key, send: (message) => receiverWire.push(message) });
    await sender.sendChat("https://example.test\nconst safe = true;");
    expect(JSON.stringify(senderWire[0])).not.toContain("example.test");
    await receiver.handle(senderWire[0]);
    expect(receiver.getSnapshot().chatMessages[0]).toMatchObject({ direction: "received", deliveryState: "delivered" });
    await sender.handle(receiverWire[0]);
    expect(sender.getSnapshot().chatMessages[0].deliveryState).toBe("delivered");
    await expect(receiver.handle(senderWire[0])).rejects.toThrow("Duplicate");
    receiver.clearConversation();
    expect(receiver.getSnapshot().chatMessages).toEqual([]);
    sender.dispose();
    expect(sender.getSnapshot().chatMessages).toEqual([]);
    await expect(sender.sendChat("closed")).rejects.toThrow("closed");
  });
});
