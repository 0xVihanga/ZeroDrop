import { beforeAll, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";

import { generateEncryptionKey } from "../crypto/cryptoService";
import { decodeChunkFrame, encodeChunkFrame, parseControlMessage } from "./transferProtocol";

beforeAll(() => {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  Object.defineProperty(globalThis, "btoa", { value: (value: string) => Buffer.from(value, "binary").toString("base64"), configurable: true });
  Object.defineProperty(globalThis, "atob", { value: (value: string) => Buffer.from(value, "base64").toString("binary"), configurable: true });
});

describe("transfer framing and crypto", () => {
  it("round-trips transfer ID, sequence and authenticated plaintext", async () => {
    const key = await generateEncryptionKey();
    const transferId = "11111111-2222-4333-8444-555555555555";
    const plaintext = new TextEncoder().encode("encrypted payload").buffer;
    const frame = await encodeChunkFrame(transferId, 7, plaintext, key);
    const decoded = await decodeChunkFrame(frame, key);
    expect(decoded.transferId).toBe(transferId);
    expect(decoded.sequence).toBe(7);
    expect(new Uint8Array(decoded.plaintext)).toEqual(new Uint8Array(plaintext));
  });

  it("fails authentication when ciphertext is modified", async () => {
    const key = await generateEncryptionKey();
    const frame = new Uint8Array(await encodeChunkFrame(
      "11111111-2222-4333-8444-555555555555",
      0,
      new Uint8Array([1, 2, 3]).buffer,
      key,
    ));
    frame[frame.length - 1] ^= 1;
    await expect(decodeChunkFrame(frame.buffer, key)).rejects.toThrow();
  });

  it("rejects inconsistent metadata", () => {
    expect(() => parseControlMessage(JSON.stringify({ type: "metadata", protocolVersion: 99 }))).toThrow("Invalid metadata");
  });
});
