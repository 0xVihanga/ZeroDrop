import { SessionError, toSessionError } from "./errors";
import { developmentLog } from "./logger";
import { SignalingClient, DEFAULT_SIGNALING_URL } from "./signaling/SignalingClient";
import { normalizeIdentifier, type IncomingSignalingMessage } from "./signaling/protocol";
import type { SignalingState } from "./signaling/signalingState";
import { TransferManager, type ReceivedFile, type TransferSnapshot } from "./transfer/TransferManager";
import { transitionTransfer, type TransferState } from "./transfer/transferState";
import { PeerConnectionClient, type PeerRole } from "./webrtc/PeerConnectionClient";
import type { RtcState } from "./webrtc/rtcState";

export interface SessionSnapshot {
  role: PeerRole;
  roomId: string;
  peerId: string;
  signalingState: SignalingState;
  rtcState: RtcState;
  transferState: TransferState;
  transferId: string | null;
  progress: number;
  transferredBytes: number;
  totalBytes: number;
  speed: number;
  elapsedSeconds: number;
  estimatedRemainingSeconds: number | null;
  error: SessionError | null;
}

export interface TransferSessionOptions {
  role: PeerRole;
  roomId: string;
  key: CryptoKey;
  signalingUrl?: string;
  peerId?: string;
  onFileReceived?: (file: ReceivedFile) => void;
}

type Listener = (snapshot: SessionSnapshot) => void;

export class TransferSession {
  private readonly options: TransferSessionOptions;
  private readonly signaling = new SignalingClient();
  private readonly peer: PeerConnectionClient;
  private readonly listeners = new Set<Listener>();
  private readonly cleanups: Array<() => void> = [];
  private signalQueue = Promise.resolve();
  private transfer: TransferManager | null = null;
  private transferUnsubscribe: (() => void) | null = null;
  private file: File | null = null;
  private started = false;
  private disposed = false;
  private channelOpen = false;

  private snapshot: SessionSnapshot;

  constructor(options: TransferSessionOptions) {
    const roomId = normalizeIdentifier(options.roomId, "Room ID");
    const peerId = normalizeIdentifier(options.peerId ?? crypto.randomUUID(), "Peer ID");
    this.options = { ...options, roomId, peerId };
    this.snapshot = {
      role: options.role,
      roomId,
      peerId,
      signalingState: "idle",
      rtcState: "idle",
      transferState: "idle",
      transferId: null,
      progress: 0,
      transferredBytes: 0,
      totalBytes: 0,
      speed: 0,
      elapsedSeconds: 0,
      estimatedRemainingSeconds: null,
      error: null,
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
      onDataChannelOpen: () => this.handleChannelOpen(),
      onState: (rtcState) => this.publish({ rtcState }),
      onError: (error) => this.fail(error),
      onIceRestartNeeded: () => {
        void this.restartIce();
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

  async start(file?: File): Promise<void> {
    if (this.started || this.disposed) return;
    if (this.options.role === "sender" && !file) {
      this.fail(new SessionError("TRANSFER_CANCELLED", "Select a file before starting.", true));
      return;
    }
    this.started = true;
    this.file = file ?? null;
    this.publish({ error: null });
    this.setTransferState("waitingForPeer");
    try {
      this.peer.prepare();
      await this.signaling.connect(this.options.signalingUrl ?? DEFAULT_SIGNALING_URL);
      if (this.disposed) return;
      this.signaling.join(this.options.roomId, this.options.peerId!);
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

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.transferUnsubscribe?.();
    this.transfer?.dispose();
    this.transfer = null;
    this.peer.close();
    this.signaling.disconnect();
    this.cleanups.splice(0).forEach((cleanup) => cleanup());
    this.listeners.clear();
    this.file = null;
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
        if (this.snapshot.transferState !== "completed") {
          this.fail(new SessionError("PEER_DISCONNECTED", `The ${this.options.role === "sender" ? "receiver" : "sender"} disconnected.`));
        }
        return;
      case "error": {
        const roomFull = message.payload.message.toLowerCase().includes("two peers");
        this.fail(
          new SessionError(
            roomFull ? "ROOM_FULL" : "SIGNALING_PROTOCOL_ERROR",
            roomFull ? "This private room already has two peers." : message.payload.message,
            !roomFull,
          ),
        );
        return;
      }
    }
  }

  private attachTransfer(channel: RTCDataChannel): void {
    if (this.transfer || this.disposed) return;
    const previousState = this.snapshot.transferState;
    this.transfer = new TransferManager(channel, this.options.key, this.options.role, {
      onFileReceived: this.options.onFileReceived,
      onError: (error) => this.fail(error),
    });
    this.transferUnsubscribe = this.transfer.subscribe((transfer) => this.syncTransfer(transfer));
    this.transfer.markWaitingForPeer();
    if (previousState === "connecting") this.transfer.markConnecting();
  }

  private handleChannelOpen(): void {
    if (this.disposed || this.channelOpen) return;
    this.channelOpen = true;
    this.setTransferState("connecting");
    if (this.options.role === "sender") {
      const file = this.file;
      if (!file || !this.transfer) {
        this.fail(new SessionError("DATA_CHANNEL_FAILED", "The selected file is no longer available."));
        return;
      }
      void this.transfer.send(file).catch((reason) => {
        this.fail(toSessionError(reason, "ENCRYPTION_FAILED", "Could not send the encrypted file."));
      });
    }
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
      transferId: transfer.transferId,
      progress: transfer.progress,
      transferredBytes: transfer.transferredBytes,
      totalBytes: transfer.totalBytes,
      speed: transfer.speed,
      elapsedSeconds: transfer.elapsedSeconds,
      estimatedRemainingSeconds: transfer.estimatedRemainingSeconds,
    });
  }

  private setTransferState(next: TransferState): void {
    const transferState = transitionTransfer(this.snapshot.transferState, next);
    if (transferState !== this.snapshot.transferState) this.publish({ transferState });
  }

  private fail(error: SessionError): void {
    if (this.disposed || this.snapshot.transferState === "completed" || this.snapshot.error) return;
    this.publish({ error });
    this.setTransferState(error.code === "TRANSFER_CANCELLED" ? "cancelled" : "failed");
    this.transferUnsubscribe?.();
    this.transferUnsubscribe = null;
    this.transfer?.dispose();
    this.transfer = null;
    developmentLog("session.failed", { ...this.safeFields(), errorCode: error.code });
  }

  private publish(update: Partial<SessionSnapshot>): void {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...update };
    this.listeners.forEach((listener) => listener(this.snapshot));
  }

  private safeFields(): Record<string, string> {
    return {
      role: this.options.role,
      roomId: this.options.roomId,
      peerId: this.options.peerId!,
      signalingState: this.snapshot.signalingState,
      rtcState: this.snapshot.rtcState,
      transferState: this.snapshot.transferState,
    };
  }
}
