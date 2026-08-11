import { SessionError, toSessionError } from "../errors";
import { decryptChunk, encryptChunk } from "../crypto/cryptoService";
import { constantTimeEqual } from "../crypto/integrity";
import { developmentLog } from "../logger";
import { waitForSendCapacity } from "./flowControl";
import {
  MAX_COMPRESSED_CHUNK_BYTES,
  MAX_ENCRYPTED_CHUNK_FRAME_BYTES,
  MAX_CHUNK_SIZE,
  TRANSFER_PROTOCOL_VERSION,
  parseControlMessage,
  type TransferControlMessage,
  type TransferMetadata,
} from "./transferProtocol";
import { transitionTransfer, type TransferState } from "./transferState";
import type { TransferSourceEntry } from "./folderTransfer";
import {
  compressionForFile,
  type CompressionPreference,
} from "./compression";
import type { TransferChannels } from "./dataChannels";
import type { ConnectionQualitySnapshot } from "../webrtc/connectionQuality";
import { chooseAdaptiveChunkSize } from "./adaptiveChunks";
import { TransferComputeEngine, type TransferHasher } from "./computeEngine";
import type { ShareContentKind } from "../share/contentTypes";
import {
  DeviceMessageReplayGuard,
  isDeviceControlWireMessage,
  parseDeviceEnvelope,
  type DeviceControlEnvelope,
} from "../device/deviceProtocol";
import {
  createContentEnvelope,
  isContentEnvelopeWireMessage,
  parseContentEnvelope,
  type SessionContentEnvelope,
} from "../session/contentProtocol";

export interface ReceivedFile {
  blob: Blob;
  entryKind: "file" | "directory";
  fileName: string;
  mimeType: string;
  relativePath: string;
  integrityDigest: string;
  totalSize: number;
  contentKind: ShareContentKind;
}

