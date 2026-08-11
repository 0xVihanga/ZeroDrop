import { SessionError } from "../errors";
import { SignalingClient, DEFAULT_SIGNALING_URL } from "../signaling/SignalingClient";
import type { IncomingSignalingMessage } from "../signaling/protocol";
import { TRANSFER_CHANNEL_LABELS } from "../transfer/dataChannels";
import { PeerConnectionClient, type PeerRole } from "../webrtc/PeerConnectionClient";
import { publicIdentity, randomNonce } from "./deviceIdentity";
import {
  DeviceMessageReplayGuard,
  createDeviceEnvelope,
  createPairingChallenge,
  derivePairingVerificationCode,
  parseDeviceEnvelope,
  signPairingChallenge,
  verifyPairingChallenge,
  type DeviceControlEnvelope,
  type PairingChallenge,
} from "./deviceProtocol";
import { TrustedDeviceStore } from "./trustedDeviceStore";
import { validatePublicIdentity, type LocalDeviceIdentity, type PublicDeviceIdentity } from "./deviceTypes";

export type PairingState = "idle" | "waiting" | "connecting" | "verifying" | "confirming" | "paired" | "aborted" | "failed";

export interface PairingSnapshot {
  pairingId: string;
  role: "host" | "joiner";
  state: PairingState;
  expiresAt: number;
  remoteIdentity: PublicDeviceIdentity | null;
  verificationCode: string | null;
  localConfirmed: boolean;
  remoteConfirmed: boolean;
  error: string | null;
}

export interface PairingSessionOptions {
  pairingId: string;
  role: "host" | "joiner";
  identity: LocalDeviceIdentity;
  expiresAt: number;
  signalingUrl?: string;
  trustedDevices?: TrustedDeviceStore;
  onPaired?: (remote: PublicDeviceIdentity) => void;
}

type Listener = (snapshot: PairingSnapshot) => void;

export class PairingSession {
  private readonly signaling = new SignalingClient();
  private readonly peer: PeerConnectionClient;
  private readonly listeners = new Set<Listener>();
  private readonly replayGuard = new DeviceMessageReplayGuard();
  private readonly trustedDevices: TrustedDeviceStore;
  private readonly localNonce = randomNonce();
  private readonly signalCleanups: Array<() => void> = [];
  private controlChannel: RTCDataChannel | null = null;
  private remoteNonce: string | null = null;
  private outgoingChallenge: PairingChallenge | null = null;
  private localSignatureVerified = false;
  private remoteSignatureVerified = false;
  private started = false;
  private disposed = false;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private messageQueue = Promise.resolve();
  private snapshot: PairingSnapshot;

  constructor(private readonly options: PairingSessionOptions) {
    this.trustedDevices = options.trustedDevices ?? new TrustedDeviceStore();
    this.snapshot = {
      pairingId: options.pairingId,
      role: options.role,
      state: "idle",
      expiresAt: options.expiresAt,
      remoteIdentity: null,
      verificationCode: null,
      localConfirmed: false,
      remoteConfirmed: false,
      error: null,
    };
    const role: PeerRole = options.role === "host" ? "sender" : "receiver";
    this.peer = new PeerConnectionClient(role, {
      onCandidate: (candidate) => this.signaling.sendCandidate(candidate),
      onDataChannel: (channel) => this.attachChannel(channel),
      onDataChannelOpen: (channel) => this.handleChannelOpen(channel),
      onState: () => {},
      onError: (error) => this.fail(error.message),
      onIceRestartNeeded: () => {},
    });
    this.signalCleanups.push(
      this.signaling.subscribeToMessages((message) => {
        this.messageQueue = this.messageQueue.then(() => this.handleSignal(message)).catch((reason) => this.fail(errorMessage(reason)));
      }),
      this.signaling.subscribeToErrors((error) => this.fail(error.message)),
    );
  }

  getSnapshot(): PairingSnapshot { return this.snapshot; }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  async start(): Promise<void> {
    if (this.started || this.disposed) return;
    this.started = true;
    const remaining = this.options.expiresAt - Date.now();
    if (remaining <= 0) return this.fail("This pairing session has expired.");
    this.expiryTimer = setTimeout(() => this.abort("Pairing session expired."), remaining);
    this.publish({ state: "waiting", error: null });
    try {
      this.peer.prepare();
      await this.signaling.connect(this.options.signalingUrl ?? DEFAULT_SIGNALING_URL);
      this.signaling.join(
        this.options.pairingId,
        this.options.identity.deviceId,
        this.options.role === "host" ? { expiresAt: this.options.expiresAt, oneTime: true } : {},
      );
    } catch (reason) {
      this.fail(errorMessage(reason));
    }
  }

