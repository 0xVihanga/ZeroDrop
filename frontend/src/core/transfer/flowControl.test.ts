import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_BUFFERED_AMOUNT_LOW_THRESHOLD,
  DEFAULT_MAX_BUFFERED_AMOUNT,
  flowControlThresholdsFromEnvironment,
  waitForSendCapacity,
} from "./flowControl";

class FakeChannel extends EventTarget {
  readyState: RTCDataChannelState = "open";
  bufferedAmount = DEFAULT_MAX_BUFFERED_AMOUNT + 1;
  bufferedAmountLowThreshold = 0;
}

describe("DataChannel flow control", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("waits for bufferedamountlow before allowing another frame", async () => {
    const channel = new FakeChannel();
    let resolved = false;
    const waiting = waitForSendCapacity(channel as unknown as RTCDataChannel, new AbortController().signal)
      .then(() => { resolved = true; });
    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(channel.bufferedAmountLowThreshold).toBe(DEFAULT_BUFFERED_AMOUNT_LOW_THRESHOLD);
    channel.bufferedAmount = DEFAULT_BUFFERED_AMOUNT_LOW_THRESHOLD;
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

  it("loads bounded thresholds from the environment", () => {
    vi.stubEnv("NEXT_PUBLIC_DATA_CHANNEL_HIGH_WATER_BYTES", "262144");
    vi.stubEnv("NEXT_PUBLIC_DATA_CHANNEL_LOW_WATER_BYTES", "131072");
    expect(flowControlThresholdsFromEnvironment()).toEqual({
      highWaterBytes: 262144,
      lowWaterBytes: 131072,
    });
  });
});
