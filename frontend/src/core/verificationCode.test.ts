import { beforeAll, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";

import { deriveVerificationCode } from "./verificationCode";

beforeAll(() => {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
});

describe("device verification code", () => {
  it("is deterministic, six digits, and session-specific", async () => {
    const sender = await deriveVerificationCode("room-one");
    const receiver = await deriveVerificationCode("room-one");
    const other = await deriveVerificationCode("room-two");
    expect(sender).toBe(receiver);
    expect(sender).toMatch(/^\d{6}$/);
    expect(other).not.toBe(sender);
  });
});
