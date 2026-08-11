import { SessionError, toSessionError } from "./errors";
import { developmentLog } from "./logger";
import { SignalingClient, DEFAULT_SIGNALING_URL } from "./signaling/SignalingClient";
import { normalizeIdentifier, type IncomingSignalingMessage } from "./signaling/protocol";
import type { SignalingState } from "./signaling/signalingState";
import {
  TransferManager,
  type ReceivedFile,
  type DuplicateFileCandidate,
  type ReceivedEntrySink,
  type TransferRequestCandidate,
  type TransferFileSnapshot,
  type TransferSnapshot,
  type VerificationState,
} from "./transfer/TransferManager";
import { transitionTransfer, type TransferState } from "./transfer/transferState";
import { PeerConnectionClient, type PeerRole } from "./webrtc/PeerConnectionClient";
import type { RtcState } from "./webrtc/rtcState";
import type { ConnectionQualitySnapshot } from "./webrtc/connectionQuality";
import type { TransferSourceEntry } from "./transfer/folderTransfer";
import type { CompressionPreference } from "./transfer/compression";
import {
  allTransferChannels,
  transferChannelRole,
  type TransferChannels,
} from "./transfer/dataChannels";
import { DeviceIdentityStore } from "./device/deviceIdentity";
import { TrustedDeviceStore } from "./device/trustedDeviceStore";
import { SessionDeviceAuthenticator } from "./device/sessionDeviceAuth";
import type { DeviceTrustState, PublicDeviceIdentity } from "./device/deviceTypes";
import {
  SessionContentManager,
  type SessionChatMessage,
} from "./session/SessionContentManager";
import { summarizeSessionActivity } from "./session/sessionActivity";

export interface SessionActivitySnapshot {
  filesSent: number;
  filesReceived: number;
  textShares: number;
  clipboardShares: number;
  chatMessages: number;
  totalBytesTransferred: number;
}

export interface SessionSnapshot {
  role: PeerRole;
  roomId: string;
  peerId: string;
  signalingState: SignalingState;
  rtcState: RtcState;
  transferState: TransferState;
  verificationState: VerificationState;
  transferId: string | null;
  progress: number;
  transferredBytes: number;
  totalBytes: number;
  speed: number;
  currentSpeed: number;
  smoothedSpeed: number;
  elapsedSeconds: number;
  estimatedRemainingSeconds: number | null;
  files: TransferFileSnapshot[];
  currentFileIndex: number | null;
  completedFiles: number;
  error: SessionError | null;
  connectionQuality: ConnectionQualitySnapshot | null;
  trustState: DeviceTrustState;
  peerIdentity: PublicDeviceIdentity | null;
  identityVerificationCode: string | null;
  identityVerificationConfirmed: boolean;
  trustedAutoAccept: boolean;
  privacyMode: boolean;
  expiresAt: number | null;
  connectedAt: number | null;
  chatMessages: readonly SessionChatMessage[];
  unreadChatMessages: number;
  activity: SessionActivitySnapshot;
}

export interface TransferSessionOptions {
  role: PeerRole;
  roomId: string;
  key: CryptoKey;
  signalingUrl?: string;
  peerId?: string;
  onFileReceived?: (file: ReceivedFile) => unknown | Promise<unknown>;
  onDuplicateFile?: (file: DuplicateFileCandidate) => boolean | Promise<boolean>;
  onTransferRequest?: (request: TransferRequestCandidate) => boolean | Promise<boolean>;
  onEntryStart?: (file: DuplicateFileCandidate & { entryKind: "file" | "directory" }) => ReceivedEntrySink | null | Promise<ReceivedEntrySink | null>;
  expiresAt?: number;
  oneTime?: boolean;
  onCompleted?: (snapshot: SessionSnapshot) => void;
  onTerminal?: (snapshot: SessionSnapshot) => void;
  onSessionReleased?: () => void;
  compressionPreference?: CompressionPreference;
  identityStore?: DeviceIdentityStore;
  trustedDevices?: TrustedDeviceStore;
  privacyMode?: boolean;
}

type Listener = (snapshot: SessionSnapshot) => void;

