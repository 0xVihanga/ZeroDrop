import { describe, expect, it } from "vitest";

import { chooseAdaptiveChunkSize } from "./adaptiveChunks";
import type { ConnectionQualitySnapshot } from "../webrtc/connectionQuality";

function quality(update: Partial<ConnectionQualitySnapshot>): ConnectionQualitySnapshot {
  return {
    rating: "Excellent",
    path: "Direct P2P",
    rttMs: 25,
    packetLossPercent: 0,
    availableOutgoingBitrate: 60_000_000,
    ...update,
  };
}

describe("adaptive chunk sizing", () => {
  it("selects sizes from 64 KiB through 1 MiB from runtime metrics", () => {
    expect(chooseAdaptiveChunkSize(null, null)).toBe(64 * 1024);
    expect(chooseAdaptiveChunkSize(quality({ rating: "Fair" }), null)).toBe(128 * 1024);
    expect(chooseAdaptiveChunkSize(quality({ rating: "Good", availableOutgoingBitrate: 8_000_000 }), null)).toBe(256 * 1024);
    expect(chooseAdaptiveChunkSize(quality({ rating: "Good", availableOutgoingBitrate: 20_000_000 }), null)).toBe(512 * 1024);
    expect(chooseAdaptiveChunkSize(quality({}), null, 2 * 1024 * 1024)).toBe(1024 * 1024);
  });

  it("backs down for memory pressure and the negotiated SCTP message limit", () => {
    expect(chooseAdaptiveChunkSize(quality({}), 0.9, 2 * 1024 * 1024)).toBe(64 * 1024);
    expect(chooseAdaptiveChunkSize(quality({}), null, 400 * 1024)).toBe(256 * 1024);
  });
});
