import { SessionError } from "../errors";
import { developmentLog } from "../logger";
import {
  normalizeIdentifier,
  parseIncomingMessage,
  type IncomingSignalingMessage,
  type OutgoingSignalingMessage,
} from "./protocol";
import {
  transitionSignaling,
  type SignalingState,
} from "./signalingState";

export const DEFAULT_SIGNALING_URL =
  process.env.NEXT_PUBLIC_SIGNALING_URL ?? "ws://127.0.0.1:8080/ws";

export function validateSignalingUrl(
  value: string,
  pageProtocol = typeof globalThis.location === "object" ? globalThis.location.protocol : undefined,
): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new SessionError(
      "SIGNALING_CONNECTION_FAILED",
      "NEXT_PUBLIC_SIGNALING_URL must be a valid ws:// or wss:// URL.",
      false,
    );
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new SessionError(
      "SIGNALING_CONNECTION_FAILED",
      "NEXT_PUBLIC_SIGNALING_URL must use ws:// or wss://.",
      false,
    );
  }
  if (url.username || url.password || url.hash) {
    throw new SessionError(
      "SIGNALING_CONNECTION_FAILED",
      "NEXT_PUBLIC_SIGNALING_URL must not contain credentials or a URL fragment.",
      false,
    );
  }
  if (pageProtocol === "https:" && url.protocol !== "wss:") {
    throw new SessionError(
      "SIGNALING_CONNECTION_FAILED",
      "Secure ZeroDrop pages require a wss:// signaling URL; ws:// would be blocked as mixed content.",
      false,
    );
  }
  return url;
}

export interface SignalingClientOptions {
  connectionTimeoutMs?: number;
  maxReconnects?: number;
  reconnectBaseDelayMs?: number;
  webSocketFactory?: (url: string) => WebSocket;
}

type MessageListener = (message: IncomingSignalingMessage) => void;
type StateListener = (state: SignalingState) => void;
type ErrorListener = (error: SessionError) => void;

const OPEN = 1;
const CONNECTING = 0;

export class SignalingClient {
  private readonly connectionTimeoutMs: number;
  private readonly maxReconnects: number;
  private readonly reconnectBaseDelayMs: number;
  private readonly webSocketFactory: (url: string) => WebSocket;
  private readonly messageListeners = new Set<MessageListener>();
  private readonly stateListeners = new Set<StateListener>();
  private readonly errorListeners = new Set<ErrorListener>();

  private state: SignalingState = "idle";
  private socket: WebSocket | null = null;
  private generation = 0;
  private joinedGeneration = -1;
  private connectionTask: Promise<void> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private desiredOpen = false;
  private url = DEFAULT_SIGNALING_URL;
  private identity: { roomId: string; peerId: string; expiresAt?: number; oneTime?: boolean } | null = null;
  private redactIdentityLogs = false;

  constructor(options: SignalingClientOptions = {}) {
    this.connectionTimeoutMs = options.connectionTimeoutMs ?? 10_000;
    this.maxReconnects = options.maxReconnects ?? 3;
    this.reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? 300;
    this.webSocketFactory = options.webSocketFactory ?? ((url) => new WebSocket(url));
  }

  getState(): SignalingState {
    return this.state;
  }

  setPrivacyLogRedaction(enabled: boolean): void {
    this.redactIdentityLogs = enabled;
  }

  subscribeToMessages(listener: MessageListener): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  subscribeToState(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    listener(this.state);
    return () => this.stateListeners.delete(listener);
  }

  subscribeToErrors(listener: ErrorListener): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  connect(url = this.url): Promise<void> {
    try {
      validateSignalingUrl(url);
    } catch (error) {
      return Promise.reject(error);
    }
    this.url = url;
    this.desiredOpen = true;
    if (this.socket?.readyState === OPEN) return Promise.resolve();
    if (this.connectionTask) return this.connectionTask;

    this.connectionTask = this.connectWithRetries(false).finally(() => {
      this.connectionTask = null;
    });
    return this.connectionTask;
  }

