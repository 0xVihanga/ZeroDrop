import { SessionError } from "../errors";
import { developmentLog } from "../logger";
import { IceCandidateQueue } from "./iceQueue";
import { transitionRtc, type RtcState } from "./rtcState";

export type PeerRole = "sender" | "receiver";

export interface PeerConnectionEvents {
  onCandidate: (candidate: RTCIceCandidateInit) => void;
  onDataChannel: (channel: RTCDataChannel) => void;
  onDataChannelOpen: (channel: RTCDataChannel) => void;
  onState: (state: RtcState) => void;
  onError: (error: SessionError) => void;
  onIceRestartNeeded: () => void;
}

export interface PeerConnectionClientOptions {
  configuration?: RTCConfiguration;
  factory?: (configuration: RTCConfiguration) => RTCPeerConnection;
}

function commaSeparated(value: string | undefined): string[] {
  return value?.split(",").map((item) => item.trim()).filter(Boolean) ?? [];
}

export function rtcConfigurationFromEnvironment(): RTCConfiguration {
  const stunUrls = commaSeparated(process.env.NEXT_PUBLIC_STUN_URLS);
  const iceServers: RTCIceServer[] = [
    { urls: stunUrls.length > 0 ? stunUrls : ["stun:stun.l.google.com:19302"] },
  ];
  const turnUrls = commaSeparated(process.env.NEXT_PUBLIC_TURN_URL);
  if (turnUrls.length > 0) {
    iceServers.push({
      urls: turnUrls,
      username: process.env.NEXT_PUBLIC_TURN_USERNAME,
      credential: process.env.NEXT_PUBLIC_TURN_CREDENTIAL,
    });
  }
  return { iceServers };
}

export class PeerConnectionClient {
  private readonly role: PeerRole;
  private readonly events: PeerConnectionEvents;
  private readonly configuration: RTCConfiguration;
  private readonly factory: (configuration: RTCConfiguration) => RTCPeerConnection;
  private readonly iceQueue = new IceCandidateQueue();
  private connection: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private state: RtcState = "idle";
  private initialOfferCreated = false;
  private iceRestartUsed = false;
  private answeredOffers: string[] = [];
  private acceptedAnswer: string | null = null;
  private closed = false;

  constructor(
    role: PeerRole,
    events: PeerConnectionEvents,
    options: PeerConnectionClientOptions = {},
  ) {
    this.role = role;
    this.events = events;
    this.configuration = options.configuration ?? rtcConfigurationFromEnvironment();
    this.factory = options.factory ?? ((configuration) => new RTCPeerConnection(configuration));
  }

  getState(): RtcState {
    return this.state;
  }

  prepare(): void {
    if (this.connection || this.closed) return;
    this.publishState("preparing");
    const connection = this.factory(this.configuration);
    this.connection = connection;

    connection.addEventListener("icecandidate", this.handleIceCandidate);
    connection.addEventListener("datachannel", this.handleDataChannel);
    connection.addEventListener("connectionstatechange", this.handleConnectionState);
    connection.addEventListener("iceconnectionstatechange", this.handleIceState);

    if (this.role === "sender") {
      this.attachChannel(
        connection.createDataChannel("zerodrop-file", { ordered: true }),
      );
    }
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
    this.publishState("offerSent");
    developmentLog("rtc.offer.created", { role: this.role, iceRestart });
    return offer.sdp;
  }

  async receiveOffer(sdp: string): Promise<string | null> {
    const connection = this.requireConnection();
    if (this.role !== "receiver") return null;
    if (this.answeredOffers.includes(sdp)) return null;
    if (this.answeredOffers.length >= 2) return null;

    this.answeredOffers.push(sdp);
    this.publishState("receivingOffer");
    await connection.setRemoteDescription({ type: "offer", sdp });
    await this.flushIce();
    this.publishState("creatingAnswer");
    const answer = await connection.createAnswer();
    if (!answer.sdp) throw new Error("Browser created an empty SDP answer.");
    await connection.setLocalDescription(answer);
    this.publishState("answerSent");
    developmentLog("rtc.answer.created", { role: this.role });
    return answer.sdp;
  }