  async confirmMatches(matches: boolean): Promise<void> {
    if (!matches) {
      this.send("pairingAbort", { reason: "Verification code did not match." });
      this.abort("Pairing aborted because the verification codes did not match.");
      return;
    }
    if (!this.snapshot.verificationCode || !this.snapshot.remoteIdentity || !this.localSignatureVerified || !this.remoteSignatureVerified) {
      throw new Error("Cryptographic pairing verification has not completed.");
    }
    this.publish({ localConfirmed: true, state: "confirming" });
    this.send("pairingConfirm", { deviceId: this.options.identity.deviceId, accepted: true });
    await this.finishIfConfirmed();
  }

  abort(reason = "Pairing cancelled."): void {
    if (["paired", "aborted", "failed"].includes(this.snapshot.state)) return;
    this.publish({ state: "aborted", error: reason });
    this.disposeTransport();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeTransport();
    this.listeners.clear();
  }

  private async handleSignal(message: IncomingSignalingMessage): Promise<void> {
    if (this.disposed) return;
    switch (message.type) {
      case "peerConnected": {
        this.publish({ state: "connecting" });
        if (this.options.role === "host") {
          const offer = await this.peer.createOffer();
          if (offer) this.signaling.sendOffer(offer);
        }
        return;
      }
      case "offer": {
        if (this.options.role !== "joiner") return;
        this.publish({ state: "connecting" });
        const answer = await this.peer.receiveOffer(message.payload.sdp);
        if (answer) this.signaling.sendAnswer(answer);
        return;
      }
      case "answer":
        if (this.options.role === "host") await this.peer.receiveAnswer(message.payload.sdp);
        return;
      case "candidate":
        await this.peer.addIceCandidate(message.payload);
        return;
      case "peerDisconnected":
        if (this.snapshot.state !== "paired") this.fail("The other device disconnected during pairing.");
        return;
      case "error":
        this.fail(message.payload.message);
    }
  }

  private attachChannel(channel: RTCDataChannel): void {
    if (channel.label !== TRANSFER_CHANNEL_LABELS.control || this.controlChannel) return;
    this.controlChannel = channel;
    channel.addEventListener("message", this.handleControlMessage);
  }

  private handleChannelOpen(channel: RTCDataChannel): void {
    if (channel.label !== TRANSFER_CHANNEL_LABELS.control) return;
    this.attachChannel(channel);
    this.publish({ state: "verifying" });
    this.send(this.options.role === "host" ? "deviceHello" : "pairingRequest", {
      identity: publicIdentity(this.options.identity),
      nonce: this.localNonce,
    });
  }

  private readonly handleControlMessage = (event: MessageEvent): void => {
    if (typeof event.data !== "string") return this.fail("Pairing control messages must be text.");
    this.messageQueue = this.messageQueue
      .then(() => this.handleDeviceMessage(parseDeviceEnvelope(event.data, this.options.pairingId, {
        expiresAt: this.options.expiresAt,
        replayGuard: this.replayGuard,
      })))
      .catch((reason) => this.fail(errorMessage(reason)));
  };

