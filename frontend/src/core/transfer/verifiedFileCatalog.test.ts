import { beforeEach, describe, expect, it } from "vitest";

import {
  clearVerifiedFileCatalog,
  findVerifiedFile,
  rememberVerifiedFile,
} from "./verifiedFileCatalog";

const values = new Map<string, string>();

beforeEach(() => {
  values.clear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    },
  });
});

describe("verified file catalog", () => {
  it("finds only exact digest and size matches and can be cleared", () => {
    const digest = "A".repeat(43);
    rememberVerifiedFile(digest, 42);
    expect(findVerifiedFile(digest, 42)).toMatchObject({ digest, totalSize: 42 });
    expect(findVerifiedFile(digest, 41)).toBeNull();
    clearVerifiedFileCatalog();
    expect(findVerifiedFile(digest, 42)).toBeNull();
  });

  it("ignores malformed records without blocking transfer", () => {
    values.set("zerodrop.verified-files.v1", "not-json");
    expect(findVerifiedFile("A".repeat(43), 1)).toBeNull();
  });
});
