export const DEVICE_PROTOCOL_VERSION = 1;
export const MAX_DEVICE_NAME_CHARACTERS = 64;
export const MAX_DEVICE_CONTROL_BYTES = 16 * 1024;
export const PAIRING_LIFETIME_MS = 5 * 60_000;

export interface PublicDeviceIdentity {
  deviceId: string;
  displayName: string;
  publicKey: JsonWebKey;
}

export interface LocalDeviceIdentity extends PublicDeviceIdentity {
  privateKey: CryptoKey;
  createdAt: number;
  lastUsedAt?: number;
}

export interface TrustedDeviceRecord extends PublicDeviceIdentity {
  trustEstablishedAt: number;
  lastSeenAt: number;
  nickname?: string;
  autoAccept: boolean;
}

export type DeviceTrustState =
  | "untrusted"
  | "pairing"
  | "trusted"
  | "identityChanged"
  | "verificationFailed"
  | "verified";

export function normalizeDeviceName(value: string, fallback = "Unnamed device"): string {
  const normalized = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!normalized) return fallback;
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(normalized)) {
    throw new Error("Device names cannot contain control characters.");
  }
  if (Array.from(normalized).length > MAX_DEVICE_NAME_CHARACTERS) {
    throw new Error(`Device names are limited to ${MAX_DEVICE_NAME_CHARACTERS} characters.`);
  }
  return normalized;
}

export function validDeviceId(value: unknown): value is string {
  return typeof value === "string"
    && value.length >= 16
    && value.length <= 128
    && /^[A-Za-z0-9_-]+$/.test(value);
}

export function validatePublicIdentity(value: unknown): PublicDeviceIdentity {
  if (!isObject(value) || !validDeviceId(value.deviceId) || typeof value.displayName !== "string") {
    throw new Error("Peer device identity is malformed.");
  }
  const displayName = normalizeDeviceName(value.displayName);
  const publicKey = validatePublicKey(value.publicKey);
  return { deviceId: value.deviceId, displayName, publicKey };
}

export function validatePublicKey(value: unknown): JsonWebKey {
  if (!isObject(value)) throw new Error("Device public key is malformed.");
  if (
    value.kty !== "EC"
    || value.crv !== "P-256"
    || typeof value.x !== "string"
    || typeof value.y !== "string"
    || !/^[A-Za-z0-9_-]{43}$/.test(value.x)
    || !/^[A-Za-z0-9_-]{43}$/.test(value.y)
    || value.d !== undefined
  ) {
    throw new Error("Device public key must be a P-256 public JWK.");
  }
  return { kty: "EC", crv: "P-256", x: value.x, y: value.y, ext: true };
}

export function canonicalPublicKey(key: JsonWebKey): string {
  const validated = validatePublicKey(key);
  return JSON.stringify({ crv: validated.crv, kty: validated.kty, x: validated.x, y: validated.y });
}

export function publicKeysEqual(first: JsonWebKey, second: JsonWebKey): boolean {
  return canonicalPublicKey(first) === canonicalPublicKey(second);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
