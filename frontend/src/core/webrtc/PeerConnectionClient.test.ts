import { describe, expect, it } from "vitest";

import { PeerConnectionClient, type PeerConnectionEvents } from "./PeerConnectionClient";

class FakeDataChannel extends EventTarget {
  binaryType: BinaryType = "blob";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  readyState: RTCDataChannelState = "connecting";
  close() { this.readyState = "closed"; }
}

class FakePeerConnection extends EventTarget {
  connectionState: RTCPeerConnectionState = "new";
  iceConnectionState: RTCIceConnectionState = "new";
  remoteDescription: RTCSessionDescription | null = null;
  localDescription: RTCSessionDescription | null = null;
  createDataChannelCalls = 0;
  steps: string[] = [];

  createDataChannel() {
    this.createDataChannelCalls += 1;
    return new FakeDataChannel() as unknown as RTCDataChannel;
  }
  async createOffer() { this.steps.push("createOffer"); return { type: "offer" as const, sdp: "offer-sdp" }; }
  async createAnswer() { this.steps.push("createAnswer"); return { type: "answer" as const, sdp: "answer-sdp" }; }
  async setLocalDescription(description: RTCSessionDescriptionInit) {
    this.steps.push(`setLocal:${description.type}`);
    this.localDescription = description as RTCSessionDescription;
  }
  async setRemoteDescription(description: RTCSessionDescriptionInit) {
    this.steps.push(`setRemote:${description.type}`);
    this.remoteDescription = description as RTCSessionDescription;
  }
  async addIceCandidate() {}
  restartIce() { this.steps.push("restartIce"); }
  close() { this.connectionState = "closed"; }
}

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
  it("lets only the sender create one channel and one initial offer", async () => {
    const fake = new FakePeerConnection();
    const sender = new PeerConnectionClient("sender", events(), {
      factory: () => fake as unknown as RTCPeerConnection,
    });
    sender.prepare();
    sender.prepare();
    expect(fake.createDataChannelCalls).toBe(1);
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
});
