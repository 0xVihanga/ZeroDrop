export interface TransferHistoryEntry {
  id: string;
  role: "sender" | "receiver";
  fileNames: string[];
  totalBytes: number;
  completedAt: number;
  durationSeconds: number;
  status: "completed" | "cancelled" | "failed";
  verified: boolean;
}

interface HistoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const HISTORY_KEY = "zerodrop.transfer-history.v1";
const HISTORY_ENABLED_KEY = "zerodrop.transfer-history.enabled";
const MAX_HISTORY_ENTRIES = 25;

export function isTransferHistoryEnabled(storage: HistoryStorage = localStorage): boolean {
  return storage.getItem(HISTORY_ENABLED_KEY) === "1";
}

export function setTransferHistoryEnabled(enabled: boolean, storage: HistoryStorage = localStorage): void {
  if (enabled) storage.setItem(HISTORY_ENABLED_KEY, "1");
  else {
    storage.removeItem(HISTORY_ENABLED_KEY);
    storage.removeItem(HISTORY_KEY);
  }
}

export function readTransferHistory(storage: HistoryStorage = localStorage): TransferHistoryEntry[] {
  const raw = storage.getItem(HISTORY_KEY);
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter(isHistoryEntry).slice(0, MAX_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

export function recordTransferHistory(
  entry: Omit<TransferHistoryEntry, "id" | "completedAt">,
  storage: HistoryStorage = localStorage,
): TransferHistoryEntry | null {
  if (!isTransferHistoryEnabled(storage)) return null;
  const recorded: TransferHistoryEntry = {
    ...entry,
    id: crypto.randomUUID(),
    completedAt: Date.now(),
  };
  storage.setItem(HISTORY_KEY, JSON.stringify([
    recorded,
    ...readTransferHistory(storage),
  ].slice(0, MAX_HISTORY_ENTRIES)));
  return recorded;
}

export function clearTransferHistory(storage: HistoryStorage = localStorage): void {
  storage.removeItem(HISTORY_KEY);
}

function isHistoryEntry(value: unknown): value is TransferHistoryEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.id === "string"
    && (entry.role === "sender" || entry.role === "receiver")
    && Array.isArray(entry.fileNames)
    && entry.fileNames.every((name) => typeof name === "string")
    && typeof entry.totalBytes === "number" && Number.isSafeInteger(entry.totalBytes) && entry.totalBytes >= 0
    && typeof entry.completedAt === "number" && Number.isSafeInteger(entry.completedAt) && entry.completedAt > 0
    && typeof entry.durationSeconds === "number" && Number.isFinite(entry.durationSeconds) && entry.durationSeconds >= 0
    && (entry.status === "completed" || entry.status === "cancelled" || entry.status === "failed")
    && typeof entry.verified === "boolean";
}
