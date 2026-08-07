const STORAGE_KEY = "zerodrop.verified-files.v1";
const MAX_RECORDS = 200;

export interface VerifiedFileRecord {
  digest: string;
  totalSize: number;
  verifiedAt: string;
}

export function findVerifiedFile(digest: string, totalSize: number): VerifiedFileRecord | null {
  return readCatalog().find((record) => record.digest === digest && record.totalSize === totalSize) ?? null;
}

export function rememberVerifiedFile(digest: string, totalSize: number): void {
  if (!validDigest(digest) || !Number.isSafeInteger(totalSize) || totalSize < 0) return;
  const records = readCatalog().filter(
    (record) => record.digest !== digest || record.totalSize !== totalSize,
  );
  records.unshift({ digest, totalSize, verifiedAt: new Date().toISOString() });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records.slice(0, MAX_RECORDS)));
  } catch {
    // Deduplication is an optional local optimization; storage failures must not block transfer.
  }
}

export function clearVerifiedFileCatalog(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Local storage may be disabled by browser policy.
  }
}

function readCatalog(): VerifiedFileRecord[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter((record): record is VerifiedFileRecord => (
      typeof record === "object"
      && record !== null
      && validDigest((record as Partial<VerifiedFileRecord>).digest)
      && Number.isSafeInteger((record as Partial<VerifiedFileRecord>).totalSize)
      && (record as Partial<VerifiedFileRecord>).totalSize! >= 0
      && typeof (record as Partial<VerifiedFileRecord>).verifiedAt === "string"
    )).slice(0, MAX_RECORDS);
  } catch {
    return [];
  }
}

function validDigest(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}
