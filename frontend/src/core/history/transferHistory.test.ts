import { beforeAll, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";

import {
  isTransferHistoryEnabled,
  readTransferHistory,
  recordTransferHistory,
  setTransferHistoryEnabled,
} from "./transferHistory";

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

beforeAll(() => {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
});

describe("local transfer history", () => {
  it("is opt-in and records only non-secret completion metadata", () => {
    const storage = new MemoryStorage();
    const entry = { role: "sender" as const, fileNames: ["a.txt"], totalBytes: 4, durationSeconds: 1.5, status: "completed" as const, verified: true };
    expect(recordTransferHistory(entry, storage)).toBeNull();
    setTransferHistoryEnabled(true, storage);
    const recorded = recordTransferHistory(entry, storage);
    expect(isTransferHistoryEnabled(storage)).toBe(true);
    expect(readTransferHistory(storage)).toEqual([recorded]);
    expect(JSON.stringify(readTransferHistory(storage))).not.toMatch(/room|transferId|key|pin/i);
  });

  it("clears entries when history is disabled", () => {
    const storage = new MemoryStorage();
    setTransferHistoryEnabled(true, storage);
    recordTransferHistory({ role: "receiver", fileNames: ["photo.png"], totalBytes: 8, durationSeconds: 2, status: "failed", verified: false }, storage);
    setTransferHistoryEnabled(false, storage);
    expect(isTransferHistoryEnabled(storage)).toBe(false);
    expect(readTransferHistory(storage)).toEqual([]);
  });
});
