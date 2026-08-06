export class IceCandidateQueue {
  private readonly pending: RTCIceCandidateInit[] = [];
  private readonly seen = new Set<string>();

  get size(): number {
    return this.pending.length;
  }

  add(candidate: RTCIceCandidateInit): boolean {
    const key = JSON.stringify([
      candidate.candidate ?? "",
      candidate.sdpMid ?? null,
      candidate.sdpMLineIndex ?? null,
    ]);
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    this.pending.push(candidate);
    return true;
  }

  async flush(add: (candidate: RTCIceCandidateInit) => Promise<void>): Promise<void> {
    for (const candidate of this.pending.splice(0)) await add(candidate);
  }

  clear(): void {
    this.pending.length = 0;
    this.seen.clear();
  }
}
