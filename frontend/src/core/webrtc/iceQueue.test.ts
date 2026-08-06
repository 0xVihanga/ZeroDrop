import { describe, expect, it } from "vitest";

import { IceCandidateQueue } from "./iceQueue";

describe("ICE candidate queue", () => {
  it("deduplicates and flushes candidates in arrival order", async () => {
    const queue = new IceCandidateQueue();
    const first = { candidate: "first", sdpMid: "0", sdpMLineIndex: 0 };
    const second = { candidate: "second", sdpMid: "0", sdpMLineIndex: 0 };
    expect(queue.add(first)).toBe(true);
    expect(queue.add(first)).toBe(false);
    expect(queue.add(second)).toBe(true);
    const flushed: string[] = [];
    await queue.flush(async (candidate) => { flushed.push(candidate.candidate!); });
    expect(flushed).toEqual(["first", "second"]);
    expect(queue.size).toBe(0);
  });
});
