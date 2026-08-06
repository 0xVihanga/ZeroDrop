"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Download, LockKeyhole, ShieldCheck } from "lucide-react";

import ReceiverPanel from "../../../components/transfer/ReceiverPanel";
import { parseKeyFromHash } from "../../../core/crypto/cryptoService";
import { normalizeIdentifier } from "../../../core/signaling/protocol";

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

  useEffect(() => {
    if (!normalizedFileId) return;

    let cancelled = false;

    void parseKeyFromHash(window.location.hash)
      .then((parsedKey) => {
        if (!cancelled) setKey(parsedKey);
      })
      .catch((error) => {
        if (!cancelled) {
          setKeyError(error instanceof Error ? error : new Error("Invalid encryption key."));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [normalizedFileId]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-b from-indigo-50 via-slate-50 to-white px-4 py-10 text-slate-900">
      <div className="w-full max-w-xl">
        <header className="mb-8 text-center">
          <div className="mx-auto mb-5 inline-flex rounded-2xl bg-indigo-100 p-3 text-indigo-600">
            <Download className="h-7 w-7" aria-hidden="true" />
          </div>
          <h1 className="text-3xl font-black tracking-tight text-slate-950 sm:text-4xl">Receiving a secure file</h1>
          <p className="mt-3 text-slate-600">The file is decrypted only in this browser and downloads automatically when complete.</p>
        </header>

        {!normalizedFileId ? (
          <section className="rounded-3xl border border-rose-200 bg-rose-50 p-6 text-center">
            <LockKeyhole className="mx-auto h-8 w-8 text-rose-600" aria-hidden="true" />
            <h2 className="mt-3 font-bold text-rose-900">This share link is invalid</h2>
            <p className="mt-2 text-sm leading-6 text-rose-700">
              {roomError?.message ?? "The download link does not contain a valid file identifier."}
            </p>
          </section>
        ) : keyError ? (
          <section className="rounded-3xl border border-rose-200 bg-rose-50 p-6 text-center">
            <LockKeyhole className="mx-auto h-8 w-8 text-rose-600" aria-hidden="true" />
            <h2 className="mt-3 font-bold text-rose-900">This share link is invalid</h2>
            <p className="mt-2 text-sm leading-6 text-rose-700">{keyError.message} Ask the sender to copy the complete share link again.</p>
          </section>
        ) : key ? (
          <ReceiverPanel
            key={fileId}
            roomId={normalizedFileId}
            encryptionKey={key}
          />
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
