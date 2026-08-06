import { describe, expect, it } from "vitest";

import { BUFFERED_AMOUNT_LOW_THRESHOLD, MAX_BUFFERED_AMOUNT, waitForSendCapacity } from "./flowControl";

class FakeChannel extends EventTarget {
  readyState: RTCDataChannelState = "open";
  bufferedAmount = MAX_BUFFERED_AMOUNT + 1;
  bufferedAmountLowThreshold = 0;
}

describe("DataChannel flow control", () => {
  it("waits for bufferedamountlow before allowing another frame", async () => {
    const channel = new FakeChannel();
    let resolved = false;
    const waiting = waitForSendCapacity(channel as unknown as RTCDataChannel, new AbortController().signal)
      .then(() => { resolved = true; });
    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(channel.bufferedAmountLowThreshold).toBe(BUFFERED_AMOUNT_LOW_THRESHOLD);
    channel.bufferedAmount = BUFFERED_AMOUNT_LOW_THRESHOLD;
    channel.dispatchEvent(new Event("bufferedamountlow"));
    await waiting;
    expect(resolved).toBe(true);
  });

  it("aborts a blocked send", async () => {
    const channel = new FakeChannel();
    const abort = new AbortController();
    const waiting = waitForSendCapacity(channel as unknown as RTCDataChannel, abort.signal);
    abort.abort(new Error("cancelled"));
    await expect(waiting).rejects.toThrow("cancelled");
  });
});
