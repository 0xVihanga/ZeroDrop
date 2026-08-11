import { describe, expect, it } from "vitest";

import { MemoryDeviceSecurityDatabase } from "./deviceDatabase";
import { DeviceIdentityStore, publicIdentity } from "./deviceIdentity";
import type { DeviceControlEnvelope } from "./deviceProtocol";
import { SessionDeviceAuthenticator } from "./sessionDeviceAuth";
import { TrustedDeviceStore } from "./trustedDeviceStore";

async function pump(first: DeviceControlEnvelope[], second: DeviceControlEnvelope[], firstAuth: SessionDeviceAuthenticator, secondAuth: SessionDeviceAuthenticator) {
  for (let iterations = 0; iterations < 20 && (first.length > 0 || second.length > 0); iterations += 1) {
    while (first.length > 0) await secondAuth.handle(first.shift()!);
    while (second.length > 0) await firstAuth.handle(second.shift()!);
  }
}

describe("trusted session device authentication", () => {
  it("authenticates known devices with fresh challenges and honors explicit auto-accept", async () => {
    const firstDb = new MemoryDeviceSecurityDatabase();
    const secondDb = new MemoryDeviceSecurityDatabase();
    const first = await new DeviceIdentityStore(firstDb).getOrCreate("Laptop");
    const second = await new DeviceIdentityStore(secondDb).getOrCreate("Phone");
    const firstTrusted = new TrustedDeviceStore(firstDb);
    const secondTrusted = new TrustedDeviceStore(secondDb);
    await firstTrusted.add(publicIdentity(second));
    await secondTrusted.add(publicIdentity(first));
    await firstTrusted.update(second.deviceId, { autoAccept: true });

    const firstOutbound: DeviceControlEnvelope[] = [];
    const secondOutbound: DeviceControlEnvelope[] = [];
    const firstAuth = new SessionDeviceAuthenticator({ sessionId: "session_auth_1234", send: (message) => firstOutbound.push(message), identityStore: new DeviceIdentityStore(firstDb), trustedDevices: firstTrusted });
    const secondAuth = new SessionDeviceAuthenticator({ sessionId: "session_auth_1234", send: (message) => secondOutbound.push(message), identityStore: new DeviceIdentityStore(secondDb), trustedDevices: secondTrusted });
    await Promise.all([firstAuth.start(), secondAuth.start()]);
    await pump(firstOutbound, secondOutbound, firstAuth, secondAuth);

    expect((await firstAuth.whenReady()).trustState).toBe("verified");
    expect(firstAuth.getSnapshot().autoAccept).toBe(true);
    expect((await secondAuth.whenReady()).trustState).toBe("verified");
    expect(secondAuth.getSnapshot().autoAccept).toBe(false);
  });

  it("rejects a known device ID that presents a changed key", async () => {
    const localDb = new MemoryDeviceSecurityDatabase();
    const oldRemoteDb = new MemoryDeviceSecurityDatabase();
    const changedRemoteDb = new MemoryDeviceSecurityDatabase();
    const local = await new DeviceIdentityStore(localDb).getOrCreate("Laptop");
    const oldRemote = await new DeviceIdentityStore(oldRemoteDb).getOrCreate("Phone");
    const changed = await new DeviceIdentityStore(changedRemoteDb).getOrCreate("Phone reset");
    changedRemoteDb.identity = { ...changed, deviceId: oldRemote.deviceId };
    const trusted = new TrustedDeviceStore(localDb);
    await trusted.add(publicIdentity(oldRemote));

    const localOutbound: DeviceControlEnvelope[] = [];
    const remoteOutbound: DeviceControlEnvelope[] = [];
    const localAuth = new SessionDeviceAuthenticator({ sessionId: "session_auth_5678", send: (message) => localOutbound.push(message), identityStore: new DeviceIdentityStore(localDb), trustedDevices: trusted });
    const remoteAuth = new SessionDeviceAuthenticator({ sessionId: "session_auth_5678", send: (message) => remoteOutbound.push(message), identityStore: new DeviceIdentityStore(changedRemoteDb), trustedDevices: new TrustedDeviceStore(changedRemoteDb) });
    await Promise.all([localAuth.start(), remoteAuth.start()]);
    while (remoteOutbound.length > 0) await localAuth.handle(remoteOutbound.shift()!);

    await expect(localAuth.whenReady()).rejects.toThrow(/identity changed/i);
    expect(localAuth.getSnapshot().trustState).toBe("identityChanged");
    expect(localAuth.getSnapshot().autoAccept).toBe(false);
    expect(local.deviceId).not.toBe(oldRemote.deviceId);
  });

  it("requires explicit code confirmation for an untrusted session", async () => {
    const firstDb = new MemoryDeviceSecurityDatabase();
    const secondDb = new MemoryDeviceSecurityDatabase();
    await new DeviceIdentityStore(firstDb).getOrCreate("One");
    await new DeviceIdentityStore(secondDb).getOrCreate("Two");
    const firstOutbound: DeviceControlEnvelope[] = [];
    const secondOutbound: DeviceControlEnvelope[] = [];
    const firstAuth = new SessionDeviceAuthenticator({ sessionId: "session_auth_9012", send: (message) => firstOutbound.push(message), identityStore: new DeviceIdentityStore(firstDb), trustedDevices: new TrustedDeviceStore(firstDb) });
    const secondAuth = new SessionDeviceAuthenticator({ sessionId: "session_auth_9012", send: (message) => secondOutbound.push(message), identityStore: new DeviceIdentityStore(secondDb), trustedDevices: new TrustedDeviceStore(secondDb) });
    await Promise.all([firstAuth.start(), secondAuth.start()]);
    await pump(firstOutbound, secondOutbound, firstAuth, secondAuth);
    expect(firstAuth.getSnapshot().verificationCode).toBe(secondAuth.getSnapshot().verificationCode);
    let confirmed = false;
    const waiting = firstAuth.waitForUserConfirmation().then(() => { confirmed = true; });
    await Promise.resolve();
    expect(confirmed).toBe(false);
    await firstAuth.confirmVerification(true);
    await waiting;
    expect(firstAuth.getSnapshot().verificationConfirmed).toBe(true);
  });
});