  private async handleDeviceMessage(message: DeviceControlEnvelope): Promise<void> {
    if (message.pairingId && message.pairingId !== this.options.pairingId) throw new Error("Pairing message is bound to another session.");
    if (message.type === "deviceHello" || message.type === "pairingRequest") {
      const remoteIdentity = validatePublicIdentity(message.payload.identity);
      if (remoteIdentity.deviceId === this.options.identity.deviceId) throw new Error("Cannot pair a device with itself.");
      this.remoteNonce = String(message.payload.nonce);
      this.publish({ remoteIdentity, state: "verifying" });
      this.outgoingChallenge = createPairingChallenge(
        this.options.pairingId,
        remoteIdentity,
        publicIdentity(this.options.identity),
      );
      this.send("pairingChallenge", {
        challengeId: this.outgoingChallenge.challengeId,
        nonce: this.outgoingChallenge.nonce,
        signerDeviceId: remoteIdentity.deviceId,
        verifierDeviceId: this.options.identity.deviceId,
      });
      return;
    }
    const remote = this.snapshot.remoteIdentity;
    if (!remote) throw new Error("Pairing peer sent a message before identifying itself.");
    if (message.type === "pairingChallenge") {
      if (message.payload.signerDeviceId !== this.options.identity.deviceId || message.payload.verifierDeviceId !== remote.deviceId) {
        throw new Error("Pairing challenge device binding is invalid.");
      }
      const challenge: PairingChallenge = {
        pairingId: this.options.pairingId,
        challengeId: String(message.payload.challengeId),
        nonce: String(message.payload.nonce),
        signer: publicIdentity(this.options.identity),
        verifier: remote,
      };
      this.send("pairingSignature", {
        challengeId: challenge.challengeId,
        signature: await signPairingChallenge(this.options.identity, challenge),
      });
      this.remoteSignatureVerified = true;
      return;
    }
    if (message.type === "pairingSignature") {
      if (!this.outgoingChallenge || message.payload.challengeId !== this.outgoingChallenge.challengeId) {
        throw new Error("Pairing signature does not match the active challenge.");
      }
      if (!await verifyPairingChallenge(this.outgoingChallenge, String(message.payload.signature))) {
        throw new Error("Pairing signature verification failed.");
      }
      this.localSignatureVerified = true;
      this.send("deviceVerified", { deviceId: this.options.identity.deviceId, accepted: true });
      await this.publishVerificationCodeIfReady();
      return;
    }
    if (message.type === "deviceVerified") {
      if (message.payload.deviceId !== remote.deviceId || message.payload.accepted !== true) throw new Error("Peer rejected device verification.");
      this.remoteSignatureVerified = true;
      await this.publishVerificationCodeIfReady();
      return;
    }
    if (message.type === "pairingConfirm") {
      if (message.payload.deviceId !== remote.deviceId || message.payload.accepted !== true) throw new Error("Peer pairing confirmation is invalid.");
      this.publish({ remoteConfirmed: true });
      await this.finishIfConfirmed();
      return;
    }
    if (message.type === "pairingAbort") this.abort(String(message.payload.reason));
  }

  private async publishVerificationCodeIfReady(): Promise<void> {
    const remote = this.snapshot.remoteIdentity;
    if (!remote || !this.remoteNonce || !this.localSignatureVerified || !this.remoteSignatureVerified) return;
    const verificationCode = await derivePairingVerificationCode(
      this.options.pairingId,
      publicIdentity(this.options.identity),
      remote,
      this.localNonce,
      this.remoteNonce,
    );
    this.publish({ verificationCode, state: "confirming" });
  }

  private async finishIfConfirmed(): Promise<void> {
    const remote = this.snapshot.remoteIdentity;
    if (!remote || !this.snapshot.localConfirmed || !this.snapshot.remoteConfirmed || this.snapshot.state === "paired") return;
    await this.trustedDevices.add(remote);
    this.publish({ state: "paired", error: null });
    try { this.signaling.completeSession(); } catch {}
    this.options.onPaired?.(remote);
    this.disposeTransport();
  }

  private send(type: DeviceControlEnvelope["type"], payload: Record<string, unknown>): void {
    if (!this.controlChannel || this.controlChannel.readyState !== "open") throw new Error("Pairing control channel is not open.");
    this.controlChannel.send(JSON.stringify(createDeviceEnvelope(type, this.options.pairingId, payload, this.options.pairingId)));
  }

  private fail(message: string): void {
    if (["paired", "aborted", "failed"].includes(this.snapshot.state)) return;
    this.publish({ state: "failed", error: message });
    this.disposeTransport();
  }

  private publish(update: Partial<PairingSnapshot>): void {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...update };
    this.listeners.forEach((listener) => listener(this.snapshot));
  }

  private disposeTransport(): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    if (this.controlChannel) this.controlChannel.removeEventListener("message", this.handleControlMessage);
    this.controlChannel = null;
    this.peer.close();
    this.signaling.disconnect();
    this.signalCleanups.splice(0).forEach((cleanup) => cleanup());
  }
}

function errorMessage(reason: unknown): string {
  return reason instanceof SessionError || reason instanceof Error ? reason.message : "Pairing failed.";
}
