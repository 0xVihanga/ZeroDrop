import { SessionError } from "../errors";
import { developmentLog } from "../logger";
import { IceCandidateQueue } from "./iceQueue";
import { transitionRtc, type RtcState } from "./rtcState";
import {
  deriveConnectionQuality,
  type ConnectionQualitySnapshot,
  type SafeStatsRecord,
} from "./connectionQuality";
import {
  TRANSFER_CHANNEL_LABELS,
  transferChannelRole,
} from "../transfer/dataChannels";

export type PeerRole = "sender" | "receiver";

export interface PeerConnectionEvents {
  onCandidate: (candidate: RTCIceCandidateInit) => void;
  onDataChannel: (channel: RTCDataChannel) => void;
  onDataChannelOpen: (channel: RTCDataChannel) => void;
  onState: (state: RtcState) => void;
  onError: (error: SessionError) => void;
  onIceRestartNeeded: () => void;
  onQuality?: (quality: ConnectionQualitySnapshot) => void;
  onMaxMessageSize?: (bytes: number) => void;
}

export interface PeerConnectionClientOptions {
  configuration?: RTCConfiguration;
  factory?: (configuration: RTCConfiguration) => RTCPeerConnection;
  connectionTimeoutMs?: number;
  disconnectionGraceMs?: number;
}

const DEFAULT_CONNECTION_TIMEOUT_MS = 60_000;
const DEFAULT_DISCONNECTION_GRACE_MS = 3_000;

function connectionTimeoutFromEnvironment(): number {
  const configured = Number(process.env.NEXT_PUBLIC_RTC_CONNECTION_TIMEOUT_MS);
  return Number.isSafeInteger(configured) && configured >= 10_000
    ? configured
    : DEFAULT_CONNECTION_TIMEOUT_MS;
}

function commaSeparated(value: string | undefined): string[] {
  return value?.split(",").map((item) => item.trim()).filter(Boolean) ?? [];
}

export function rtcConfigurationFromEnvironment(): RTCConfiguration {
  const stunUrls = commaSeparated(process.env.NEXT_PUBLIC_STUN_URLS);
  const iceServers: RTCIceServer[] = [
    { urls: stunUrls.length > 0 ? stunUrls : ["stun:stun.l.google.com:19302"] },
  ];
  const turnUrls = [...new Set([
    ...commaSeparated(process.env.NEXT_PUBLIC_TURN_URLS),
    ...commaSeparated(process.env.NEXT_PUBLIC_TURN_URL),
  ])];
  if (turnUrls.length > 0) {
    const username = process.env.NEXT_PUBLIC_TURN_USERNAME?.trim();
    const credential = process.env.NEXT_PUBLIC_TURN_CREDENTIAL?.trim();
    iceServers.push({
      urls: turnUrls,
      ...(username ? { username } : {}),
      ...(credential ? { credential } : {}),
    });
  }
  return {
    iceServers,
    // Standards-defined ICE prioritization considers direct candidates first and
    // keeps configured TURN servers available as a relay fallback.
    iceTransportPolicy: "all",
  };
}

function candidateType(candidate: RTCIceCandidate | RTCIceCandidateInit): string {
  if ("type" in candidate && typeof candidate.type === "string") return candidate.type;
  return candidate.candidate?.match(/(?:^|\s)typ\s+(host|srflx|prflx|relay)(?:\s|$)/)?.[1]
    ?? "unknown";
}

function candidateAddressKind(candidate: RTCIceCandidate): string {
  if (candidate.address?.endsWith(".local")) return "mdns";
  if (candidate.address) return "ip";
  return candidate.candidate.includes(".local") ? "mdns" : "unavailable";
}

function iceServerSchemes(configuration: RTCConfiguration): string {
  return (configuration.iceServers ?? [])
    .flatMap((server) => typeof server.urls === "string" ? [server.urls] : server.urls)
    .map((url) => url.split(":", 1)[0]?.toLowerCase() || "unknown")
    .join(",");
}

