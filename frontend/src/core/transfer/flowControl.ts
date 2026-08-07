export const DEFAULT_MAX_BUFFERED_AMOUNT = 1024 * 1024;
export const DEFAULT_BUFFERED_AMOUNT_LOW_THRESHOLD = 512 * 1024;

export interface FlowControlThresholds {
  highWaterBytes: number;
  lowWaterBytes: number;
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function flowControlThresholdsFromEnvironment(): FlowControlThresholds {
  const highWaterBytes = positiveInteger(
    process.env.NEXT_PUBLIC_DATA_CHANNEL_HIGH_WATER_BYTES,
    DEFAULT_MAX_BUFFERED_AMOUNT,
  );
  const configuredLow = positiveInteger(
    process.env.NEXT_PUBLIC_DATA_CHANNEL_LOW_WATER_BYTES,
    DEFAULT_BUFFERED_AMOUNT_LOW_THRESHOLD,
  );
  return {
    highWaterBytes,
    lowWaterBytes: Math.min(configuredLow, Math.max(1, highWaterBytes - 1)),
  };
}

export async function waitForSendCapacity(
  channel: RTCDataChannel,
  signal: AbortSignal,
  thresholds = flowControlThresholdsFromEnvironment(),
): Promise<void> {
  if (signal.aborted) throw signal.reason ?? new Error("Transfer cancelled.");
  if (channel.readyState !== "open") throw new Error("Data channel is not open.");
  if (channel.bufferedAmount <= thresholds.highWaterBytes) return;
  channel.bufferedAmountLowThreshold = thresholds.lowWaterBytes;

  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      channel.removeEventListener("bufferedamountlow", onLow);
      channel.removeEventListener("close", onClose);
      channel.removeEventListener("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const finish = () => {
      cleanup();
      resolve();
    };
    const fail = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const onLow = () => {
      if (channel.bufferedAmount <= thresholds.lowWaterBytes) finish();
    };
    const onClose = () => fail(new Error("Data channel closed while applying backpressure."));
    const onError = () => fail(new Error("Data channel failed while applying backpressure."));
    const onAbort = () => fail(signal.reason ?? new Error("Transfer cancelled."));
    channel.addEventListener("bufferedamountlow", onLow);
    channel.addEventListener("close", onClose, { once: true });
    channel.addEventListener("error", onError, { once: true });
    signal.addEventListener("abort", onAbort, { once: true });
    onLow();
  });
}
