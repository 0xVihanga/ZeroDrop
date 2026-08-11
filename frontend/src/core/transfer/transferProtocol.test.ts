import { beforeAll, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";

import { generateEncryptionKey } from "../crypto/cryptoService";
import {
  TRANSFER_PROTOCOL_VERSION,
  decodeChunkFrame,
  encodeChunkFrame,
  parseControlMessage,
} from "./transferProtocol";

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

  it("rejects unsafe filenames and malformed MIME types", () => {
    const metadata = {
      type: "metadata",
      protocolVersion: 2,
      transferId: "11111111-2222-4333-8444-555555555555",
      fileIndex: 0,
      fileCount: 1,
      fileName: "../unsafe.txt",
      mimeType: "text/plain",
      totalSize: 0,
      chunkSize: 1024,
      totalChunks: 0,
      batchTotalSize: 0,
      encryptionAlgorithm: "AES-256-GCM",
      integrityAlgorithm: "SHA-256",
      integrityDigest: "A".repeat(43),
    };
    expect(() => parseControlMessage(JSON.stringify(metadata))).toThrow("Invalid metadata");
    expect(() => parseControlMessage(JSON.stringify({ ...metadata, fileName: "safe.txt", mimeType: "not-a-mime" }))).toThrow("Invalid metadata");
  });

  it("validates the v2 control vocabulary", () => {
    const transferId = "11111111-2222-4333-8444-555555555555";
    expect(TRANSFER_PROTOCOL_VERSION).toBe(2);
    expect(parseControlMessage(JSON.stringify({ type: "pause", transferId }))).toEqual({ type: "pause", transferId });
    expect(parseControlMessage(JSON.stringify({ type: "resume", transferId }))).toEqual({ type: "resume", transferId });
    expect(parseControlMessage(JSON.stringify({ type: "verified", transferId, ok: true }))).toEqual({ type: "verified", transferId, ok: true });
    expect(parseControlMessage(JSON.stringify({
      type: "entryDisposition",
      transferId,
      action: "skip",
    }))).toEqual({ type: "entryDisposition", transferId, action: "skip" });
    expect(parseControlMessage(JSON.stringify({
      type: "acknowledgement",
      transferId,
      highestSequence: -1,
      receivedBytes: 0,
      receivedSequences: [2, 3],
      missingSequences: [0, 1],
    }))).toMatchObject({ type: "acknowledgement", highestSequence: -1 });
    expect(parseControlMessage(JSON.stringify({
      type: "keyChallenge",
      challengeId: transferId,
      iv: "AAAAAAAAAAAAAAAA",
      ciphertext: "A".repeat(64),
    }))).toMatchObject({ type: "keyChallenge", challengeId: transferId });
  });

  it("accepts safe folder paths and rejects traversal in relative paths", () => {
    const metadata = {
      type: "metadata",
      protocolVersion: 2,
      transferId: "11111111-2222-4333-8444-555555555555",
      fileIndex: 1,
      fileCount: 3,
      entryKind: "directory",
      relativePath: "project/empty",
      folderTransfer: true,
      fileName: "empty",
      mimeType: "application/x-zerodrop-directory",
      totalSize: 0,
      chunkSize: 1024,
      totalChunks: 0,
      batchTotalSize: 5,
      encryptionAlgorithm: "AES-256-GCM",
      integrityAlgorithm: "SHA-256",
      integrityDigest: "A".repeat(43),
    };
    expect(parseControlMessage(JSON.stringify(metadata))).toMatchObject({
      entryKind: "directory",
      relativePath: "project/empty",
      compression: "none",
    });
    expect(() => parseControlMessage(JSON.stringify({
      ...metadata,
      fileName: "outside",
      relativePath: "project/../outside",
    }))).toThrow("Invalid metadata");
    expect(() => parseControlMessage(JSON.stringify({
      ...metadata,
      compression: "zip",
    }))).toThrow("Invalid metadata");
  });

  it("defaults legacy metadata to files and validates Phase A content kinds", () => {
    const metadata = {
      type: "metadata",
      protocolVersion: 2,
      transferId: "11111111-2222-4333-8444-555555555555",
      fileIndex: 0,
      fileCount: 1,
      entryKind: "file",
      relativePath: "shared-text.txt",
      folderTransfer: false,
      fileName: "shared-text.txt",
      mimeType: "text/plain",
      totalSize: 12,
      chunkSize: 1024,
      totalChunks: 1,
      batchTotalSize: 12,
      encryptionAlgorithm: "AES-256-GCM",
      integrityAlgorithm: "SHA-256",
      integrityDigest: "A".repeat(43),
      compression: "none",
    };
    expect(parseControlMessage(JSON.stringify(metadata))).toMatchObject({ contentKind: "file" });
    expect(parseControlMessage(JSON.stringify({ ...metadata, contentKind: "text" })))
      .toMatchObject({ contentKind: "text" });
    expect(() => parseControlMessage(JSON.stringify({ ...metadata, contentKind: "chat" })))
      .toThrow("Invalid metadata");
    expect(() => parseControlMessage(JSON.stringify({
      ...metadata,
      contentKind: "image",
      mimeType: "image/svg+xml",
    }))).toThrow("Invalid metadata");
  });
});