export class TransferSession {
  private readonly options: Omit<TransferSessionOptions, "key">;
  private key: CryptoKey | null;
  private readonly signaling = new SignalingClient();
  private readonly peer: PeerConnectionClient;
  private readonly listeners = new Set<Listener>();
  private readonly cleanups: Array<() => void> = [];
  private signalQueue = Promise.resolve();
  private transfer: TransferManager | null = null;
  private transferUnsubscribe: (() => void) | null = null;
  private readonly transferChannels: Partial<TransferChannels> = {};
  private readonly openChannelRoles = new Set<keyof TransferChannels>();
  private entries: readonly TransferSourceEntry[] = [];
  private started = false;
  private disposed = false;
  private channelOpen = false;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private completionReported = false;
  private completionNotified = false;
  private terminalNotified = false;
  private negotiatedMaxMessageSize: number | null = null;
  private sensitiveStateReleased = false;
  private deviceAuthenticator: SessionDeviceAuthenticator | null = null;
  private deviceAuthStarted = false;
  private contentManager: SessionContentManager | null = null;
  private activityReported = false;

  private snapshot: SessionSnapshot;

  constructor(options: TransferSessionOptions) {
    const roomId = normalizeIdentifier(options.roomId, "Room ID");
    const peerId = normalizeIdentifier(options.peerId ?? crypto.randomUUID(), "Peer ID");
    const { key, ...runtimeOptions } = options;
    this.key = key;
    this.options = { ...runtimeOptions, roomId, peerId };
    this.signaling.setPrivacyLogRedaction(options.privacyMode ?? false);
    this.snapshot = {
      role: options.role,
      roomId,
      peerId,
      signalingState: "idle",
      rtcState: "idle",
      transferState: "idle",
      verificationState: "idle",
      transferId: null,
      progress: 0,
      transferredBytes: 0,
      totalBytes: 0,
      speed: 0,
      currentSpeed: 0,
      smoothedSpeed: 0,
      elapsedSeconds: 0,
      estimatedRemainingSeconds: null,
      files: [],
      currentFileIndex: null,
      completedFiles: 0,
      error: null,
      connectionQuality: null,
      trustState: "untrusted",
      peerIdentity: null,
      identityVerificationCode: null,
      identityVerificationConfirmed: false,
      trustedAutoAccept: false,
      privacyMode: options.privacyMode ?? false,
      expiresAt: options.expiresAt ?? null,
      connectedAt: null,
      chatMessages: [],
      unreadChatMessages: 0,
      activity: {
        filesSent: 0,
        filesReceived: 0,
        textShares: 0,
        clipboardShares: 0,
        chatMessages: 0,
        totalBytesTransferred: 0,
      },
    };

    this.peer = new PeerConnectionClient(options.role, {
      onCandidate: (candidate) => {
        try {
          this.signaling.sendCandidate(candidate);
        } catch (reason) {
          this.fail(toSessionError(reason, "SIGNALING_CONNECTION_FAILED", "Could not send ICE candidate."));
        }
      },
      onDataChannel: (channel) => this.attachTransfer(channel),
      onDataChannelOpen: (channel) => this.handleChannelOpen(channel),
      onState: (rtcState) => this.handleRtcState(rtcState),
      onError: (error) => this.fail(error),
      onIceRestartNeeded: () => {
        void this.restartIce();
      },
      onQuality: (connectionQuality) => {
        this.transfer?.updateNetworkQuality(connectionQuality);
        this.publish({ connectionQuality });
      },
      onMaxMessageSize: (bytes) => {
        this.negotiatedMaxMessageSize = bytes;
        this.transfer?.updateMaxMessageSize(bytes);
      },
    });

    this.cleanups.push(
      this.signaling.subscribeToState((signalingState) => this.publish({ signalingState })),
      this.signaling.subscribeToMessages((message) => {
        this.signalQueue = this.signalQueue
          .then(() => this.handleSignal(message))
          .catch((reason) => {
            this.fail(toSessionError(reason, "RTC_NEGOTIATION_FAILED", "WebRTC negotiation failed."));
          });
      }),
      this.signaling.subscribeToErrors((error) => this.fail(error)),
    );
  }

