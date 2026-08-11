import { describe, expect, it, vi } from "vitest";
import { filterCommands } from "./commandPalette";
import { notificationMessage } from "./notifications";
import { safeTransferSummary, sessionPrivacyPolicy } from "./privacyMode";
import { summarizeSessionActivity } from "./sessionActivity";
import { BrowserDeviceDiscoveryAdapter, TauriDeviceDiscoveryAdapter } from "../discovery/deviceDiscovery";

describe("integrated session feature policies", () => {
  it("redacts approval and notification details in Privacy Mode", () => {
    expect(sessionPrivacyPolicy(true)).toMatchObject({ recordHistory: false, includeNotificationContent: false, persistChat: false });
    expect(safeTransferSummary({ contentKind: "file", fileCount: 2, batchTotalSize: 10, fileName: "private.txt" }, true)).not.toHaveProperty("fileName");
    expect(notificationMessage("incomingTransfer", { privacyMode: true, detail: "private.txt" }).body).not.toContain("private.txt");
    expect(notificationMessage("incomingTransfer", { privacyMode: false, detail: "private.txt" }).body).toContain("private.txt");
  });

  it("filters keyboard palette commands without duplicating their actions", () => {
    expect(filterCommands("privacy").map((command) => command.id)).toContain("togglePrivacyMode");
    expect(filterCommands("devices").map((command) => command.id)).toContain("openDevices");
  });

  it("counts session activity without retaining binary data", () => {
    const activity = summarizeSessionActivity("receiver", [
      { transferId: crypto.randomUUID(), entryKind: "file", fileName: "a", relativePath: "a", totalBytes: 4, contentKind: "text", transferredBytes: 4, state: "completed" },
      { transferId: crypto.randomUUID(), entryKind: "file", fileName: "b", relativePath: "b", totalBytes: 5, contentKind: "clipboard", transferredBytes: 5, state: "completed" },
    ], 9, 3);
    expect(activity).toEqual({ filesSent: 0, filesReceived: 2, textShares: 1, clipboardShares: 1, chatMessages: 3, totalBytesTransferred: 9 });
  });

  it("keeps browser discovery passive and delegates future desktop discovery", async () => {
    const browser = new BrowserDeviceDiscoveryAdapter();
    const callback = vi.fn();
    await browser.start(callback);
    expect(callback).not.toHaveBeenCalled();
    const bridge = { startDiscovery: vi.fn(async () => undefined), stopDiscovery: vi.fn(async () => undefined) };
    const tauri = new TauriDeviceDiscoveryAdapter(bridge);
    await tauri.start(callback);
    await tauri.stop();
    expect(bridge.startDiscovery).toHaveBeenCalledWith(callback);
    expect(bridge.stopDiscovery).toHaveBeenCalled();
  });
});
