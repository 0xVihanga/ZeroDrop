import { DeviceIdentityStore, publicIdentity, randomNonce } from "./deviceIdentity";
import {
  createDeviceEnvelope,
  createPairingChallenge,
  derivePairingVerificationCode,
  signSessionAuthChallenge,
  verifySessionAuthChallenge,
  type DeviceControlEnvelope,
  type PairingChallenge,
} from "./deviceProtocol";
import { TrustedDeviceStore } from "./trustedDeviceStore";
import {
  publicKeysEqual,
  validatePublicIdentity,
  type DeviceTrustState,
  type LocalDeviceIdentity,
  type PublicDeviceIdentity,
  type TrustedDeviceRecord,
} from "./deviceTypes";

export interface SessionDeviceAuthSnapshot {
  trustState: DeviceTrustState;
  peerIdentity: PublicDeviceIdentity | null;
  verificationCode: string | null;
  verificationConfirmed: boolean;
  autoAccept: boolean;
}

export interface SessionDeviceAuthenticatorOptions {
  sessionId: string;
  send: (message: DeviceControlEnvelope) => void;
  identityStore?: DeviceIdentityStore;
  trustedDevices?: TrustedDeviceStore;
  onUpdate?: (snapshot: SessionDeviceAuthSnapshot) => void;
}

export class SessionDeviceAuthenticator {
  private readonly identityStore: DeviceIdentityStore;
  private readonly trustedDevices: TrustedDeviceStore;
  private localIdentity: LocalDeviceIdentity | null = null;
  private localNonce = randomNonce();
  private remoteNonce: string | null = null;
  private trustedRecord: TrustedDeviceRecord | null = null;
  private outgoingChallenge: PairingChallenge | null = null;
  private startPromise: Promise<void> | null = null;
  private readyResolve!: (snapshot: SessionDeviceAuthSnapshot) => void;
  private readyReject!: (reason: unknown) => void;
  private confirmationResolve: (() => void) | null = null;
  private confirmationReject: ((reason: unknown) => void) | null = null;
  private readySettled = false;
  private snapshot: SessionDeviceAuthSnapshot = {
    trustState: "untrusted",
    peerIdentity: null,
    verificationCode: null,
    verificationConfirmed: false,
    autoAccept: false,
  };
  private readonly ready = new Promise<SessionDeviceAuthSnapshot>((resolve, reject) => {
    this.readyResolve = resolve;
    this.readyReject = reject;
  });

  constructor(private readonly options: SessionDeviceAuthenticatorOptions) {
    this.identityStore = options.identityStore ?? new DeviceIdentityStore();
    this.trustedDevices = options.trustedDevices ?? new TrustedDeviceStore();
  }

  getSnapshot(): SessionDeviceAuthSnapshot { return this.snapshot; }
  whenReady(): Promise<SessionDeviceAuthSnapshot> { return this.ready; }

  start(): Promise<void> {
    this.startPromise ??= this.initialize();
    return this.startPromise;
  }

  private async initialize(): Promise<void> {
    this.localIdentity = await this.identityStore.getOrCreate();
    this.send("deviceHello", { identity: publicIdentity(this.localIdentity), nonce: this.localNonce });
  }

