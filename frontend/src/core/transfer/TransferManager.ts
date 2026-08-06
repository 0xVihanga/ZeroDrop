import { SessionError, toSessionError } from "../errors";
import { constantTimeEqual, sha256 } from "../crypto/integrity";
import { developmentLog } from "../logger";
import { waitForSendCapacity } from "./flowControl";
import {
  DEFAULT_CHUNK_SIZE,
  TRANSFER_PROTOCOL_VERSION,
  decodeChunkFrame,
  encodeChunkFrame,
  parseControlMessage,
  type TransferControlMessage,
  type TransferMetadata,
} from "./transferProtocol";
import { transitionTransfer, type TransferState } from "./transferState";

export interface ReceivedFile {
  blob: Blob;
  fileName: string;
  mimeType: string;
}

export interface TransferSnapshot {
  state: TransferState;
  transferId: string | null;
  transferredBytes: number;
  totalBytes: number;
  progress: number;
  speed: number;
  elapsedSeconds: number;
  estimatedRemainingSeconds: number | null;
}

export interface TransferManagerEvents {
  onFileReceived?: (file: ReceivedFile) => void;
  onError: (error: SessionError) => void;
}

type SnapshotListener = (snapshot: TransferSnapshot) => void;
type TransferRole = "sender" | "receiver";

const ACK_EVERY_CHUNKS = 16;
const COMPLETION_TIMEOUT_MS = 30_000;

export class TransferManager {
  private readonly channel: RTCDataChannel;
  private readonly key: CryptoKey;
  private readonly role: TransferRole;
  private readonly events: TransferManagerEvents;
  private readonly listeners = new Set<SnapshotListener>();
  private readonly abortController = new AbortController();

  private snapshot: TransferSnapshot = {
    state: "idle",
    transferId: null,
    transferredBytes: 0,
    totalBytes: 0,
    progress: 0,
    speed: 0,
    elapsedSeconds: 0,
    estimatedRemainingSeconds: null,
  };
  private startedAt = 0;
  private metadata: TransferMetadata | null = null;
  private receivedChunks: BlobPart[] = [];
  private expectedSequence = 0;
  private processing = Promise.resolve();
  private integrityResolve: ((ok: boolean) => void) | null = null;
  private disposed = false;

  constructor(
    channel: RTCDataChannel,
    key: CryptoKey,
    role: TransferRole,
    events: TransferManagerEvents,
  ) {
    this.channel = channel;
    this.key = key;
    this.role = role;
    this.events = events;
    channel.binaryType = "arraybuffer";
    channel.addEventListener("message", this.handleMessage);
  }

