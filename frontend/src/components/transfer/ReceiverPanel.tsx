"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { DuplicateFileCandidate, ReceivedFile } from "../../core/transfer/TransferManager";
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

export default function ReceiverPanel({
  roomId,
  encryptionKey,
  expiresAt,
  oneTime,
  folderDestination,
  onSessionReleased,
}: {
  roomId: string;
  encryptionKey: CryptoKey;
  expiresAt?: number;
  oneTime?: boolean;
  folderDestination?: WritableDirectoryHandle;
  onSessionReleased: () => void;
}) {
  const [duplicateCandidate, setDuplicateCandidate] = useState<DuplicateFileCandidate | null>(null);
  const duplicateResolver = useRef<((skip: boolean) => void) | null>(null);
  const openEntrySink = useCallback((file: DuplicateFileCandidate & { entryKind: "file" | "directory" }) => {
    if (!folderDestination) return null;
    return openFolderEntrySink(folderDestination, file);
  }, [folderDestination]);
  const download = useCallback(async (file: ReceivedFile) => {
    if (folderDestination) {
      if (file.entryKind === "file" && isTransferHistoryEnabled()) {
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
    if (isTransferHistoryEnabled()) rememberVerifiedFile(file.integrityDigest, file.totalSize);
  }, [folderDestination]);
  const decideDuplicate = useCallback((candidate: DuplicateFileCandidate) => {
    if (
      !isTransferHistoryEnabled()
      || !findVerifiedFile(candidate.integrityDigest, candidate.totalSize)
    ) return false;
    duplicateResolver.current?.(false);
    return new Promise<boolean>((resolve) => {
      duplicateResolver.current = resolve;
      setDuplicateCandidate(candidate);
    });
  }, []);
  const resolveDuplicate = useCallback((skip: boolean) => {
    const resolve = duplicateResolver.current;
    duplicateResolver.current = null;
    setDuplicateCandidate(null);
    resolve?.(skip);
  }, []);
  useEffect(() => () => duplicateResolver.current?.(false), []);
  const session = useTransferSession({
    role: "receiver",
    roomId,
    key: encryptionKey,
    expiresAt,
    oneTime,
    onFileReceived: download,
    onDuplicateFile: decideDuplicate,
    onEntryStart: openEntrySink,
    onTerminal: (snapshot) => {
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

  useEffect(() => {
    void start();
  }, [start]);

  return (
    <div className="space-y-4">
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
          resolveDuplicate(false);
          session.cancel();
        }}
      />
    </div>
  );
}