  async handle(message: DeviceControlEnvelope): Promise<void> {
    await this.start();
    if (!this.localIdentity) throw new Error("Local device identity is not ready.");
    if (message.type === "deviceHello") {
      const peerIdentity = validatePublicIdentity(message.payload.identity);
      this.remoteNonce = String(message.payload.nonce);
      const trusted = await this.trustedDevices.get(peerIdentity.deviceId);
      if (trusted && !publicKeysEqual(trusted.publicKey, peerIdentity.publicKey)) {
        this.publish({ trustState: "identityChanged", peerIdentity, autoAccept: false });
        this.rejectReady(new Error("Device identity changed. Remove old trust and pair again before transferring."));
        this.send("deviceVerified", { deviceId: this.localIdentity.deviceId, accepted: false });
        return;
      }
      this.trustedRecord = trusted ?? null;
      this.publish({ trustState: trusted ? "trusted" : "untrusted", peerIdentity, autoAccept: false });
      if (!trusted) {
        const verificationCode = await derivePairingVerificationCode(
          this.options.sessionId,
          publicIdentity(this.localIdentity),
          peerIdentity,
          this.localNonce,
          this.remoteNonce,
        );
        this.publish({ verificationCode });
        this.resolveReady();
        return;
      }
      this.outgoingChallenge = createPairingChallenge(
        this.options.sessionId,
        peerIdentity,
        publicIdentity(this.localIdentity),
      );
      this.send("deviceAuthChallenge", {
        challengeId: this.outgoingChallenge.challengeId,
        nonce: this.outgoingChallenge.nonce,
        signerDeviceId: peerIdentity.deviceId,
        verifierDeviceId: this.localIdentity.deviceId,
      });
      return;
    }

    const peer = this.snapshot.peerIdentity;
    if (!peer) throw new Error("Peer sent device authentication before deviceHello.");
    if (message.type === "deviceAuthChallenge") {
      if (message.payload.signerDeviceId !== this.localIdentity.deviceId || message.payload.verifierDeviceId !== peer.deviceId) {
        throw new Error("Device authentication challenge binding is invalid.");
      }
      const challenge: PairingChallenge = {
        pairingId: this.options.sessionId,
        challengeId: String(message.payload.challengeId),
        nonce: String(message.payload.nonce),
        signer: publicIdentity(this.localIdentity),
        verifier: peer,
      };
      this.send("deviceAuthSignature", {
        challengeId: challenge.challengeId,
        signature: await signSessionAuthChallenge(this.localIdentity, challenge),
      });
      return;
    }
    if (message.type === "deviceAuthSignature") {
      if (!this.outgoingChallenge || message.payload.challengeId !== this.outgoingChallenge.challengeId || !this.trustedRecord) {
        throw new Error("Unexpected device authentication signature.");
      }
      if (!await verifySessionAuthChallenge(this.outgoingChallenge, String(message.payload.signature))) {
        this.publish({ trustState: "verificationFailed", autoAccept: false });
        this.rejectReady(new Error("Trusted-device signature verification failed."));
        return;
      }
      await this.trustedDevices.update(peer.deviceId, { lastSeenAt: Date.now() });
      this.publish({
        trustState: "verified",
        verificationConfirmed: true,
        autoAccept: this.trustedRecord.autoAccept,
      });
      this.send("deviceVerified", { deviceId: this.localIdentity.deviceId, accepted: true });
      this.resolveReady();
      return;
    }
    if (message.type === "deviceVerified" && message.payload.accepted === false) {
      this.publish({ trustState: "verificationFailed", autoAccept: false });
      this.rejectReady(new Error("Peer rejected device authentication."));
    }
  }

  async confirmVerification(matches: boolean): Promise<void> {
    if (this.snapshot.trustState !== "untrusted" || !this.snapshot.verificationCode) return;
    if (!matches) {
      this.publish({ trustState: "verificationFailed", verificationConfirmed: false });
      this.confirmationReject?.(new Error("Device verification code did not match."));
      this.confirmationResolve = null;
      this.confirmationReject = null;
      return;
    }
    this.publish({ verificationConfirmed: true });
    this.confirmationResolve?.();
    this.confirmationResolve = null;
    this.confirmationReject = null;
  }

  async waitForUserConfirmation(): Promise<void> {
    await this.ready;
    if (this.snapshot.trustState !== "untrusted" || this.snapshot.verificationConfirmed) return;
    await new Promise<void>((resolve, reject) => {
      this.confirmationResolve = resolve;
      this.confirmationReject = reject;
    });
  }

  private send(type: DeviceControlEnvelope["type"], payload: Record<string, unknown>): void {
    this.options.send(createDeviceEnvelope(type, this.options.sessionId, payload));
  }

  private publish(update: Partial<SessionDeviceAuthSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...update };
    this.options.onUpdate?.(this.snapshot);
  }

  private resolveReady(): void {
    if (this.readySettled) return;
    this.readySettled = true;
    this.readyResolve(this.snapshot);
  }

  private rejectReady(reason: unknown): void {
    if (this.readySettled) return;
    this.readySettled = true;
    this.readyReject(reason);
  }
}
