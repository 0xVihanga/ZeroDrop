import { DEFAULT_SIGNALING_URL, validateSignalingUrl } from "../signaling/SignalingClient";
import {
  deriveConnectionQuality,
  type ConnectionQualitySnapshot,
  type SafeStatsRecord,
} from "./connectionQuality";
import { rtcConfigurationFromEnvironment } from "./PeerConnectionClient";

export interface CapabilitySummary {
  secureContext: boolean;
  peerConnectionSupported: boolean;
  dataChannelSupported: boolean;
  webSocketSupported: boolean;
  webCryptoSupported: boolean;
  workerSupported: boolean;
  streamsSupported: boolean;
  compressionStreamSupported: boolean;
  fileSystemAccessSupported: boolean;
}

export interface SelectedCandidateTypes {
  local: string;
  remote: string;
}

export interface DiagnosticsResult extends CapabilitySummary {
  signalingReachable: boolean;
  signalingSecure: boolean;
  stunReachable: boolean;
  turnConfigured: boolean;
  turnReachable: boolean;
  peerConnectionEstablished: boolean;
  iceGatheringState: RTCIceGatheringState | "unsupported";
  iceConnectionState: RTCIceConnectionState | "unsupported";
  connectionState: RTCPeerConnectionState | "unsupported";
  dataChannelState: RTCDataChannelState | "unsupported";
  candidateTypes: Array<"host" | "srflx" | "prflx" | "relay">;
  selectedCandidateTypes: SelectedCandidateTypes | null;
  connectionQuality: ConnectionQualitySnapshot | null;
}

const CANDIDATE_TYPES = ["host", "srflx", "prflx", "relay"] as const;

export function summarizeCapabilities(input: {
  secureContext: boolean;
  peerConnection: unknown;
  createDataChannel: unknown;
  webSocket: unknown;
  webCrypto?: unknown;
  worker?: unknown;
  readableStream?: unknown;
  writableStream?: unknown;
  compressionStream?: unknown;
  showDirectoryPicker?: unknown;
}): CapabilitySummary {
  return {
    secureContext: input.secureContext,
    peerConnectionSupported: typeof input.peerConnection === "function",
    dataChannelSupported: typeof input.createDataChannel === "function",
    webSocketSupported: typeof input.webSocket === "function",
    webCryptoSupported: typeof input.webCrypto === "object" && input.webCrypto !== null,
    workerSupported: typeof input.worker === "function",
    streamsSupported: typeof input.readableStream === "function" && typeof input.writableStream === "function",
    compressionStreamSupported: typeof input.compressionStream === "function",
    fileSystemAccessSupported: typeof input.showDirectoryPicker === "function",
  };
}

export function safeCandidateType(candidate: string): DiagnosticsResult["candidateTypes"][number] | null {
  const value = candidate.match(/(?:^|\s)typ\s+(host|srflx|prflx|relay)(?:\s|$)/)?.[1];
  return CANDIDATE_TYPES.find((type) => type === value) ?? null;
}

export function safeSelectedCandidateTypes(
  stats: readonly SafeStatsRecord[],
): SelectedCandidateTypes | null {
  const byId = new Map(stats.map((stat) => [stat.id, stat]));
  const transport = stats.find((stat) => stat.type === "transport");
  const selectedPairId = typeof transport?.selectedCandidatePairId === "string"
    ? transport.selectedCandidatePairId
    : undefined;
  const pair = (selectedPairId ? byId.get(selectedPairId) : undefined)
    ?? stats.find((stat) => stat.type === "candidate-pair" && stat.state === "succeeded" && stat.nominated === true);
  const local = typeof pair?.localCandidateId === "string" ? byId.get(pair.localCandidateId) : undefined;
  const remote = typeof pair?.remoteCandidateId === "string" ? byId.get(pair.remoteCandidateId) : undefined;
  if (typeof local?.candidateType !== "string" || typeof remote?.candidateType !== "string") return null;
  return { local: local.candidateType, remote: remote.candidateType };
}

