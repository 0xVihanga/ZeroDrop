import { deviceSecurityDatabase, type DeviceSecurityDatabase } from "./deviceDatabase";
import {
  normalizeDeviceName,
  validatePublicIdentity,
  type PublicDeviceIdentity,
  type TrustedDeviceRecord,
} from "./deviceTypes";

export class TrustedDeviceStore {
  constructor(private readonly database: DeviceSecurityDatabase = deviceSecurityDatabase()) {}

  async list(): Promise<TrustedDeviceRecord[]> {
    return (await this.database.listTrusted()).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  get(deviceId: string): Promise<TrustedDeviceRecord | undefined> {
    return this.database.getTrusted(deviceId);
  }

  async add(identity: PublicDeviceIdentity, now = Date.now()): Promise<TrustedDeviceRecord> {
    const validated = validatePublicIdentity(identity);
    const record: TrustedDeviceRecord = {
      ...validated,
      trustEstablishedAt: now,
      lastSeenAt: now,
      autoAccept: false,
    };
    await this.database.putTrusted(record);
    return record;
  }

  async update(
    deviceId: string,
    changes: Pick<Partial<TrustedDeviceRecord>, "nickname" | "autoAccept" | "lastSeenAt">,
  ): Promise<TrustedDeviceRecord> {
    const current = await this.get(deviceId);
    if (!current) throw new Error("Trusted device was not found.");
    const updated: TrustedDeviceRecord = {
      ...current,
      ...(changes.nickname === undefined ? {} : { nickname: normalizeDeviceName(changes.nickname, current.displayName) }),
      ...(typeof changes.autoAccept === "boolean" ? { autoAccept: changes.autoAccept } : {}),
      ...(typeof changes.lastSeenAt === "number" && Number.isSafeInteger(changes.lastSeenAt) ? { lastSeenAt: changes.lastSeenAt } : {}),
    };
    await this.database.putTrusted(updated);
    return updated;
  }

  remove(deviceId: string): Promise<void> {
    return this.database.deleteTrusted(deviceId);
  }

  clear(): Promise<void> {
    return this.database.clearTrusted();
  }
}
