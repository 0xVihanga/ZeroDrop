import { describe, expect, it } from "vitest";

import { canTransitionSignaling, transitionSignaling } from "./signalingState";

describe("signaling state machine", () => {
  it("accepts the deterministic connect and join path", () => {
    expect(canTransitionSignaling("idle", "connecting")).toBe(true);
    expect(canTransitionSignaling("connecting", "open")).toBe(true);
    expect(canTransitionSignaling("open", "joining")).toBe(true);
    expect(canTransitionSignaling("joining", "joined")).toBe(true);
    expect(canTransitionSignaling("joined", "peerAvailable")).toBe(true);
  });

  it("ignores invalid jumps", () => {
    expect(transitionSignaling("idle", "peerAvailable")).toBe("idle");
  });
});
