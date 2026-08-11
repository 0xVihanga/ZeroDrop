import { beforeAll, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";

import {
  decryptChunk,
  createPinProtectedKey,
  deriveKeyFromPin,
  encryptChunk,
  exportKeyToHash,
  generateEncryptionKey,
  parseKeyFromHash,
  parseShareSecret,
} from "./cryptoService";
import { constantTimeEqual, sha256, StreamingSha256 } from "./integrity";

beforeAll(() => {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  Object.defineProperty(globalThis, "btoa", {
    value: (value: string) => Buffer.from(value, "binary").toString("base64"),
    configurable: true,
  });
  Object.defineProperty(globalThis, "atob", {
    value: (value: string) => Buffer.from(value, "base64").toString("binary"),
    configurable: true,
  });
});

describe("browser cryptography", () => {
  it("round-trips a 256-bit key through a URL fragment without making the imported key extractable", async () => {
    const key = await generateEncryptionKey();
    const hash = await exportKeyToHash(key);
    const imported = await parseKeyFromHash(`#${hash}`);

    expect(hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(imported.algorithm).toMatchObject({ name: "AES-GCM", length: 256 });
    expect(imported.extractable).toBe(false);
  });

  it("uses a fresh authenticated IV for each encryption", async () => {
    const key = await generateEncryptionKey();
    const plaintext = new TextEncoder().encode("same plaintext").buffer;
    const additionalData = new Uint8Array([1, 2, 3]);
    const first = await encryptChunk(plaintext, key, additionalData);
    const second = await encryptChunk(plaintext, key, additionalData);

    expect(first.iv).toHaveLength(12);
    expect(second.iv).toHaveLength(12);
    expect(first.iv).not.toEqual(second.iv);
    await expect(decryptChunk(first.ciphertext, first.iv, key, additionalData))
      .resolves.toEqual(plaintext);
  });

  it("calculates and compares a known SHA-256 digest", async () => {
    const digest = await sha256(new TextEncoder().encode("abc").buffer);
    expect(digest).toBe("ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
    expect(constantTimeEqual(digest, digest)).toBe(true);
    expect(constantTimeEqual(digest, `${digest.slice(0, -1)}x`)).toBe(false);
  });

  it("hashes Blob streams incrementally without calling Blob.arrayBuffer", async () => {
    const blob = new Blob(["a", "b", "c"]);
    Object.defineProperty(blob, "arrayBuffer", {
      value: () => { throw new Error("whole-blob buffering is forbidden"); },
    });
    await expect(sha256(blob)).resolves.toBe("ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");

    const incremental = new StreamingSha256();
    incremental.update(new TextEncoder().encode("a"));
    incremental.update(new TextEncoder().encode("bc"));
    expect(Buffer.from(incremental.digest()).toString("hex"))
      .toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("derives matching non-extractable keys from a PIN without placing the PIN in the link", async () => {
    const sender = await createPinProtectedKey("4829");
    const receiverKey = await deriveKeyFromPin("4829", sender.salt);
    const additionalData = new Uint8Array([9]);
    const encrypted = await encryptChunk(new Uint8Array([4, 8, 2, 9]).buffer, sender.key, additionalData);

    expect(sender.salt).not.toContain("4829");
    expect(receiverKey.extractable).toBe(false);
    await expect(decryptChunk(encrypted.ciphertext, encrypted.iv, receiverKey, additionalData))
      .resolves.toEqual(new Uint8Array([4, 8, 2, 9]).buffer);
  });

  it("parses client-only PIN and expiration fragment controls", () => {
    const expiresAt = Date.now() + 60_000;
    expect(parseShareSecret(`#?pin=1&salt=AAAAAAAAAAAAAAAAAAAAAA&expires=${expiresAt}`)).toEqual({
      mode: "pin",
      salt: "AAAAAAAAAAAAAAAAAAAAAA",
      expiresAt,
      oneTime: false,
      folderTransfer: false,
      streamingTransfer: false,
      privacyMode: false,
    });
  });

  it("parses and validates one-time link controls", () => {
    expect(parseShareSecret("#?key=abc&once=1").oneTime).toBe(true);
    expect(() => parseShareSecret("#?key=abc&once=true")).toThrow("one-time session setting");
  });

  it("parses and validates the folder-transfer marker", () => {
    expect(parseShareSecret("#?key=abc&folder=1").folderTransfer).toBe(true);
    expect(parseShareSecret("#?key=abc&folder=1").streamingTransfer).toBe(true);
    expect(() => parseShareSecret("#?key=abc&folder=true")).toThrow("folder-transfer setting");
  });

  it("parses and validates the large-file streaming marker", () => {
    expect(parseShareSecret("#?key=abc&stream=1").streamingTransfer).toBe(true);
    expect(() => parseShareSecret("#?key=abc&stream=true")).toThrow("streaming-transfer setting");
  });

  it("parses and validates Privacy Mode", () => {
    expect(parseShareSecret("#?key=abc&privacy=1").privacyMode).toBe(true);
    expect(() => parseShareSecret("#?key=abc&privacy=true")).toThrow("Privacy Mode setting");
  });
});