  getSnapshot(): TransferSnapshot {
    return this.snapshot;
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  markWaitingForPeer(): void {
    this.publishState("waitingForPeer");
  }

  markConnecting(): void {
    this.publishState("connecting");
  }

  async send(file: File, chunkSize = DEFAULT_CHUNK_SIZE): Promise<void> {
    if (this.role !== "sender" || this.snapshot.state === "completed") return;
    if (this.snapshot.state === "transferring" || this.snapshot.state === "verifying") return;
    if (this.channel.readyState !== "open") throw new Error("Transfer channel is not open.");

    const transferId = crypto.randomUUID();
    this.publish({ transferId, totalBytes: file.size, transferredBytes: 0, progress: 0 });
    this.publishState("preparing");
    this.startedAt = performance.now();

    let digest: string;
    try {
      digest = await sha256(file);
    } catch (reason) {
      throw this.fail(toSessionError(reason, "ENCRYPTION_FAILED", "Could not prepare file integrity data."));
    }
    if (this.abortController.signal.aborted) return;

    const totalChunks = Math.ceil(file.size / chunkSize);
    const metadata: TransferMetadata = {
      type: "metadata",
      protocolVersion: TRANSFER_PROTOCOL_VERSION,
      transferId,
      fileName: file.name,
      mimeType: file.type || "application/octet-stream",
      totalSize: file.size,
      chunkSize,
      totalChunks,
      encryption: { mode: "AES-256-GCM" },
      integrity: { algorithm: "SHA-256", digest },
    };
    this.metadata = metadata;
    this.sendControl(metadata);
    developmentLog("transfer.metadata.sent", { transferId, totalSize: file.size, totalChunks });
    this.publishState("transferring");

    try {
      for (let sequence = 0; sequence < totalChunks; sequence += 1) {
        await waitForSendCapacity(this.channel, this.abortController.signal);
        const offset = sequence * chunkSize;
        const plaintext = await file.slice(offset, Math.min(offset + chunkSize, file.size)).arrayBuffer();
        const frame = await encodeChunkFrame(transferId, sequence, plaintext, this.key);
        this.ensureOpen();
        this.channel.send(frame);
        this.updateProgress(Math.min(offset + plaintext.byteLength, file.size), file.size);
        developmentLog("transfer.chunk.sent", { transferId, sequence, bytes: plaintext.byteLength });
      }
      await waitForSendCapacity(this.channel, this.abortController.signal);
      this.sendControl({ type: "complete", transferId, totalChunks, totalSize: file.size });
      this.publishState("verifying");
      const integrityOk = await this.waitForIntegrityResult();
      if (!integrityOk) {
        throw new SessionError("INTEGRITY_FAILED", "The receiver could not verify the completed file.", false);
      }
      this.updateProgress(file.size, file.size);
      this.publishState("completed");
      developmentLog("transfer.completed", { transferId, role: this.role });
    } catch (reason) {
      if (reason instanceof SessionError) throw this.fail(reason);
      const code = this.abortController.signal.aborted ? "TRANSFER_CANCELLED" : "ENCRYPTION_FAILED";
      throw this.fail(toSessionError(reason, code, "The encrypted transfer failed."));
    }
  }

  cancel(reason = "Transfer cancelled by user."): void {
    if (this.snapshot.state === "completed" || this.snapshot.state === "cancelled") return;
    if (this.snapshot.transferId && this.channel.readyState === "open") {
      this.sendControl({ type: "cancel", transferId: this.snapshot.transferId, reason });
    }
    this.abortController.abort(new SessionError("TRANSFER_CANCELLED", reason, true));
    this.publishState("cancelled");
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.channel.removeEventListener("message", this.handleMessage);
    if (!this.abortController.signal.aborted) this.abortController.abort();
    this.receivedChunks = [];
    this.metadata = null;
    this.listeners.clear();
  }

  private readonly handleMessage = (event: MessageEvent<string | ArrayBuffer | Blob>): void => {
    if (this.disposed) return;
    this.processing = this.processing
      .then(async () => {
        if (typeof event.data === "string") {
          await this.handleControl(parseControlMessage(event.data));
          return;
        }
        const frame = event.data instanceof Blob ? await event.data.arrayBuffer() : event.data;
        await this.handleBinary(frame);
      })
      .catch((reason) => {
        const code = this.snapshot.state === "verifying" ? "INTEGRITY_FAILED" : "DECRYPTION_FAILED";
        this.fail(toSessionError(reason, code, "Could not receive the encrypted file."));
      });
  };

  private async handleControl(message: TransferControlMessage): Promise<void> {
    if (message.type === "error") {
      throw new SessionError("DATA_CHANNEL_FAILED", message.message, false);
    }
    if (message.type === "cancel") {
      throw new SessionError("TRANSFER_CANCELLED", message.reason || "The peer cancelled the transfer.");
    }
    if (message.type === "acknowledgement") return;
    if (message.type === "integrityResult") {
      if (this.role === "sender" && message.transferId === this.snapshot.transferId) {
        this.integrityResolve?.(message.ok);
        this.integrityResolve = null;
      }
      return;
    }
    if (this.role !== "receiver") return;
    if (message.type === "metadata") {
      if (this.metadata) throw new Error("Duplicate transfer metadata was rejected.");
      if (message.totalChunks !== Math.ceil(message.totalSize / message.chunkSize)) {
        throw new Error("Transfer metadata has an inconsistent chunk count.");
      }
      this.metadata = message;
      this.expectedSequence = 0;
      this.receivedChunks = [];
      this.startedAt = performance.now();
      this.publish({
        transferId: message.transferId,
        totalBytes: message.totalSize,
        transferredBytes: 0,
        progress: message.totalSize === 0 ? 100 : 0,
      });
      this.publishState("transferring");
      return;
    }
    await this.completeReceive(message);
  }

  private async handleBinary(frame: ArrayBuffer): Promise<void> {
    if (this.role !== "receiver") return;
    const metadata = this.metadata;
    if (!metadata) throw new Error("Encrypted chunk arrived before metadata.");
    const decoded = await decodeChunkFrame(frame, this.key);
    if (decoded.transferId !== metadata.transferId) throw new Error("Chunk transfer ID does not match metadata.");
    if (decoded.sequence < this.expectedSequence) {
      this.sendAcknowledgement();
      return;
    }
    if (decoded.sequence !== this.expectedSequence) throw new Error("A file chunk is missing or out of order.");
    if (decoded.plaintext.byteLength > metadata.chunkSize) throw new Error("A file chunk exceeds the declared size.");
    if (this.snapshot.transferredBytes + decoded.plaintext.byteLength > metadata.totalSize) {
      throw new Error("Received more bytes than declared by metadata.");
    }
    this.receivedChunks.push(decoded.plaintext);
    this.expectedSequence += 1;
    this.updateProgress(
      this.snapshot.transferredBytes + decoded.plaintext.byteLength,
      metadata.totalSize,
    );
    if (this.expectedSequence % ACK_EVERY_CHUNKS === 0 || this.expectedSequence === metadata.totalChunks) {
      this.sendAcknowledgement();
    }
  }

  private async completeReceive(message: Extract<TransferControlMessage, { type: "complete" }>): Promise<void> {
    const metadata = this.metadata;
    if (!metadata || message.transferId !== metadata.transferId) throw new Error("Completion does not match the active transfer.");
    if (
      message.totalChunks !== metadata.totalChunks ||
      message.totalSize !== metadata.totalSize ||
      this.expectedSequence !== metadata.totalChunks ||
      this.snapshot.transferredBytes !== metadata.totalSize
    ) {
      throw new Error("Transfer completed with missing chunks or bytes.");
    }
    this.publishState("verifying");
    const blob = new Blob(this.receivedChunks, { type: metadata.mimeType });
    const digest = await sha256(blob);
    const ok = constantTimeEqual(digest, metadata.integrity.digest);
    this.sendControl({ type: "integrityResult", transferId: metadata.transferId, ok });
    if (!ok) throw new SessionError("INTEGRITY_FAILED", "The reconstructed file failed integrity verification.", false);

    this.publishState("completed");
    developmentLog("transfer.completed", { transferId: metadata.transferId, role: this.role });
    this.events.onFileReceived?.({ blob, fileName: metadata.fileName, mimeType: metadata.mimeType });
    this.receivedChunks = [];
  }

  private sendAcknowledgement(): void {
    if (!this.metadata || this.channel.readyState !== "open") return;
    this.sendControl({
      type: "acknowledgement",
      transferId: this.metadata.transferId,
      highestSequence: Math.max(0, this.expectedSequence - 1),
      receivedBytes: this.snapshot.transferredBytes,
    });
  }

  private waitForIntegrityResult(): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.integrityResolve = null;
        reject(new SessionError("TRANSFER_TIMEOUT", "Timed out waiting for receiver verification."));
      }, COMPLETION_TIMEOUT_MS);
      this.integrityResolve = (ok) => {
        clearTimeout(timeout);
        resolve(ok);
      };
    });
  }

  private sendControl(message: TransferControlMessage): void {
    this.ensureOpen();
    this.channel.send(JSON.stringify(message));
  }

  private ensureOpen(): void {
    if (this.channel.readyState !== "open") {
      throw new SessionError("DATA_CHANNEL_FAILED", "The transfer channel is not open.");
    }
  }

  private updateProgress(transferredBytes: number, totalBytes: number): void {
    const elapsedSeconds = Math.max((performance.now() - this.startedAt) / 1000, 0.001);
    const speed = transferredBytes / elapsedSeconds;
    const remainingBytes = Math.max(0, totalBytes - transferredBytes);
    this.publish({
      transferredBytes,
      totalBytes,
      progress: totalBytes === 0 ? 100 : Math.min(100, (transferredBytes / totalBytes) * 100),
      speed,
      elapsedSeconds,
      estimatedRemainingSeconds: speed > 0 ? remainingBytes / speed : null,
    });
  }

  private fail(error: SessionError): SessionError {
    if (this.snapshot.state !== "failed" && this.snapshot.state !== "completed") {
      this.publishState(error.code === "TRANSFER_CANCELLED" ? "cancelled" : "failed");
      this.events.onError(error);
    }
    return error;
  }

  private publishState(next: TransferState): void {
    const transitioned = transitionTransfer(this.snapshot.state, next);
    if (transitioned === this.snapshot.state) return;
    this.publish({ state: transitioned });
  }

  private publish(update: Partial<TransferSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...update };
    this.listeners.forEach((listener) => listener(this.snapshot));
  }
}