  join(roomId: string, peerId: string, policy: { expiresAt?: number; oneTime?: boolean } = {}): void {
    if (policy.expiresAt !== undefined && (!Number.isSafeInteger(policy.expiresAt) || policy.expiresAt <= 0)) {
      throw new Error("Session expiration must be a positive epoch timestamp.");
    }
    this.identity = {
      roomId: normalizeIdentifier(roomId, "Room ID"),
      peerId: normalizeIdentifier(peerId, "Peer ID"),
      ...(policy.expiresAt === undefined ? {} : { expiresAt: policy.expiresAt }),
      ...(policy.oneTime ? { oneTime: true } : {}),
    };
    this.sendJoinIfNeeded();
  }

  completeSession(): void {
    this.send({ type: "completeSession" });
    developmentLog("signaling.session.completed", this.safeIdentity());
  }

  sendOffer(sdp: string): void {
    if (!sdp) throw new Error("Cannot send an empty offer.");
    this.send({ type: "offer", payload: { sdp } });
    developmentLog("rtc.offer.sent", this.safeIdentity());
  }

  sendAnswer(sdp: string): void {
    if (!sdp) throw new Error("Cannot send an empty answer.");
    this.send({ type: "answer", payload: { sdp } });
    developmentLog("rtc.answer.sent", this.safeIdentity());
  }

  sendCandidate(candidate: RTCIceCandidateInit): void {
    if (!candidate.candidate) return;
    this.send({
      type: "candidate",
      payload: {
        candidate: candidate.candidate,
        sdpMid: candidate.sdpMid ?? null,
        sdpMLineIndex: candidate.sdpMLineIndex ?? null,
      },
    });
  }

  disconnect(): void {
    this.desiredOpen = false;
    this.identity = null;
    this.joinedGeneration = -1;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;

    const socket = this.socket;
    this.socket = null;
    this.generation += 1;
    if (socket) {
      this.detach(socket);
      if (socket.readyState === OPEN || socket.readyState === CONNECTING) {
        socket.close(1000, "Client disconnected");
      }
    }
    this.publishState("closed");
  }

