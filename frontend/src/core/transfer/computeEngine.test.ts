import { describe, expect, it } from "vitest";

import { generateEncryptionKey } from "../crypto/cryptoService";
import { TransferComputeEngine } from "./computeEngine";
import type { TransferWorkerRequest, TransferWorkerResponse } from "./computeProtocol";
import { TransferWorkerRuntime } from "./transferWorkerRuntime";

const ABC_DIGEST = "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0";

class RuntimeWorker {
  readonly runtime = new TransferWorkerRuntime();
  onmessage: ((event: MessageEvent<TransferWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  terminated = false;

  postMessage(request: TransferWorkerRequest): void {
    void this.runtime.handle(request).then(({ result }) => {
      this.onmessage?.({ data: { id: request.id, ok: true, result } } as MessageEvent<TransferWorkerResponse>);
    });
  }

  terminate(): void {
    this.terminated = true;
    this.runtime.clear();
  }
}

describe("transfer compute engine", () => {
  it("keeps an exact fallback when Web Workers are unavailable", async () => {
    const engine = new TransferComputeEngine({ workerCount: 0 });
    expect(engine.workerCount).toBe(0);
    expect(await engine.hashBlob(new Blob(["abc"]))).toBe(ABC_DIGEST);

    const hasher = await engine.createHasher();
    await hasher.update(new TextEncoder().encode("a").buffer);
    await hasher.update(new TextEncoder().encode("bc").buffer);
    expect(await hasher.digestBase64Url()).toBe(ABC_DIGEST);
    engine.dispose();
  });

  it("runs streaming hashing and compression/crypto work through the worker runtime", async () => {
    const runtime = new TransferWorkerRuntime();
    await runtime.handle({ id: 1, type: "hashStart", hashId: "digest" });
    await runtime.handle({
      id: 2,
      type: "hashUpdate",
      hashId: "digest",
      chunk: new TextEncoder().encode("abc").buffer,
    });
    const digest = await runtime.handle({ id: 3, type: "hashDigest", hashId: "digest" });
    expect(digest.result).toEqual({ type: "hashDigest", digest: ABC_DIGEST });

    const key = await generateEncryptionKey();
    const transferId = "11111111-2222-4333-8444-555555555555";
    const plaintext = new TextEncoder().encode("worker round trip").buffer;
    const encoded = await runtime.handle({
      id: 4,
      type: "encodeChunk",
      transferId,
      sequence: 0,
      plaintext,
      compression: "gzip",
      key,
      iv: new Uint8Array(12),
    });
    expect(encoded.result.type).toBe("encodeChunk");
    if (encoded.result.type !== "encodeChunk") throw new Error("Expected an encoded frame.");
    const decoded = await runtime.handle({
      id: 5,
      type: "decodeChunk",
      frame: encoded.result.frame,
      compression: "gzip",
      key,
      totalSize: plaintext.byteLength,
      chunkSize: plaintext.byteLength,
      totalChunks: 1,
    });
    expect(decoded.result.type).toBe("decodeChunk");
    if (decoded.result.type !== "decodeChunk") throw new Error("Expected a decoded chunk.");
    expect(decoded.result.transferId).toBe(transferId);
    expect(new TextDecoder().decode(decoded.result.plaintext)).toBe("worker round trip");
  });

  it("uses a bounded worker pool and terminates it with the session", async () => {
    const workers: RuntimeWorker[] = [];
    const engine = new TransferComputeEngine({
      workerCount: 2,
      workerFactory: () => {
        const worker = new RuntimeWorker();
        workers.push(worker);
        return worker as unknown as Worker;
      },
    });
    expect(engine.workerCount).toBe(2);
    expect(await engine.hashBlob(new Blob(["abc"]))).toBe(ABC_DIGEST);
    const hasher = await engine.createHasher();
    await hasher.update(new TextEncoder().encode("abc").buffer);
    expect(await hasher.digestBase64Url()).toBe(ABC_DIGEST);
    engine.dispose();
    expect(workers.every((worker) => worker.terminated)).toBe(true);
  });
});
