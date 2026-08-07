import { describe, expect, it } from "vitest";

import { deriveConnectionQuality, type SafeStatsRecord } from "./connectionQuality";

describe("connection quality", () => {
  it("classifies a low-latency direct candidate pair", () => {
    const stats: SafeStatsRecord[] = [
      { id: "transport", type: "transport", selectedCandidatePairId: "pair" },
      { id: "pair", type: "candidate-pair", state: "succeeded", nominated: true, localCandidateId: "local", remoteCandidateId: "remote", currentRoundTripTime: 0.05, availableOutgoingBitrate: 8_000_000 },
      { id: "local", type: "local-candidate", candidateType: "host" },
      { id: "remote", type: "remote-candidate", candidateType: "srflx" },
      { id: "inbound", type: "inbound-rtp", packetsLost: 0, packetsReceived: 100 },
    ];
    expect(deriveConnectionQuality(stats)).toMatchObject({
      rating: "Excellent",
      path: "Direct P2P",
      rttMs: 50,
      packetLossPercent: 0,
    });
  });

  it("reports relay use and poor quality without exposing candidate addresses", () => {
    const quality = deriveConnectionQuality([
      { id: "pair", type: "candidate-pair", state: "succeeded", nominated: true, localCandidateId: "local", remoteCandidateId: "remote", currentRoundTripTime: 0.5 },
      { id: "local", type: "local-candidate", candidateType: "relay", address: "192.0.2.1" },
      { id: "remote", type: "remote-candidate", candidateType: "host" },
      { id: "inbound", type: "inbound-rtp", packetsLost: 10, packetsReceived: 90 },
    ]);
    expect(quality).toMatchObject({ rating: "Poor", path: "TURN Relay" });
    expect(quality).not.toHaveProperty("address");
  });
});
