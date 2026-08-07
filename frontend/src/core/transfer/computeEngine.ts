import { sha256, StreamingSha256 } from "../crypto/integrity";
import { compressChunk, decompressChunk, type CompressionAlgorithm } from "./compression";
import type {
  TransferWorkerRequest,
  TransferWorkerResponse,
  TransferWorkerResult,
} from "./computeProtocol";
import { decodeChunkFrame, encodeChunkFrame } from "./transferProtocol";

export interface TransferHasher {
  update(chunk: ArrayBuffer): Promise<void>;
  digestBase64Url(): Promise<string>;
}

export interface EncodedWorkerChunk {
  frame: ArrayBuffer;
  compressedBytes: number;
}

export interface DecodedWorkerChunk {
  transferId: string;
  sequence: number;
  plaintext: ArrayBuffer;
}

interface PendingRequest {
  resolve: (result: TransferWorkerResult) => void;
  reject: (reason: unknown) => void;
}

interface WorkerSlot {
  worker: Worker;
  pending: Map<number, PendingRequest>;
}

type RequestWithoutId = TransferWorkerRequest extends infer Request
  ? Request extends { id: number }
    ? Omit<Request, "id">
    : never
  : never;

interface ComputeEngineOptions {
  workerCount?: number;
  workerFactory?: () => Worker;
}

export class TransferComputeEngine {
  private readonly slots: WorkerSlot[] = [];
  private nextRequestId = 1;
  private nextSlotIndex = 0;
  private disposed = false;

  constructor(options: ComputeEngineOptions = {}) {
    const requestedCount = options.workerCount ?? defaultWorkerCount();
    if (requestedCount <= 0 || (!options.workerFactory && typeof Worker !== "function")) return;
    const createWorker = options.workerFactory
      ?? (() => new Worker(new URL("./transfer.worker.ts", import.meta.url), {
        type: "module",
        name: "zerodrop-transfer-compute",
      }));
    try {
      for (let index = 0; index < requestedCount; index += 1) {
        const worker = createWorker();
        const slot: WorkerSlot = { worker, pending: new Map() };
        worker.onmessage = (event: MessageEvent<TransferWorkerResponse>) => {
          const response = event.data;
          const pending = slot.pending.get(response.id);
          if (!pending) return;
          slot.pending.delete(response.id);
          if (response.ok) pending.resolve(response.result);
          else pending.reject(new Error(`${response.errorName}: ${response.errorMessage}`));
        };
        worker.onerror = () => this.retireSlot(slot, new Error("Transfer compute worker failed."));
        worker.onmessageerror = () => this.retireSlot(slot, new Error("Transfer compute worker returned an invalid message."));
        this.slots.push(slot);
      }
    } catch {
      for (const slot of this.slots.splice(0)) {
        this.failSlot(slot, new Error("Transfer compute worker initialization failed."));
        slot.worker.terminate();
      }
    }
  }

  get workerCount(): number {
    return this.slots.length;
  }

  async hashBlob(blob: Blob): Promise<string> {
    this.ensureActive();
    const slot = this.pickSlot();
    if (!slot) return sha256(blob);
    const result = await this.request(slot, { type: "hashBlob", blob });
    if (result.type !== "hashBlob") throw new Error("Transfer worker returned an invalid hash result.");
    return result.digest;
  }

  async createHasher(): Promise<TransferHasher> {
    this.ensureActive();
    const slot = this.pickSlot();
    if (!slot) {
      const hasher = new StreamingSha256();
      return {
        update: async (chunk) => { hasher.update(new Uint8Array(chunk)); },
        digestBase64Url: async () => hasher.digestBase64Url(),
      };
    }
    const hashId = crypto.randomUUID();
    const started = await this.request(slot, { type: "hashStart", hashId });
    if (started.type !== "hashStart") throw new Error("Transfer worker did not initialize hashing.");
    let finalized = false;
    return {
      update: async (chunk) => {
        if (finalized) throw new Error("SHA-256 digest has already been finalized.");
        const workerChunk = chunk.slice(0);
        const result = await this.request(slot, { type: "hashUpdate", hashId, chunk: workerChunk }, [workerChunk]);
        if (result.type !== "hashUpdate") throw new Error("Transfer worker returned an invalid hash update.");
      },
      digestBase64Url: async () => {
        if (finalized) throw new Error("SHA-256 digest has already been finalized.");
        finalized = true;
        const result = await this.request(slot, { type: "hashDigest", hashId });
        if (result.type !== "hashDigest") throw new Error("Transfer worker returned an invalid digest.");
        return result.digest;
      },
    };
  }

