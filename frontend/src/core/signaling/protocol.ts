export const MAX_IDENTIFIER_LENGTH = 128;

export type OutgoingSignalingMessage =
  | { type: "join"; payload: { roomId: string; peerId: string; expiresAt?: number; oneTime?: boolean } }
  | { type: "completeSession" }
  | { type: "offer"; payload: { sdp: string } }
  | { type: "answer"; payload: { sdp: string } }
  | {
      type: "candidate";
      payload: {
        candidate: string;
        sdpMid: string | null;
        sdpMLineIndex: number | null;
      };
    };

export type IncomingSignalingMessage =
  | { type: "peerConnected"; payload: { peerId: string } }
  | { type: "peerDisconnected"; payload: { peerId: string } }
  | { type: "offer"; payload: { sdp: string } }
  | { type: "answer"; payload: { sdp: string } }
  | {
      type: "candidate";
      payload: {
        candidate: string;
        sdpMid: string | null;
        sdpMLineIndex: number | null;
      };
    }
  | { type: "error"; payload: { message: string } };

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringField(value: JsonObject, field: string): boolean {
  return typeof value[field] === "string";
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isInteger(value));
}

export function parseIncomingMessage(data: unknown): IncomingSignalingMessage {
  let value: unknown;
  try {
    value = JSON.parse(typeof data === "string" ? data : String(data));
  } catch {
    throw new Error("Signaling server sent invalid JSON.");
  }

  if (!isObject(value) || typeof value.type !== "string" || !isObject(value.payload)) {
    throw new Error("Signaling server sent an invalid message envelope.");
  }

  const payload = value.payload;
  switch (value.type) {
    case "peerConnected":
    case "peerDisconnected":
      if (!isStringField(payload, "peerId")) break;
      return value as IncomingSignalingMessage;
    case "offer":
    case "answer":
      if (!isStringField(payload, "sdp") || (payload.sdp as string).length === 0) break;
      return value as IncomingSignalingMessage;
    case "candidate":
      if (
        isStringField(payload, "candidate") &&
        isNullableString(payload.sdpMid) &&
        isNullableNumber(payload.sdpMLineIndex)
      ) {
        return value as IncomingSignalingMessage;
      }
      break;
    case "error":
      if (!isStringField(payload, "message")) break;
      return value as IncomingSignalingMessage;
    default:
      throw new Error(`Signaling server sent unknown message type: ${value.type}.`);
  }
  throw new Error(`Signaling server sent an invalid ${value.type} payload.`);
}

export function normalizeIdentifier(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${label} is required.`);
  if (normalized.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(`${label} is too long.`);
  }
  if (!/^[A-Za-z0-9_-]+$/.test(normalized)) {
    throw new Error(`${label} contains unsupported characters.`);
  }
  return normalized;
}
