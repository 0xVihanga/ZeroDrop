import { describe, expect, it } from "vitest";

import { normalizeIdentifier, parseIncomingMessage } from "./protocol";

describe("signaling protocol validation", () => {
  it("accepts the complete candidate shape", () => {
    expect(parseIncomingMessage(JSON.stringify({
      type: "candidate",
      payload: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 },
    }))).toEqual({
      type: "candidate",
      payload: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 },
    });
  });

  it("rejects malformed and unknown messages", () => {
    expect(() => parseIncomingMessage("not-json")).toThrow("invalid JSON");
    expect(() => parseIncomingMessage(JSON.stringify({ type: "offer", payload: {} }))).toThrow("invalid offer");
    expect(() => parseIncomingMessage(JSON.stringify({ type: "secret", payload: {} }))).toThrow("unknown message type");
  });

  it("normalizes and constrains identifiers", () => {
    expect(normalizeIdentifier(" room-1 ", "Room ID")).toBe("room-1");
    expect(() => normalizeIdentifier("bad/room", "Room ID")).toThrow("unsupported");
    expect(() => normalizeIdentifier("", "Room ID")).toThrow("required");
  });
});