  getSnapshot(): SessionSnapshot {
    return this.snapshot;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  async start(input?: File | readonly File[] | readonly TransferSourceEntry[]): Promise<void> {
    const entries = normalizeSessionInput(input);
    if (this.started || this.disposed) return;
    if (this.options.role === "sender" && entries.length === 0) {
      this.fail(new SessionError("TRANSFER_CANCELLED", "Select at least one file or folder before starting.", true));
      return;
    }
    this.started = true;
    this.entries = entries;
    this.publish({ error: null });
    this.setTransferState("waitingForPeer");
    try {
      if (this.options.expiresAt !== undefined) {
        const remainingMs = this.options.expiresAt - Date.now();
        if (remainingMs <= 0) {
          throw new SessionError("SESSION_EXPIRED", "This private transfer session has expired.", false);
        }
        this.expiryTimer = setTimeout(() => {
          this.fail(new SessionError("SESSION_EXPIRED", "This private transfer session has expired.", false));
        }, Math.min(remainingMs, 2_147_483_647));
      }
      this.peer.prepare();
      await this.signaling.connect(this.options.signalingUrl ?? DEFAULT_SIGNALING_URL);
      if (this.disposed) return;
      this.signaling.join(this.options.roomId, this.options.peerId!, {
        expiresAt: this.options.expiresAt,
        oneTime: this.options.oneTime,
      });
      developmentLog("session.started", this.safeFields());
    } catch (reason) {
      this.fail(toSessionError(reason, "SIGNALING_CONNECTION_FAILED", "Could not start signaling."));
    }
  }

  cancel(): void {
    if (this.disposed) return;
    this.transfer?.cancel();
    this.setTransferState("cancelled");
  }

  pause(): void {
    if (!this.disposed) this.transfer?.pause();
  }

  resume(): void {
    if (!this.disposed) this.transfer?.resume();
  }

  async confirmDeviceVerification(matches: boolean): Promise<void> {
    if (!this.deviceAuthenticator) return;
    await this.deviceAuthenticator.confirmVerification(matches);
    if (!matches) {
      this.fail(new SessionError("DATA_CHANNEL_FAILED", "Device verification code did not match.", false));
    }
  }

  async sendChat(text: string): Promise<void> {
    if (!this.contentManager || !this.deviceAuthenticator) {
      throw new SessionError("DATA_CHANNEL_FAILED", "Chat is available after the peer connection opens.");
    }
    const authentication = await this.deviceAuthenticator.whenReady();
    if (["identityChanged", "verificationFailed"].includes(authentication.trustState)) {
      throw new SessionError("DATA_CHANNEL_FAILED", "Peer device authentication failed.", false);
    }
    await this.deviceAuthenticator.waitForUserConfirmation();
    await this.contentManager.sendChat(text);
  }

  clearConversation(): void {
    this.contentManager?.clearConversation();
  }

  markChatRead(): void {
    this.contentManager?.markChatRead();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    this.transferUnsubscribe?.();
    this.transfer?.dispose();
    this.transfer = null;
    this.deviceAuthenticator = null;
    this.contentManager?.dispose();
    this.contentManager = null;
    this.key = null;
    this.peer.close();
    this.signaling.disconnect();
    this.cleanups.splice(0).forEach((cleanup) => cleanup());
    this.listeners.clear();
    this.entries = [];
    this.options.onFileReceived = undefined;
    this.options.onDuplicateFile = undefined;
    this.options.onTransferRequest = undefined;
    this.options.onEntryStart = undefined;
    this.options.onCompleted = undefined;
    this.options.onTerminal = undefined;
    this.options.onSessionReleased = undefined;
    this.openChannelRoles.clear();
    for (const role of Object.keys(this.transferChannels) as Array<keyof TransferChannels>) {
      delete this.transferChannels[role];
    }
  }

  private async handleSignal(message: IncomingSignalingMessage): Promise<void> {
    if (this.disposed || this.snapshot.transferState === "failed") return;
    switch (message.type) {
      case "peerConnected": {
        this.setTransferState("connecting");
        if (this.options.role === "sender") {
          const offer = await this.peer.createOffer();
          if (offer) this.signaling.sendOffer(offer);
        }
        return;
      }
      case "offer": {
        if (this.options.role !== "receiver") return;
        this.setTransferState("connecting");
        const answer = await this.peer.receiveOffer(message.payload.sdp);
        if (answer) this.signaling.sendAnswer(answer);
        return;
      }
      case "answer":
        if (this.options.role === "sender") await this.peer.receiveAnswer(message.payload.sdp);
        return;
      case "candidate":
        await this.peer.addIceCandidate(message.payload);
        return;
      case "peerDisconnected":
        if (this.channelOpen && this.snapshot.rtcState === "connected") {
          developmentLog("signaling.peer_disconnected_while_datachannel_open", this.safeFields());
          return;
        }
        if (this.snapshot.transferState !== "completed") {
          this.fail(new SessionError("PEER_DISCONNECTED", `The ${this.options.role === "sender" ? "receiver" : "sender"} disconnected.`));
        }
        return;
      case "error": {
        const roomFull = message.payload.message.toLowerCase().includes("two peers");
        const expired = message.payload.message.toLowerCase().includes("expired");
        const alreadyUsed = message.payload.message.toLowerCase().includes("already been used");
        this.fail(
          new SessionError(
            roomFull ? "ROOM_FULL" : expired ? "SESSION_EXPIRED" : alreadyUsed ? "SESSION_ALREADY_USED" : "SIGNALING_PROTOCOL_ERROR",
            roomFull
              ? "This private room already has two peers."
              : expired
                ? "This private transfer session has expired."
                : alreadyUsed
                  ? "This one-time transfer session has already been used."
                  : message.payload.message,
            !roomFull && !expired && !alreadyUsed,
          ),
        );
        return;
      }
    }
  }

  private attachTransfer(channel: RTCDataChannel): void {
    if (this.disposed) return;
    const role = transferChannelRole(channel.label);
    if (!role || this.transferChannels[role]) return;
    this.transferChannels[role] = channel;
    if (channel.readyState === "open") this.openChannelRoles.add(role);
    if (this.transfer || !allTransferChannels(this.transferChannels)) return;
    const key = this.key;
    if (!key) {
      this.fail(new SessionError("ENCRYPTION_FAILED", "The transfer encryption key is no longer available.", false));
      return;
    }
    const previousState = this.snapshot.transferState;
    this.transfer = new TransferManager(this.transferChannels, key, this.options.role, {
      onFileReceived: this.options.onFileReceived,
      onDuplicateFile: this.options.onDuplicateFile,
      onTransferRequest: async (request) => {
        const authentication = await this.deviceAuthenticator!.whenReady();
        if (authentication.trustState === "verified" && authentication.autoAccept) return true;
        await this.deviceAuthenticator!.waitForUserConfirmation();
        return this.options.onTransferRequest?.(request) ?? true;
      },
      onEntryStart: this.options.onEntryStart,
      onError: (error) => this.fail(error),
      sessionId: this.options.roomId,
      onDeviceControl: (message) => this.deviceAuthenticator?.handle(message),
      onSessionContent: (message) => this.contentManager?.handle(message),
    });
    this.contentManager = new SessionContentManager({
      sessionId: this.options.roomId,
      key,
      send: (message) => this.transfer?.sendSessionContent(message),
      onUpdate: (content) => this.publish({
        chatMessages: content.chatMessages,
        unreadChatMessages: content.unreadChatMessages,
        activity: {
          ...this.snapshot.activity,
          chatMessages: content.chatMessages.length,
        },
      }),
    });
    this.deviceAuthenticator = new SessionDeviceAuthenticator({
      sessionId: this.options.roomId,
      send: (message) => this.transfer?.sendDeviceControl(message),
      identityStore: this.options.identityStore,
      trustedDevices: this.options.trustedDevices,
      onUpdate: (authentication) => this.publish({
        trustState: authentication.trustState,
        peerIdentity: authentication.peerIdentity,
        identityVerificationCode: authentication.verificationCode,
        identityVerificationConfirmed: authentication.verificationConfirmed,
        trustedAutoAccept: authentication.autoAccept,
      }),
    });
    this.transferUnsubscribe = this.transfer.subscribe((transfer) => this.syncTransfer(transfer));
    if (this.snapshot.connectionQuality) {
      this.transfer.updateNetworkQuality(this.snapshot.connectionQuality);
    }
    if (this.negotiatedMaxMessageSize) {
      this.transfer.updateMaxMessageSize(this.negotiatedMaxMessageSize);
    }
    this.transfer.markWaitingForPeer();
    if (previousState === "connecting") this.transfer.markConnecting();
    this.maybeHandleAllChannelsOpen();
  }

  private handleChannelOpen(channel: RTCDataChannel): void {
    if (this.disposed || this.channelOpen) return;
    const role = transferChannelRole(channel.label);
    if (!role) return;
    this.openChannelRoles.add(role);
    this.maybeHandleAllChannelsOpen();
  }

  private maybeHandleAllChannelsOpen(): void {
    if (
      this.disposed
      || this.channelOpen
      || !this.transfer
      || this.openChannelRoles.size !== Object.keys(this.transferChannels).length
      || !allTransferChannels(this.transferChannels)
      || !Object.values(this.transferChannels).every((channel) => channel.readyState === "open")
    ) return;
    this.channelOpen = true;
    this.setTransferState("connecting");
    if (!this.deviceAuthStarted) {
      this.deviceAuthStarted = true;
      void this.deviceAuthenticator?.start().catch((reason) => {
        this.fail(toSessionError(reason, "DATA_CHANNEL_FAILED", "Could not initialize device authentication."));
      });
    }
    if (this.options.role === "sender") {
      const entries = this.entries;
      if (entries.length === 0 || !this.transfer) {
        this.fail(new SessionError("DATA_CHANNEL_FAILED", "The selected files or folders are no longer available."));
        return;
      }
      void (async () => {
        const authentication = await this.deviceAuthenticator!.whenReady();
        if (["identityChanged", "verificationFailed"].includes(authentication.trustState)) {
          throw new Error("Peer device authentication failed.");
        }
        await this.deviceAuthenticator!.waitForUserConfirmation();
        await this.transfer!.send(entries, undefined, this.options.compressionPreference);
      })().catch((reason) => {
        this.fail(toSessionError(reason, "ENCRYPTION_FAILED", "Could not send the encrypted file."));
      });
    }
  }

  private handleRtcState(rtcState: RtcState): void {
    this.publish({
      rtcState,
      connectedAt: rtcState === "connected"
        ? this.snapshot.connectedAt ?? Date.now()
        : this.snapshot.connectedAt,
    });
    if (rtcState === "disconnected" && this.options.privacyMode) this.contentManager?.clearConversation();
    if (rtcState === "disconnected") this.transfer?.suspendForRecovery();
    if (rtcState === "connected") this.transfer?.resumeAfterRecovery();
  }

  private async restartIce(): Promise<void> {
    try {
      const offer = await this.peer.createOffer(true);
      if (offer) this.signaling.sendOffer(offer);
    } catch (reason) {
      this.fail(toSessionError(reason, "ICE_FAILED", "ICE restart failed."));
    }
  }

  private syncTransfer(transfer: TransferSnapshot): void {
    this.publish({
      transferState: transfer.state,
      verificationState: transfer.verificationState,
      transferId: transfer.transferId,
      progress: transfer.progress,
      transferredBytes: transfer.transferredBytes,
      totalBytes: transfer.totalBytes,
      speed: transfer.speed,
      currentSpeed: transfer.currentSpeed,
      smoothedSpeed: transfer.smoothedSpeed,
      elapsedSeconds: transfer.elapsedSeconds,
      estimatedRemainingSeconds: transfer.estimatedRemainingSeconds,
      files: transfer.files,
      currentFileIndex: transfer.currentFileIndex,
      completedFiles: transfer.completedFiles,
    });
    if (transfer.state === "completed" && !this.completionReported) {
      this.completionReported = true;
      try {
        this.signaling.completeSession();
      } catch (reason) {
        developmentLog("signaling.session.complete_failed", {
          ...this.safeFields(),
          message: reason instanceof Error ? reason.message : "unknown error",
        });
      }
    }
    if (transfer.state === "completed" && !this.activityReported) {
      this.activityReported = true;
      this.publish({
        activity: summarizeSessionActivity(
          this.options.role,
          transfer.files,
          transfer.totalBytes,
          this.snapshot.chatMessages.length,
        ),
      });
    }
    if (transfer.state === "completed" && !this.completionNotified) {
      this.completionNotified = true;
      try {
        this.options.onCompleted?.(this.snapshot);
      } catch (reason) {
        developmentLog("session.completion_callback_failed", {
          ...this.safeFields(),
          message: reason instanceof Error ? reason.message : "unknown error",
        });
      }
    }
    this.notifyTerminal();
    if (transfer.state === "completed") this.releaseCompletedState();
  }

  private releaseCompletedState(): void {
    if (this.sensitiveStateReleased) return;
    this.sensitiveStateReleased = true;
    const onSessionReleased = this.options.onSessionReleased;
    this.transferUnsubscribe?.();
    this.transferUnsubscribe = null;
    this.transfer?.releaseCompletedState();
    this.transfer?.dispose();
    this.transfer = null;
    this.deviceAuthenticator = null;
    this.contentManager?.dispose();
    this.contentManager = null;
    this.entries = [];
    this.key = null;
    this.options.onFileReceived = undefined;
    this.options.onDuplicateFile = undefined;
    this.options.onTransferRequest = undefined;
    this.options.onEntryStart = undefined;
    this.options.onCompleted = undefined;
    this.options.onTerminal = undefined;
    this.options.onSessionReleased = undefined;
    onSessionReleased?.();
  }

  private setTransferState(next: TransferState): void {
    const transferState = transitionTransfer(this.snapshot.transferState, next);
    if (transferState !== this.snapshot.transferState) this.publish({ transferState });
    this.notifyTerminal();
  }

  private notifyTerminal(): void {
    if (
      this.terminalNotified
      || !["completed", "cancelled", "failed"].includes(this.snapshot.transferState)
    ) return;
    this.terminalNotified = true;
    try {
      this.options.onTerminal?.(this.snapshot);
    } catch (reason) {
      developmentLog("session.terminal_callback_failed", {
        ...this.safeFields(),
        message: reason instanceof Error ? reason.message : "unknown error",
      });
    }
  }

  private fail(error: SessionError): void {
    if (this.disposed || this.snapshot.transferState === "completed" || this.snapshot.error) return;
    this.publish({ error });
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    this.setTransferState(error.code === "TRANSFER_CANCELLED" ? "cancelled" : "failed");
    this.transferUnsubscribe?.();
    this.transferUnsubscribe = null;
    this.transfer?.dispose();
    this.transfer = null;
    this.deviceAuthenticator = null;
    this.contentManager?.dispose();
    this.contentManager = null;
    if (error.code === "SESSION_EXPIRED") {
      this.peer.close();
      this.signaling.disconnect();
    }
    developmentLog("session.failed", { ...this.safeFields(), errorCode: error.code });
  }

  private publish(update: Partial<SessionSnapshot>): void {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...update };
    this.listeners.forEach((listener) => listener(this.snapshot));
  }

  private safeFields(): Record<string, string> {
    const redact = this.options.privacyMode;
    return {
      role: this.options.role,
      roomId: redact ? "[redacted]" : this.options.roomId,
      peerId: redact ? "[redacted]" : this.options.peerId!,
      signalingState: this.snapshot.signalingState,
      rtcState: this.snapshot.rtcState,
      transferState: this.snapshot.transferState,
    };
  }
}

function normalizeSessionInput(
  input?: File | readonly File[] | readonly TransferSourceEntry[],
): TransferSourceEntry[] {
  if (!input) return [];
  const values = Array.isArray(input) ? [...input] : [input as File];
  return values.map((value) => {
    if (
      typeof value === "object"
      && value !== null
      && "kind" in value
      && (value.kind === "file" || value.kind === "directory")
      && "relativePath" in value
    ) return value as TransferSourceEntry;
    const file = value as File;
    return { kind: "file", relativePath: file.name, file };
  });
}