  async receiveAnswer(sdp: string): Promise<void> {
    const connection = this.requireConnection();
    if (this.role !== "sender" || this.acceptedAnswer === sdp) return;
    this.acceptedAnswer = sdp;
    await connection.setRemoteDescription({ type: "answer", sdp });
    await this.flushIce();
    this.publishState("connecting");
    developmentLog("rtc.answer.received", { role: this.role });
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    const connection = this.requireConnection();
    if (!candidate.candidate) return;
    if (!connection.remoteDescription) {
      if (this.iceQueue.add(candidate)) {
        developmentLog("rtc.ice.queued", { role: this.role, queued: this.iceQueue.size });
      }
      return;
    }
    await connection.addIceCandidate(candidate);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.iceQueue.clear();
    const channel = this.channel;
    this.channel = null;
    if (channel) {
      channel.removeEventListener("open", this.handleChannelOpen);
      channel.removeEventListener("close", this.handleChannelClose);
      channel.removeEventListener("error", this.handleChannelError);
      if (channel.readyState !== "closed") channel.close();
    }
    const connection = this.connection;
    this.connection = null;
    if (connection) {
      connection.removeEventListener("icecandidate", this.handleIceCandidate);
      connection.removeEventListener("datachannel", this.handleDataChannel);
      connection.removeEventListener("connectionstatechange", this.handleConnectionState);
      connection.removeEventListener("iceconnectionstatechange", this.handleIceState);
      connection.close();
    }
    this.publishState("closed");
  }

  private async flushIce(): Promise<void> {
    const connection = this.requireConnection();
    await this.iceQueue.flush((candidate) => connection.addIceCandidate(candidate));
  }

  private attachChannel(channel: RTCDataChannel): void {
    if (this.channel) {
      channel.close();
      this.events.onError(
        new SessionError("DATA_CHANNEL_FAILED", "A duplicate transfer channel was rejected."),
      );
      return;
    }
    this.channel = channel;
    channel.binaryType = "arraybuffer";
    channel.addEventListener("open", this.handleChannelOpen);
    channel.addEventListener("close", this.handleChannelClose);
    channel.addEventListener("error", this.handleChannelError);
    this.events.onDataChannel(channel);
  }

  private readonly handleIceCandidate = (event: RTCPeerConnectionIceEvent): void => {
    if (event.candidate && !this.closed) this.events.onCandidate(event.candidate.toJSON());
  };

  private readonly handleDataChannel = (event: RTCDataChannelEvent): void => {
    if (this.role === "receiver" && !this.closed) this.attachChannel(event.channel);
    else event.channel.close();
  };

  private readonly handleConnectionState = (): void => {
    const state = this.connection?.connectionState;
    if (!state || this.closed) return;
    if (state === "connecting" || state === "new") this.publishState("connecting");
    if (state === "connected") {
      this.publishState("connected");
      developmentLog("rtc.connected", { role: this.role });
    }
    if (state === "disconnected") this.publishState("disconnected");
    if (state === "failed") {
      if (this.role === "sender" && !this.iceRestartUsed) {
        this.events.onIceRestartNeeded();
      } else {
        this.publishState("failed");
        this.events.onError(new SessionError("ICE_FAILED", "The peer-to-peer connection failed."));
      }
    }
    if (state === "closed") this.publishState("closed");
  };

  private readonly handleIceState = (): void => {
    developmentLog("rtc.ice.state", {
      role: this.role,
      iceConnectionState: this.connection?.iceConnectionState,
      connectionState: this.connection?.connectionState,
    });
  };

  private readonly handleChannelOpen = (): void => {
    if (!this.channel || this.closed) return;
    developmentLog("datachannel.open", { role: this.role, dataChannelState: "open" });
    this.events.onDataChannelOpen(this.channel);
  };

  private readonly handleChannelClose = (): void => {
    if (!this.closed && this.state !== "closed") {
      this.events.onError(
        new SessionError("DATA_CHANNEL_FAILED", "The transfer channel closed unexpectedly."),
      );
    }
  };

  private readonly handleChannelError = (): void => {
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
}
