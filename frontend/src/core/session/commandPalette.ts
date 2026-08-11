export type ZeroDropCommandId =
  | "sendFiles"
  | "sendText"
  | "pasteImage"
  | "sendClipboard"
  | "openChat"
  | "copyShareLink"
  | "showQr"
  | "openDevices"
  | "openSessionDashboard"
  | "openDiagnostics"
  | "openTransferHistory"
  | "togglePrivacyMode"
  | "disconnectSession";

export interface ZeroDropCommand {
  id: ZeroDropCommandId;
  label: string;
  keywords: string;
}

export const ZERO_DROP_COMMANDS: readonly ZeroDropCommand[] = [
  { id: "sendFiles", label: "Send files", keywords: "upload drag folder" },
  { id: "sendText", label: "Send text", keywords: "note code url" },
  { id: "pasteImage", label: "Paste image", keywords: "screenshot clipboard" },
  { id: "sendClipboard", label: "Send clipboard", keywords: "copy paste" },
  { id: "openChat", label: "Open chat", keywords: "message conversation" },
  { id: "copyShareLink", label: "Copy share link", keywords: "url" },
  { id: "showQr", label: "Show QR code", keywords: "scan" },
  { id: "openDevices", label: "Open devices", keywords: "trusted pairing" },
  { id: "openSessionDashboard", label: "Open session dashboard", keywords: "connection security" },
  { id: "openDiagnostics", label: "Open diagnostics", keywords: "network webrtc" },
  { id: "openTransferHistory", label: "Open transfer history", keywords: "recent" },
  { id: "togglePrivacyMode", label: "Enable or disable Privacy Mode", keywords: "private metadata" },
  { id: "disconnectSession", label: "Disconnect session", keywords: "cancel close" },
];

export const ZERODROP_COMMAND_EVENT = "zerodrop:command";

export function filterCommands(query: string): readonly ZeroDropCommand[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return ZERO_DROP_COMMANDS;
  return ZERO_DROP_COMMANDS.filter((command) => `${command.label} ${command.keywords}`.toLowerCase().includes(normalized));
}

export function dispatchZeroDropCommand(id: ZeroDropCommandId): void {
  window.dispatchEvent(new CustomEvent<ZeroDropCommandId>(ZERODROP_COMMAND_EVENT, { detail: id }));
}