export class PeerConnectionClient {
  private readonly role: PeerRole;
  private readonly events: PeerConnectionEvents;
  private readonly configuration: RTCConfiguration;
  private readonly factory: (configuration: RTCConfiguration) => RTCPeerConnection;
  private readonly connectionTimeoutMs: number;
  private readonly disconnectionGraceMs: number;
  private readonly iceQueue = new IceCandidateQueue();
  private connection: RTCPeerConnection | null = null;
  private readonly channels = new Map<string, RTCDataChannel>();
  private state: RtcState = "idle";
  private initialOfferCreated = false;
  private iceRestartUsed = false;
  private answeredOffers: string[] = [];
  private acceptedAnswer: string | null = null;
  private closed = false;
  private readonly createdAt = Date.now();
  private readonly generatedCandidateTypes = new Map<string, number>();
  private connectionTimer: ReturnType<typeof setTimeout> | null = null;
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private qualityTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    role: PeerRole,
    events: PeerConnectionEvents,
    options: PeerConnectionClientOptions = {},
  ) {
    this.role = role;
    this.events = events;
    this.configuration = options.configuration ?? rtcConfigurationFromEnvironment();
    this.factory = options.factory ?? ((configuration) => new RTCPeerConnection(configuration));
    this.connectionTimeoutMs = options.connectionTimeoutMs ?? connectionTimeoutFromEnvironment();
    this.disconnectionGraceMs = options.disconnectionGraceMs ?? DEFAULT_DISCONNECTION_GRACE_MS;
  }

  getState(): RtcState {
    return this.state;
  }

  prepare(): void {
    if (this.connection || this.closed) return;
    this.publishState("preparing");
    const peerConnectionPrototype = globalThis.RTCPeerConnection?.prototype;
    const iceCandidatePrototype = globalThis.RTCIceCandidate?.prototype;
    developmentLog("rtc.capabilities", {
      role: this.role,
      secureContext: globalThis.isSecureContext,
      peerConnection: typeof globalThis.RTCPeerConnection === "function",
      dataChannel: typeof peerConnectionPrototype?.createDataChannel === "function",
      restartIce: typeof peerConnectionPrototype?.restartIce === "function",
      getStats: typeof peerConnectionPrototype?.getStats === "function",
      sctp: Boolean(peerConnectionPrototype && "sctp" in peerConnectionPrototype),
      candidateType: Boolean(iceCandidatePrototype && "type" in iceCandidatePrototype),
      candidateAddress: Boolean(iceCandidatePrototype && "address" in iceCandidatePrototype),
      configuredIceServerSchemes: iceServerSchemes(this.configuration),
      configuredIceTransportPolicy: this.configuration.iceTransportPolicy ?? "all",
    });
    const connection = this.factory(this.configuration);
    this.connection = connection;

    connection.addEventListener("icecandidate", this.handleIceCandidate);
    connection.addEventListener("datachannel", this.handleDataChannel);
    connection.addEventListener("signalingstatechange", this.handleSignalingState);
    connection.addEventListener("icegatheringstatechange", this.handleIceGatheringState);
    connection.addEventListener("connectionstatechange", this.handleConnectionState);
    connection.addEventListener("iceconnectionstatechange", this.handleIceState);

    if (this.role === "sender") {
      for (const label of Object.values(TRANSFER_CHANNEL_LABELS)) {
        this.attachChannel(connection.createDataChannel(label, { ordered: true }));
      }
    }
    this.logRuntimeState("rtc.prepared", {
      canTrickleIceCandidates: connection.canTrickleIceCandidates,
      effectiveIceServerSchemes: iceServerSchemes(connection.getConfiguration()),
      effectiveIceTransportPolicy: connection.getConfiguration().iceTransportPolicy ?? "all",
    });
    this.publishState("waitingForPeer");
  }

  async createOffer(iceRestart = false): Promise<string | null> {
    const connection = this.requireConnection();
    if (this.role !== "sender") return null;
    if (!iceRestart && this.initialOfferCreated) return null;
    if (iceRestart && this.iceRestartUsed) return null;

    if (iceRestart) {
      this.iceRestartUsed = true;
      connection.restartIce();
    } else {
      this.initialOfferCreated = true;
    }
    this.publishState("creatingOffer");
    const offer = await connection.createOffer(iceRestart ? { iceRestart: true } : undefined);
    if (!offer.sdp) throw new Error("Browser created an empty SDP offer.");
    await connection.setLocalDescription(offer);
    this.logRuntimeState("rtc.local-description.set", { descriptionType: offer.type });
    this.publishState("offerSent");
    developmentLog("rtc.offer.created", { role: this.role, iceRestart });
    return offer.sdp;
  }

  async receiveOffer(sdp: string): Promise<string | null> {
    const connection = this.requireConnection();
    if (this.role !== "receiver") return null;
    if (this.answeredOffers.includes(sdp)) return null;
    if (this.answeredOffers.length >= 2) return null;
    if (connection.signalingState !== "stable") return null;

    this.answeredOffers.push(sdp);
    this.publishState("receivingOffer");
    await connection.setRemoteDescription({ type: "offer", sdp });
    this.logRuntimeState("rtc.remote-description.set", { descriptionType: "offer" });
    await this.flushIce();
    this.publishState("creatingAnswer");
    const answer = await connection.createAnswer();
    if (!answer.sdp) throw new Error("Browser created an empty SDP answer.");
    await connection.setLocalDescription(answer);
    this.logRuntimeState("rtc.local-description.set", { descriptionType: answer.type });
    this.publishState("answerSent");
    developmentLog("rtc.answer.created", { role: this.role });
    return answer.sdp;
  }

  async receiveAnswer(sdp: string): Promise<void> {
    const connection = this.requireConnection();
    if (this.role !== "sender" || this.acceptedAnswer === sdp) return;
    if (connection.signalingState !== "have-local-offer") return;
    this.acceptedAnswer = sdp;
    await connection.setRemoteDescription({ type: "answer", sdp });
    this.logRuntimeState("rtc.remote-description.set", { descriptionType: "answer" });
    await this.flushIce();
    this.publishState("connecting");
    this.startConnectionTimer();
    developmentLog("rtc.answer.received", { role: this.role });
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    const connection = this.requireConnection();
    if (!candidate.candidate) return;
    if (!this.iceQueue.add(candidate)) {
      developmentLog("rtc.ice.duplicate-candidate.rejected", { role: this.role });
      return;
    }
    if (!connection.remoteDescription) {
      developmentLog("rtc.ice.queued", { role: this.role, queued: this.iceQueue.size });
      return;
    }
    await this.flushIce();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearConnectionTimer();
    this.clearRecoveryTimer();
    this.stopQualityMonitoring();
    this.iceQueue.clear();
    for (const channel of this.channels.values()) {
      channel.removeEventListener("open", this.handleChannelOpen);
      channel.removeEventListener("close", this.handleChannelClose);
      channel.removeEventListener("error", this.handleChannelError);
      if (channel.readyState !== "closed") channel.close();
    }
    this.channels.clear();
    const connection = this.connection;
    this.connection = null;
    if (connection) {
      connection.removeEventListener("icecandidate", this.handleIceCandidate);
      connection.removeEventListener("datachannel", this.handleDataChannel);
      connection.removeEventListener("signalingstatechange", this.handleSignalingState);
      connection.removeEventListener("icegatheringstatechange", this.handleIceGatheringState);
      connection.removeEventListener("connectionstatechange", this.handleConnectionState);
      connection.removeEventListener("iceconnectionstatechange", this.handleIceState);
      connection.close();
    }
    this.publishState("closed");
  }

  private async flushIce(): Promise<void> {
    this.requireConnection();
    await this.iceQueue.flush((candidate) => this.addRemoteIceCandidate(candidate));
  }

  private async addRemoteIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    const connection = this.requireConnection();
    const fields = {
      candidateType: candidateType(candidate),
      hasSdpMid: typeof candidate.sdpMid === "string",
      hasSdpMLineIndex: typeof candidate.sdpMLineIndex === "number",
    };
    try {
      await connection.addIceCandidate(candidate);
      this.logRuntimeState("rtc.ice.remote-candidate.accepted", fields);
    } catch (reason) {
      this.logRuntimeState("rtc.ice.remote-candidate.rejected", {
        ...fields,
        errorName: reason instanceof DOMException ? reason.name : "Error",
        errorMessage: reason instanceof Error ? reason.message : String(reason),
      });
      throw reason;
    }
  }

  private attachChannel(channel: RTCDataChannel): void {
    if (!transferChannelRole(channel.label) || this.channels.has(channel.label)) {
      channel.close();
      this.events.onError(
        new SessionError("DATA_CHANNEL_FAILED", "An unknown or duplicate transfer channel was rejected."),
      );
      return;
    }
    this.channels.set(channel.label, channel);
    channel.binaryType = "arraybuffer";
    channel.addEventListener("open", this.handleChannelOpen);
    channel.addEventListener("close", this.handleChannelClose);
    channel.addEventListener("error", this.handleChannelError);
    this.logRuntimeState("rtc.datachannel.attached", { channelRole: transferChannelRole(channel.label) });
    this.events.onDataChannel(channel);
  }

  private readonly handleIceCandidate = (event: RTCPeerConnectionIceEvent): void => {
    if (this.closed) return;
    if (!event.candidate) {
      this.logRuntimeState("rtc.ice.gathering.complete", {
        generatedCandidateTypes: [...this.generatedCandidateTypes.entries()]
          .map(([type, count]) => `${type}:${count}`)
          .join(","),
      });
      return;
    }
    const type = candidateType(event.candidate);
    this.generatedCandidateTypes.set(type, (this.generatedCandidateTypes.get(type) ?? 0) + 1);
    this.logRuntimeState("rtc.ice.local-candidate", {
      candidateType: type,
      addressKind: candidateAddressKind(event.candidate),
      protocol: event.candidate.protocol ?? "unavailable",
      hasSdpMid: typeof event.candidate.sdpMid === "string",
      hasSdpMLineIndex: typeof event.candidate.sdpMLineIndex === "number",
    });
    this.events.onCandidate(event.candidate.toJSON());
  };

  private readonly handleDataChannel = (event: RTCDataChannelEvent): void => {
    if (this.role === "receiver" && !this.closed) this.attachChannel(event.channel);
    else event.channel.close();
  };

  private readonly handleSignalingState = (): void => {
    this.logRuntimeState("rtc.signaling.state");
  };

  private readonly handleIceGatheringState = (): void => {
    this.logRuntimeState("rtc.ice.gathering.state");
  };

  private readonly handleConnectionState = (): void => {
    const state = this.connection?.connectionState;
    if (!state || this.closed) return;
    this.logRuntimeState("rtc.connection.state");
    if (state === "connecting" || state === "new") this.publishState("connecting");
    if (state === "connected") {
      this.clearConnectionTimer();
      this.clearRecoveryTimer();
      this.publishState("connected");
      this.startQualityMonitoring();
      const maxMessageSize = this.connection?.sctp?.maxMessageSize;
      if (typeof maxMessageSize === "number" && maxMessageSize > 0) {
        this.events.onMaxMessageSize?.(maxMessageSize);
      }
      developmentLog("rtc.connected", { role: this.role });
      void this.logSelectedCandidatePair();
    }
    if (state === "disconnected") {
      this.stopQualityMonitoring();
      this.publishState("disconnected");
      this.startRecoveryTimer();
    }
    if (state === "failed") {
      this.stopQualityMonitoring();
      this.clearConnectionTimer();
      this.clearRecoveryTimer();
      this.restartOrFail("The peer-to-peer connection failed.");
    }
    if (state === "closed") this.publishState("closed");
  };

  private readonly handleIceState = (): void => {
    this.logRuntimeState("rtc.ice.connection.state");
  };

  private readonly handleChannelOpen = (event: Event): void => {
    const channel = event.currentTarget as RTCDataChannel | null;
    if (!channel || this.channels.get(channel.label) !== channel || this.closed) return;
    this.logRuntimeState("rtc.datachannel.open", { channelRole: transferChannelRole(channel.label) });
    this.events.onDataChannelOpen(channel);
  };

  private readonly handleChannelClose = (): void => {
    this.logRuntimeState("rtc.datachannel.close");
    if (!this.closed && this.state !== "closed") {
      this.events.onError(
        new SessionError("DATA_CHANNEL_FAILED", "The transfer channel closed unexpectedly."),
      );
    }
  };

  private readonly handleChannelError = (): void => {
    this.logRuntimeState("rtc.datachannel.error");
    if (!this.closed) {
      this.events.onError(
        new SessionError("DATA_CHANNEL_FAILED", "The transfer channel encountered an error."),
      );
    }
  };

  private requireConnection(): RTCPeerConnection {
    if (!this.connection || this.closed) {
      throw new SessionError("RTC_NEGOTIATION_FAILED", "Peer connection is not available.");
    }
    return this.connection;
  }

  private publishState(next: RtcState): void {
    const transitioned = transitionRtc(this.state, next);
    if (transitioned === this.state) return;
    this.state = transitioned;
    this.events.onState(this.state);
  }

  private startConnectionTimer(): void {
    if (this.role !== "sender" || this.connectionTimer || this.closed) return;
    this.connectionTimer = setTimeout(() => {
      this.connectionTimer = null;
      this.logRuntimeState("rtc.connection.timeout");
      this.restartOrFail("A direct or relayed peer-to-peer path could not be established in time.");
    }, this.connectionTimeoutMs);
  }

  private clearConnectionTimer(): void {
    if (this.connectionTimer) clearTimeout(this.connectionTimer);
    this.connectionTimer = null;
  }

  private startRecoveryTimer(): void {
    if (this.recoveryTimer || this.closed) return;
    const timeoutMs = this.role === "sender"
      ? this.disconnectionGraceMs
      : this.connectionTimeoutMs;
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null;
      if (this.closed || this.state !== "disconnected") return;
      if (this.role === "sender") {
        this.restartOrFail("The peer-to-peer connection did not recover.");
      } else {
        this.publishState("failed");
        this.events.onError(
          new SessionError("ICE_FAILED", "The peer-to-peer connection did not recover."),
        );
      }
    }, timeoutMs);
  }

  private clearRecoveryTimer(): void {
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = null;
  }

  private startQualityMonitoring(): void {
    if (!this.events.onQuality || this.qualityTimer || this.closed) return;
    void this.sampleConnectionQuality();
    this.qualityTimer = setInterval(() => {
      void this.sampleConnectionQuality();
    }, 2_000);
  }

  private stopQualityMonitoring(): void {
    if (this.qualityTimer) clearInterval(this.qualityTimer);
    this.qualityTimer = null;
  }

  private async sampleConnectionQuality(): Promise<void> {
    const connection = this.connection;
    if (!connection || this.closed || !this.events.onQuality) return;
    try {
      const report = await connection.getStats();
      const stats: SafeStatsRecord[] = [];
      report.forEach((stat) => stats.push(stat as SafeStatsRecord));
      this.events.onQuality(deriveConnectionQuality(stats));
    } catch (reason) {
      developmentLog("rtc.quality.sample_failed", {
        role: this.role,
        message: reason instanceof Error ? reason.message : "unknown error",
      });
    }
  }

  private restartOrFail(message: string): void {
    if (this.role === "sender" && !this.iceRestartUsed) {
      this.events.onIceRestartNeeded();
      return;
    }
    if (this.role === "receiver" && this.answeredOffers.length < 2) {
      this.publishState("disconnected");
      return;
    }
    this.publishState("failed");
    this.events.onError(new SessionError("ICE_FAILED", message));
  }

  private async logSelectedCandidatePair(): Promise<void> {
    const connection = this.connection;
    if (!connection || this.closed) return;
    try {
      const report = await connection.getStats();
      let pair: RTCStats | undefined;
      report.forEach((stat) => {
        if (stat.type === "transport" && typeof stat.selectedCandidatePairId === "string") {
          pair = report.get(stat.selectedCandidatePairId);
        }
      });
      if (!pair) {
        report.forEach((stat) => {
          if (stat.type === "candidate-pair" && stat.state === "succeeded" && stat.nominated) pair = stat;
        });
      }
      const pairDetails = pair as (RTCStats & {
        localCandidateId?: unknown;
        remoteCandidateId?: unknown;
      }) | undefined;
      const local = pairDetails && typeof pairDetails.localCandidateId === "string"
        ? report.get(pairDetails.localCandidateId)
        : undefined;
      const remote = pairDetails && typeof pairDetails.remoteCandidateId === "string"
        ? report.get(pairDetails.remoteCandidateId)
        : undefined;
      this.logRuntimeState("rtc.ice.selected-candidate-pair", {
        localCandidateType: typeof local?.candidateType === "string" ? local.candidateType : "unknown",
        remoteCandidateType: typeof remote?.candidateType === "string" ? remote.candidateType : "unknown",
        protocol: typeof local?.protocol === "string" ? local.protocol : "unknown",
      });
    } catch (reason) {
      this.logRuntimeState("rtc.stats.failed", {
        errorMessage: reason instanceof Error ? reason.message : String(reason),
      });
    }
  }

  private logRuntimeState(
    event: string,
    fields: Record<string, string | number | boolean | null | undefined> = {},
  ): void {
    developmentLog(event, {
      role: this.role,
      elapsedMs: Date.now() - this.createdAt,
      signalingState: this.connection?.signalingState,
      iceGatheringState: this.connection?.iceGatheringState,
      iceConnectionState: this.connection?.iceConnectionState,
      connectionState: this.connection?.connectionState,
      remoteDescription: Boolean(this.connection?.remoteDescription),
      dataChannelState: [...this.channels.entries()]
        .map(([label, channel]) => `${transferChannelRole(label) ?? "unknown"}:${channel.readyState}`)
        .join(",") || "absent",
      ...fields,
    });
  }
}
