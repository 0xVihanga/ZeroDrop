import type { LocalDeviceIdentity, TrustedDeviceRecord } from "./deviceTypes";

const DATABASE_NAME = "zerodrop-device-security-v1";
const DATABASE_VERSION = 1;
const IDENTITY_STORE = "identity";
const TRUSTED_STORE = "trustedDevices";
const LOCAL_IDENTITY_KEY = "local";

export interface DeviceSecurityDatabase {
  getIdentity(): Promise<LocalDeviceIdentity | undefined>;
  putIdentity(identity: LocalDeviceIdentity): Promise<void>;
  deleteIdentity(): Promise<void>;
  listTrusted(): Promise<TrustedDeviceRecord[]>;
  getTrusted(deviceId: string): Promise<TrustedDeviceRecord | undefined>;
  putTrusted(record: TrustedDeviceRecord): Promise<void>;
  deleteTrusted(deviceId: string): Promise<void>;
  clearTrusted(): Promise<void>;
}

export class IndexedDbDeviceSecurityDatabase implements DeviceSecurityDatabase {
  async getIdentity(): Promise<LocalDeviceIdentity | undefined> {
    return this.request<LocalDeviceIdentity | undefined>(IDENTITY_STORE, "readonly", (store) => store.get(LOCAL_IDENTITY_KEY));
  }

  async putIdentity(identity: LocalDeviceIdentity): Promise<void> {
    await this.request(IDENTITY_STORE, "readwrite", (store) => store.put(identity, LOCAL_IDENTITY_KEY));
  }

  async deleteIdentity(): Promise<void> {
    await this.request(IDENTITY_STORE, "readwrite", (store) => store.delete(LOCAL_IDENTITY_KEY));
  }

  async listTrusted(): Promise<TrustedDeviceRecord[]> {
    return this.request<TrustedDeviceRecord[]>(TRUSTED_STORE, "readonly", (store) => store.getAll());
  }

  async getTrusted(deviceId: string): Promise<TrustedDeviceRecord | undefined> {
    return this.request<TrustedDeviceRecord | undefined>(TRUSTED_STORE, "readonly", (store) => store.get(deviceId));
  }

  async putTrusted(record: TrustedDeviceRecord): Promise<void> {
    await this.request(TRUSTED_STORE, "readwrite", (store) => store.put(record));
  }

  async deleteTrusted(deviceId: string): Promise<void> {
    await this.request(TRUSTED_STORE, "readwrite", (store) => store.delete(deviceId));
  }

  async clearTrusted(): Promise<void> {
    await this.request(TRUSTED_STORE, "readwrite", (store) => store.clear());
  }

  private async request<T>(
    storeName: string,
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => IDBRequest,
  ): Promise<T> {
    const database = await openDatabase();
    return new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      const request = operation(transaction.objectStore(storeName));
      request.onsuccess = () => resolve(request.result as T);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
      transaction.oncomplete = () => database.close();
      transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed."));
    });
  }
}

export class MemoryDeviceSecurityDatabase implements DeviceSecurityDatabase {
  identity?: LocalDeviceIdentity;
  trusted = new Map<string, TrustedDeviceRecord>();

  async getIdentity() { return this.identity; }
  async putIdentity(identity: LocalDeviceIdentity) { this.identity = identity; }
  async deleteIdentity() { this.identity = undefined; }
  async listTrusted() { return [...this.trusted.values()]; }
  async getTrusted(deviceId: string) { return this.trusted.get(deviceId); }
  async putTrusted(record: TrustedDeviceRecord) { this.trusted.set(record.deviceId, record); }
  async deleteTrusted(deviceId: string) { this.trusted.delete(deviceId); }
  async clearTrusted() { this.trusted.clear(); }
}

let sharedDatabase: DeviceSecurityDatabase | null = null;

export function deviceSecurityDatabase(): DeviceSecurityDatabase {
  sharedDatabase ??= new IndexedDbDeviceSecurityDatabase();
  return sharedDatabase;
}

function openDatabase(): Promise<IDBDatabase> {
  if (!globalThis.indexedDB) {
    return Promise.reject(new Error("IndexedDB is unavailable; device identity cannot be persisted safely."));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(IDENTITY_STORE)) database.createObjectStore(IDENTITY_STORE);
      if (!database.objectStoreNames.contains(TRUSTED_STORE)) database.createObjectStore(TRUSTED_STORE, { keyPath: "deviceId" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open the ZeroDrop device database."));
  });
}
