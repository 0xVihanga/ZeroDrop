import type { CompressionAlgorithm } from "./compression";

export type TransferWorkerRequest =
  | { id: number; type: "hashBlob"; blob: Blob }
  | { id: number; type: "hashStart"; hashId: string }
  | { id: number; type: "hashUpdate"; hashId: string; chunk: ArrayBuffer }
  | { id: number; type: "hashDigest"; hashId: string }
  | {
    id: number;
    type: "encodeChunk";
    transferId: string;
    sequence: number;
    plaintext: ArrayBuffer;
    compression: CompressionAlgorithm;
    key: CryptoKey;
    iv: Uint8Array;
  }
  | {
    id: number;
    type: "decodeChunk";
    frame: ArrayBuffer;
    compression: CompressionAlgorithm;
    key: CryptoKey;
    totalSize: number;
    chunkSize: number;
    totalChunks: number;
  };

export type TransferWorkerResult =
  | { type: "hashBlob"; digest: string }
  | { type: "hashStart" | "hashUpdate" }
  | { type: "hashDigest"; digest: string }
  | { type: "encodeChunk"; frame: ArrayBuffer; compressedBytes: number }
  | { type: "decodeChunk"; transferId: string; sequence: number; plaintext: ArrayBuffer };

export type TransferWorkerResponse =
  | { id: number; ok: true; result: TransferWorkerResult }
  | { id: number; ok: false; errorName: string; errorMessage: string };

