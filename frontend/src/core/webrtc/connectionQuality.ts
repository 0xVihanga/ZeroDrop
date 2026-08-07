export type ConnectionQualityRating = "Excellent" | "Good" | "Fair" | "Poor" | "Measuring";
export type ConnectionPath = "Direct P2P" | "TURN Relay" | "Unknown path";

export interface ConnectionQualitySnapshot {
  rating: ConnectionQualityRating;
  path: ConnectionPath;
  rttMs: number | null;
  packetLossPercent: number | null;
  availableOutgoingBitrate: number | null;
}

export type SafeStatsRecord = {
  id: string;
  type: string;
  [field: string]: unknown;
};

export function deriveConnectionQuality(stats: readonly SafeStatsRecord[]): ConnectionQualitySnapshot {
  const byId = new Map(stats.map((stat) => [stat.id, stat]));
  const transport = stats.find((stat) => stat.type === "transport");
  const selectedPairId = typeof transport?.selectedCandidatePairId === "string"
    ? transport.selectedCandidatePairId
    : undefined;
  const pair = (selectedPairId ? byId.get(selectedPairId) : undefined)
    ?? stats.find((stat) => stat.type === "candidate-pair" && stat.state === "succeeded" && stat.nominated === true);
  const local = typeof pair?.localCandidateId === "string" ? byId.get(pair.localCandidateId) : undefined;
  const remote = typeof pair?.remoteCandidateId === "string" ? byId.get(pair.remoteCandidateId) : undefined;
  const candidateTypes = [local?.candidateType, remote?.candidateType];
  const path: ConnectionPath = candidateTypes.includes("relay")
    ? "TURN Relay"
    : pair && candidateTypes.some((type) => typeof type === "string")
      ? "Direct P2P"
      : "Unknown path";

  const rttSeconds = numberField(pair?.currentRoundTripTime)
    ?? stats.map((stat) => numberField(stat.roundTripTime)).find((value) => value !== null)
    ?? null;
  const rttMs = rttSeconds === null ? null : Math.max(0, rttSeconds * 1_000);
  const bitrate = numberField(pair?.availableOutgoingBitrate);
  let packetsLost = 0;
  let packetsReceived = 0;
  let hasLossStats = false;
  for (const stat of stats) {
    const lost = numberField(stat.packetsLost);
    const received = numberField(stat.packetsReceived);
    if (lost === null || received === null || lost < 0 || received < 0) continue;
    packetsLost += lost;
    packetsReceived += received;
    hasLossStats = true;
  }
  const packetLossPercent = hasLossStats && packetsLost + packetsReceived > 0
    ? (packetsLost / (packetsLost + packetsReceived)) * 100
    : null;

  return {
    rating: rateConnection(rttMs, packetLossPercent, bitrate, Boolean(pair)),
    path,
    rttMs,
    packetLossPercent,
    availableOutgoingBitrate: bitrate,
  };
}

function numberField(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function rateConnection(
  rttMs: number | null,
  lossPercent: number | null,
  bitrate: number | null,
  hasSelectedPair: boolean,
): ConnectionQualityRating {
  if (rttMs === null && lossPercent === null && bitrate === null) {
    return hasSelectedPair ? "Good" : "Measuring";
  }
  let severity = 0;
  if (rttMs !== null) severity = Math.max(severity, rttMs > 400 ? 3 : rttMs > 200 ? 2 : rttMs > 100 ? 1 : 0);
  if (lossPercent !== null) severity = Math.max(severity, lossPercent > 8 ? 3 : lossPercent > 3 ? 2 : lossPercent > 1 ? 1 : 0);
  if (bitrate !== null) severity = Math.max(severity, bitrate < 500_000 ? 3 : bitrate < 1_500_000 ? 2 : bitrate < 5_000_000 ? 1 : 0);
  return (["Excellent", "Good", "Fair", "Poor"] as const)[severity];
}
