"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { DuplicateFileCandidate, ReceivedFile, TransferRequestCandidate } from "../../core/transfer/TransferManager";
import { recordTransferHistory } from "../../core/history/transferHistory";
import { useTransferSession } from "../../hooks/useTransferSession";
import TransferStatus from "./TransferStatus";
import {
  openFolderEntrySink,
  type WritableDirectoryHandle,
} from "../../core/transfer/folderTransfer";
import { findVerifiedFile, rememberVerifiedFile } from "../../core/transfer/verifiedFileCatalog";
import { isTransferHistoryEnabled } from "../../core/history/transferHistory";
import { formatFileSize } from "../FileUploader";
import type { ReceivedShareContent } from "../../core/share/shareContent";
import { validateSharedImage, validateSharedText } from "../../core/share/contentTypes";
import { safeTransferSummary } from "../../core/session/privacyMode";
import { showZeroDropNotification } from "../../core/session/notifications";
import SessionTools from "../session/SessionTools";

export default function ReceiverPanel({
  roomId,
  encryptionKey,
  expiresAt,
  oneTime,
  folderDestination,
  onContentReceived,
  onSessionReleased,
  privacyMode,
}: {
  roomId: string;
  encryptionKey: CryptoKey;
  expiresAt?: number;
  oneTime?: boolean;
  folderDestination?: WritableDirectoryHandle;
  onContentReceived: (content: ReceivedShareContent) => void;
  onSessionReleased: () => void;
  privacyMode: boolean;
}) {
  const [duplicateCandidate, setDuplicateCandidate] = useState<DuplicateFileCandidate | null>(null);
  const [transferRequest, setTransferRequest] = useState<TransferRequestCandidate | null>(null);
  const duplicateResolver = useRef<((skip: boolean) => void) | null>(null);
  const approvalResolver = useRef<((accepted: boolean) => void) | null>(null);
  const openEntrySink = useCallback((file: DuplicateFileCandidate & { entryKind: "file" | "directory" }) => {
    if (!folderDestination || file.contentKind !== "file") return null;
    return openFolderEntrySink(folderDestination, file);
  }, [folderDestination]);
  const receive = useCallback(async (file: ReceivedFile) => {
    if (file.contentKind === "text" || file.contentKind === "clipboard") {
      const text = await file.blob.text();
      validateSharedText(text);
      onContentReceived({
        kind: "text",
        text,
        fileName: file.fileName,
        mimeType: file.mimeType,
        totalSize: file.totalSize,
      });
      return;
    }
    if (file.contentKind === "secret") {
      const secret = await file.blob.text();
      validateSharedText(secret);
      onContentReceived({ kind: "secret", secret, expiresAt, totalSize: file.totalSize });
      return;
    }
    if (file.contentKind === "image") {
      validateSharedImage(file.blob);
      onContentReceived({
        kind: "image",
        blob: file.blob,
        fileName: file.fileName,
        mimeType: file.mimeType,
        totalSize: file.totalSize,
      });
      return;
    }
    if (folderDestination) {
      if (!privacyMode && file.entryKind === "file" && isTransferHistoryEnabled()) {
        rememberVerifiedFile(file.integrityDigest, file.totalSize);
      }
      return;
    }
    if (file.entryKind === "directory") {
      throw new Error("Choose a destination before receiving a folder.");
    }
    const objectUrl = URL.createObjectURL(file.blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = file.fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    if (!privacyMode && isTransferHistoryEnabled()) rememberVerifiedFile(file.integrityDigest, file.totalSize);
  }, [expiresAt, folderDestination, onContentReceived, privacyMode]);
  const decideDuplicate = useCallback((candidate: DuplicateFileCandidate) => {
    if (
      privacyMode
      || candidate.contentKind !== "file"
      ||
      !isTransferHistoryEnabled()
      || !findVerifiedFile(candidate.integrityDigest, candidate.totalSize)
    ) return false;
    duplicateResolver.current?.(false);
    return new Promise<boolean>((resolve) => {
      duplicateResolver.current = resolve;
      setDuplicateCandidate(candidate);
    });
  }, [privacyMode]);
  const resolveDuplicate = useCallback((skip: boolean) => {
    const resolve = duplicateResolver.current;
    duplicateResolver.current = null;
    setDuplicateCandidate(null);
    resolve?.(skip);
  }, []);
  const requestApproval = useCallback((request: TransferRequestCandidate) => {
    approvalResolver.current?.(false);
    return new Promise<boolean>((resolve) => {
      approvalResolver.current = resolve;
      setTransferRequest(request);
      showZeroDropNotification("incomingTransfer", { privacyMode });
    });
  }, [privacyMode]);
  const resolveApproval = useCallback((accepted: boolean) => {
    const resolve = approvalResolver.current;
    approvalResolver.current = null;
    setTransferRequest(null);
    resolve?.(accepted);
  }, []);
  useEffect(() => () => {
    duplicateResolver.current?.(false);
    approvalResolver.current?.(false);
  }, []);
  const session = useTransferSession({
    role: "receiver",
    roomId,
    key: encryptionKey,
    expiresAt,
    oneTime,
    privacyMode,
    onFileReceived: receive,
    onDuplicateFile: decideDuplicate,
    onTransferRequest: requestApproval,
    onEntryStart: openEntrySink,
    onTerminal: (snapshot) => {
      if (privacyMode || snapshot.files.some((file) => file.contentKind === "secret")) return;
      recordTransferHistory({
        role: "receiver",
        fileNames: snapshot.files.map((file) => file.fileName),
        totalBytes: snapshot.totalBytes,
        durationSeconds: snapshot.elapsedSeconds,
        status: snapshot.transferState as "completed" | "cancelled" | "failed",
        verified: snapshot.verificationState === "verified",
      });
    },
    onSessionReleased,
  });
  const start = session.start;
  const approvalSummary = transferRequest ? safeTransferSummary(transferRequest, privacyMode) : null;

  useEffect(() => {
    void start();
  }, [start]);

  return (
    <div className="space-y-4">
      {transferRequest && (
        <section className="rounded-2xl border border-indigo-200 bg-indigo-50 p-5" role="dialog" aria-label="Incoming transfer approval">
          <h2 className="font-bold text-indigo-950">{approvalSummary?.label ?? "Incoming transfer"}</h2>
          <p className="mt-2 text-sm text-indigo-900">
            {privacyMode
              ? "Sensitive details are hidden until you accept."
              : `${approvalSummary?.fileName ?? "Content"} · ${formatFileSize(approvalSummary?.totalBytes ?? 0)}`}
          </p>
          <p className="mt-2 text-xs leading-5 text-indigo-800">No content bytes are transferred until you accept.</p>
          <div className="mt-4 flex gap-3">
            <button type="button" onClick={() => resolveApproval(true)} className="rounded-xl bg-indigo-700 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-800">Accept</button>
            <button type="button" onClick={() => resolveApproval(false)} className="rounded-xl bg-white px-4 py-2 text-sm font-semibold text-rose-700 ring-1 ring-inset ring-rose-300 hover:bg-rose-50">Reject</button>
          </div>
        </section>
      )}
      {duplicateCandidate && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5" role="dialog" aria-label="Duplicate file found">
          <h2 className="font-bold text-amber-950">Verified file already received</h2>
          <p className="mt-2 break-all text-sm text-amber-900">
            {duplicateCandidate.relativePath} ({formatFileSize(duplicateCandidate.totalSize)}) matches a locally recorded verified file.
          </p>
          <p className="mt-2 text-xs leading-5 text-amber-800">Skip only if you still have that file on this device.</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <button type="button" onClick={() => resolveDuplicate(true)} className="rounded-xl bg-amber-700 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-800">
              Skip transfer
            </button>
            <button type="button" onClick={() => resolveDuplicate(false)} className="rounded-xl bg-white px-4 py-2 text-sm font-semibold text-amber-900 ring-1 ring-inset ring-amber-300 hover:bg-amber-100">
              Transfer again
            </button>
          </div>
        </section>
      )}
      <TransferStatus
        snapshot={session}
        onRestart={session.restart}
        onCancel={() => {
          resolveApproval(false);
          resolveDuplicate(false);
          session.cancel();
        }}
        onConfirmDeviceVerification={(matches) => { void session.confirmDeviceVerification(matches); }}
      />
      <SessionTools session={session} />
    </div>
  );
}
