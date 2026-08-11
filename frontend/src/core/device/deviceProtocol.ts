import { randomNonce, signDeviceTranscript, verifyDeviceTranscript } from "./deviceIdentity";
import {
  DEVICE_PROTOCOL_VERSION,
  MAX_DEVICE_CONTROL_BYTES,
  PAIRING_LIFETIME_MS,
  canonicalPublicKey,
  validatePublicIdentity,
  validDeviceId,
  type LocalDeviceIdentity,
  type PublicDeviceIdentity,
} from "./deviceTypes";

export type DeviceControlType =
  | "deviceHello"
  | "pairingRequest"
  | "pairingChallenge"
  | "pairingSignature"
  | "pairingConfirm"
  | "deviceAuthChallenge"
  | "deviceAuthSignature"
  | "deviceVerified"
  | "pairingAbort";

export interface DeviceControlEnvelope {
  protocolVersion: 1;
  type: DeviceControlType;
  messageId: string;
  sessionId: string;
  pairingId?: string;
  timestamp: number;
  payload: Record<string, unknown>;
}

export interface PairingChallenge {
  challengeId: string;
  nonce: string;
  signer: PublicDeviceIdentity;
  verifier: PublicDeviceIdentity;
  pairingId: string;
}

export class DeviceMessageReplayGuard {
  private readonly seen = new Map<string, number>();

  constructor(private readonly limit = 256) {}

  accept(messageId: string, now = Date.now()): void {
    if (this.seen.has(messageId)) throw new Error("Duplicate device-control message rejected.");
    if (this.seen.size >= this.limit) {
      const oldest = this.seen.keys().next().value as string | undefined;
      if (oldest) this.seen.delete(oldest);
    }
    this.seen.set(messageId, now);
  }
}

export function createDeviceEnvelope(
  type: DeviceControlType,
  sessionId: string,
  payload: Record<string, unknown>,
  pairingId?: string,
  now = Date.now(),
): DeviceControlEnvelope {
  return {
    protocolVersion: DEVICE_PROTOCOL_VERSION,
    type,
    messageId: crypto.randomUUID(),
    sessionId: validSessionId(sessionId),
    ...(pairingId ? { pairingId: validSessionId(pairingId) } : {}),
    timestamp: now,
    payload,
  };
}

export function parseDeviceEnvelope(
  data: string,
  expectedSessionId: string,
  options: { now?: number; expiresAt?: number; replayGuard?: DeviceMessageReplayGuard } = {},
): DeviceControlEnvelope {
  if (new TextEncoder().encode(data).byteLength > MAX_DEVICE_CONTROL_BYTES) {
    throw new Error("Device-control message is too large.");
  }
  let value: unknown;
  try { value = JSON.parse(data); } catch { throw new Error("Device-control message is invalid JSON."); }
  if (!isObject(value) || value.protocolVersion !== DEVICE_PROTOCOL_VERSION) {
    throw new Error("Unsupported device-control protocol version.");
  }
  if (
    !DEVICE_MESSAGE_TYPES.has(value.type as DeviceControlType)
    || !validUuid(value.messageId)
    || value.sessionId !== expectedSessionId
    || !Number.isSafeInteger(value.timestamp)
    || !isObject(value.payload)
    || (value.pairingId !== undefined && !validDeviceSessionId(value.pairingId))
  ) throw new Error("Malformed device-control message envelope.");

  const now = options.now ?? Date.now();
  const expiresAt = options.expiresAt ?? now + PAIRING_LIFETIME_MS;
  if ((value.timestamp as number) > now + 30_000 || (value.timestamp as number) < expiresAt - PAIRING_LIFETIME_MS - 30_000 || now > expiresAt) {
    throw new Error("Expired pairing message rejected.");
  }
  validatePayload(value.type as DeviceControlType, value.payload);
  options.replayGuard?.accept(value.messageId as string, now);
  return value as unknown as DeviceControlEnvelope;
}

export function createPairingChallenge(
  pairingId: string,
  signer: PublicDeviceIdentity,
  verifier: PublicDeviceIdentity,
): PairingChallenge {
  return {
    challengeId: crypto.randomUUID(),
    nonce: randomNonce(),
    signer: validatePublicIdentity(signer),
    verifier: validatePublicIdentity(verifier),
    pairingId: validSessionId(pairingId),
  };
}

export function pairingTranscript(challenge: PairingChallenge): Uint8Array {
  return challengeTranscript("ZeroDrop-pairing-challenge-v1", challenge);
}

export function sessionAuthTranscript(challenge: PairingChallenge): Uint8Array {
  return challengeTranscript("ZeroDrop-device-auth-challenge-v1", challenge);
}

function challengeTranscript(context: string, challenge: PairingChallenge): Uint8Array {
  const signer = validatePublicIdentity(challenge.signer);
  const verifier = validatePublicIdentity(challenge.verifier);
  if (!validUuid(challenge.challengeId) || !VALID_NONCE.test(challenge.nonce)) {
    throw new Error("Pairing challenge is malformed.");
  }
  return encodeCanonical({
    context,
    protocolVersion: DEVICE_PROTOCOL_VERSION,
    pairingId: validSessionId(challenge.pairingId),
    challengeId: challenge.challengeId,
    challengeNonce: challenge.nonce,
    signerDeviceId: signer.deviceId,
    signerPublicKey: canonicalPublicKey(signer.publicKey),
    verifierDeviceId: verifier.deviceId,
    verifierPublicKey: canonicalPublicKey(verifier.publicKey),
  });
}

