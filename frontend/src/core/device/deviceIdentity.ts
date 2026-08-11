import { deviceSecurityDatabase, type DeviceSecurityDatabase } from "./deviceDatabase";
import {
  canonicalPublicKey,
  normalizeDeviceName,
  type LocalDeviceIdentity,
  type PublicDeviceIdentity,
} from "./deviceTypes";

const SIGNING_ALGORITHM: EcKeyGenParams = { name: "ECDSA", namedCurve: "P-256" };

export class DeviceIdentityStore {
  constructor(private readonly database: DeviceSecurityDatabase = deviceSecurityDatabase()) {}

  async getOrCreate(defaultName = defaultDeviceName()): Promise<LocalDeviceIdentity> {
    const existing = await this.database.getIdentity();
    if (existing) return existing;
    return this.generate(defaultName);
  }

  async rename(name: string): Promise<LocalDeviceIdentity> {
    const identity = await this.getOrCreate();
    const updated = { ...identity, displayName: normalizeDeviceName(name), lastUsedAt: Date.now() };
    await this.database.putIdentity(updated);
    return updated;
  }

  async reset(name?: string): Promise<LocalDeviceIdentity> {
    const current = await this.database.getIdentity();
    await this.database.deleteIdentity();
    await this.database.clearTrusted();
    return this.generate(name ?? current?.displayName ?? defaultDeviceName());
  }

  async touch(): Promise<void> {
    const identity = await this.getOrCreate();
    await this.database.putIdentity({ ...identity, lastUsedAt: Date.now() });
  }

  private async generate(name: string): Promise<LocalDeviceIdentity> {
    if (!globalThis.crypto?.subtle) throw new Error("Web Crypto is unavailable; device identity requires a secure context.");
    const keyPair = await crypto.subtle.generateKey(SIGNING_ALGORITHM, false, ["sign", "verify"]);
    const publicKey = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
    const identity: LocalDeviceIdentity = {
      deviceId: randomDeviceId(),
      displayName: normalizeDeviceName(name),
      publicKey,
      privateKey: keyPair.privateKey,
      createdAt: Date.now(),
    };
    await this.database.putIdentity(identity);
    return identity;
  }
}

export function publicIdentity(identity: LocalDeviceIdentity): PublicDeviceIdentity {
  return { deviceId: identity.deviceId, displayName: identity.displayName, publicKey: identity.publicKey };
}

export async function signDeviceTranscript(identity: LocalDeviceIdentity, transcript: Uint8Array): Promise<string> {
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    identity.privateKey,
    transcript,
  );
  return toBase64Url(new Uint8Array(signature));
}

export async function verifyDeviceTranscript(
  identity: Pick<PublicDeviceIdentity, "publicKey">,
  transcript: Uint8Array,
  signature: string,
): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{80,96}$/.test(signature)) return false;
  const publicKey = await crypto.subtle.importKey(
    "jwk",
    identity.publicKey,
    SIGNING_ALGORITHM,
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    publicKey,
    fromBase64Url(signature),
    transcript,
  );
}

export async function deviceFingerprint(publicKey: JsonWebKey): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalPublicKey(publicKey))));
  return Array.from(digest.slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("").match(/.{1,4}/g)!.join("-");
}

export function randomNonce(bytes = 32): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

function randomDeviceId(): string {
  return `device_${crypto.randomUUID().replace(/-/g, "")}`;
}

function defaultDeviceName(): string {
  const platform = typeof navigator === "object" ? navigator.platform?.trim() : "";
  return normalizeDeviceName(platform ? `My ${platform}` : "My device");
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid Base64URL value.");
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "="));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
