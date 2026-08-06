"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ShieldCheck } from "lucide-react";

import FileUploader from "../components/FileUploader";
import SenderPanel from "../components/transfer/SenderPanel";
import { exportKeyToHash, generateEncryptionKey } from "../core/crypto/cryptoService";

interface ShareSession {
  file: File;
  key: CryptoKey;
  roomId: string;
  shareUrl: string;
}

export default function SenderPage() {
  const [session, setSession] = useState<ShareSession | null>(null);
  const [startToken, setStartToken] = useState(0);
  const [isPreparing, setIsPreparing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 3000);
  }, []);

  useEffect(() => () => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
  }, []);

  const createShareSession = useCallback(async (file: File) => {
    setIsPreparing(true);
    try {
      const key = await generateEncryptionKey();
      const secret = await exportKeyToHash(key);
      const roomId = crypto.randomUUID();
      const shareUrl = `${window.location.origin}/download/${roomId}#${secret}`;
      setStartToken(0);
      setSession({ file, key, roomId, shareUrl });
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Could not create an encryption key.");
    } finally {
      setIsPreparing(false);
    }
  }, [showNotice]);

  const copyLink = useCallback(async () => {
    if (!session) return;
    try {
      await navigator.clipboard.writeText(session.shareUrl);
      showNotice("Share link copied to clipboard.");
    } catch {
      showNotice("Could not access the clipboard. Copy the link manually.");
    }
  }, [session, showNotice]);

  return (
    <main className="min-h-screen bg-gradient-to-b from-indigo-50 via-slate-50 to-white px-4 py-10 text-slate-900 sm:px-6 lg:py-16">
      <div className="mx-auto max-w-2xl">
        <header className="mb-10 text-center">
          <div className="mx-auto mb-5 inline-flex items-center gap-2 rounded-full border border-indigo-100 bg-white px-4 py-2 text-sm font-semibold text-indigo-700 shadow-sm">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Private peer-to-peer sharing
          </div>
          <h1 className="text-4xl font-black tracking-tight text-slate-950 sm:text-5xl">ZeroDrop</h1>
          <p className="mx-auto mt-4 max-w-lg text-base leading-7 text-slate-600 sm:text-lg">
            Share a file directly from your browser. It is encrypted before it ever leaves your device.
          </p>
        </header>

        <FileUploader
          onFileSelected={(file) => { void createShareSession(file); }}
          onEncryptAndShare={(file) => {
            if (session?.file === file) setStartToken((current) => current + 1);
          }}
          disabled={isPreparing}
        />

        {session && (
          <div className="mt-6">
            <SenderPanel
              key={session.roomId}
              roomId={session.roomId}
              encryptionKey={session.key}
              file={session.file}
              shareUrl={session.shareUrl}
              startToken={startToken}
              onCopy={() => { void copyLink(); }}
            />
          </div>
        )}
      </div>

      {notice && (
        <div className="fixed bottom-5 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-center gap-3 rounded-2xl bg-slate-900 px-4 py-3 text-sm font-medium text-white shadow-2xl" role="status">
          <Check className="h-5 w-5 shrink-0 text-emerald-400" aria-hidden="true" />
          {notice}
        </div>
      )}
    </main>
  );
}
