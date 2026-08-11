export interface SessionPrivacyPolicy {
  enabled: boolean;
  revealPreApprovalNames: boolean;
  recordHistory: boolean;
  persistChat: false;
  includeNotificationContent: boolean;
  retainStateAfterDisconnect: boolean;
}

export function sessionPrivacyPolicy(enabled: boolean): SessionPrivacyPolicy {
  return {
    enabled,
    revealPreApprovalNames: !enabled,
    recordHistory: !enabled,
    persistChat: false,
    includeNotificationContent: !enabled,
    retainStateAfterDisconnect: !enabled,
  };
}

export function safeTransferSummary(
  input: { contentKind: string; fileCount: number; batchTotalSize: number; fileName?: string },
  privacyMode: boolean,
): { label: string; fileName?: string; totalBytes?: number } {
  const label = input.contentKind === "text" ? "Incoming text"
    : input.contentKind === "image" ? "Incoming screenshot"
      : input.contentKind === "secret" ? "Incoming secret"
        : `Incoming transfer · ${input.fileCount} ${input.fileCount === 1 ? "file" : "files"}`;
  return privacyMode ? { label } : { label, fileName: input.fileName, totalBytes: input.batchTotalSize };
}