  async encodeChunk(input: {
    transferId: string;
    sequence: number;
    plaintext: ArrayBuffer;
    compression: CompressionAlgorithm;
    key: CryptoKey;
    iv: Uint8Array;
  }): Promise<EncodedWorkerChunk> {
    this.ensureActive();
    const slot = this.pickSlot();
    if (!slot) {
      const compressed = await compressChunk(input.plaintext, input.compression);
      return {
        frame: await encodeChunkFrame(input.transferId, input.sequence, compressed, input.key, input.iv),
        compressedBytes: compressed.byteLength,
      };
    }
    const result = await this.request(slot, { type: "encodeChunk", ...input }, [input.plaintext]);
    if (result.type !== "encodeChunk") throw new Error("Transfer worker returned an invalid encrypted frame.");
    return result;
  }

  async decodeChunk(input: {
    frame: ArrayBuffer;
    compression: CompressionAlgorithm;
    key: CryptoKey;
    totalSize: number;
    chunkSize: number;
    totalChunks: number;
  }): Promise<DecodedWorkerChunk> {
    this.ensureActive();
    const slot = this.pickSlot();
    if (!slot) {
      const decoded = await decodeChunkFrame(input.frame, input.key);
      if (decoded.sequence >= input.totalChunks) throw new Error("Chunk sequence exceeds the declared file range.");
      const expectedBytes = Math.min(input.chunkSize, input.totalSize - decoded.sequence * input.chunkSize);
      const plaintext = await decompressChunk(decoded.plaintext, input.compression, expectedBytes);
      if (plaintext.byteLength !== expectedBytes) throw new Error("A file chunk has an invalid decompressed size.");
      return { transferId: decoded.transferId, sequence: decoded.sequence, plaintext };
    }
    const result = await this.request(slot, { type: "decodeChunk", ...input }, [input.frame]);
    if (result.type !== "decodeChunk") throw new Error("Transfer worker returned an invalid decrypted chunk.");
    return result;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const slot of this.slots.splice(0)) {
      this.failSlot(slot, new Error("Transfer compute engine closed."));
      slot.worker.terminate();
    }
  }

  private pickSlot(): WorkerSlot | null {
    if (this.slots.length === 0) return null;
    const slot = this.slots[this.nextSlotIndex % this.slots.length];
    this.nextSlotIndex += 1;
    return slot;
  }

  private request(
    slot: WorkerSlot,
    request: RequestWithoutId,
    transfer: Transferable[] = [],
  ): Promise<TransferWorkerResult> {
    if (this.disposed) return Promise.reject(new Error("Transfer compute engine is closed."));
    const id = this.nextRequestId++;
    return new Promise<TransferWorkerResult>((resolve, reject) => {
      slot.pending.set(id, { resolve, reject });
      try {
        slot.worker.postMessage({ ...request, id } as TransferWorkerRequest, transfer);
      } catch (reason) {
        slot.pending.delete(id);
        reject(reason);
      }
    });
  }

  private failSlot(slot: WorkerSlot, reason: Error): void {
    for (const pending of slot.pending.values()) pending.reject(reason);
    slot.pending.clear();
  }

  private retireSlot(slot: WorkerSlot, reason: Error): void {
    this.failSlot(slot, reason);
    const index = this.slots.indexOf(slot);
    if (index >= 0) this.slots.splice(index, 1);
    slot.worker.terminate();
  }

  private ensureActive(): void {
    if (this.disposed) throw new Error("Transfer compute engine is closed.");
  }
}

function defaultWorkerCount(): number {
  if (typeof Worker !== "function") return 0;
  const hardwareConcurrency = typeof navigator === "object"
    && Number.isSafeInteger(navigator.hardwareConcurrency)
    ? navigator.hardwareConcurrency
    : 2;
  return Math.min(4, Math.max(1, hardwareConcurrency - 1));
}
