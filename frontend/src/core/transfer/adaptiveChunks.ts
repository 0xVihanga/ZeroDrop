import type { ConnectionQualitySnapshot } from "../webrtc/connectionQuality";

export const ADAPTIVE_CHUNK_SIZES = [
  64 * 1024,
  128 * 1024,
  256 * 1024,
  512 * 1024,
  1024 * 1024,
] as const;

export function chooseAdaptiveChunkSize(
  quality: ConnectionQualitySnapshot | null,
  memoryPressure = currentMemoryPressure(),
  maxMessageSize = Number.MAX_SAFE_INTEGER,
): number {
  let target: number;
  if (memoryPressure !== null && memoryPressure >= 0.8) {
    target = ADAPTIVE_CHUNK_SIZES[0];
  } else if (!quality || quality.rating === "Measuring" || quality.rating === "Poor") {
    target = ADAPTIVE_CHUNK_SIZES[0];
  } else if (quality.rating === "Fair") {
    target = ADAPTIVE_CHUNK_SIZES[1];
  } else if (quality.rating === "Good") {
    target = quality.availableOutgoingBitrate !== null
      && quality.availableOutgoingBitrate >= 15_000_000
      && (quality.rttMs ?? 0) <= 100
      && (quality.packetLossPercent ?? 0) <= 1
      ? ADAPTIVE_CHUNK_SIZES[3]
      : ADAPTIVE_CHUNK_SIZES[2];
  } else {
    target = quality.availableOutgoingBitrate !== null
      && quality.availableOutgoingBitrate >= 50_000_000
      && (quality.rttMs ?? 0) <= 50
      && (quality.packetLossPercent ?? 0) <= 0.5
      ? ADAPTIVE_CHUNK_SIZES[4]
      : ADAPTIVE_CHUNK_SIZES[3];
  }

  const protocolOverhead = 64 * 1024 + 58;
  const safePayloadLimit = Math.max(ADAPTIVE_CHUNK_SIZES[0], maxMessageSize - protocolOverhead);
  return [...ADAPTIVE_CHUNK_SIZES]
    .reverse()
    .find((size) => size <= target && size <= safePayloadLimit)
    ?? ADAPTIVE_CHUNK_SIZES[0];
}

export function currentMemoryPressure(): number | null {
  const memory = (performance as Performance & {
    memory?: { usedJSHeapSize?: unknown; jsHeapSizeLimit?: unknown };
  }).memory;
  if (
    typeof memory?.usedJSHeapSize !== "number"
    || typeof memory.jsHeapSizeLimit !== "number"
    || memory.jsHeapSizeLimit <= 0
  ) return null;
  return Math.max(0, Math.min(1, memory.usedJSHeapSize / memory.jsHeapSizeLimit));
}