  private async connectWithRetries(reconnecting: boolean): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxReconnects; attempt += 1) {
      if (!this.desiredOpen) return;
      if (attempt > 0 || reconnecting) {
        this.publishState("reconnecting");
        const delay = Math.min(this.reconnectBaseDelayMs * 2 ** Math.max(0, attempt - 1), 3_000);
        await new Promise<void>((resolve) => {
          this.reconnectTimer = setTimeout(resolve, delay);
        });
        this.reconnectTimer = null;
        if (!this.desiredOpen) return;
      }
      try {
        await this.openOnce();
        return;
      } catch (error) {
        lastError = error;
      }
    }

    const error = new SessionError(
      "SIGNALING_CONNECTION_FAILED",
      lastError instanceof Error
        ? lastError.message
        : "Could not connect to the signaling server.",
    );
    this.publishState("failed");
    this.publishError(error);
    throw error;
  }

  private openOnce(): Promise<void> {
    this.publishState("connecting");
    developmentLog("signaling.connect.start", { url: this.url });

    const generation = ++this.generation;
    const previous = this.socket;
    if (previous) {
      this.detach(previous);
      if (previous.readyState === OPEN || previous.readyState === CONNECTING) {
        previous.close(1000, "Connection replaced");
      }
    }

    let socket: WebSocket;
    try {
      socket = this.webSocketFactory(this.url);
    } catch (reason) {
      return Promise.reject(reason);
    }
    this.socket = socket;
    this.joinedGeneration = -1;

    return new Promise<void>((resolve, reject) => {
      let opened = false;
      let settled = false;
      const timeout = setTimeout(() => {
        if (!this.isCurrent(socket, generation) || opened) return;
        settled = true;
        this.detach(socket);
        socket.close(1000, "Connection timeout");
        if (this.socket === socket) this.socket = null;
        reject(new Error("Signaling connection timed out."));
      }, this.connectionTimeoutMs);

      socket.onopen = () => {
        if (!this.isCurrent(socket, generation)) return;
        clearTimeout(timeout);
        opened = true;
        settled = true;
        this.publishState("open");
        developmentLog("signaling.connect.open", this.safeIdentity());
        this.sendJoinIfNeeded();
        resolve();
      };

      socket.onmessage = (event) => {
        if (!this.isCurrent(socket, generation)) return;
        try {
          const message = parseIncomingMessage(event.data);
          if (message.type === "peerConnected") {
            this.publishState("peerAvailable");
            developmentLog("signaling.peer.connected", this.safeIdentity());
          } else if (message.type === "peerDisconnected") {
            this.publishState("joined");
          }
          this.messageListeners.forEach((listener) => listener(message));
        } catch (reason) {
          this.publishError(
            new SessionError(
              "SIGNALING_PROTOCOL_ERROR",
              reason instanceof Error ? reason.message : "Invalid signaling message.",
              false,
            ),
          );
        }
      };

      socket.onerror = () => {
        if (!this.isCurrent(socket, generation)) return;
        developmentLog("signaling.socket.error", this.safeIdentity());
      };

      socket.onclose = (event) => {
        if (!this.isCurrent(socket, generation)) return;
        clearTimeout(timeout);
        this.socket = null;
        this.joinedGeneration = -1;
        if (!opened && !settled) {
          settled = true;
          reject(new Error(`Signaling connection closed before opening (${event.code}).`));
          return;
        }
        if (opened && this.desiredOpen && event.code !== 1000) {
          void this.reconnectAfterEstablishedClose();
        } else if (!this.desiredOpen || event.code === 1000) {
          this.publishState("closed");
        }
      };
    });
  }

  private async reconnectAfterEstablishedClose(): Promise<void> {
    if (this.connectionTask || !this.desiredOpen) return;
    this.connectionTask = this.connectWithRetries(true).finally(() => {
      this.connectionTask = null;
    });
    try {
      await this.connectionTask;
    } catch {
      // connectWithRetries publishes the active failure exactly once.
    }
  }

  private sendJoinIfNeeded(): void {
    if (!this.identity || !this.socket || this.socket.readyState !== OPEN) return;
    if (this.joinedGeneration === this.generation) return;
    this.publishState("joining");
    this.send({ type: "join", payload: this.identity });
    this.joinedGeneration = this.generation;
    this.publishState("joined");
    developmentLog("signaling.join.sent", this.safeIdentity());
  }

  private send(message: OutgoingSignalingMessage): void {
    if (!this.socket || this.socket.readyState !== OPEN) {
      throw new SessionError(
        "SIGNALING_CONNECTION_FAILED",
        "Signaling is not connected.",
      );
    }
    this.socket.send(JSON.stringify(message));
  }

  private isCurrent(socket: WebSocket, generation: number): boolean {
    return this.socket === socket && this.generation === generation;
  }

  private detach(socket: WebSocket): void {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
  }

  private publishState(next: SignalingState): void {
    const transitioned = transitionSignaling(this.state, next);
    if (transitioned === this.state) return;
    this.state = transitioned;
    this.stateListeners.forEach((listener) => listener(this.state));
  }

  private publishError(error: SessionError): void {
    this.errorListeners.forEach((listener) => listener(error));
  }

  private safeIdentity(): Record<string, string | undefined> {
    return {
      roomId: this.redactIdentityLogs && this.identity ? "[redacted]" : this.identity?.roomId,
      peerId: this.redactIdentityLogs && this.identity ? "[redacted]" : this.identity?.peerId,
      signalingState: this.state,
    };
  }
}
