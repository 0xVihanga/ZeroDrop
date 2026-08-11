import { describe, expect, it } from "vitest";

import { MemoryDeviceSecurityDatabase } from "./deviceDatabase";
import { DeviceIdentityStore, publicIdentity } from "./deviceIdentity";
import {
  DeviceMessageReplayGuard,
  createDeviceEnvelope,
  createPairingChallenge,
  derivePairingVerificationCode,
  parseDeviceEnvelope,
  signPairingChallenge,
  verifyPairingChallenge,
} from "./deviceProtocol";
import { TrustedDeviceStore } from "./trustedDeviceStore";
import { normalizeDeviceName, publicKeysEqual } from "./deviceTypes";

describe("Phase B device identity", () => {
  it("creates and persists a non-exportable local identity", async () => {
    const database = new MemoryDeviceSecurityDatabase();
    const store = new DeviceIdentityStore(database);
    const first = await store.getOrCreate("My Laptop");
    const second = await store.getOrCreate("ignored");
    expect(second.deviceId).toBe(first.deviceId);
    expect(second.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("jwk", first.privateKey)).rejects.toThrow();
  });

  it("generates independent identities and resets local trust", async () => {
    const firstDb = new MemoryDeviceSecurityDatabase();
    const secondDb = new MemoryDeviceSecurityDatabase();
    const firstStore = new DeviceIdentityStore(firstDb);
    const secondStore = new DeviceIdentityStore(secondDb);
    const first = await firstStore.getOrCreate("One");
    const second = await secondStore.getOrCreate("Two");
    expect(first.deviceId).not.toBe(second.deviceId);
    await new TrustedDeviceStore(firstDb).add(publicIdentity(second));
    const reset = await firstStore.reset();
    expect(reset.deviceId).not.toBe(first.deviceId);
    expect(await new TrustedDeviceStore(firstDb).list()).toEqual([]);
  });

  it("signs pairing challenges and rejects invalid signatures", async () => {
    const first = await new DeviceIdentityStore(new MemoryDeviceSecurityDatabase()).getOrCreate("One");
    const second = await new DeviceIdentityStore(new MemoryDeviceSecurityDatabase()).getOrCreate("Two");
    const challenge = createPairingChallenge("PAIRCODE1234", publicIdentity(first), publicIdentity(second));
    const signature = await signPairingChallenge(first, challenge);
    expect(await verifyPairingChallenge(challenge, signature)).toBe(true);
    const wrongSignature = await signPairingChallenge(second, { ...challenge, signer: publicIdentity(second) });
    expect(await verifyPairingChallenge(challenge, wrongSignature)).toBe(false);
  });

  it("derives the same verification code regardless of peer ordering", async () => {
    const first = await new DeviceIdentityStore(new MemoryDeviceSecurityDatabase()).getOrCreate("One");
    const second = await new DeviceIdentityStore(new MemoryDeviceSecurityDatabase()).getOrCreate("Two");
    const nonceA = "A".repeat(43);
    const nonceB = "B".repeat(43);
    expect(await derivePairingVerificationCode("PAIRCODE1234", publicIdentity(first), publicIdentity(second), nonceA, nonceB))
      .toBe(await derivePairingVerificationCode("PAIRCODE1234", publicIdentity(second), publicIdentity(first), nonceB, nonceA));
  });

  it("persists, updates, and removes trust with auto-accept disabled by default", async () => {
    const database = new MemoryDeviceSecurityDatabase();
    const remote = await new DeviceIdentityStore(new MemoryDeviceSecurityDatabase()).getOrCreate("Phone");
    const trusted = new TrustedDeviceStore(database);
    const added = await trusted.add(publicIdentity(remote), 100);
    expect(added.autoAccept).toBe(false);
    expect((await trusted.list())[0]?.displayName).toBe("Phone");
    expect((await trusted.update(remote.deviceId, { nickname: "My Phone", autoAccept: true })).autoAccept).toBe(true);
    await trusted.remove(remote.deviceId);
    expect(await trusted.get(remote.deviceId)).toBeUndefined();
  });

  it("detects key changes and rejects malformed names", async () => {
    const first = await new DeviceIdentityStore(new MemoryDeviceSecurityDatabase()).getOrCreate("One");
    const second = await new DeviceIdentityStore(new MemoryDeviceSecurityDatabase()).getOrCreate("Two");
    expect(publicKeysEqual(first.publicKey, second.publicKey)).toBe(false);
    expect(() => normalizeDeviceName("bad\u0000name")).toThrow(/control/i);
    expect(() => normalizeDeviceName("x".repeat(65))).toThrow(/64/);
    expect(normalizeDeviceName("  My   Laptop  ")).toBe("My Laptop");
  });

  it("rejects expired, oversized, and duplicate control messages", () => {
    const sessionId = "PAIRCODE1234";
    const envelope = createDeviceEnvelope("pairingAbort", sessionId, { reason: "cancelled" }, sessionId, 1_000);
    const encoded = JSON.stringify(envelope);
    expect(() => parseDeviceEnvelope(encoded, sessionId, { now: 1_000 + 5 * 60_000 + 1, expiresAt: 1_000 + 5 * 60_000 })).toThrow(/expired/i);
    const guard = new DeviceMessageReplayGuard();
    parseDeviceEnvelope(encoded, sessionId, { now: 1_000, expiresAt: 1_000 + 5 * 60_000, replayGuard: guard });
    expect(() => parseDeviceEnvelope(encoded, sessionId, { now: 1_000, expiresAt: 1_000 + 5 * 60_000, replayGuard: guard })).toThrow(/duplicate/i);
    expect(() => parseDeviceEnvelope("x".repeat(17 * 1024), sessionId)).toThrow(/too large/i);
  });
});