export function signPairingChallenge(identity: LocalDeviceIdentity, challenge: PairingChallenge): Promise<string> {
  if (identity.deviceId !== challenge.signer.deviceId) throw new Error("Pairing challenge signer does not match this device.");
  return signDeviceTranscript(identity, pairingTranscript(challenge));
}

export function verifyPairingChallenge(challenge: PairingChallenge, signature: string): Promise<boolean> {
  return verifyDeviceTranscript(challenge.signer, pairingTranscript(challenge), signature);
}

export function signSessionAuthChallenge(identity: LocalDeviceIdentity, challenge: PairingChallenge): Promise<string> {
  if (identity.deviceId !== challenge.signer.deviceId) throw new Error("Device-auth challenge signer does not match this device.");
  return signDeviceTranscript(identity, sessionAuthTranscript(challenge));
}

export function verifySessionAuthChallenge(challenge: PairingChallenge, signature: string): Promise<boolean> {
  return verifyDeviceTranscript(challenge.signer, sessionAuthTranscript(challenge), signature);
}

export function isDeviceControlWireMessage(data: string): boolean {
  try {
    const value = JSON.parse(data) as Record<string, unknown>;
    return value.protocolVersion === DEVICE_PROTOCOL_VERSION
      && DEVICE_MESSAGE_TYPES.has(value.type as DeviceControlType);
  } catch {
    return false;
  }
}

export async function derivePairingVerificationCode(
  pairingId: string,
  first: PublicDeviceIdentity,
  second: PublicDeviceIdentity,
  firstNonce: string,
  secondNonce: string,
): Promise<string> {
  if (!VALID_NONCE.test(firstNonce) || !VALID_NONCE.test(secondNonce)) throw new Error("Pairing verification nonce is malformed.");
  const devices = [validatePublicIdentity(first), validatePublicIdentity(second)]
    .sort((a, b) => a.deviceId.localeCompare(b.deviceId))
    .map((identity) => ({
      deviceId: identity.deviceId,
      publicKey: canonicalPublicKey(identity.publicKey),
    }));
  const nonces = [firstNonce, secondNonce].sort();
  const digest = await crypto.subtle.digest("SHA-256", encodeCanonical({
    context: "ZeroDrop-pairing-verification-v1",
    protocolVersion: DEVICE_PROTOCOL_VERSION,
    pairingId: validSessionId(pairingId),
    devices,
    nonces,
  }));
  const value = new DataView(digest).getUint32(0) % 1_000_000;
  const digits = value.toString().padStart(6, "0");
  return `${digits.slice(0, 3)}-${digits.slice(3)}`;
}

export function randomPairingId(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

const VALID_NONCE = /^[A-Za-z0-9_-]{43}$/;
const DEVICE_MESSAGE_TYPES = new Set<DeviceControlType>([
  "deviceHello", "pairingRequest", "pairingChallenge", "pairingSignature", "pairingConfirm",
  "deviceAuthChallenge", "deviceAuthSignature", "deviceVerified", "pairingAbort",
]);

function validatePayload(type: DeviceControlType, payload: Record<string, unknown>): void {
  if (type === "deviceHello" || type === "pairingRequest") {
    validatePublicIdentity(payload.identity);
    if (!VALID_NONCE.test(String(payload.nonce ?? ""))) throw new Error("Device hello nonce is malformed.");
    return;
  }
  if (type === "pairingChallenge" || type === "deviceAuthChallenge") {
    if (!validUuid(payload.challengeId) || !VALID_NONCE.test(String(payload.nonce ?? "")) || !validDeviceId(payload.signerDeviceId) || !validDeviceId(payload.verifierDeviceId)) {
      throw new Error("Device authentication challenge is malformed.");
    }
    return;
  }
  if (type === "pairingSignature" || type === "deviceAuthSignature") {
    if (!validUuid(payload.challengeId) || typeof payload.signature !== "string" || !/^[A-Za-z0-9_-]{80,96}$/.test(payload.signature)) {
      throw new Error("Device signature response is malformed.");
    }
    return;
  }
  if (type === "pairingConfirm" || type === "deviceVerified") {
    if (!validDeviceId(payload.deviceId) || typeof payload.accepted !== "boolean") throw new Error("Device confirmation is malformed.");
    return;
  }
  if (type === "pairingAbort") {
    if (typeof payload.reason !== "string" || payload.reason.length === 0 || payload.reason.length > 256) throw new Error("Pairing abort is malformed.");
  }
}

function encodeCanonical(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

function validUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function validDeviceSessionId(value: unknown): value is string {
  return typeof value === "string" && value.length >= 8 && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value);
}

function validSessionId(value: string): string {
  if (!validDeviceSessionId(value)) throw new Error("Device session ID is malformed.");
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
