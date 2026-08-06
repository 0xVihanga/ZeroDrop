export const MAX_BUFFERED_AMOUNT = 1024 * 1024;
export const BUFFERED_AMOUNT_LOW_THRESHOLD = 512 * 1024;

export async function waitForSendCapacity(
  channel: RTCDataChannel,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) throw signal.reason ?? new Error("Transfer cancelled.");
  if (channel.readyState !== "open") throw new Error("Data channel is not open.");
  if (channel.bufferedAmount <= MAX_BUFFERED_AMOUNT) return;
  channel.bufferedAmountLowThreshold = BUFFERED_AMOUNT_LOW_THRESHOLD;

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
      if (channel.bufferedAmount <= BUFFERED_AMOUNT_LOW_THRESHOLD) finish();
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
