const AES_KEY_LENGTH_BYTES = 32;
const IV_LENGTH_BYTES = 12;
const GCM_TAG_BITS = 128;
const PIN_SALT_LENGTH_BYTES = 16;
const PIN_DERIVATION_ITERATIONS = 310_000;

function webCrypto(): Crypto {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Web Crypto is unavailable; use a secure browser context.");
  }
  return globalThis.crypto;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("The encryption key in the URL fragment is not valid Base64URL.");
  }
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  try {
    const binary = atob(padded);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    throw new Error("The encryption key in the URL fragment could not be decoded.");
  }
}

function keyValueFromHash(hashString: string): string {
  const hash = hashString.startsWith("#") ? hashString.slice(1) : hashString;
  if (!hash) throw new Error("Missing encryption key in URL fragment.");
  const query = hash.startsWith("?") ? hash.slice(1) : hash;
  const raw = new URLSearchParams(query).get("key") ?? hash;
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new Error("The encryption key in the URL fragment is malformed.");
  }
}

export interface ShareSecretDescriptor {
  mode: "key" | "pin";
  keyValue?: string;
  salt?: string;
  expiresAt?: number;
  oneTime: boolean;
  folderTransfer: boolean;
  streamingTransfer: boolean;
  privacyMode: boolean;
}

export function parseShareSecret(hashString: string): ShareSecretDescriptor {
  const hash = hashString.startsWith("#") ? hashString.slice(1) : hashString;
  if (!hash) throw new Error("Missing encryption key in URL fragment.");
  const query = hash.startsWith("?") ? hash.slice(1) : hash;
  const parameters = new URLSearchParams(query);
  const expiresValue = parameters.get("expires");
  const expiresAt = expiresValue === null ? undefined : Number(expiresValue);
  if (expiresValue !== null && (!Number.isSafeInteger(expiresAt) || expiresAt! <= 0)) {
    throw new Error("The session expiration in the URL fragment is invalid.");
  }
  const oneTimeValue = parameters.get("once");
  if (oneTimeValue !== null && oneTimeValue !== "1") {
    throw new Error("The one-time session setting in the URL fragment is invalid.");
  }
  const oneTime = oneTimeValue === "1";
  const folderValue = parameters.get("folder");
  if (folderValue !== null && folderValue !== "1") {
    throw new Error("The folder-transfer setting in the URL fragment is invalid.");
  }
  const folderTransfer = folderValue === "1";
  const streamingValue = parameters.get("stream");
  if (streamingValue !== null && streamingValue !== "1") {
    throw new Error("The streaming-transfer setting in the URL fragment is invalid.");
  }
  const streamingTransfer = streamingValue === "1" || folderTransfer;
  const privacyValue = parameters.get("privacy");
  if (privacyValue !== null && privacyValue !== "1") {
    throw new Error("The Privacy Mode setting in the URL fragment is invalid.");
  }
  const privacyMode = privacyValue === "1";
  if (parameters.get("pin") === "1") {
    const salt = parameters.get("salt");
    if (!salt) throw new Error("The PIN-protected link is missing its derivation salt.");
    const decodedSalt = fromBase64Url(salt);
    if (decodedSalt.byteLength !== PIN_SALT_LENGTH_BYTES) {
      throw new Error("The PIN-protected link has an invalid derivation salt.");
    }
    decodedSalt.fill(0);
    return { mode: "pin", salt, expiresAt, oneTime, folderTransfer, streamingTransfer, privacyMode };
  }
  return { mode: "key", keyValue: parameters.get("key") ?? hash, expiresAt, oneTime, folderTransfer, streamingTransfer, privacyMode };
}

export async function generateEncryptionKey(): Promise<CryptoKey> {
  return webCrypto().subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
}

export async function exportKeyToHash(key: CryptoKey): Promise<string> {
  const raw = new Uint8Array(await webCrypto().subtle.exportKey("raw", key));
  if (raw.byteLength !== AES_KEY_LENGTH_BYTES) throw new Error("Expected a 256-bit AES key.");
  try {
    return toBase64Url(raw);
  } finally {
    raw.fill(0);
  }
}

export async function parseKeyFromHash(hashString: string): Promise<CryptoKey> {
  const descriptor = parseShareSecret(hashString);
  if (descriptor.mode !== "key" || !descriptor.keyValue) {
    throw new Error("This private link requires its transfer PIN.");
  }
  const raw = fromBase64Url(descriptor.keyValue ?? keyValueFromHash(hashString));
  if (raw.byteLength !== AES_KEY_LENGTH_BYTES) {
    raw.fill(0);
    throw new Error("The encryption key in the URL fragment must be 256 bits.");
  }
  try {
    return await webCrypto().subtle.importKey(
      "raw",
      raw,
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"],
    );
  } finally {
    raw.fill(0);
  }
}

export async function createPinProtectedKey(pin: string): Promise<{ key: CryptoKey; salt: string }> {
  const saltBytes = webCrypto().getRandomValues(new Uint8Array(PIN_SALT_LENGTH_BYTES));
  try {
    return {
      key: await deriveKeyFromPin(pin, saltBytes),
      salt: toBase64Url(saltBytes),
    };
  } finally {
    saltBytes.fill(0);
  }
}

export async function deriveKeyFromPin(pin: string, saltValue: string | Uint8Array): Promise<CryptoKey> {
  if (pin.length < 4 || pin.length > 128) {
    throw new Error("The transfer PIN must contain between 4 and 128 characters.");
  }
  const salt = typeof saltValue === "string" ? fromBase64Url(saltValue) : saltValue.slice();
  if (salt.byteLength !== PIN_SALT_LENGTH_BYTES) {
    salt.fill(0);
    throw new Error("The PIN derivation salt is invalid.");
  }
  const pinBytes = new TextEncoder().encode(pin);
  try {
    const material = await webCrypto().subtle.importKey("raw", pinBytes, "PBKDF2", false, ["deriveKey"]);
    return await webCrypto().subtle.deriveKey(
      {
        name: "PBKDF2",
        salt,
        iterations: PIN_DERIVATION_ITERATIONS,
        hash: "SHA-256",
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  } finally {
    pinBytes.fill(0);
    salt.fill(0);
  }
}

export interface EncryptedChunk {
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
}

export async function encryptChunk(
  plaintext: ArrayBuffer,
  key: CryptoKey,
  additionalData: Uint8Array,
  suppliedIv?: Uint8Array,
): Promise<EncryptedChunk> {
  const crypto = webCrypto();
  if (suppliedIv && suppliedIv.byteLength !== IV_LENGTH_BYTES) {
    throw new Error("AES-GCM requires a 96-bit chunk IV.");
  }
  const iv = suppliedIv?.slice() ?? crypto.getRandomValues(new Uint8Array(IV_LENGTH_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData, tagLength: GCM_TAG_BITS },
    key,
    plaintext,
  );
  return { iv, ciphertext };
}

export async function decryptChunk(
  ciphertext: ArrayBuffer,
  iv: Uint8Array,
  key: CryptoKey,
  additionalData: Uint8Array,
): Promise<ArrayBuffer> {
  if (iv.byteLength !== IV_LENGTH_BYTES) throw new Error("Encrypted chunk has an invalid IV.");
  return webCrypto().subtle.decrypt(
    { name: "AES-GCM", iv, additionalData, tagLength: GCM_TAG_BITS },
    key,
    ciphertext,
  );
}