export async function runNetworkDiagnostics(timeoutMs = 8_000): Promise<DiagnosticsResult> {
  const capabilities = summarizeCapabilities({
    secureContext: globalThis.isSecureContext,
    peerConnection: globalThis.RTCPeerConnection,
    createDataChannel: globalThis.RTCPeerConnection?.prototype.createDataChannel,
    webSocket: globalThis.WebSocket,
    webCrypto: globalThis.crypto?.subtle,
    worker: globalThis.Worker,
    readableStream: globalThis.ReadableStream,
    writableStream: globalThis.WritableStream,
    compressionStream: globalThis.CompressionStream,
    showDirectoryPicker: typeof window === "object"
      ? (window as Window & { showDirectoryPicker?: unknown }).showDirectoryPicker
      : undefined,
  });
  const configuration = rtcConfigurationFromEnvironment();
  const signalingUrl = validateSignalingUrl(DEFAULT_SIGNALING_URL);
  const signalingSecure = signalingUrl.protocol === "wss:";
  const turnConfigured = (configuration.iceServers ?? []).some((server) =>
    (typeof server.urls === "string" ? [server.urls] : server.urls)
      .some((url) => /^turns?:/i.test(url)),
  );
  const signalingTask = checkSignaling(signalingUrl.toString(), timeoutMs, capabilities.webSocketSupported);
  if (!capabilities.peerConnectionSupported || !capabilities.dataChannelSupported) {
    return unsupportedResult(capabilities, await signalingTask, signalingSecure, turnConfigured);
  }

  const startedAt = performance.now();
  const offerer = new RTCPeerConnection(configuration);
  const answerer = new RTCPeerConnection(configuration);
  const candidateTypes = new Set<DiagnosticsResult["candidateTypes"][number]>();
  const offererCandidates: RTCIceCandidateInit[] = [];
  const answererCandidates: RTCIceCandidateInit[] = [];
  const answerChannels: RTCDataChannel[] = [];
  const offerChannel = offerer.createDataChannel("zerodrop-diagnostics", { ordered: true });
  answerer.addEventListener("datachannel", (event) => {
    answerChannels.push(event.channel);
  });
  collectAndRouteCandidates(offerer, answerer, offererCandidates, candidateTypes);
  collectAndRouteCandidates(answerer, offerer, answererCandidates, candidateTypes);

  try {
    const offer = await offerer.createOffer();
    await offerer.setLocalDescription(offer);
    await answerer.setRemoteDescription(offer);
    await flushCandidates(answerer, offererCandidates);
    const answer = await answerer.createAnswer();
    await answerer.setLocalDescription(answer);
    await offerer.setRemoteDescription(answer);
    await flushCandidates(offerer, answererCandidates);

    const peerConnectionEstablished = await waitForDataChannel(
      offerChannel,
      remainingTimeout(startedAt, timeoutMs),
    );
    await Promise.all([
      waitForIceGathering(offerer, remainingTimeout(startedAt, timeoutMs)),
      waitForIceGathering(answerer, remainingTimeout(startedAt, timeoutMs)),
    ]);

    const stats: SafeStatsRecord[] = [];
    if (peerConnectionEstablished) {
      const report = await offerer.getStats();
      report.forEach((stat) => stats.push(stat as SafeStatsRecord));
    }
    const connectionQuality = stats.length > 0 ? deriveConnectionQuality(stats) : null;
    return {
      ...capabilities,
      signalingReachable: await signalingTask,
      signalingSecure,
      stunReachable: candidateTypes.has("srflx"),
      turnConfigured,
      turnReachable: candidateTypes.has("relay"),
      peerConnectionEstablished,
      iceGatheringState: offerer.iceGatheringState,
      iceConnectionState: offerer.iceConnectionState,
      connectionState: offerer.connectionState,
      dataChannelState: offerChannel.readyState,
      candidateTypes: CANDIDATE_TYPES.filter((type) => candidateTypes.has(type)),
      selectedCandidateTypes: safeSelectedCandidateTypes(stats),
      connectionQuality,
    };
  } finally {
    offerChannel.close();
    for (const channel of answerChannels) channel.close();
    offerer.close();
    answerer.close();
  }
}

function unsupportedResult(
  capabilities: CapabilitySummary,
  signalingReachable: boolean,
  signalingSecure: boolean,
  turnConfigured: boolean,
): DiagnosticsResult {
  return {
    ...capabilities,
    signalingReachable,
    signalingSecure,
    stunReachable: false,
    turnConfigured,
    turnReachable: false,
    peerConnectionEstablished: false,
    iceGatheringState: "unsupported",
    iceConnectionState: "unsupported",
    connectionState: "unsupported",
    dataChannelState: "unsupported",
    candidateTypes: [],
    selectedCandidateTypes: null,
    connectionQuality: null,
  };
}

function collectAndRouteCandidates(
  source: RTCPeerConnection,
  target: RTCPeerConnection,
  pending: RTCIceCandidateInit[],
  candidateTypes: Set<DiagnosticsResult["candidateTypes"][number]>,
): void {
  source.addEventListener("icecandidate", (event) => {
    if (!event.candidate) return;
    const type = safeCandidateType(event.candidate.candidate);
    if (type) candidateTypes.add(type);
    const candidate = event.candidate.toJSON();
    if (target.remoteDescription) void target.addIceCandidate(candidate).catch(() => undefined);
    else pending.push(candidate);
  });
}

async function flushCandidates(
  target: RTCPeerConnection,
  pending: RTCIceCandidateInit[],
): Promise<void> {
  for (const candidate of pending.splice(0)) {
    try {
      await target.addIceCandidate(candidate);
    } catch {
      // The state result below will show that no usable path was established.
    }
  }
}

function checkSignaling(url: string, timeoutMs: number, supported: boolean): Promise<boolean> {
  if (!supported) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const socket = new WebSocket(url);
    let settled = false;
    const finish = (reachable: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.onopen = null;
      socket.onerror = null;
      socket.onclose = null;
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close(1000, "Diagnostics complete");
      }
      resolve(reachable);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.onopen = () => finish(true);
    socket.onerror = () => finish(false);
    socket.onclose = () => finish(false);
  });
}

function waitForIceGathering(connection: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (connection.iceGatheringState === "complete" || timeoutMs <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      connection.removeEventListener("icegatheringstatechange", handleState);
      resolve();
    };
    const handleState = () => {
      if (connection.iceGatheringState === "complete") finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    connection.addEventListener("icegatheringstatechange", handleState);
  });
}

function waitForDataChannel(channel: RTCDataChannel, timeoutMs: number): Promise<boolean> {
  if (channel.readyState === "open") return Promise.resolve(true);
  if (timeoutMs <= 0) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const finish = (connected: boolean) => {
      clearTimeout(timer);
      channel.removeEventListener("open", handleOpen);
      channel.removeEventListener("close", handleClose);
      channel.removeEventListener("error", handleClose);
      resolve(connected);
    };
    const handleOpen = () => finish(true);
    const handleClose = () => finish(false);
    const timer = setTimeout(() => finish(false), timeoutMs);
    channel.addEventListener("open", handleOpen);
    channel.addEventListener("close", handleClose);
    channel.addEventListener("error", handleClose);
  });
}

function remainingTimeout(startedAt: number, timeoutMs: number): number {
  return Math.max(0, timeoutMs - (performance.now() - startedAt));
}
