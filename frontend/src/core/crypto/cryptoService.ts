const AES_KEY_LENGTH_BYTES = 32;
const IV_LENGTH_BYTES = 12;
const GCM_TAG_BITS = 128;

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
  const raw = fromBase64Url(keyValueFromHash(hashString));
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

export interface EncryptedChunk {
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
}

export async function encryptChunk(
  plaintext: ArrayBuffer,
  key: CryptoKey,
  additionalData: Uint8Array,
): Promise<EncryptedChunk> {
  const crypto = webCrypto();
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH_BYTES));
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
