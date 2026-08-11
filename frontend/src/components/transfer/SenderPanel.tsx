"use client";

import { Copy, Link as LinkIcon } from "lucide-react";
import { useEffect } from "react";

import { useTransferSession } from "../../hooks/useTransferSession";
import { recordTransferHistory } from "../../core/history/transferHistory";
import { TRANSFER_HISTORY_CHANGED_EVENT } from "../TransferHistory";
import ShareQrCode from "../ShareQrCode";
import TransferStatus from "./TransferStatus";
import type { TransferSourceEntry } from "../../core/transfer/folderTransfer";
import type { CompressionPreference } from "../../core/transfer/compression";
import SessionTools from "../session/SessionTools";

export default function SenderPanel({
  roomId,
  encryptionKey,
  entries,
  shareUrl,
  startToken,
  expiresAt,
  oneTime,
  onCopy,
  onSessionReleased,
  compressionPreference,
  privacyMode,
  secretMode,
}: {
  roomId: string;
  encryptionKey: CryptoKey;
  entries: readonly TransferSourceEntry[];
  shareUrl: string;
  startToken: number;
  expiresAt?: number;
  oneTime?: boolean;
  onCopy: () => void;
  onSessionReleased: () => void;
  compressionPreference: CompressionPreference;
  privacyMode: boolean;
  secretMode: boolean;
}) {
  const session = useTransferSession({
    role: "sender",
    roomId,
    key: encryptionKey,
    expiresAt,
    oneTime,
    compressionPreference,
    privacyMode,
    onTerminal: (snapshot) => {
      if (privacyMode || secretMode) return;
      const recorded = recordTransferHistory({
        role: "sender",
        fileNames: snapshot.files.map((file) => file.fileName),
        totalBytes: snapshot.totalBytes,
        durationSeconds: snapshot.elapsedSeconds,
        status: snapshot.transferState as "completed" | "cancelled" | "failed",
        verified: snapshot.verificationState === "verified",
      });
      if (recorded) window.dispatchEvent(new Event(TRANSFER_HISTORY_CHANGED_EVENT));
    },
    onSessionReleased,
  });
  const start = session.start;

  useEffect(() => {
    if (startToken > 0) void start(entries);
  }, [entries, start, startToken]);

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-indigo-100 bg-indigo-50/70 p-5">
        <div className="flex items-center gap-2 text-sm font-semibold text-indigo-900">
          <LinkIcon className="h-4 w-4" aria-hidden="true" />
          Your private share link
        </div>
        <p aria-label="Private share link" className="mt-2 break-all rounded-xl border border-indigo-100 bg-white px-3 py-2 font-mono text-xs leading-5 text-slate-600">{shareUrl}</p>
        <details id="share-qr" className="mt-4 rounded-xl bg-white p-3 text-center ring-1 ring-inset ring-indigo-100">
          <summary className="cursor-pointer text-sm font-semibold text-indigo-800">Show QR code</summary>
          <div className="mt-3"><ShareQrCode value={shareUrl} /></div>
          <p className="mt-2 text-xs text-slate-500">The QR code is generated only in this browser.</p>
        </details>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-indigo-800">Send this complete link to one recipient, then choose Encrypt &amp; Share.</p>
          <button type="button" onClick={onCopy} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-indigo-700 shadow-sm ring-1 ring-inset ring-indigo-200 transition hover:bg-indigo-100">
            <Copy className="h-4 w-4" aria-hidden="true" /> Copy Link
          </button>
          <button type="button" onClick={() => document.getElementById("session-dashboard")?.scrollIntoView({ behavior: "smooth" })} className="inline-flex shrink-0 items-center justify-center rounded-xl bg-indigo-700 px-4 py-2.5 text-sm font-semibold text-white">Open Session</button>
        </div>
      </section>
      <TransferStatus
        snapshot={session}
        onRestart={session.restart}
        onCancel={session.cancel}
        onPause={session.pause}
        onResume={session.resume}
        onConfirmDeviceVerification={(matches) => { void session.confirmDeviceVerification(matches); }}
        idleLabel="Link created"
      />
      <SessionTools session={session} />
    </div>
  );
}