export interface ReceivedEntrySink {
  write(chunk: ArrayBuffer): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export interface DuplicateFileCandidate {
  transferId: string;
  fileName: string;
  relativePath: string;
  totalSize: number;
  integrityDigest: string;
  contentKind: ShareContentKind;
}

export interface TransferRequestCandidate extends DuplicateFileCandidate {
  fileCount: number;
  batchTotalSize: number;
}

export interface TransferSnapshot {
  state: TransferState;
  verificationState: VerificationState;
  transferId: string | null;
  transferredBytes: number;
  totalBytes: number;
  progress: number;
  speed: number;
  currentSpeed: number;
  smoothedSpeed: number;
  elapsedSeconds: number;
  estimatedRemainingSeconds: number | null;
  files: TransferFileSnapshot[];
  currentFileIndex: number | null;
  completedFiles: number;
}

export type VerificationState = "idle" | "decrypting" | "verifying" | "verified" | "failed";
export type TransferFileState = "waiting" | "preparing" | "transferring" | "verifying" | "completed" | "skipped" | "cancelled" | "failed";

export interface TransferFileSnapshot {
  transferId: string | null;
  entryKind: "file" | "directory";
  fileName: string;
  relativePath: string;
  totalBytes: number;
  contentKind: ShareContentKind;
  transferredBytes: number;
  state: TransferFileState;
}

export interface TransferResumeEntrySnapshot {
  transferId: string;
  entryKind: "file" | "directory";
  relativePath: string;
  totalChunks: number;
  chunkBitmap: readonly boolean[];
  verifiedChunks: number;
  completed: boolean;
}

export interface TransferResumeSnapshot {
  activeTransferId: string | null;
  entries: readonly TransferResumeEntrySnapshot[];
  completedFiles: readonly string[];
}

export interface TransferManagerEvents {
  onFileReceived?: (file: ReceivedFile) => unknown | Promise<unknown>;
  onEntryStart?: (file: DuplicateFileCandidate & { entryKind: "file" | "directory" }) => ReceivedEntrySink | null | Promise<ReceivedEntrySink | null>;
  onDuplicateFile?: (file: DuplicateFileCandidate) => boolean | Promise<boolean>;
  onTransferRequest?: (request: TransferRequestCandidate) => boolean | Promise<boolean>;
  sessionId?: string;
  onDeviceControl?: (message: DeviceControlEnvelope) => unknown | Promise<unknown>;
  onSessionContent?: (message: SessionContentEnvelope) => unknown | Promise<unknown>;
  onError: (error: SessionError) => void;
  acknowledgementTimeoutMs?: number;
  maxChunkRetries?: number;
}

type SnapshotListener = (snapshot: TransferSnapshot) => void;
type TransferRole = "sender" | "receiver";

const ACK_EVERY_CHUNKS = 16;
const COMPLETION_TIMEOUT_MS = 30_000;
const ENTRY_DISPOSITION_TIMEOUT_MS = 5 * 60_000;
const KEY_CONFIRMATION_TIMEOUT_MS = 10_000;
const MAX_CONTROL_MESSAGE_BYTES = 64 * 1024;
const DEFAULT_MAX_FILES = 20;
const DEFAULT_MAX_FILE_BYTES = 64 * 1024 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_TRANSFER_BYTES = 128 * 1024 * 1024 * 1024;
const DEFAULT_MAX_FOLDER_ENTRIES = 10_000;
const DEFAULT_ACKNOWLEDGEMENT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_CHUNK_RETRIES = 3;

function positiveLimit(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function nonNegativeLimit(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function transferLimits(): {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxFolderEntries: number;
} {
  return {
    maxFiles: positiveLimit(process.env.NEXT_PUBLIC_MAX_FILES, DEFAULT_MAX_FILES),
    maxFileBytes: positiveLimit(process.env.NEXT_PUBLIC_MAX_FILE_BYTES, DEFAULT_MAX_FILE_BYTES),
    maxTotalBytes: positiveLimit(
      process.env.NEXT_PUBLIC_MAX_TOTAL_TRANSFER_BYTES,
      DEFAULT_MAX_TOTAL_TRANSFER_BYTES,
    ),
    maxFolderEntries: positiveLimit(
      process.env.NEXT_PUBLIC_MAX_FOLDER_ENTRIES,
      DEFAULT_MAX_FOLDER_ENTRIES,
    ),
  };
}

export class TransferManager {
  private readonly channels: TransferChannels;
  private key: CryptoKey | null;
  private readonly role: TransferRole;
  private readonly events: TransferManagerEvents;
  private readonly acknowledgementTimeoutMs: number;
  private readonly maxChunkRetries: number;
  private readonly listeners = new Set<SnapshotListener>();
  private readonly abortController = new AbortController();
  private readonly ivPrefix = crypto.getRandomValues(new Uint8Array(8));
  private readonly compute = new TransferComputeEngine();
  private nonceCounter = 0;

  private snapshot: TransferSnapshot = {
    state: "idle",
    verificationState: "idle",
    transferId: null,
    transferredBytes: 0,
    totalBytes: 0,
    progress: 0,
    speed: 0,
    currentSpeed: 0,
    smoothedSpeed: 0,
    elapsedSeconds: 0,
    estimatedRemainingSeconds: null,
    files: [],
    currentFileIndex: null,
    completedFiles: 0,
  };
  private startedAt = 0;
  private lastProgressAt = 0;
  private lastProgressBytes = 0;
  private smoothedSpeed = 0;
  private pausedAt = 0;
  private pausedDuration = 0;
  private paused = false;
  private recovering = false;
  private recoveryReturnState: "transferring" | "paused" | "verifying" | null = null;
  private readonly resumeWaiters = new Set<() => void>();
  private metadata: TransferMetadata | null = null;
  private receivedChunks: BlobPart[] = [];
  private receivedHasher: TransferHasher | null = null;
  private receivedSink: ReceivedEntrySink | null = null;
  private readonly pendingReceivedChunks = new Map<number, ArrayBuffer>();
  private expectedSequence = 0;
  private controlProcessing = Promise.resolve();
  private binaryProcessing = Promise.resolve();
  private completedBatchBytes = 0;
  private currentFileBytes = 0;
  private batchFileCount = 0;
  private batchFolderTransfer = false;
  private disposed = false;
  private highestAcknowledgedSequence = -1;
  private acknowledgementWaiter: {
    transferId: string;
    targetSequence: number;
    resolve: () => void;
    reject: (reason: unknown) => void;
    timeout: ReturnType<typeof setTimeout> | null;
  } | null = null;
  private integrityWaiter: {
    resolve: (ok: boolean) => void;
    reject: (reason: unknown) => void;
    timeout: ReturnType<typeof setTimeout> | null;
  } | null = null;
  private entryDispositionWaiter: {
    transferId: string;
    resolve: (action: "transfer" | "skip" | "reject") => void;
    reject: (reason: unknown) => void;
    timeout: ReturnType<typeof setTimeout> | null;
  } | null = null;
  private pendingKeyConfirmation: {
    challengeId: string;
    expected: Uint8Array;
    resolve: () => void;
    reject: (reason: unknown) => void;
    timeout: ReturnType<typeof setTimeout>;
  } | null = null;
  private readonly resumeEntries = new Map<string, {
    transferId: string;
    entryKind: "file" | "directory";
    relativePath: string;
    totalChunks: number;
    chunkBitmap: boolean[];
    verifiedChunks: number;
    completed: boolean;
  }>();
  private networkQuality: ConnectionQualitySnapshot | null = null;
  private maxMessageSize = Number.MAX_SAFE_INTEGER;
  private readonly deviceReplayGuard = new DeviceMessageReplayGuard();

  constructor(
    channel: RTCDataChannel | TransferChannels,
    key: CryptoKey,
    role: TransferRole,
    events: TransferManagerEvents,
  ) {
    this.channels = isTransferChannels(channel)
      ? channel
      : { control: channel, metadata: channel, transfer: channel, retry: channel };
    this.key = key;
    this.role = role;
    this.events = events;
    this.acknowledgementTimeoutMs = events.acknowledgementTimeoutMs
      ?? positiveLimit(process.env.NEXT_PUBLIC_CHUNK_ACK_TIMEOUT_MS, DEFAULT_ACKNOWLEDGEMENT_TIMEOUT_MS);
    this.maxChunkRetries = events.maxChunkRetries
      ?? nonNegativeLimit(process.env.NEXT_PUBLIC_MAX_CHUNK_RETRIES, DEFAULT_MAX_CHUNK_RETRIES);
    for (const dataChannel of new Set(Object.values(this.channels))) {
      dataChannel.binaryType = "arraybuffer";
      dataChannel.addEventListener("message", this.handleMessage);
    }
  }

  getSnapshot(): TransferSnapshot {
    return this.snapshot;
  }

  getResumeSnapshot(): TransferResumeSnapshot {
    const entries = [...this.resumeEntries.values()].map((entry) => ({
      ...entry,
      chunkBitmap: [...entry.chunkBitmap],
    }));
    return {
      activeTransferId: this.snapshot.transferId,
      entries,
      completedFiles: entries
        .filter((entry) => entry.entryKind === "file" && entry.completed)
        .map((entry) => entry.relativePath),
    };
  }

  releaseCompletedState(): void {
    if (this.snapshot.state !== "completed") return;
    this.receivedChunks = [];
    this.receivedSink = null;
    this.receivedHasher = null;
    this.pendingReceivedChunks.clear();
    this.metadata = null;
    this.resumeEntries.clear();
    this.ivPrefix.fill(0);
    this.key = null;
    this.compute.dispose();
  }

  updateNetworkQuality(quality: ConnectionQualitySnapshot): void {
    this.networkQuality = quality;
  }

  updateMaxMessageSize(maxMessageSize: number): void {
    if (Number.isFinite(maxMessageSize) && maxMessageSize > 0) {
      this.maxMessageSize = maxMessageSize;
    }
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

  async send(
    input: File | readonly File[] | readonly TransferSourceEntry[],
    chunkSize?: number,
    compressionPreference: CompressionPreference = "off",
  ): Promise<void> {
    if (this.role !== "sender" || this.snapshot.state === "completed") return;
    if (["preparing", "transferring", "paused", "verifying"].includes(this.snapshot.state)) return;
    if (!this.allChannelsOpen()) throw new Error("Transfer channels are not open.");
    if (
      chunkSize !== undefined
      && (!Number.isSafeInteger(chunkSize) || chunkSize <= 0 || chunkSize > MAX_CHUNK_SIZE)
    ) throw new Error("The requested chunk size is outside the protocol limits.");
    const entries = normalizeTransferInput(input);
    if (entries.length === 0) throw new Error("Select at least one file or folder to transfer.");
    const limits = transferLimits();
    const folderTransfer = entries.some((entry) => entry.kind === "directory" || entry.relativePath.includes("/"));
    const files = entries.filter((entry) => entry.kind === "file");
    const entryLimit = folderTransfer ? limits.maxFolderEntries : limits.maxFiles;
    if (entries.length > entryLimit) throw new Error(`Select no more than ${entryLimit} transfer entries.`);
    if (files.some((entry) => entry.file.size > limits.maxFileBytes)) {
      throw new Error(`Each file must be ${limits.maxFileBytes} bytes or smaller.`);
    }
    const batchTotalSize = files.reduce((total, entry) => total + entry.file.size, 0);
    if (!Number.isSafeInteger(batchTotalSize) || batchTotalSize > limits.maxTotalBytes) {
      throw new Error(`The selected files must total ${limits.maxTotalBytes} bytes or less.`);
    }
    this.publish({
      transferId: null,
      totalBytes: batchTotalSize,
      transferredBytes: 0,
      progress: batchTotalSize === 0 ? 100 : 0,
      files: entries.map((entry) => ({
        transferId: null,
        entryKind: entry.kind,
        fileName: entry.kind === "file" ? entry.file.name : basename(entry.relativePath),
        relativePath: entry.relativePath,
        totalBytes: entry.kind === "file" ? entry.file.size : 0,
        contentKind: entry.kind === "file" ? entry.contentKind ?? "file" : "file",
        transferredBytes: 0,
        state: "waiting",
      })),
      currentFileIndex: 0,
      completedFiles: 0,
    });
    this.publishState("preparing");
    this.startedAt = performance.now();
    this.lastProgressAt = this.startedAt;
    this.lastProgressBytes = 0;
    this.smoothedSpeed = 0;
    this.pausedDuration = 0;
    this.completedBatchBytes = 0;

    try {
      await this.confirmPeerKey();
      for (let fileIndex = 0; fileIndex < entries.length; fileIndex += 1) {
        const entry = entries[fileIndex];
        const selectedChunkSize = chunkSize ?? chooseAdaptiveChunkSize(
          this.networkQuality,
          undefined,
          this.maxMessageSize,
        );
        const result = await this.sendEntry(
          entry,
          fileIndex,
          entries.length,
          batchTotalSize,
          folderTransfer,
          selectedChunkSize,
          compressionPreference,
        );
        const entryBytes = entry.kind === "file" ? entry.file.size : 0;
        this.completedBatchBytes += entryBytes;
        this.updateFile(fileIndex, { state: result, transferredBytes: entryBytes });
        this.publish({ completedFiles: fileIndex + 1 });
        if (fileIndex < entries.length - 1) this.publishState("preparing");
      }
      this.updateProgress(batchTotalSize, batchTotalSize);
      this.publishState("completed");
      developmentLog("transfer.completed", { transferId: this.snapshot.transferId, role: this.role });
    } catch (reason) {
      if (reason instanceof SessionError && reason.code === "TRANSFER_CANCELLED") {
        this.fail(reason);
        return;
      }
      if (this.abortController.signal.aborted) {
        this.fail(new SessionError("TRANSFER_CANCELLED", "Transfer cancelled by user."));
        return;
      }
      if (reason instanceof SessionError) {
        if (
          reason.code === "TRANSFER_TIMEOUT"
          && this.channels.control.readyState === "open"
        ) {
          this.sendControl({
            type: "error",
            transferId: this.snapshot.transferId ?? undefined,
            code: reason.code,
            message: reason.message,
          });
        }
        throw this.fail(reason);
      }
      throw this.fail(toSessionError(reason, "ENCRYPTION_FAILED", "The encrypted transfer failed."));
    }
  }

  private async sendEntry(
    entry: TransferSourceEntry,
    fileIndex: number,
    fileCount: number,
    batchTotalSize: number,
    folderTransfer: boolean,
    chunkSize: number,
    compressionPreference: CompressionPreference,
  ): Promise<"completed" | "skipped"> {
    const transferId = crypto.randomUUID();
    this.publish({ transferId, currentFileIndex: fileIndex, verificationState: "idle" });
    this.updateFile(fileIndex, { transferId, state: "preparing" });
    let digest: string;
    try {
      digest = await this.compute.hashBlob(entry.kind === "file" ? entry.file : new Blob());
    } catch (reason) {
      throw toSessionError(reason, "ENCRYPTION_FAILED", "Could not prepare file integrity data.");
    }
    if (this.abortController.signal.aborted) {
      throw this.abortController.signal.reason ?? new SessionError("TRANSFER_CANCELLED", "Transfer cancelled.");
    }
    const file = entry.kind === "file" ? entry.file : null;
    const totalSize = file?.size ?? 0;
    const totalChunks = Math.ceil(totalSize / chunkSize);
    const compression = file
      ? compressionForFile(file, compressionPreference)
      : "none";
    const metadata: TransferMetadata = {
      type: "metadata",
      protocolVersion: TRANSFER_PROTOCOL_VERSION,
      transferId,
      fileIndex,
      fileCount,
      entryKind: entry.kind,
      relativePath: entry.relativePath,
      folderTransfer,
      fileName: file?.name ?? basename(entry.relativePath),
      mimeType: file?.type || (entry.kind === "directory" ? "application/x-zerodrop-directory" : "application/octet-stream"),
      contentKind: entry.kind === "file" ? entry.contentKind ?? "file" : "file",
      totalSize,
      chunkSize,
      totalChunks,
      batchTotalSize,
      encryptionAlgorithm: "AES-256-GCM",
      integrityAlgorithm: "SHA-256",
      integrityDigest: digest,
      compression,
    };
    this.resumeEntries.set(transferId, createResumeEntry(metadata));
    this.metadata = metadata;
    this.highestAcknowledgedSequence = -1;
    const disposition = this.waitForEntryDisposition(transferId);
    this.sendControl(metadata);
    const action = await disposition;
    if (action === "reject") {
      throw new SessionError("TRANSFER_CANCELLED", "The receiver rejected this transfer.", false);
    }
    if (action === "skip") {
      this.publishState("transferring");
      this.publishState("verifying");
      this.updateFile(fileIndex, { transferredBytes: totalSize, state: "skipped" });
      this.updateProgress(this.completedBatchBytes + totalSize, batchTotalSize);
      this.publish({ verificationState: "verified" });
      this.markResumeEntryCompleted(transferId);
      return "skipped";
    }
    this.updateFile(fileIndex, { state: "transferring" });
    this.publishState("transferring");
    developmentLog("transfer.metadata.sent", { transferId, totalSize, totalChunks, entryKind: entry.kind });

    for (let windowStart = 0; windowStart < totalChunks; windowStart += ACK_EVERY_CHUNKS) {
      const windowEnd = Math.min(windowStart + ACK_EVERY_CHUNKS, totalChunks);
      const frames = await Promise.all(Array.from(
        { length: windowEnd - windowStart },
        async (_, relativeSequence): Promise<{ sequence: number; frame: ArrayBuffer; fileBytes: number }> => {
          const sequence = windowStart + relativeSequence;
          await this.waitUntilResumed();
          const offset = sequence * chunkSize;
          const plaintext = await file!.slice(offset, Math.min(offset + chunkSize, totalSize)).arrayBuffer();
          const plaintextBytes = plaintext.byteLength;
          const encoded = await this.compute.encodeChunk({
            transferId,
            sequence,
            plaintext,
            compression,
            key: this.requireKey(),
            iv: this.nextChunkIv(),
          });
          if (encoded.compressedBytes > MAX_COMPRESSED_CHUNK_BYTES) {
            throw new Error("Compressed chunk exceeds the transfer frame limit.");
          }
          return {
            sequence,
            frame: encoded.frame,
            fileBytes: Math.min(offset + plaintextBytes, totalSize),
          };
        },
      ));
      await this.sendChunkWindow(transferId, frames);
      const fileBytes = frames.at(-1)?.fileBytes ?? 0;
      this.updateFile(fileIndex, { transferredBytes: fileBytes });
      this.updateProgress(this.completedBatchBytes + fileBytes, batchTotalSize);
    }
    await this.waitUntilResumed();
    await waitForSendCapacity(this.channels.control, this.abortController.signal);
    const verification = this.waitForIntegrityResult();
    this.sendControl({ type: "complete", transferId, totalChunks, totalSize });
    this.publish({ verificationState: "verifying" });
    this.updateFile(fileIndex, { state: "verifying" });
    this.publishState("verifying");
    if (!await verification) {
      this.publish({ verificationState: "failed" });
      throw new SessionError("INTEGRITY_FAILED", "The receiver could not verify the completed file.", false);
    }
    this.publish({ verificationState: "verified" });
    this.markResumeEntryCompleted(transferId);
    return "completed";
  }

  cancel(reason = "Transfer cancelled by user."): void {
    if (this.snapshot.state === "completed" || this.snapshot.state === "cancelled") return;
    if (this.snapshot.transferId && this.channels.control.readyState === "open") {
      this.sendControl({ type: "cancel", transferId: this.snapshot.transferId, reason });
    }
    this.abortController.abort(new SessionError("TRANSFER_CANCELLED", reason, true));
    this.rejectAcknowledgementWaiter(this.abortController.signal.reason);
    this.rejectIntegrityWaiter(this.abortController.signal.reason);
    this.rejectEntryDisposition(this.abortController.signal.reason);
    this.paused = false;
    this.recovering = false;
    this.recoveryReturnState = null;
    this.releasePause();
    this.publishState("cancelled");
  }

  pause(): void {
    if (this.role !== "sender" || this.snapshot.state !== "transferring" || this.paused) return;
    const transferId = this.snapshot.transferId;
    if (!transferId) return;
    this.paused = true;
    this.pausedAt = performance.now();
    this.pauseRecoveryTimeouts();
    this.sendControl({ type: "pause", transferId });
    this.publishState("paused");
    developmentLog("transfer.paused", { transferId, role: this.role });
  }

  resume(): void {
    if (this.role !== "sender" || this.snapshot.state !== "paused" || !this.paused) return;
    const transferId = this.snapshot.transferId;
    if (!transferId) return;
    this.pausedDuration += performance.now() - this.pausedAt;
    this.pausedAt = 0;
    this.paused = false;
    this.resumeRecoveryTimeouts();
    this.sendControl({ type: "resume", transferId });
    this.releasePause();
    this.publishState("transferring");
    developmentLog("transfer.resumed", { transferId, role: this.role });
  }

  suspendForRecovery(): void {
    if (
      this.disposed
      || this.recovering
      || !["transferring", "paused", "verifying"].includes(this.snapshot.state)
    ) return;
    this.recovering = true;
    this.recoveryReturnState = this.snapshot.state as "transferring" | "paused" | "verifying";
    this.pauseRecoveryTimeouts();
    this.publishState("reconnecting");
    developmentLog("transfer.reconnecting", {
      transferId: this.snapshot.transferId,
      role: this.role,
    });
  }

  resumeAfterRecovery(): void {
    if (!this.recovering || !this.allChannelsOpen()) return;
    const returnState = this.recoveryReturnState ?? "transferring";
    this.recovering = false;
    this.recoveryReturnState = null;
    this.resumeRecoveryTimeouts();
    this.releasePause();
    this.publishState(returnState);
    developmentLog("transfer.reconnected", {
      transferId: this.snapshot.transferId,
      role: this.role,
    });
  }

  sendDeviceControl(message: DeviceControlEnvelope): void {
    if (!this.events.sessionId || message.sessionId !== this.events.sessionId) {
      throw new Error("Device-control message is not bound to this transfer session.");
    }
    this.ensureOpen(this.channels.control);
    this.channels.control.send(JSON.stringify(message));
  }

  sendSessionContent(message: SessionContentEnvelope): void {
    if (!this.events.sessionId || message.sessionId !== this.events.sessionId) {
      throw new Error("Session-content message is not bound to this transfer session.");
    }
    this.ensureOpen(this.channels.control);
    this.channels.control.send(JSON.stringify(message));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const dataChannel of new Set(Object.values(this.channels))) {
      dataChannel.removeEventListener("message", this.handleMessage);
    }
    if (!this.abortController.signal.aborted) this.abortController.abort();
    this.receivedChunks = [];
    void this.receivedSink?.abort();
    this.receivedSink = null;
    this.receivedHasher = null;
    this.pendingReceivedChunks.clear();
    this.rejectAcknowledgementWaiter(new SessionError("TRANSFER_CANCELLED", "Transfer session closed."));
    this.rejectIntegrityWaiter(new SessionError("TRANSFER_CANCELLED", "Transfer session closed."));
    this.rejectEntryDisposition(new SessionError("TRANSFER_CANCELLED", "Transfer session closed."));
    this.rejectKeyConfirmation(new SessionError("TRANSFER_CANCELLED", "Transfer session closed."));
    this.ivPrefix.fill(0);
    this.key = null;
    this.compute.dispose();
    this.metadata = null;
    this.resumeEntries.clear();
    this.listeners.clear();
  }

  private readonly handleMessage = (event: MessageEvent<string | ArrayBuffer | Blob>): void => {
    if (this.disposed) return;
    if (typeof event.data === "string") {
      const wire = event.data;
      this.controlProcessing = this.controlProcessing
        .then(async () => {
          if (wire.length > MAX_CONTROL_MESSAGE_BYTES) {
            throw new Error("Transfer control message is too large.");
          }
          if (isDeviceControlWireMessage(wire)) {
            if (!this.events.sessionId || !this.events.onDeviceControl) {
              throw new Error("Unexpected device-control message.");
            }
            await this.events.onDeviceControl(parseDeviceEnvelope(wire, this.events.sessionId, {
              replayGuard: this.deviceReplayGuard,
            }));
            return;
          }
          if (isContentEnvelopeWireMessage(wire)) {
            if (!this.events.sessionId) throw new Error("Unexpected session-content message.");
            const envelope = parseContentEnvelope(wire, this.events.sessionId);
            if (isEmbeddedTransferControl(envelope)) {
              await this.handleControl(parseControlMessage(JSON.stringify(envelope.payload)));
              return;
            }
            if (!this.events.onSessionContent) throw new Error("Unexpected session-content message.");
            await this.events.onSessionContent(envelope);
            return;
          }
          await this.handleControl(parseControlMessage(wire));
        })
        .catch((reason) => this.failIncoming(reason));
      return;
    }
    const data = event.data;
    this.binaryProcessing = this.binaryProcessing
      .then(() => this.controlProcessing)
      .then(async () => {
        const frame = data instanceof Blob ? await data.arrayBuffer() : data;
        await this.handleBinary(frame);
      })
      .catch((reason) => this.failIncoming(reason));
  };

  private failIncoming(reason: unknown): void {
    const code = this.snapshot.state === "verifying" ? "INTEGRITY_FAILED" : "DECRYPTION_FAILED";
    this.fail(toSessionError(reason, code, "Could not receive authenticated peer content."));
  }

  private async handleControl(message: TransferControlMessage): Promise<void> {
    if (message.type === "error") {
      const error = new SessionError(
        message.code === "PIN_VALIDATION_FAILED" ? "PIN_VALIDATION_FAILED" : "DATA_CHANNEL_FAILED",
        message.message,
        false,
      );
      this.rejectKeyConfirmation(error);
      this.rejectEntryDisposition(error);
      throw error;
    }
    if (message.type === "cancel") {
      const error = new SessionError("TRANSFER_CANCELLED", message.reason || "The peer cancelled the transfer.");
      this.rejectEntryDisposition(error);
      throw error;
    }
    if (message.type === "acknowledgement") {
      if (this.role === "sender" && message.transferId === this.snapshot.transferId) {
        this.highestAcknowledgedSequence = Math.max(
          this.highestAcknowledgedSequence,
          message.highestSequence,
        );
        this.markResumeChunksVerified(message.transferId, message.highestSequence);
        for (const sequence of message.receivedSequences ?? []) {
          this.markResumeChunkVerified(message.transferId, sequence);
        }
        const waiter = this.acknowledgementWaiter;
        if (
          waiter
          && waiter.transferId === message.transferId
          && this.highestAcknowledgedSequence >= waiter.targetSequence
        ) {
          if (waiter.timeout) clearTimeout(waiter.timeout);
          waiter.timeout = null;
          this.acknowledgementWaiter = null;
          waiter.resolve();
        }
      }
      return;
    }
    if (message.type === "keyChallenge") {
      if (this.role !== "receiver") return;
      await this.answerKeyChallenge(message);
      return;
    }
    if (message.type === "keyConfirmation") {
      if (this.role === "sender") await this.verifyKeyConfirmation(message);
      return;
    }
    if (message.type === "verified") {
      if (this.role === "sender" && message.transferId === this.snapshot.transferId) {
        const waiter = this.integrityWaiter;
        if (waiter) {
          if (waiter.timeout) clearTimeout(waiter.timeout);
          this.integrityWaiter = null;
          waiter.resolve(message.ok);
        }
      }
      return;
    }
    if (message.type === "entryDisposition") {
      if (this.role === "sender") {
        const waiter = this.entryDispositionWaiter;
        if (waiter?.transferId === message.transferId) {
          if (waiter.timeout) clearTimeout(waiter.timeout);
          waiter.timeout = null;
          this.entryDispositionWaiter = null;
          waiter.resolve(message.action);
        }
      }
      return;
    }
    if (message.type === "pause" || message.type === "resume") {
      if (this.role === "receiver" && message.transferId === this.snapshot.transferId) {
        this.publishState(message.type === "pause" ? "paused" : "transferring");
      }
      return;
    }
    if (this.role !== "receiver") return;
    if (message.type === "metadata") {
      if (this.metadata) throw new Error("Duplicate transfer metadata was rejected.");
      if (message.totalChunks !== Math.ceil(message.totalSize / message.chunkSize)) {
        throw new Error("Transfer metadata has an inconsistent chunk count.");
      }
      if (message.entryKind === "directory" && (message.totalSize !== 0 || message.totalChunks !== 0)) {
        throw new Error("Directory metadata must not declare file bytes.");
      }
      const limits = transferLimits();
      if (
        message.fileCount > (message.folderTransfer ? limits.maxFolderEntries : limits.maxFiles)
        || message.totalSize > limits.maxFileBytes
        || message.batchTotalSize > limits.maxTotalBytes
      ) {
        throw new Error("Transfer metadata exceeds the configured receiver limits.");
      }
      if (message.fileIndex !== this.snapshot.files.length) {
        throw new Error("Transfer metadata file index is missing or out of order.");
      }
      if (message.fileIndex === 0) {
        this.batchFileCount = message.fileCount;
        this.batchFolderTransfer = message.folderTransfer;
        this.completedBatchBytes = 0;
        this.startedAt = performance.now();
        this.lastProgressAt = this.startedAt;
        this.lastProgressBytes = 0;
        this.smoothedSpeed = 0;
        this.pausedDuration = 0;
        this.publish({ files: [], completedFiles: 0 });
      } else if (
        message.fileCount !== this.batchFileCount
        || message.folderTransfer !== this.batchFolderTransfer
        || message.batchTotalSize !== this.snapshot.totalBytes
      ) {
        throw new Error("Transfer metadata batch details changed between files.");
      }
      this.metadata = message;
      this.resumeEntries.set(message.transferId, createResumeEntry(message));
      this.expectedSequence = 0;
      this.currentFileBytes = 0;
      this.receivedChunks = [];
      this.receivedHasher = null;
      this.receivedSink = null;
      this.pendingReceivedChunks.clear();
      this.publish({
        transferId: message.transferId,
        verificationState: "decrypting",
        totalBytes: message.batchTotalSize,
        transferredBytes: this.completedBatchBytes,
        progress: message.batchTotalSize === 0
          ? 100
          : (this.completedBatchBytes / message.batchTotalSize) * 100,
        currentFileIndex: message.fileIndex,
        files: [
          ...this.snapshot.files,
          {
            transferId: message.transferId,
            entryKind: message.entryKind,
            fileName: message.fileName,
            relativePath: message.relativePath,
            totalBytes: message.totalSize,
            contentKind: message.contentKind,
            transferredBytes: 0,
            state: "transferring",
          },
        ],
      });
      this.publishState("transferring");
      void this.prepareIncomingEntry(message).catch((reason) => this.failIncoming(reason));
      return;
    }
    await this.completeReceive(message);
  }

  private async prepareIncomingEntry(message: TransferMetadata): Promise<void> {
      if (message.fileIndex === 0 && this.events.onTransferRequest) {
        const accepted = await this.events.onTransferRequest({
          transferId: message.transferId,
          fileName: message.fileName,
          relativePath: message.relativePath,
          totalSize: message.totalSize,
          integrityDigest: message.integrityDigest,
          contentKind: message.contentKind,
          fileCount: message.fileCount,
          batchTotalSize: message.batchTotalSize,
        });
        if (!accepted) {
          this.sendControl({ type: "entryDisposition", transferId: message.transferId, action: "reject" });
          throw new SessionError("TRANSFER_CANCELLED", "You rejected the incoming transfer.", false);
        }
      }
      let skip = false;
      if (message.entryKind === "file" && this.events.onDuplicateFile) {
        try {
          skip = await this.events.onDuplicateFile({
            transferId: message.transferId,
            fileName: message.fileName,
            relativePath: message.relativePath,
            totalSize: message.totalSize,
            integrityDigest: message.integrityDigest,
            contentKind: message.contentKind,
          });
        } catch (reason) {
          developmentLog("transfer.dedup.decision_failed", {
            transferId: message.transferId,
            message: reason instanceof Error ? reason.message : "unknown error",
          });
        }
      }
      if (!skip) {
        this.receivedHasher = await this.compute.createHasher();
        try {
          this.receivedSink = await this.events.onEntryStart?.({
            transferId: message.transferId,
            entryKind: message.entryKind,
            fileName: message.fileName,
            relativePath: message.relativePath,
            totalSize: message.totalSize,
            integrityDigest: message.integrityDigest,
            contentKind: message.contentKind,
          }) ?? null;
        } catch {
          const error = new SessionError("DATA_CHANNEL_FAILED", "The receiver could not open the selected destination.", false);
          this.sendControl({ type: "error", transferId: message.transferId, code: error.code, message: error.message });
          throw error;
        }
      }
      this.sendControl({
        type: "entryDisposition",
        transferId: message.transferId,
        action: skip ? "skip" : "transfer",
      });
      if (skip) this.completeSkippedReceive(message);
  }

  private async handleBinary(frame: ArrayBuffer): Promise<void> {
    if (this.role !== "receiver") return;
    const metadata = this.metadata;
    if (!metadata) throw new Error("Encrypted chunk arrived before metadata.");
    if (frame.byteLength > MAX_ENCRYPTED_CHUNK_FRAME_BYTES) {
      throw new Error("Encrypted chunk frame exceeds the protocol limit.");
    }
    const decoded = await this.compute.decodeChunk({
      frame,
      compression: metadata.compression,
      key: this.requireKey(),
      totalSize: metadata.totalSize,
      chunkSize: metadata.chunkSize,
      totalChunks: metadata.totalChunks,
    });
    if (decoded.transferId !== metadata.transferId) throw new Error("Chunk transfer ID does not match metadata.");
    if (decoded.sequence >= metadata.totalChunks) throw new Error("Chunk sequence exceeds the declared file range.");
    const resumeEntry = this.resumeEntries.get(metadata.transferId);
    if (resumeEntry?.chunkBitmap[decoded.sequence]) {
      this.sendAcknowledgement();
      return;
    }
    const plaintext = decoded.plaintext;
    this.markResumeChunkVerified(metadata.transferId, decoded.sequence);
    if (decoded.sequence > this.expectedSequence) {
      if (this.pendingReceivedChunks.size >= ACK_EVERY_CHUNKS) {
        throw new Error("Too many out-of-order chunks were received.");
      }
      this.pendingReceivedChunks.set(decoded.sequence, plaintext);
      this.sendAcknowledgement();
      return;
    }

    await this.acceptContiguousChunk(metadata, decoded.sequence, plaintext);
    let drainedPendingChunk = false;
    while (this.pendingReceivedChunks.has(this.expectedSequence)) {
      const sequence = this.expectedSequence;
      const pending = this.pendingReceivedChunks.get(sequence)!;
      this.pendingReceivedChunks.delete(sequence);
      await this.acceptContiguousChunk(metadata, sequence, pending);
      drainedPendingChunk = true;
    }
    if (
      drainedPendingChunk
      || this.expectedSequence % ACK_EVERY_CHUNKS === 0
      || this.expectedSequence === metadata.totalChunks
    ) {
      this.sendAcknowledgement();
    }
  }

  private async acceptContiguousChunk(
    metadata: TransferMetadata,
    sequence: number,
    plaintext: ArrayBuffer,
  ): Promise<void> {
    if (sequence !== this.expectedSequence) throw new Error("Chunk sequence is not contiguous.");
    if (this.currentFileBytes + plaintext.byteLength > metadata.totalSize) {
      throw new Error("Received more bytes than declared by metadata.");
    }
    const hasher = this.receivedHasher;
    if (!hasher) throw new Error("Encrypted chunk arrived before the receiver stream was initialized.");
    await hasher.update(plaintext);
    if (this.receivedSink) await this.receivedSink.write(plaintext);
    else this.receivedChunks.push(plaintext);
    this.expectedSequence += 1;
    this.currentFileBytes += plaintext.byteLength;
    this.updateFile(metadata.fileIndex, { transferredBytes: this.currentFileBytes });
    this.updateProgress(this.completedBatchBytes + this.currentFileBytes, metadata.batchTotalSize);
  }

  private async completeReceive(message: Extract<TransferControlMessage, { type: "complete" }>): Promise<void> {
    const metadata = this.metadata;
    if (!metadata || message.transferId !== metadata.transferId) throw new Error("Completion does not match the active transfer.");
    if (
      message.totalChunks !== metadata.totalChunks ||
      message.totalSize !== metadata.totalSize ||
      this.expectedSequence !== metadata.totalChunks ||
      this.currentFileBytes !== metadata.totalSize ||
      this.pendingReceivedChunks.size !== 0
    ) {
      throw new Error("Transfer completed with missing chunks or bytes.");
    }
    this.publish({ verificationState: "verifying" });
    this.updateFile(metadata.fileIndex, { state: "verifying" });
    this.publishState("verifying");
    const hasher = this.receivedHasher;
    if (!hasher) throw new Error("Completion arrived before the receiver stream was initialized.");
    const digest = await hasher.digestBase64Url();
    const ok = constantTimeEqual(digest, metadata.integrityDigest);
    if (!ok) {
      await this.receivedSink?.abort();
      this.receivedSink = null;
      this.sendControl({ type: "verified", transferId: metadata.transferId, ok: false });
      this.publish({ verificationState: "failed" });
      throw new SessionError("INTEGRITY_FAILED", "The reconstructed file failed integrity verification.", false);
    }

    try {
      await this.receivedSink?.close();
      const streamed = this.receivedSink !== null;
      const blob = streamed ? new Blob([], { type: metadata.mimeType }) : new Blob(this.receivedChunks, { type: metadata.mimeType });
      await this.events.onFileReceived?.({
        blob,
        entryKind: metadata.entryKind,
        fileName: metadata.fileName,
        mimeType: metadata.mimeType,
        relativePath: metadata.relativePath,
        integrityDigest: metadata.integrityDigest,
        totalSize: metadata.totalSize,
        contentKind: metadata.contentKind,
      });
    } catch {
      await this.receivedSink?.abort();
      this.receivedSink = null;
      const error = new SessionError("DATA_CHANNEL_FAILED", "The receiver could not process the verified content.", false);
      this.sendControl({ type: "error", transferId: metadata.transferId, code: error.code, message: error.message });
      throw error;
    }
    this.sendControl({ type: "verified", transferId: metadata.transferId, ok: true });
    this.markResumeEntryCompleted(metadata.transferId);

    this.completedBatchBytes += metadata.totalSize;
    this.updateFile(metadata.fileIndex, { state: "completed", transferredBytes: metadata.totalSize });
    this.publish({
      verificationState: "verified",
      completedFiles: metadata.fileIndex + 1,
    });
    if (metadata.fileIndex === metadata.fileCount - 1) {
      this.updateProgress(metadata.batchTotalSize, metadata.batchTotalSize);
      this.publishState("completed");
      developmentLog("transfer.completed", { transferId: metadata.transferId, role: this.role });
    }
    this.receivedChunks = [];
    this.receivedSink = null;
    this.receivedHasher = null;
    this.pendingReceivedChunks.clear();
    this.currentFileBytes = 0;
    this.metadata = null;
  }

  private completeSkippedReceive(metadata: TransferMetadata): void {
    this.publish({ verificationState: "verified" });
    this.publishState("verifying");
    this.completedBatchBytes += metadata.totalSize;
    this.updateFile(metadata.fileIndex, {
      state: "skipped",
      transferredBytes: metadata.totalSize,
    });
    this.markResumeEntryCompleted(metadata.transferId);
    this.publish({ completedFiles: metadata.fileIndex + 1 });
    this.updateProgress(this.completedBatchBytes, metadata.batchTotalSize);
    if (metadata.fileIndex === metadata.fileCount - 1) {
      this.publishState("completed");
      developmentLog("transfer.completed", { transferId: metadata.transferId, role: this.role });
    }
    this.receivedChunks = [];
    this.receivedSink = null;
    this.receivedHasher = null;
    this.pendingReceivedChunks.clear();
    this.currentFileBytes = 0;
    this.metadata = null;
  }

  private sendAcknowledgement(): void {
    if (!this.metadata || this.channels.control.readyState !== "open") return;
    const entry = this.resumeEntries.get(this.metadata.transferId);
    const receivedSequences = [...this.pendingReceivedChunks.keys()].sort((left, right) => left - right);
    const highestReceived = receivedSequences.at(-1) ?? this.expectedSequence - 1;
    const missingSequences: number[] = [];
    for (let sequence = this.expectedSequence; sequence <= highestReceived; sequence += 1) {
      if (!entry?.chunkBitmap[sequence]) missingSequences.push(sequence);
    }
    this.sendControl({
      type: "acknowledgement",
      transferId: this.metadata.transferId,
      highestSequence: this.expectedSequence - 1,
      receivedBytes: this.currentFileBytes,
      ...(receivedSequences.length > 0 ? { receivedSequences } : {}),
      ...(missingSequences.length > 0 ? { missingSequences } : {}),
    });
  }

  private async sendChunkWindow(
    transferId: string,
    frames: ReadonlyArray<{ sequence: number; frame: ArrayBuffer }>,
  ): Promise<void> {
    const targetSequence = frames.at(-1)?.sequence;
    if (targetSequence === undefined) return;
    for (let attempt = 0; attempt <= this.maxChunkRetries; attempt += 1) {
      await this.waitUntilResumed();
      const channel = attempt === 0 ? this.channels.transfer : this.channels.retry;
      for (const item of frames) {
        if (
          item.sequence <= this.highestAcknowledgedSequence
          || this.resumeEntries.get(transferId)?.chunkBitmap[item.sequence]
        ) continue;
        await this.waitUntilResumed();
        await waitForSendCapacity(channel, this.abortController.signal);
        this.ensureOpen(channel);
        channel.send(item.frame);
      }
      const acknowledgement = this.waitForAcknowledgement(transferId, targetSequence);
      try {
        await acknowledgement;
        return;
      } catch (reason) {
        if (attempt >= this.maxChunkRetries) {
          throw new SessionError(
            "TRANSFER_TIMEOUT",
            `Chunk acknowledgement timed out after ${this.maxChunkRetries + 1} attempts.`,
            false,
          );
        }
        developmentLog("transfer.chunk_window.retry", {
          transferId,
          attempt: attempt + 1,
          firstSequence: frames[0]?.sequence,
          targetSequence,
        });
        if (this.abortController.signal.aborted) throw reason;
      }
    }
  }

  private waitForAcknowledgement(transferId: string, targetSequence: number): Promise<void> {
    if (this.highestAcknowledgedSequence >= targetSequence) return Promise.resolve();
    this.rejectAcknowledgementWaiter(new Error("Acknowledgement waiter was replaced."));
    return new Promise<void>((resolve, reject) => {
      const waiter = { transferId, targetSequence, resolve, reject, timeout: null };
      this.acknowledgementWaiter = waiter;
      this.armAcknowledgementTimeout(waiter);
    });
  }

  private armAcknowledgementTimeout(waiter: NonNullable<TransferManager["acknowledgementWaiter"]>): void {
    if (this.paused || this.recovering || waiter.timeout) return;
    waiter.timeout = setTimeout(() => {
      if (this.acknowledgementWaiter === waiter) this.acknowledgementWaiter = null;
      waiter.timeout = null;
      waiter.reject(new Error("Chunk acknowledgement timed out."));
    }, this.acknowledgementTimeoutMs);
  }

  private rejectAcknowledgementWaiter(reason: unknown): void {
    const waiter = this.acknowledgementWaiter;
    if (!waiter) return;
    if (waiter.timeout) clearTimeout(waiter.timeout);
    waiter.timeout = null;
    this.acknowledgementWaiter = null;
    waiter.reject(reason);
  }

  private waitForEntryDisposition(transferId: string): Promise<"transfer" | "skip" | "reject"> {
    this.rejectEntryDisposition(new Error("Entry disposition waiter was replaced."));
    return new Promise<"transfer" | "skip" | "reject">((resolve, reject) => {
      const waiter = { transferId, resolve, reject, timeout: null };
      this.entryDispositionWaiter = waiter;
      this.armEntryDispositionTimeout(waiter);
    });
  }

  private armEntryDispositionTimeout(
    waiter: NonNullable<TransferManager["entryDispositionWaiter"]>,
  ): void {
    if (this.paused || this.recovering || waiter.timeout) return;
    waiter.timeout = setTimeout(() => {
      if (this.entryDispositionWaiter === waiter) this.entryDispositionWaiter = null;
      waiter.timeout = null;
      waiter.reject(new SessionError("TRANSFER_TIMEOUT", "Timed out waiting for the receiver's transfer decision."));
    }, ENTRY_DISPOSITION_TIMEOUT_MS);
  }

  private rejectEntryDisposition(reason: unknown): void {
    const waiter = this.entryDispositionWaiter;
    if (!waiter) return;
    if (waiter.timeout) clearTimeout(waiter.timeout);
    waiter.timeout = null;
    this.entryDispositionWaiter = null;
    waiter.reject(reason);
  }

  private async confirmPeerKey(): Promise<void> {
    const challengeId = crypto.randomUUID();
    const expected = crypto.getRandomValues(new Uint8Array(32));
    const encrypted = await encryptChunk(
      expected.buffer,
      this.requireKey(),
      keyConfirmationAad("challenge", challengeId),
      this.nextChunkIv(),
    );
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingKeyConfirmation = null;
        expected.fill(0);
        reject(new SessionError("PIN_VALIDATION_FAILED", "Timed out while validating the private link or transfer PIN.", false));
      }, KEY_CONFIRMATION_TIMEOUT_MS);
      this.pendingKeyConfirmation = { challengeId, expected, resolve, reject, timeout };
      this.sendControl({
        type: "keyChallenge",
        challengeId,
        iv: bytesToBase64Url(encrypted.iv),
        ciphertext: bytesToBase64Url(new Uint8Array(encrypted.ciphertext)),
      });
    });
  }

  private async answerKeyChallenge(
    message: Extract<TransferControlMessage, { type: "keyChallenge" }>,
  ): Promise<void> {
    try {
      const challengeIv = base64UrlToBytes(message.iv, 12);
      const plaintext = new Uint8Array(await decryptChunk(
        base64UrlToBytes(message.ciphertext, 48).buffer,
        challengeIv,
        this.requireKey(),
        keyConfirmationAad("challenge", message.challengeId),
      ));
      if (plaintext.byteLength !== 32) throw new Error("Key confirmation challenge length is invalid.");
      const responseIv = challengeIv.slice();
      responseIv[0] ^= 0x80;
      const encrypted = await encryptChunk(
        plaintext.buffer,
        this.requireKey(),
        keyConfirmationAad("confirmation", message.challengeId),
        responseIv,
      );
      plaintext.fill(0);
      this.sendControl({
        type: "keyConfirmation",
        challengeId: message.challengeId,
        iv: bytesToBase64Url(encrypted.iv),
        ciphertext: bytesToBase64Url(new Uint8Array(encrypted.ciphertext)),
      });
    } catch {
      const error = new SessionError(
        "PIN_VALIDATION_FAILED",
        "The private link secret or transfer PIN does not match the sender.",
        false,
      );
      this.sendControl({ type: "error", code: error.code, message: error.message });
      throw error;
    }
  }

  private async verifyKeyConfirmation(
    message: Extract<TransferControlMessage, { type: "keyConfirmation" }>,
  ): Promise<void> {
    const pending = this.pendingKeyConfirmation;
    if (!pending || pending.challengeId !== message.challengeId) {
      throw new SessionError("PIN_VALIDATION_FAILED", "Received an unexpected key confirmation.", false);
    }
    try {
      const plaintext = new Uint8Array(await decryptChunk(
        base64UrlToBytes(message.ciphertext, 48).buffer,
        base64UrlToBytes(message.iv, 12),
        this.requireKey(),
        keyConfirmationAad("confirmation", message.challengeId),
      ));
      if (!constantTimeEqual(bytesToBase64Url(plaintext), bytesToBase64Url(pending.expected))) {
        throw new Error("Key confirmation response does not match.");
      }
      plaintext.fill(0);
      clearTimeout(pending.timeout);
      pending.expected.fill(0);
      this.pendingKeyConfirmation = null;
      pending.resolve();
    } catch {
      const error = new SessionError("PIN_VALIDATION_FAILED", "The private link secret or transfer PIN could not be validated.", false);
      this.rejectKeyConfirmation(error);
      throw error;
    }
  }

  private rejectKeyConfirmation(reason: unknown): void {
    const pending = this.pendingKeyConfirmation;
    if (!pending) return;
    clearTimeout(pending.timeout);
    pending.expected.fill(0);
    this.pendingKeyConfirmation = null;
    pending.reject(reason);
  }

  private waitForIntegrityResult(): Promise<boolean> {
    this.rejectIntegrityWaiter(new Error("Integrity waiter was replaced."));
    return new Promise<boolean>((resolve, reject) => {
      const waiter = { resolve, reject, timeout: null };
      this.integrityWaiter = waiter;
      this.armIntegrityTimeout(waiter);
    });
  }

  private armIntegrityTimeout(waiter: NonNullable<TransferManager["integrityWaiter"]>): void {
    if (this.paused || this.recovering || waiter.timeout) return;
    waiter.timeout = setTimeout(() => {
      if (this.integrityWaiter === waiter) this.integrityWaiter = null;
      waiter.timeout = null;
      waiter.reject(new SessionError("TRANSFER_TIMEOUT", "Timed out waiting for receiver verification."));
    }, COMPLETION_TIMEOUT_MS);
  }

  private rejectIntegrityWaiter(reason: unknown): void {
    const waiter = this.integrityWaiter;
    if (!waiter) return;
    if (waiter.timeout) clearTimeout(waiter.timeout);
    waiter.timeout = null;
    this.integrityWaiter = null;
    waiter.reject(reason);
  }

  private pauseRecoveryTimeouts(): void {
    const acknowledgement = this.acknowledgementWaiter;
    if (acknowledgement?.timeout) clearTimeout(acknowledgement.timeout);
    if (acknowledgement) acknowledgement.timeout = null;
    const integrity = this.integrityWaiter;
    if (integrity?.timeout) clearTimeout(integrity.timeout);
    if (integrity) integrity.timeout = null;
    const disposition = this.entryDispositionWaiter;
    if (disposition?.timeout) clearTimeout(disposition.timeout);
    if (disposition) disposition.timeout = null;
  }

  private resumeRecoveryTimeouts(): void {
    if (this.paused || this.recovering) return;
    if (this.acknowledgementWaiter) this.armAcknowledgementTimeout(this.acknowledgementWaiter);
    if (this.integrityWaiter) this.armIntegrityTimeout(this.integrityWaiter);
    if (this.entryDispositionWaiter) this.armEntryDispositionTimeout(this.entryDispositionWaiter);
  }

  private markResumeChunkVerified(transferId: string, sequence: number): void {
    const entry = this.resumeEntries.get(transferId);
    if (!entry || sequence < 0 || sequence >= entry.totalChunks) return;
    if (!entry.chunkBitmap[sequence]) {
      entry.chunkBitmap[sequence] = true;
      entry.verifiedChunks += 1;
    }
  }

  private markResumeChunksVerified(transferId: string, highestSequence: number): void {
    const entry = this.resumeEntries.get(transferId);
    if (!entry) return;
    const last = Math.min(highestSequence, entry.totalChunks - 1);
    for (let sequence = 0; sequence <= last; sequence += 1) {
      this.markResumeChunkVerified(transferId, sequence);
    }
  }

  private markResumeEntryCompleted(transferId: string): void {
    const entry = this.resumeEntries.get(transferId);
    if (entry) entry.completed = true;
  }

  private async waitUntilResumed(): Promise<void> {
    while (this.paused || this.recovering) {
      await new Promise<void>((resolve) => {
        this.resumeWaiters.add(resolve);
      });
    }
    if (this.abortController.signal.aborted) {
      throw this.abortController.signal.reason ?? new Error("Transfer cancelled.");
    }
  }

  private releasePause(): void {
    for (const resolve of this.resumeWaiters) resolve();
    this.resumeWaiters.clear();
  }

  private sendControl(message: TransferControlMessage): void {
    const channel = message.type === "metadata"
      ? this.channels.metadata
      : this.channels.control;
    this.ensureOpen(channel);
    const wire = this.events.sessionId
      ? createContentEnvelope(this.events.sessionId, contentTypeForTransferControl(message), message)
      : message;
    channel.send(JSON.stringify(wire));
  }

  private nextChunkIv(): Uint8Array {
    if (this.nonceCounter > 0xffff_ffff) {
      throw new SessionError("ENCRYPTION_FAILED", "The per-session AES-GCM nonce space is exhausted.", false);
    }
    const iv = new Uint8Array(12);
    iv.set(this.ivPrefix);
    new DataView(iv.buffer).setUint32(8, this.nonceCounter);
    this.nonceCounter += 1;
    return iv;
  }

  private ensureOpen(channel = this.channels.control): void {
    if (channel.readyState !== "open") {
      throw new SessionError("DATA_CHANNEL_FAILED", "The transfer channel is not open.");
    }
  }

  private requireKey(): CryptoKey {
    if (!this.key) {
      throw new SessionError("ENCRYPTION_FAILED", "The transfer encryption key has been released.", false);
    }
    return this.key;
  }

  private allChannelsOpen(): boolean {
    return Object.values(this.channels).every((channel) => channel.readyState === "open");
  }

  private updateProgress(transferredBytes: number, totalBytes: number): void {
    const now = performance.now();
    const activeElapsedMs = now - this.startedAt - this.pausedDuration
      - (this.pausedAt > 0 ? now - this.pausedAt : 0);
    const elapsedSeconds = Math.max(activeElapsedMs / 1000, 0.001);
    const intervalSeconds = Math.max((now - this.lastProgressAt) / 1000, 0.001);
    const currentSpeed = Math.max(0, transferredBytes - this.lastProgressBytes) / intervalSeconds;
    this.smoothedSpeed = this.smoothedSpeed === 0
      ? currentSpeed
      : (0.2 * currentSpeed) + (0.8 * this.smoothedSpeed);
    this.lastProgressAt = now;
    this.lastProgressBytes = transferredBytes;
    const speed = this.smoothedSpeed;
    const remainingBytes = Math.max(0, totalBytes - transferredBytes);
    this.publish({
      transferredBytes,
      totalBytes,
      progress: totalBytes === 0 ? 100 : Math.min(100, (transferredBytes / totalBytes) * 100),
      speed,
      currentSpeed,
      smoothedSpeed: this.smoothedSpeed,
      elapsedSeconds,
      estimatedRemainingSeconds: speed > 0 ? remainingBytes / speed : null,
    });
  }

  private updateFile(index: number, update: Partial<TransferFileSnapshot>): void {
    const files = this.snapshot.files.map((file, fileIndex) =>
      fileIndex === index ? { ...file, ...update } : file,
    );
    this.publish({ files });
  }

  private fail(error: SessionError): SessionError {
    if (error.code === "TRANSFER_CANCELLED") {
      if (this.snapshot.currentFileIndex !== null) {
        this.updateFile(this.snapshot.currentFileIndex, { state: "cancelled" });
      }
      this.publishState("cancelled");
      return error;
    }
    if (this.snapshot.state !== "failed" && this.snapshot.state !== "completed") {
      if (this.snapshot.currentFileIndex !== null) {
        this.updateFile(this.snapshot.currentFileIndex, { state: "failed" });
      }
      this.publishState("failed");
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

function keyConfirmationAad(kind: "challenge" | "confirmation", challengeId: string): Uint8Array {
  return new TextEncoder().encode(`ZeroDrop-v2-key-${kind}:${challengeId}`);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string, expectedLength: number): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  if (bytes.byteLength !== expectedLength) throw new Error("Key confirmation payload length is invalid.");
  return bytes;
}

function normalizeTransferInput(
  input: File | readonly File[] | readonly TransferSourceEntry[],
): TransferSourceEntry[] {
  const values = Array.isArray(input) ? [...input] : [input as File];
  return values.map((value) => {
    if (isTransferSourceEntry(value)) return value;
    const file = value as File;
    return { kind: "file", relativePath: file.name, file };
  });
}

function isTransferSourceEntry(value: File | TransferSourceEntry): value is TransferSourceEntry {
  return typeof value === "object"
    && value !== null
    && "kind" in value
    && (value.kind === "file" || value.kind === "directory")
    && "relativePath" in value;
}

function basename(relativePath: string): string {
  return relativePath.split("/").at(-1) ?? relativePath;
}

function contentTypeForTransferControl(message: TransferControlMessage): import("../session/contentProtocol").ContentMessageType {
  if (message.type === "metadata") return "fileMetadata";
  if (message.type === "acknowledgement") return "acknowledgement";
  if (message.type === "cancel") return "cancel";
  if (message.type === "error") return "error";
  if (message.type === "entryDisposition") {
    return message.action === "reject" ? "transferReject" : message.action === "transfer" ? "transferAccept" : "control";
  }
  return "control";
}

function isEmbeddedTransferControl(envelope: SessionContentEnvelope): boolean {
  if (typeof envelope.payload !== "object" || envelope.payload === null || Array.isArray(envelope.payload)) return false;
  const type = (envelope.payload as Record<string, unknown>).type;
  if (typeof type !== "string") return false;
  const expected = contentTypeForTransferControl(envelope.payload as TransferControlMessage);
  return expected === envelope.type;
}

function createResumeEntry(metadata: TransferMetadata): {
  transferId: string;
  entryKind: "file" | "directory";
  relativePath: string;
  totalChunks: number;
  chunkBitmap: boolean[];
  verifiedChunks: number;
  completed: boolean;
} {
  return {
    transferId: metadata.transferId,
    entryKind: metadata.entryKind,
    relativePath: metadata.relativePath,
    totalChunks: metadata.totalChunks,
    chunkBitmap: Array<boolean>(metadata.totalChunks).fill(false),
    verifiedChunks: 0,
    completed: false,
  };
}

function isTransferChannels(value: RTCDataChannel | TransferChannels): value is TransferChannels {
  return typeof value === "object"
    && value !== null
    && "control" in value
    && "metadata" in value
    && "transfer" in value
    && "retry" in value;
}
