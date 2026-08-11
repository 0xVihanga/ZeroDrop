"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Download, FolderOpen, LockKeyhole, ShieldCheck } from "lucide-react";

import ReceivedContent from "../../../components/ReceivedContent";
import ReceiverPanel from "../../../components/transfer/ReceiverPanel";
import {
  deriveKeyFromPin,
  parseKeyFromHash,
  parseShareSecret,
} from "../../../core/crypto/cryptoService";
import { normalizeIdentifier } from "../../../core/signaling/protocol";
import {
  chooseDestinationDirectory,
  type WritableDirectoryHandle,
} from "../../../core/transfer/folderTransfer";
import type { ReceivedShareContent } from "../../../core/share/shareContent";

export default function DownloadPage() {
  const routeParams = useParams<{ fileId?: string | string[] }>();
  const fileId = typeof routeParams.fileId === "string" ? routeParams.fileId : null;
  let normalizedFileId: string | null = null;
  let roomError: Error | null = null;
  if (fileId) {
    try {
      normalizedFileId = normalizeIdentifier(fileId, "File identifier");
    } catch (error) {
      roomError = error instanceof Error ? error : new Error("Invalid file identifier.");
    }
  }
  const [key, setKey] = useState<CryptoKey | null>(null);
  const [keyError, setKeyError] = useState<Error | null>(null);
  const [pinSalt, setPinSalt] = useState<string | null>(null);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | undefined>();
  const [oneTime, setOneTime] = useState(false);
  const [privacyMode, setPrivacyMode] = useState(false);
  const [folderTransfer, setFolderTransfer] = useState(false);
  const [streamingTransfer, setStreamingTransfer] = useState(false);
  const [destination, setDestination] = useState<WritableDirectoryHandle | null>(null);
  const [destinationError, setDestinationError] = useState<string | null>(null);
  const [isDerivingPin, setIsDerivingPin] = useState(false);
  const [completedSecurely, setCompletedSecurely] = useState(false);
  const [receivedContent, setReceivedContent] = useState<ReceivedShareContent | null>(null);

  useEffect(() => {
    if (!normalizedFileId) return;

    let cancelled = false;

    void Promise.resolve().then(async () => {
      const descriptor = parseShareSecret(window.location.hash);
      if (descriptor.expiresAt !== undefined && descriptor.expiresAt <= Date.now()) {
        throw new Error("This private transfer session has expired.");
      }
      if (cancelled) return;
      setExpiresAt(descriptor.expiresAt);
      setOneTime(descriptor.oneTime);
      setPrivacyMode(descriptor.privacyMode);
      setFolderTransfer(descriptor.folderTransfer);
      setStreamingTransfer(descriptor.streamingTransfer);
      if (descriptor.mode === "pin") {
        setPinSalt(descriptor.salt ?? null);
      } else {
        setKey(await parseKeyFromHash(window.location.hash));
      }
    }).catch((error) => {
      if (!cancelled) setKeyError(error instanceof Error ? error : new Error("Invalid encryption key."));
    });

    return () => {
      cancelled = true;
    };
  }, [normalizedFileId]);

  const unlockWithPin = async () => {
    if (!pinSalt || isDerivingPin) return;
    setIsDerivingPin(true);
    setPinError(null);
    try {
      setKey(await deriveKeyFromPin(pin, pinSalt));
    } catch (error) {
      setPinError(error instanceof Error ? error.message : "Could not derive the transfer key.");
    } finally {
      setIsDerivingPin(false);
    }
  };

  const chooseFolderDestination = async () => {
    setDestinationError(null);
    try {
      setDestination(await chooseDestinationDirectory());
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setDestinationError(error instanceof Error ? error.message : "Could not open the destination folder.");
    }
  };

  const releaseCompletedSession = useCallback(() => {
    setCompletedSecurely(true);
    setKey(null);
    setPin("");
    setPinSalt(null);
    setPinError(null);
    setExpiresAt(undefined);
    setOneTime(false);
    setPrivacyMode(false);
    setFolderTransfer(false);
    setStreamingTransfer(false);
    setDestination(null);
    window.history.replaceState(null, "", "/");
  }, []);

  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-b from-indigo-50 via-slate-50 to-white px-4 py-10 text-slate-900">
      <div className="w-full max-w-xl">
        <header className="mb-8 text-center">
          <div className="mx-auto mb-5 inline-flex rounded-2xl bg-indigo-100 p-3 text-indigo-600">
            <Download className="h-7 w-7" aria-hidden="true" />
          </div>
          <h1 className="text-3xl font-black tracking-tight text-slate-950 sm:text-4xl">Receiving secure content</h1>
          <p className="mt-3 text-slate-600">Content is decrypted and integrity-verified only in this browser.</p>
        </header>

        {!normalizedFileId ? (
          <section className="rounded-3xl border border-rose-200 bg-rose-50 p-6 text-center">
            <LockKeyhole className="mx-auto h-8 w-8 text-rose-600" aria-hidden="true" />
            <h2 className="mt-3 font-bold text-rose-900">This share link is invalid</h2>
            <p className="mt-2 text-sm leading-6 text-rose-700">
              {roomError?.message ?? "The download link does not contain a valid file identifier."}
            </p>
          </section>
        ) : completedSecurely && receivedContent ? (
          <ReceivedContent
            content={receivedContent}
            onClear={() => setReceivedContent(null)}
            onSecretConsumed={() => {
              setReceivedContent((current) => current?.kind === "secret" ? { ...current, secret: "" } : current);
            }}
          />
        ) : completedSecurely ? (
          <section className="rounded-3xl border border-emerald-200 bg-emerald-50 p-6 text-center" role="status">
            <ShieldCheck className="mx-auto h-8 w-8 text-emerald-600" aria-hidden="true" />
            <h2 className="mt-3 font-bold text-emerald-950">Verified and completed</h2>
            <p className="mt-2 text-sm leading-6 text-emerald-800">
              The received data was saved and the room, key, destination handle, and private-link fragment were released.
            </p>
          </section>
        ) : keyError ? (
          <section className="rounded-3xl border border-rose-200 bg-rose-50 p-6 text-center">
            <LockKeyhole className="mx-auto h-8 w-8 text-rose-600" aria-hidden="true" />
            <h2 className="mt-3 font-bold text-rose-900">This share link is invalid</h2>
            <p className="mt-2 text-sm leading-6 text-rose-700">{keyError.message} Ask the sender to copy the complete share link again.</p>
          </section>
        ) : key && streamingTransfer && !destination ? (
          <section className="rounded-3xl border border-indigo-100 bg-white p-6 text-center shadow-lg shadow-slate-200/40">
            <FolderOpen className="mx-auto h-8 w-8 text-indigo-600" aria-hidden="true" />
            <h2 className="mt-3 font-bold text-slate-900">
              {folderTransfer ? "Choose where to save this folder" : "Choose where to save these files"}
            </h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              {folderTransfer
                ? "ZeroDrop will recreate the original nested folder inside the location you choose."
                : "ZeroDrop will stream the incoming data directly into the location you choose instead of holding it in memory."}
            </p>
            {destinationError && <p className="mt-3 text-sm text-rose-700" role="alert">{destinationError}</p>}
            <button
              type="button"
              onClick={() => { void chooseFolderDestination(); }}
              className="mt-5 rounded-xl bg-indigo-600 px-5 py-3 font-semibold text-white hover:bg-indigo-700"
            >
              Choose destination and receive
            </button>
          </section>
        ) : key ? (
          <ReceiverPanel
            key={fileId}
            roomId={normalizedFileId}
            encryptionKey={key}
            expiresAt={expiresAt}
            oneTime={oneTime}
            privacyMode={privacyMode}
            folderDestination={destination ?? undefined}
            onContentReceived={setReceivedContent}
            onSessionReleased={releaseCompletedSession}
          />
        ) : pinSalt ? (
          <section className="rounded-3xl border border-indigo-100 bg-white p-6 shadow-lg shadow-slate-200/40">
            <LockKeyhole className="mx-auto h-8 w-8 text-indigo-600" aria-hidden="true" />
            <h2 className="mt-3 text-center font-bold text-slate-900">Enter the transfer PIN</h2>
            <p className="mt-2 text-center text-sm text-slate-600">Ask the sender for the PIN through a separate trusted channel.</p>
            <form onSubmit={(event) => { event.preventDefault(); void unlockWithPin(); }}>
              <input
                type="password"
                value={pin}
                onChange={(event) => setPin(event.target.value)}
                minLength={4}
                maxLength={128}
                required
                autoFocus
                autoComplete="one-time-code"
                className="mt-5 w-full rounded-xl border border-slate-200 px-4 py-3 outline-none focus:border-indigo-500"
                aria-label="Transfer PIN"
              />
              {pinError && <p className="mt-2 text-sm text-rose-700">{pinError}</p>}
              <button type="submit" disabled={isDerivingPin} className="mt-3 w-full rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white disabled:bg-indigo-300">
                {isDerivingPin ? "Unlocking…" : "Unlock transfer"}
              </button>
            </form>
          </section>
        ) : (
          <section className="rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-lg shadow-slate-200/40">
            <ShieldCheck className="mx-auto h-8 w-8 animate-pulse text-indigo-600" aria-hidden="true" />
            <p className="mt-4 font-semibold text-slate-800">Preparing your private transfer...</p>
          </section>
        )}
      </div>
    </main>
  );
}
