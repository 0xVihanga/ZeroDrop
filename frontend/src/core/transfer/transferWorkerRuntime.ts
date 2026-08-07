import { sha256, StreamingSha256 } from "../crypto/integrity";
import {
  MAX_COMPRESSED_CHUNK_BYTES,
  decodeChunkFrame,
  encodeChunkFrame,
} from "./transferProtocol";
import { compressChunk, decompressChunk } from "./compression";
import type { TransferWorkerRequest, TransferWorkerResult } from "./computeProtocol";

export interface WorkerRuntimeResult {
  result: TransferWorkerResult;
  transfer: Transferable[];
}

export class TransferWorkerRuntime {
  private readonly hashers = new Map<string, StreamingSha256>();

  async handle(request: TransferWorkerRequest): Promise<WorkerRuntimeResult> {
    if (request.type === "hashBlob") {
      return {
        result: { type: "hashBlob", digest: await sha256(request.blob) },
        transfer: [],
      };
    }
    if (request.type === "hashStart") {
      if (this.hashers.has(request.hashId)) throw new Error("Worker hash identifier is already active.");
      this.hashers.set(request.hashId, new StreamingSha256());
      return { result: { type: "hashStart" }, transfer: [] };
    }
    if (request.type === "hashUpdate") {
      const hasher = this.hashers.get(request.hashId);
      if (!hasher) throw new Error("Worker hash identifier is not active.");
      hasher.update(new Uint8Array(request.chunk));
      return { result: { type: "hashUpdate" }, transfer: [] };
    }
    if (request.type === "hashDigest") {
      const hasher = this.hashers.get(request.hashId);
      if (!hasher) throw new Error("Worker hash identifier is not active.");
      this.hashers.delete(request.hashId);
      return {
        result: { type: "hashDigest", digest: hasher.digestBase64Url() },
        transfer: [],
      };
    }
    if (request.type === "encodeChunk") {
      const compressed = await compressChunk(request.plaintext, request.compression);
      if (compressed.byteLength > MAX_COMPRESSED_CHUNK_BYTES) {
        throw new Error("Compressed chunk exceeds the transfer frame limit.");
      }
      const frame = await encodeChunkFrame(
        request.transferId,
        request.sequence,
        compressed,
        request.key,
        request.iv,
      );
      return {
        result: { type: "encodeChunk", frame, compressedBytes: compressed.byteLength },
        transfer: [frame],
      };
    }

    const decoded = await decodeChunkFrame(request.frame, request.key);
    if (decoded.sequence >= request.totalChunks) {
      throw new Error("Chunk sequence exceeds the declared file range.");
    }
    const expectedBytes = Math.min(
      request.chunkSize,
      request.totalSize - decoded.sequence * request.chunkSize,
    );
    if (expectedBytes < 0) throw new Error("Chunk sequence exceeds the declared file size.");
    const plaintext = await decompressChunk(
      decoded.plaintext,
      request.compression,
      expectedBytes,
    );
    if (plaintext.byteLength !== expectedBytes) {
      throw new Error("A file chunk has an invalid decompressed size.");
    }
    return {
      result: {
        type: "decodeChunk",
        transferId: decoded.transferId,
        sequence: decoded.sequence,
        plaintext,
      },
      transfer: [plaintext],
    };
  }

  clear(): void {
    this.hashers.clear();
  }
}

