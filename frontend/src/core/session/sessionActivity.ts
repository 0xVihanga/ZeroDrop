import type { TransferFileSnapshot } from "../transfer/TransferManager";
import type { SessionActivitySnapshot } from "../TransferSession";

export function summarizeSessionActivity(
  role: "sender" | "receiver",
  files: readonly TransferFileSnapshot[],
  totalBytesTransferred: number,
  chatMessages: number,
): SessionActivitySnapshot {
  const completedFiles = files.filter((file) => file.entryKind === "file");
  return {
    filesSent: role === "sender" ? completedFiles.length : 0,
    filesReceived: role === "receiver" ? completedFiles.length : 0,
    textShares: completedFiles.filter((file) => file.contentKind === "text").length,
    clipboardShares: completedFiles.filter((file) => file.contentKind === "clipboard").length,
    chatMessages,
    totalBytesTransferred,
  };
}
