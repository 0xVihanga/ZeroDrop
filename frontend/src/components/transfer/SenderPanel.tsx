"use client";

import { Copy, Link as LinkIcon } from "lucide-react";
import { useEffect } from "react";

import { useTransferSession } from "../../hooks/useTransferSession";
import TransferStatus from "./TransferStatus";

export default function SenderPanel({
  roomId,
  encryptionKey,
  file,
  shareUrl,
  startToken,
  onCopy,
}: {
  roomId: string;
  encryptionKey: CryptoKey;
  file: File;
  shareUrl: string;
  startToken: number;
  onCopy: () => void;
}) {
  const session = useTransferSession({ role: "sender", roomId, key: encryptionKey });
  const start = session.start;

  useEffect(() => {
    if (startToken > 0) void start(file);
  }, [file, start, startToken]);

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-indigo-100 bg-indigo-50/70 p-5">
        <div className="flex items-center gap-2 text-sm font-semibold text-indigo-900">
          <LinkIcon className="h-4 w-4" aria-hidden="true" />
          Your private share link
        </div>
        <p className="mt-2 break-all rounded-xl border border-indigo-100 bg-white px-3 py-2 font-mono text-xs leading-5 text-slate-600">{shareUrl}</p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-indigo-800">Send this complete link to one recipient, then choose Encrypt &amp; Share.</p>
          <button type="button" onClick={onCopy} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-indigo-700 shadow-sm ring-1 ring-inset ring-indigo-200 transition hover:bg-indigo-100">
            <Copy className="h-4 w-4" aria-hidden="true" /> Copy Link
          </button>
        </div>
      </section>
      <TransferStatus snapshot={session} onRestart={session.restart} onCancel={session.cancel} idleLabel="Link created" />
    </div>
  );
}
