import { decryptChunk, encryptChunk } from "../crypto/cryptoService";
import {
  ContentReplayGuard,
  createContentEnvelope,
  type ChatPayload,
  type EncryptedContentPayload,
  type SessionContentEnvelope,
  validateChatPayload,
} from "./contentProtocol";

export type ChatDeliveryState = "sent" | "delivered";

export interface SessionChatMessage {
  id: string;
  direction: "sent" | "received";
  text: string;
  timestamp: number;
  deliveryState: ChatDeliveryState;
}

export interface SessionContentSnapshot {
  chatMessages: readonly SessionChatMessage[];
  unreadChatMessages: number;
}

interface SessionContentManagerOptions {
  sessionId: string;
  key: CryptoKey;
  send: (message: SessionContentEnvelope) => void;
  onUpdate?: (snapshot: SessionContentSnapshot) => void;
  onIncomingChat?: () => void;
}

const MAX_SESSION_CHAT_MESSAGES = 200;

export class SessionContentManager {
  private key: CryptoKey | null;
  private readonly replay = new ContentReplayGuard();
  private messages: SessionChatMessage[] = [];
  private unread = 0;
  private disposed = false;

  constructor(private readonly options: SessionContentManagerOptions) {
    this.key = options.key;
  }

  getSnapshot(): SessionContentSnapshot {
    return { chatMessages: [...this.messages], unreadChatMessages: this.unread };
  }

  async sendChat(text: string): Promise<void> {
    this.ensureActive();
    const payload = validateChatPayload({ text, sentAt: Date.now() });
    const messageId = crypto.randomUUID();
    const encrypted = await this.encrypt(messageId, "chat", payload);
    const envelope = createContentEnvelope(this.options.sessionId, "chat", encrypted, { messageId });
    this.options.send(envelope);
    const message: SessionChatMessage = {
      id: messageId,
      direction: "sent",
      text: payload.text,
      timestamp: payload.sentAt,
      deliveryState: "sent",
    };
    this.messages = [...this.messages, message].slice(-MAX_SESSION_CHAT_MESSAGES);
    this.publish();
  }

  async handle(envelope: SessionContentEnvelope): Promise<void> {
    this.ensureActive();
    this.replay.accept(envelope.messageId);
    if (envelope.type === "chat") {
      const payload = validateChatPayload(await this.decrypt(envelope, envelope.payload));
      const message: SessionChatMessage = {
        id: envelope.messageId,
        direction: "received",
        text: payload.text,
        timestamp: payload.sentAt,
        deliveryState: "delivered",
      };
      this.messages = [...this.messages, message].slice(-MAX_SESSION_CHAT_MESSAGES);
      this.unread += 1;
      this.options.send(createContentEnvelope(this.options.sessionId, "acknowledgement", {
        acknowledgedMessageId: envelope.messageId,
      }));
      this.options.onIncomingChat?.();
      this.publish();
      return;
    }
    if (envelope.type === "acknowledgement") {
      const payload = envelope.payload as { acknowledgedMessageId: string };
      let changed = false;
      this.messages = this.messages.map((message) => {
        if (message.id !== payload.acknowledgedMessageId || message.deliveryState === "delivered") return message;
        changed = true;
        return { ...message, deliveryState: "delivered" };
      });
      if (changed) this.publish();
    }
  }

  markChatRead(): void {
    if (this.unread === 0) return;
    this.unread = 0;
    this.publish();
  }

  clearConversation(): void {
    this.messages = [];
    this.unread = 0;
    this.publish();
  }

  dispose(): void {
    this.disposed = true;
    this.messages = [];
    this.unread = 0;
    this.replay.clear();
    this.key = null;
  }

  private async encrypt(messageId: string, type: string, payload: ChatPayload): Promise<EncryptedContentPayload> {
    const plaintext = new TextEncoder().encode(JSON.stringify(payload));
    try {
      const encrypted = await encryptChunk(
        plaintext.buffer,
        this.requireKey(),
        this.aad(messageId, type),
      );
      return {
        encoding: "aes-256-gcm+json",
        iv: toBase64Url(encrypted.iv),
        ciphertext: toBase64Url(new Uint8Array(encrypted.ciphertext)),
      };
    } finally {
      plaintext.fill(0);
    }
  }

  private async decrypt(envelope: SessionContentEnvelope, value: unknown): Promise<unknown> {
    const payload = value as EncryptedContentPayload;
    const iv = fromBase64Url(payload.iv);
    const ciphertext = fromBase64Url(payload.ciphertext);
    try {
      const plaintext = await decryptChunk(
        ciphertext.buffer,
        iv,
        this.requireKey(),
        this.aad(envelope.messageId, envelope.type),
      );
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
    } finally {
      iv.fill(0);
      ciphertext.fill(0);
    }
  }

  private aad(messageId: string, type: string): Uint8Array {
    return new TextEncoder().encode(`zerodrop-content-v1|${this.options.sessionId}|${messageId}|${type}`);
  }

  private requireKey(): CryptoKey {
    if (!this.key) throw new Error("Session content key is unavailable.");
    return this.key;
  }

  private ensureActive(): void {
    if (this.disposed) throw new Error("Session content manager is closed.");
  }

  private publish(): void {
    this.options.onUpdate?.(this.getSnapshot());
  }
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "="));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
