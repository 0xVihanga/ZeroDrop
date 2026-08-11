import { beforeAll, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";

import { TransferManager, type ReceivedFile } from "./TransferManager";
import { generateEncryptionKey } from "../crypto/cryptoService";
import { SessionError } from "../errors";
import type { TransferSourceEntry } from "./folderTransfer";
import type { TransferChannels } from "./dataChannels";
import { createContentEnvelope, type SessionContentEnvelope } from "../session/contentProtocol";

class LinkedDataChannel extends EventTarget {
  binaryType: BinaryType = "arraybuffer";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  readyState: RTCDataChannelState = "open";
  peer: LinkedDataChannel | null = null;
  dropBinarySequenceOnce: number | null = null;
  dropBinarySequenceAlways: number | null = null;
  duplicateBinarySequenceOnce: number | null = null;
  readonly binarySendCounts = new Map<number, number>();
  readonly sentControlTypes: string[] = [];
  readonly sentControlMessages: Array<Record<string, unknown>> = [];

  send(data: string | ArrayBuffer): void {
    const peer = this.peer;
    if (!peer) throw new Error("Missing linked DataChannel peer.");
    if (typeof data === "string") {
      const value = JSON.parse(data) as { type?: unknown };
      if (typeof value.type === "string") this.sentControlTypes.push(value.type);
      this.sentControlMessages.push(value as Record<string, unknown>);
    } else if (data instanceof ArrayBuffer) {
      const sequence = new DataView(data).getUint32(22);
      this.binarySendCounts.set(sequence, (this.binarySendCounts.get(sequence) ?? 0) + 1);
      if (this.dropBinarySequenceAlways === sequence) return;
      if (this.dropBinarySequenceOnce === sequence) {
        this.dropBinarySequenceOnce = null;
        return;
      }
      if (this.duplicateBinarySequenceOnce === sequence) {
        this.duplicateBinarySequenceOnce = null;
        queueMicrotask(() => peer.dispatchEvent(new MessageEvent("message", { data })));
      }
    }
    queueMicrotask(() => peer.dispatchEvent(new MessageEvent("message", { data })));
  }
}

function channelBundles(): [TransferChannels, TransferChannels] {
  const sender = {} as TransferChannels;
  const receiver = {} as TransferChannels;
  for (const role of ["control", "metadata", "transfer", "retry"] as const) {
    const [senderChannel, receiverChannel] = channels();
    sender[role] = senderChannel;
    receiver[role] = receiverChannel;
  }
  return [sender, receiver];
}

function channels(): [RTCDataChannel, RTCDataChannel] {
  const sender = new LinkedDataChannel();
  const receiver = new LinkedDataChannel();
  sender.peer = receiver;
  receiver.peer = sender;
  return [sender as unknown as RTCDataChannel, receiver as unknown as RTCDataChannel];
}

function testFile(contents: string, name = "test.txt"): File {
  const blob = new Blob([contents], { type: "text/plain" });
  Object.defineProperty(blob, "name", { value: name });
  return blob as File;
}

beforeAll(() => {
  Object.defineProperty(globalThis, "crypto", {
    value: webcrypto,
    configurable: true,
  });
  Object.defineProperty(globalThis, "btoa", {
    value: (value: string) => Buffer.from(value, "binary").toString("base64"),
    configurable: true,
  });
  Object.defineProperty(globalThis, "atob", {
    value: (value: string) => Buffer.from(value, "base64").toString("binary"),
    configurable: true,
  });
});

describe("TransferManager lifecycle", () => {
  it("keeps authenticated session control responsive during an active file transfer", async () => {
    const [senderChannels, receiverChannels] = channelBundles();
    const key = await generateEncryptionKey();
    const receivedContent: SessionContentEnvelope[] = [];
    const errors: Error[] = [];
    new TransferManager(receiverChannels, key, "receiver", {
      sessionId: "priority_session",
      onSessionContent: (message) => receivedContent.push(message),
      onTransferRequest: () => true,
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannels, key, "sender", {
      sessionId: "priority_session",
      onSessionContent: () => undefined,
      acknowledgementTimeoutMs: 100,
      onError: (error) => errors.push(error),
    });
    const transfer = sender.send(testFile("x".repeat(32 * 1024), "active.bin"), 4 * 1024);
    sender.sendSessionContent(createContentEnvelope("priority_session", "control", { action: "chat-remains-responsive" }));
    await transfer;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(errors).toEqual([]);
    expect(receivedContent[0]?.payload).toEqual({ action: "chat-remains-responsive" });
  });

  it("preserves validated text presentation metadata through encrypted transfer", async () => {
    const [senderChannel, receiverChannel] = channels();
    const senderLink = senderChannel as unknown as LinkedDataChannel;
    const key = await generateEncryptionKey();
    const received: ReceivedFile[] = [];
    const errors: Error[] = [];
    new TransferManager(receiverChannel, key, "receiver", {
      onFileReceived: (file) => received.push(file),
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannel, key, "sender", {
      onError: (error) => errors.push(error),
    });
    const file = testFile("private note", "shared-text.txt");

    await sender.send([{ kind: "file", relativePath: file.name, file, contentKind: "text" }]);

    expect(errors).toEqual([]);
    expect(senderLink.sentControlMessages.find((message) => message.type === "metadata"))
      .toMatchObject({ contentKind: "text", mimeType: "text/plain" });
    expect(received[0].contentKind).toBe("text");
    expect(await received[0].blob.text()).toBe("private note");
  });

  it("routes control, metadata, payload, and retransmission over separate channels", async () => {
    const [senderChannels, receiverChannels] = channelBundles();
    const transferChannel = senderChannels.transfer as unknown as LinkedDataChannel;
    const retryChannel = senderChannels.retry as unknown as LinkedDataChannel;
    transferChannel.dropBinarySequenceOnce = 1;
    const key = await generateEncryptionKey();
    const received: ReceivedFile[] = [];
    const errors: Error[] = [];
    const receiver = new TransferManager(receiverChannels, key, "receiver", {
      onFileReceived: (file) => received.push(file),
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannels, key, "sender", {
      acknowledgementTimeoutMs: 100,
      maxChunkRetries: 2,
      onError: (error) => errors.push(error),
    });
    receiver.markWaitingForPeer();
    receiver.markConnecting();

    await sender.send(testFile("separate channel payload"), 4);

    expect(errors).toEqual([]);
    expect((senderChannels.metadata as unknown as LinkedDataChannel).sentControlTypes).toEqual(["metadata"]);
    expect((senderChannels.control as unknown as LinkedDataChannel).sentControlTypes).not.toContain("metadata");
    expect(transferChannel.binarySendCounts.size).toBeGreaterThan(0);
    expect(retryChannel.binarySendCounts.get(1)).toBe(1);
    expect(retryChannel.binarySendCounts.size).toBe(1);
    expect(await received[0].blob.text()).toBe("separate channel payload");
  });

  it("selects an adaptive chunk size from connection metrics and the SCTP limit", async () => {
    const [senderChannels, receiverChannels] = channelBundles();
    const key = await generateEncryptionKey();
    const receiver = new TransferManager(receiverChannels, key, "receiver", {
      onError: () => undefined,
    });
    const sender = new TransferManager(senderChannels, key, "sender", {
      onError: () => undefined,
    });
    receiver.markWaitingForPeer();
    receiver.markConnecting();
    sender.updateNetworkQuality({
      rating: "Excellent",
      path: "Direct P2P",
      rttMs: 20,
      packetLossPercent: 0,
      availableOutgoingBitrate: 60_000_000,
    });
    sender.updateMaxMessageSize(2 * 1024 * 1024);

    await sender.send(testFile("adaptive"));

    const metadata = (senderChannels.metadata as unknown as LinkedDataChannel)
      .sentControlMessages.find((message) => message.type === "metadata");
    expect(metadata?.chunkSize).toBe(1024 * 1024);
  });

  it("transfers multiple files sequentially with isolated IDs and aggregate progress", async () => {
    const [senderChannel, receiverChannel] = channels();
    const key = await generateEncryptionKey();
    const received: ReceivedFile[] = [];
    const errors: Error[] = [];
    const receiver = new TransferManager(receiverChannel, key, "receiver", {
      onFileReceived: (file) => received.push(file),
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannel, key, "sender", {
      onError: (error) => errors.push(error),
    });
    receiver.markWaitingForPeer();
    receiver.markConnecting();
    const files = [testFile("first", "first.txt"), testFile("second file", "second.txt")];

    await sender.send(files, 3);

    expect(errors).toEqual([]);
    expect(received.map((file) => file.fileName)).toEqual(["first.txt", "second.txt"]);
    expect(await Promise.all(received.map((file) => file.blob.text()))).toEqual(["first", "second file"]);
    expect(new Set(sender.getSnapshot().files.map((file) => file.transferId)).size).toBe(2);
    expect(sender.getSnapshot()).toMatchObject({
      state: "completed",
      completedFiles: 2,
      transferredBytes: 16,
      totalBytes: 16,
      progress: 100,
    });
    expect(receiver.getSnapshot()).toMatchObject({ state: "completed", completedFiles: 2 });
    sender.releaseCompletedState();
    receiver.releaseCompletedState();
    expect(sender.getResumeSnapshot()).toEqual({
      activeTransferId: sender.getSnapshot().transferId,
      entries: [],
      completedFiles: [],
    });
    expect(sender.getSnapshot().files).toHaveLength(2);
  });

  it("keeps duplicate file names isolated by transfer ID and preserves each payload", async () => {
    const [senderChannel, receiverChannel] = channels();
    const key = await generateEncryptionKey();
    const received: ReceivedFile[] = [];
    const errors: Error[] = [];
    const receiver = new TransferManager(receiverChannel, key, "receiver", {
      onFileReceived: (file) => received.push(file),
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannel, key, "sender", {
      onError: (error) => errors.push(error),
    });

    await sender.send([
      testFile("first payload", "duplicate.txt"),
      testFile("second payload", "duplicate.txt"),
    ], 4);

    expect(errors).toEqual([]);
    expect(received.map((file) => file.fileName)).toEqual(["duplicate.txt", "duplicate.txt"]);
    expect(await Promise.all(received.map((file) => file.blob.text()))).toEqual([
      "first payload",
      "second payload",
    ]);
    expect(new Set(sender.getSnapshot().files.map((file) => file.transferId)).size).toBe(2);
  });

  it("skips a receiver-approved verified duplicate without sending file chunks", async () => {
    const [senderChannel, receiverChannel] = channels();
    const senderLink = senderChannel as unknown as LinkedDataChannel;
    const key = await generateEncryptionKey();
    const received: ReceivedFile[] = [];
    const errors: Error[] = [];
    const receiver = new TransferManager(receiverChannel, key, "receiver", {
      onDuplicateFile: () => true,
      onFileReceived: (file) => received.push(file),
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannel, key, "sender", {
      onError: (error) => errors.push(error),
    });
    receiver.markWaitingForPeer();
    receiver.markConnecting();

    await sender.send(testFile("already verified", "duplicate.txt"), 3);

    expect(errors).toEqual([]);
    expect(received).toEqual([]);
    expect(senderLink.binarySendCounts.size).toBe(0);
    expect(sender.getSnapshot().files[0].state).toBe("skipped");
    expect(receiver.getSnapshot().files[0].state).toBe("skipped");
    expect(sender.getResumeSnapshot().completedFiles).toEqual(["duplicate.txt"]);
  });

  it("transfers nested paths and empty directories as isolated authenticated entries", async () => {
    const [senderChannel, receiverChannel] = channels();
    const key = await generateEncryptionKey();
    const received: ReceivedFile[] = [];
    const errors: Error[] = [];
    const receiver = new TransferManager(receiverChannel, key, "receiver", {
      onFileReceived: (entry) => received.push(entry),
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannel, key, "sender", {
      onError: (error) => errors.push(error),
    });
    receiver.markWaitingForPeer();
    receiver.markConnecting();
    const entries: TransferSourceEntry[] = [
      { kind: "directory", relativePath: "project" },
      { kind: "directory", relativePath: "project/empty" },
      { kind: "directory", relativePath: "project/nested" },
      { kind: "file", relativePath: "project/nested/readme.txt", file: testFile("hello", "readme.txt") },
    ];

    await sender.send(entries, 3);

    expect(errors).toEqual([]);
    expect(received.map((entry) => `${entry.entryKind}:${entry.relativePath}`)).toEqual([
      "directory:project",
      "directory:project/empty",
      "directory:project/nested",
      "file:project/nested/readme.txt",
    ]);
    expect(await received.at(-1)!.blob.text()).toBe("hello");
    expect(sender.getSnapshot()).toMatchObject({ state: "completed", completedFiles: 4, totalBytes: 5 });
    expect(receiver.getSnapshot()).toMatchObject({ state: "completed", completedFiles: 4, totalBytes: 5 });
  });

  it("writes and verifies receiver chunks incrementally through a bounded sink", async () => {
    const [senderChannel, receiverChannel] = channels();
    const key = await generateEncryptionKey();
    const written: Uint8Array[] = [];
    let closed = false;
    let received: ReceivedFile | null = null;
    const errors: Error[] = [];
    const receiver = new TransferManager(receiverChannel, key, "receiver", {
      onEntryStart: () => ({
        write: async (chunk) => { written.push(new Uint8Array(chunk.slice(0))); },
        close: async () => { closed = true; },
        abort: async () => undefined,
      }),
      onFileReceived: (file) => { received = file; },
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannel, key, "sender", {
      onError: (error) => errors.push(error),
    });
    receiver.markWaitingForPeer();
    receiver.markConnecting();

    await sender.send(testFile("streamed receiver payload", "large.bin"), 3);

    expect(errors).toEqual([]);
    expect(closed).toBe(true);
    const reconstructed = new Blob(written);
    expect(await reconstructed.text()).toBe("streamed receiver payload");
    expect((received as ReceivedFile | null)?.blob.size).toBe(0);
    expect((received as ReceivedFile | null)?.totalSize).toBe(reconstructed.size);
    expect(receiver.getSnapshot()).toMatchObject({ state: "completed", verificationState: "verified" });
  });

  it.each(["gzip", "brotli"] as const)("transfers exact bytes with per-chunk %s compression", async (compression) => {
    const [senderChannel, receiverChannel] = channels();
    const key = await generateEncryptionKey();
    const received: ReceivedFile[] = [];
    const errors: Error[] = [];
    const receiver = new TransferManager(receiverChannel, key, "receiver", {
      onFileReceived: (file) => received.push(file),
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannel, key, "sender", {
      onError: (error) => errors.push(error),
    });
    receiver.markWaitingForPeer();
    receiver.markConnecting();
    const contents = "compress this exact payload ".repeat(20);

    await sender.send(testFile(contents, "compressible.txt"), 64, compression);

    expect(errors).toEqual([]);
    expect(await received[0].blob.text()).toBe(contents);
    expect(sender.getSnapshot()).toMatchObject({ state: "completed", verificationState: "verified" });
  });

  it("pauses, resumes, verifies, and reproduces the original bytes", async () => {
    const [senderChannel, receiverChannel] = channels();
    const key = await generateEncryptionKey();
    let received: ReceivedFile | null = null;
    const errors: Error[] = [];
    const receiver = new TransferManager(receiverChannel, key, "receiver", {
      onFileReceived: (file) => { received = file; },
      onError: (error) => errors.push(error),
    });
    let resolveReceiverPaused!: () => void;
    const receiverPausedState = new Promise<void>((resolve) => { resolveReceiverPaused = resolve; });
    receiver.subscribe((snapshot) => {
      if (snapshot.state === "paused") resolveReceiverPaused();
    });
    const sender = new TransferManager(senderChannel, key, "sender", {
      onError: (error) => errors.push(error),
    });
    receiver.markWaitingForPeer();
    receiver.markConnecting();
    let paused = false;
    let resolvePaused!: () => void;
    const pausedState = new Promise<void>((resolve) => { resolvePaused = resolve; });
    sender.subscribe((snapshot) => {
      if (snapshot.state === "transferring" && !paused) {
        paused = true;
        sender.pause();
        resolvePaused();
      }
    });

    const sending = sender.send(testFile("pause and resume"), 4);
    await pausedState;
    await receiverPausedState;
    expect(sender.getSnapshot().state).toBe("paused");
    expect(receiver.getSnapshot().state).toBe("paused");
    sender.resume();
    await sending;

    expect(sender.getSnapshot()).toMatchObject({ state: "completed", verificationState: "verified" });
    expect(receiver.getSnapshot()).toMatchObject({ state: "completed", verificationState: "verified" });
    expect(errors).toEqual([]);
    expect(received).not.toBeNull();
    expect(await (received as ReceivedFile | null)?.blob.text()).toBe("pause and resume");
  });

  it("treats user cancellation as a clean terminal state", async () => {
    const [senderChannel, receiverChannel] = channels();
    const key = await generateEncryptionKey();
    const errors: Error[] = [];
    const receiver = new TransferManager(receiverChannel, key, "receiver", {
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannel, key, "sender", {
      onError: (error) => errors.push(error),
    });
    let resolvePaused!: () => void;
    const pausedState = new Promise<void>((resolve) => { resolvePaused = resolve; });
    sender.subscribe((snapshot) => {
      if (snapshot.state === "transferring") {
        sender.pause();
        resolvePaused();
      }
    });

    const sending = sender.send(testFile("cancel me"), 2);
    await pausedState;
    sender.cancel();
    await sending;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sender.getSnapshot().state).toBe("cancelled");
    expect(receiver.getSnapshot().state).toBe("cancelled");
    expect(errors).toEqual([]);
  });

  it("rejects a mismatched private link or PIN before sending file metadata", async () => {
    const [senderChannel, receiverChannel] = channels();
    const senderKey = await generateEncryptionKey();
    const receiverKey = await generateEncryptionKey();
    const errors: Error[] = [];
    new TransferManager(receiverChannel, receiverKey, "receiver", {
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannel, senderKey, "sender", {
      onError: (error) => errors.push(error),
    });

    await expect(sender.send(testFile("must not transfer"), 4)).rejects.toMatchObject({
      code: "PIN_VALIDATION_FAILED",
    });
    expect(sender.getSnapshot().files[0]).toMatchObject({ transferredBytes: 0 });
    expect(errors.some((error) => error instanceof SessionError && error.code === "PIN_VALIDATION_FAILED")).toBe(true);
  });

  it("retransmits a dropped chunk, ignores a duplicate, and preserves exact bytes", async () => {
    const [senderChannel, receiverChannel] = channels();
    const senderLink = senderChannel as unknown as LinkedDataChannel;
    senderLink.dropBinarySequenceOnce = 1;
    senderLink.duplicateBinarySequenceOnce = 2;
    const key = await generateEncryptionKey();
    const received: ReceivedFile[] = [];
    const errors: Error[] = [];
    new TransferManager(receiverChannel, key, "receiver", {
      onFileReceived: (file) => received.push(file),
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannel, key, "sender", {
      onError: (error) => errors.push(error),
      acknowledgementTimeoutMs: 10,
      maxChunkRetries: 2,
    });

    await sender.send(testFile("0123456789abcdef"), 4);

    expect(errors).toEqual([]);
    expect(senderLink.binarySendCounts.get(1)).toBe(2);
    expect(senderLink.binarySendCounts.get(2)).toBe(1);
    expect(await received[0].blob.text()).toBe("0123456789abcdef");
    expect(sender.getSnapshot().state).toBe("completed");
  });

  it("fails clearly after the bounded chunk retry limit", async () => {
    const [senderChannel, receiverChannel] = channels();
    const senderLink = senderChannel as unknown as LinkedDataChannel;
    senderLink.dropBinarySequenceAlways = 1;
    const key = await generateEncryptionKey();
    const errors: SessionError[] = [];
    new TransferManager(receiverChannel, key, "receiver", {
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannel, key, "sender", {
      onError: (error) => errors.push(error),
      acknowledgementTimeoutMs: 5,
      maxChunkRetries: 1,
    });

    await expect(sender.send(testFile("0123456789abcdef"), 4)).rejects.toMatchObject({
      code: "TRANSFER_TIMEOUT",
    });
    expect(senderLink.binarySendCounts.get(1)).toBe(2);
    expect(sender.getSnapshot().state).toBe("failed");
    expect(errors.some((error) => error.code === "TRANSFER_TIMEOUT")).toBe(true);
  });

  it("pauses chunk production during recovery and resumes on the same open channel", async () => {
    const [senderChannel, receiverChannel] = channels();
    const senderLink = senderChannel as unknown as LinkedDataChannel;
    const key = await generateEncryptionKey();
    const received: ReceivedFile[] = [];
    const errors: Error[] = [];
    new TransferManager(receiverChannel, key, "receiver", {
      onFileReceived: (file) => received.push(file),
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannel, key, "sender", {
      onError: (error) => errors.push(error),
    });
    let suspended = false;
    let resolveSuspended!: () => void;
    const suspendedState = new Promise<void>((resolve) => { resolveSuspended = resolve; });
    sender.subscribe((snapshot) => {
      if (snapshot.state === "transferring" && !suspended) {
        suspended = true;
        sender.suspendForRecovery();
        resolveSuspended();
      }
    });

    const sending = sender.send(testFile("temporary network drop"), 4);
    await suspendedState;
    expect(sender.getSnapshot().state).toBe("reconnecting");
    expect(senderLink.binarySendCounts.size).toBe(0);
    sender.resumeAfterRecovery();
    await sending;

    expect(errors).toEqual([]);
    expect(sender.getSnapshot().state).toBe("completed");
    expect(await received[0].blob.text()).toBe("temporary network drop");
  });

  it("retains verified chunk state across reconnect and never resends acknowledged chunks", async () => {
    const [senderChannel, receiverChannel] = channels();
    const senderLink = senderChannel as unknown as LinkedDataChannel;
    const key = await generateEncryptionKey();
    const received: ReceivedFile[] = [];
    const errors: Error[] = [];
    const receiver = new TransferManager(receiverChannel, key, "receiver", {
      onFileReceived: (file) => received.push(file),
      onError: (error) => errors.push(error),
    });
    const sender = new TransferManager(senderChannel, key, "sender", {
      onError: (error) => errors.push(error),
      // Leave headroom for concurrent Vitest worker load; this test controls
      // recovery explicitly and is not intended to test the timeout boundary.
      acknowledgementTimeoutMs: 250,
    });
    let suspended = false;
    let resolveSuspended!: () => void;
    const suspendedState = new Promise<void>((resolve) => { resolveSuspended = resolve; });
    sender.subscribe((snapshot) => {
      if (!suspended && snapshot.transferredBytes >= 32 && snapshot.state === "transferring") {
        suspended = true;
        sender.suspendForRecovery();
        resolveSuspended();
      }
    });

    const contents = "0123456789abcdefghij0123456789abcdefghij";
    const sending = sender.send(testFile(contents, "resume.txt"), 2);
    await suspendedState;

    const senderResume = sender.getResumeSnapshot();
    const receiverResume = receiver.getResumeSnapshot();
    expect(senderResume.entries[0]).toMatchObject({ verifiedChunks: 16, completed: false });
    expect(receiverResume.entries[0]).toMatchObject({ verifiedChunks: 16, completed: false });
    expect(senderResume.entries[0].chunkBitmap.slice(0, 16).every(Boolean)).toBe(true);
    expect(senderResume.completedFiles).toEqual([]);

    await new Promise((resolve) => setTimeout(resolve, 30));
    sender.resumeAfterRecovery();
    await sending;

    expect(errors).toEqual([]);
    expect(await received[0].blob.text()).toBe(contents);
    for (let sequence = 0; sequence < 16; sequence += 1) {
      expect(senderLink.binarySendCounts.get(sequence)).toBe(1);
    }
    expect(sender.getResumeSnapshot().completedFiles).toEqual(["resume.txt"]);
  });

  it("does not send content bytes when the receiver rejects the approval request", async () => {
    const [senderChannels, receiverChannels] = channelBundles();
    const payloadChannel = senderChannels.transfer as unknown as LinkedDataChannel;
    const key = await generateEncryptionKey();
    let approvalRequests = 0;
    new TransferManager(receiverChannels, key, "receiver", {
      onTransferRequest: () => {
        approvalRequests += 1;
        return false;
      },
      onError: () => {},
    });
    const sender = new TransferManager(senderChannels, key, "sender", { onError: () => {} });

    await sender.send(testFile("must not cross the channel"), 4);

    expect(approvalRequests).toBe(1);
    expect(payloadChannel.binarySendCounts.size).toBe(0);
    expect(sender.getSnapshot().state).toBe("cancelled");
  });
});
