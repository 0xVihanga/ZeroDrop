import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PeerConnectionClient,
  rtcConfigurationFromEnvironment,
  type PeerConnectionEvents,
} from "./PeerConnectionClient";

class FakeDataChannel extends EventTarget {
  binaryType: BinaryType = "blob";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  readyState: RTCDataChannelState = "connecting";
  constructor(readonly label: string) { super(); }
  close() { this.readyState = "closed"; }
}

class FakePeerConnection extends EventTarget {
  connectionState: RTCPeerConnectionState = "new";
  iceConnectionState: RTCIceConnectionState = "new";
  iceGatheringState: RTCIceGatheringState = "new";
  signalingState: RTCSignalingState = "stable";
  canTrickleIceCandidates: boolean | null = true;
  remoteDescription: RTCSessionDescription | null = null;
  localDescription: RTCSessionDescription | null = null;
  createDataChannelCalls = 0;
  dataChannelLabels: string[] = [];
  addedCandidates: RTCIceCandidateInit[] = [];
  steps: string[] = [];

  createDataChannel(label: string) {
    this.createDataChannelCalls += 1;
    this.dataChannelLabels.push(label);
    return new FakeDataChannel(label) as unknown as RTCDataChannel;
  }
  async createOffer() { this.steps.push("createOffer"); return { type: "offer" as const, sdp: "offer-sdp" }; }
  async createAnswer() { this.steps.push("createAnswer"); return { type: "answer" as const, sdp: "answer-sdp" }; }
  async setLocalDescription(description: RTCSessionDescriptionInit) {
    this.steps.push(`setLocal:${description.type}`);
    this.localDescription = description as RTCSessionDescription;
    this.signalingState = description.type === "offer" ? "have-local-offer" : "stable";
  }
  async setRemoteDescription(description: RTCSessionDescriptionInit) {
    this.steps.push(`setRemote:${description.type}`);
    this.remoteDescription = description as RTCSessionDescription;
    this.signalingState = description.type === "offer" ? "have-remote-offer" : "stable";
  }
  async addIceCandidate(candidate: RTCIceCandidateInit) { this.addedCandidates.push(candidate); }
  getConfiguration(): RTCConfiguration { return { iceServers: [] }; }
  restartIce() { this.steps.push("restartIce"); }
  close() { this.connectionState = "closed"; }
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("WebRTC environment configuration", () => {
  it("uses a public STUN server by default", () => {
    vi.stubEnv("NEXT_PUBLIC_STUN_URLS", "");
    vi.stubEnv("NEXT_PUBLIC_TURN_URLS", "");
    vi.stubEnv("NEXT_PUBLIC_TURN_URL", "");

    expect(rtcConfigurationFromEnvironment()).toEqual({
      iceServers: [{ urls: ["stun:stun.l.google.com:19302"] }],
      iceTransportPolicy: "all",
    });
  });

  it("supports multiple STUN and TURN URLs with TURN credentials", () => {
    vi.stubEnv("NEXT_PUBLIC_STUN_URLS", "stun:one.example:3478, stun:two.example:3478");
    vi.stubEnv("NEXT_PUBLIC_TURN_URLS", "turn:one.example:3478?transport=udp, turns:two.example:5349");
    vi.stubEnv("NEXT_PUBLIC_TURN_USERNAME", "user");
    vi.stubEnv("NEXT_PUBLIC_TURN_CREDENTIAL", "secret");

    expect(rtcConfigurationFromEnvironment()).toEqual({
      iceServers: [
        { urls: ["stun:one.example:3478", "stun:two.example:3478"] },
        {
          urls: ["turn:one.example:3478?transport=udp", "turns:two.example:5349"],
          username: "user",
          credential: "secret",
        },
      ],
      iceTransportPolicy: "all",
    });
  });

  it("keeps the existing singular TURN URL variable compatible", () => {
    vi.stubEnv("NEXT_PUBLIC_TURN_URLS", "");
    vi.stubEnv("NEXT_PUBLIC_TURN_URL", "turn:legacy.example:3478");

    expect(rtcConfigurationFromEnvironment().iceServers?.[1]).toEqual({
      urls: ["turn:legacy.example:3478"],
    });
  });
});

function events(): PeerConnectionEvents {
  return {
    onCandidate: () => undefined,
    onDataChannel: () => undefined,
    onDataChannelOpen: () => undefined,
    onState: () => undefined,
    onError: () => undefined,
    onIceRestartNeeded: () => undefined,
  };
}

describe("PeerConnectionClient roles", () => {
  it("performs one bounded ICE restart before reporting a connection timeout", async () => {
    vi.useFakeTimers();
    const fake = new FakePeerConnection();
    let restarts = 0;
    const errors: string[] = [];
    const sender = new PeerConnectionClient("sender", {
      ...events(),
      onIceRestartNeeded: () => { restarts += 1; },
      onError: (error) => errors.push(error.code),
    }, {
      factory: () => fake as unknown as RTCPeerConnection,
      connectionTimeoutMs: 10,
    });
    sender.prepare();
    await sender.createOffer();
    await sender.receiveAnswer("answer-one");
    await vi.advanceTimersByTimeAsync(10);
    expect(restarts).toBe(1);
    expect(errors).toEqual([]);

    await sender.createOffer(true);
    await sender.receiveAnswer("answer-two");
    await vi.advanceTimersByTimeAsync(10);
    expect(restarts).toBe(1);
    expect(errors).toEqual(["ICE_FAILED"]);
  });

  it("waits through a temporary disconnect, performs one restart, and does not duplicate transports", async () => {
    vi.useFakeTimers();
    const fake = new FakePeerConnection();
    let sender!: PeerConnectionClient;
    let restarts = 0;
    const errors: string[] = [];
    sender = new PeerConnectionClient("sender", {
      ...events(),
      onIceRestartNeeded: () => {
        restarts += 1;
        void sender.createOffer(true);
      },
      onError: (error) => errors.push(error.code),
    }, {
      factory: () => fake as unknown as RTCPeerConnection,
      connectionTimeoutMs: 100,
      disconnectionGraceMs: 10,
    });
    sender.prepare();
    await sender.createOffer();
    fake.connectionState = "connected";
    fake.dispatchEvent(new Event("connectionstatechange"));
    fake.connectionState = "disconnected";
    fake.dispatchEvent(new Event("connectionstatechange"));

    await vi.advanceTimersByTimeAsync(9);
    expect(restarts).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(restarts).toBe(1);
    expect(fake.steps).toContain("restartIce");
    expect(fake.createDataChannelCalls).toBe(4);

    fake.connectionState = "connected";
    fake.dispatchEvent(new Event("connectionstatechange"));
    fake.connectionState = "disconnected";
    fake.dispatchEvent(new Event("connectionstatechange"));
    await vi.advanceTimersByTimeAsync(10);
    expect(restarts).toBe(1);
    expect(errors).toEqual(["ICE_FAILED"]);
    expect(fake.createDataChannelCalls).toBe(4);
  });

  it("lets only the sender create four role-separated channels and one initial offer", async () => {
    const fake = new FakePeerConnection();
    const sender = new PeerConnectionClient("sender", events(), {
      factory: () => fake as unknown as RTCPeerConnection,
    });
    sender.prepare();
    sender.prepare();
    expect(fake.createDataChannelCalls).toBe(4);
    expect(fake.dataChannelLabels).toEqual([
      "zerodrop-control",
      "zerodrop-metadata",
      "zerodrop-transfer",
      "zerodrop-retry",
    ]);
    expect(await sender.createOffer()).toBe("offer-sdp");
    expect(await sender.createOffer()).toBeNull();
    expect(fake.steps).toEqual(["createOffer", "setLocal:offer"]);
  });

  it("lets the receiver set the offer before creating one answer", async () => {
    const fake = new FakePeerConnection();
    const receiver = new PeerConnectionClient("receiver", events(), {
      factory: () => fake as unknown as RTCPeerConnection,
    });
    receiver.prepare();
    expect(fake.createDataChannelCalls).toBe(0);
    expect(await receiver.receiveOffer("offer-sdp")).toBe("answer-sdp");
    expect(await receiver.receiveOffer("offer-sdp")).toBeNull();
    expect(fake.steps).toEqual(["setRemote:offer", "createAnswer", "setLocal:answer"]);
  });

  it("rejects duplicate remote ICE candidates before and after descriptions", async () => {
    const fake = new FakePeerConnection();
    const sender = new PeerConnectionClient("sender", events(), {
      factory: () => fake as unknown as RTCPeerConnection,
    });
    const candidate = { candidate: "candidate:1 1 UDP 1 host.local 9 typ host", sdpMid: "0", sdpMLineIndex: 0 };
    sender.prepare();
    await sender.addIceCandidate(candidate);
    await sender.addIceCandidate(candidate);
    expect(fake.addedCandidates).toHaveLength(0);
    await sender.createOffer();
    await sender.receiveAnswer("answer-sdp");
    expect(fake.addedCandidates).toEqual([candidate]);
    await sender.addIceCandidate(candidate);
    expect(fake.addedCandidates).toEqual([candidate]);
  });

  it("ignores answers outside an active local-offer negotiation", async () => {
    const fake = new FakePeerConnection();
    const sender = new PeerConnectionClient("sender", events(), {
      factory: () => fake as unknown as RTCPeerConnection,
    });
    sender.prepare();
    await sender.receiveAnswer("unsolicited-answer");
    expect(fake.steps).toEqual([]);
  });
});
