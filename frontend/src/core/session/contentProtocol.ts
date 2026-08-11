export const CONTENT_PROTOCOL_VERSION = 1 as const;
export const MAX_CONTENT_ENVELOPE_BYTES = 64 * 1024;
export const MAX_CHAT_CHARACTERS = 4_000;
export const MAX_CHAT_BYTES = 16 * 1024;
export const MAX_SECRET_CHARACTERS = 10_000;
export const MAX_SECRET_BYTES = 32 * 1024;
export const MAX_SESSION_MESSAGE_AGE_MS = 10 * 60_000;

export type ContentMessageType =
  | "fileMetadata"
  | "fileChunk"
  | "text"
  | "clipboard"
  | "image"
  | "chat"
  | "transferRequest"
  | "transferAccept"
  | "transferReject"
  | "oneTimeSecret"
  | "control"
  | "acknowledgement"
  | "cancel"
  | "error";

export interface EncryptedContentPayload {
  encoding: "aes-256-gcm+json";
  iv: string;
  ciphertext: string;
}

export interface SessionContentEnvelope<T = unknown> {
  protocolVersion: typeof CONTENT_PROTOCOL_VERSION;
  messageId: string;
  sessionId: string;
  type: ContentMessageType;
  timestamp: number;
  payload: T;
}

export interface ChatPayload {
  text: string;
  sentAt: number;
}

export interface OneTimeSecretPayload {
  secret: string;
  expiresAt: number;
}

const CONTENT_TYPES = new Set<ContentMessageType>([
  "fileMetadata", "fileChunk", "text", "clipboard", "image", "chat",
  "transferRequest", "transferAccept", "transferReject", "oneTimeSecret",
  "control", "acknowledgement", "cancel", "error",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isSessionId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128
    && /^[A-Za-z0-9_-]+$/.test(value);
}

function isEncryptedPayload(value: unknown): value is EncryptedContentPayload {
  return isRecord(value)
    && value.encoding === "aes-256-gcm+json"
    && typeof value.iv === "string" && /^[A-Za-z0-9_-]{16}$/.test(value.iv)
    && typeof value.ciphertext === "string"
    && value.ciphertext.length >= 22
    && value.ciphertext.length <= MAX_CONTENT_ENVELOPE_BYTES
    && /^[A-Za-z0-9_-]+$/.test(value.ciphertext);
}

function hasBoundedPayload(value: unknown): boolean {
  if (!isRecord(value)) return false;
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength <= MAX_CONTENT_ENVELOPE_BYTES / 2;
  } catch {
    return false;
  }
}

function validPayload(type: ContentMessageType, payload: unknown): boolean {
  if (type === "chat" || type === "oneTimeSecret") return isEncryptedPayload(payload);
  if (!hasBoundedPayload(payload)) return false;
  if (type === "fileChunk") {
    return isRecord(payload) && isUuid(payload.transferId)
      && Number.isSafeInteger(payload.sequence) && Number(payload.sequence) >= 0
      && Number.isSafeInteger(payload.byteLength) && Number(payload.byteLength) >= 0;
  }
  if (type === "transferAccept" || type === "transferReject") {
    return isRecord(payload) && (isUuid(payload.requestId) || isUuid(payload.transferId));
  }
  if (type === "acknowledgement") {
    return isRecord(payload) && (isUuid(payload.acknowledgedMessageId) || isUuid(payload.transferId));
  }
  if (type === "error") {
    return isRecord(payload) && typeof payload.code === "string" && payload.code.length <= 64
      && typeof payload.message === "string" && payload.message.length <= 512;
  }
  return true;
}

export function parseContentEnvelope(
  wire: string,
  expectedSessionId: string,
  now = Date.now(),
): SessionContentEnvelope {
  if (new TextEncoder().encode(wire).byteLength > MAX_CONTENT_ENVELOPE_BYTES) {
    throw new Error("Session content message is too large.");
  }
  let value: unknown;
  try {
    value = JSON.parse(wire);
  } catch {
    throw new Error("Session content message is invalid JSON.");
  }
  if (!isRecord(value)
    || value.protocolVersion !== CONTENT_PROTOCOL_VERSION
    || !isUuid(value.messageId)
    || !isSessionId(value.sessionId)
    || value.sessionId !== expectedSessionId
    || typeof value.type !== "string"
    || !CONTENT_TYPES.has(value.type as ContentMessageType)
    || !Number.isSafeInteger(value.timestamp)
    || Number(value.timestamp) < now - MAX_SESSION_MESSAGE_AGE_MS
    || Number(value.timestamp) > now + 60_000
    || !validPayload(value.type as ContentMessageType, value.payload)) {
    throw new Error("Invalid or stale session content envelope.");
  }
  return value as unknown as SessionContentEnvelope;
}

export function createContentEnvelope<T>(
  sessionId: string,
  type: ContentMessageType,
  payload: T,
  options: { messageId?: string; timestamp?: number } = {},
): SessionContentEnvelope<T> {
  const envelope: SessionContentEnvelope<T> = {
    protocolVersion: CONTENT_PROTOCOL_VERSION,
    messageId: options.messageId ?? crypto.randomUUID(),
    sessionId,
    type,
    timestamp: options.timestamp ?? Date.now(),
    payload,
  };
  parseContentEnvelope(JSON.stringify(envelope), sessionId, envelope.timestamp);
  return envelope;
}

export function isContentEnvelopeWireMessage(wire: string): boolean {
  return /^\s*\{/.test(wire)
    && wire.includes(`"protocolVersion":${CONTENT_PROTOCOL_VERSION}`)
    && wire.includes('"messageId"')
    && wire.includes('"sessionId"')
    && wire.includes('"payload"');
}

export class ContentReplayGuard {
  private readonly seen = new Set<string>();
  private readonly order: string[] = [];

  constructor(private readonly capacity = 512) {}

  accept(messageId: string): void {
    if (this.seen.has(messageId)) throw new Error("Duplicate session content message was rejected.");
    this.seen.add(messageId);
    this.order.push(messageId);
    if (this.order.length > this.capacity) {
      const oldest = this.order.shift();
      if (oldest) this.seen.delete(oldest);
    }
  }

  clear(): void {
    this.seen.clear();
    this.order.length = 0;
  }
}

export function validateChatPayload(value: unknown): ChatPayload {
  if (!isRecord(value) || typeof value.text !== "string" || !Number.isSafeInteger(value.sentAt)) {
    throw new Error("Invalid chat payload.");
  }
  const characters = Array.from(value.text).length;
  const bytes = new TextEncoder().encode(value.text).byteLength;
  if (characters === 0 || characters > MAX_CHAT_CHARACTERS || bytes > MAX_CHAT_BYTES) {
    throw new Error("Chat message exceeds the configured limit.");
  }
  return { text: value.text, sentAt: Number(value.sentAt) };
}

export function validateOneTimeSecretPayload(value: unknown, now = Date.now()): OneTimeSecretPayload {
  if (!isRecord(value) || typeof value.secret !== "string" || !Number.isSafeInteger(value.expiresAt)) {
    throw new Error("Invalid one-time secret payload.");
  }
  const characters = Array.from(value.secret).length;
  const bytes = new TextEncoder().encode(value.secret).byteLength;
  if (characters === 0 || characters > MAX_SECRET_CHARACTERS || bytes > MAX_SECRET_BYTES) {
    throw new Error("One-time secret exceeds the configured limit.");
  }
  if (Number(value.expiresAt) <= now) throw new Error("One-time secret has expired.");
  return { secret: value.secret, expiresAt: Number(value.expiresAt) };
}
