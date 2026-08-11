export interface DiscoveredDevice {
  id: string;
  displayName: string;
  transport: "qr" | "pairingCode" | "publicSignaling" | "mdns" | "udp";
  endpoint?: string;
}

export interface DeviceDiscoveryAdapter {
  readonly kind: "browser" | "tauri";
  start(onDevice: (device: DiscoveredDevice) => void): Promise<void>;
  stop(): Promise<void>;
}

export class BrowserDeviceDiscoveryAdapter implements DeviceDiscoveryAdapter {
  readonly kind = "browser" as const;

  async start(_onDevice: (device: DiscoveredDevice) => void): Promise<void> {
    // Browsers cannot safely enumerate LAN services. QR, pairing codes, and the
    // existing public signaling path are exposed by their dedicated workflows.
  }

  async stop(): Promise<void> {}
}

export interface TauriDiscoveryBridge {
  startDiscovery(callback: (device: DiscoveredDevice) => void): Promise<void>;
  stopDiscovery(): Promise<void>;
}

export class TauriDeviceDiscoveryAdapter implements DeviceDiscoveryAdapter {
  readonly kind = "tauri" as const;

  constructor(private readonly bridge: TauriDiscoveryBridge) {}

  start(onDevice: (device: DiscoveredDevice) => void): Promise<void> {
    return this.bridge.startDiscovery(onDevice);
  }

  stop(): Promise<void> {
    return this.bridge.stopDiscovery();
  }
}
