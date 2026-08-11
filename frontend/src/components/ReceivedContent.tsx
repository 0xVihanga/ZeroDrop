"use client";

import { useEffect, useState } from "react";
import { Check, Copy, Download, Eye, Image as ImageIcon, KeyRound, Trash2, Type } from "lucide-react";

import type { ReceivedShareContent } from "../core/share/shareContent";
import { formatFileSize } from "./FileUploader";

export default function ReceivedContent({
  content,
  onClear,
  onSecretConsumed,
}: {
  content: ReceivedShareContent;
  onClear: () => void;
  onSecretConsumed?: () => void;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  const [imageUrl] = useState(() => content.kind === "image" ? URL.createObjectURL(content.blob) : null);
  const [secretBuffer, setSecretBuffer] = useState(() => content.kind === "secret" ? content.secret : "");
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);

  useEffect(() => () => {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
  }, [imageUrl]);

  useEffect(() => {
    if (content.kind !== "secret" || !content.expiresAt) return;
    const remaining = content.expiresAt - Date.now();
    if (remaining <= 0) {
      onClear();
      return;
    }
    const timer = window.setTimeout(() => {
      setSecretBuffer("");
      setRevealedSecret(null);
      onClear();
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [content, onClear]);

  const copyText = async () => {
    if (content.kind !== "text") return;
    try {
      await navigator.clipboard.writeText(content.text);
      setNotice("Received content copied.");
    } catch {
      setNotice("Clipboard access failed. Select and copy the text manually.");
    }
  };

  const revealSecret = () => {
    if (!secretBuffer) return;
    setRevealedSecret(secretBuffer);
    setSecretBuffer("");
    onSecretConsumed?.();
  };

  return (
    <section className="rounded-3xl border border-emerald-200 bg-white p-6 shadow-lg shadow-emerald-100/50">
      <div className="flex items-center gap-3 text-emerald-800">
        {content.kind === "text" ? <Type className="h-6 w-6" aria-hidden="true" /> : content.kind === "secret" ? <KeyRound className="h-6 w-6" aria-hidden="true" /> : <ImageIcon className="h-6 w-6" aria-hidden="true" />}
        <div>
          <h2 className="font-bold text-slate-950">Verified {content.kind === "secret" ? "one-time secret" : content.kind} received</h2>
          <p className="text-xs text-slate-500">{formatFileSize(content.totalSize)}{content.kind !== "secret" ? ` · ${content.mimeType}` : ""}</p>
        </div>
      </div>

      {content.kind === "text" ? (
        <pre className="mt-5 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-2xl bg-slate-50 p-4 font-mono text-sm leading-6 text-slate-800">{content.text}</pre>
      ) : content.kind === "secret" ? (
        <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          {revealedSecret === null ? <p className="text-sm text-amber-900">The secret is hidden. Reveal it only when your screen is private.</p> : <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-sm text-amber-950">{revealedSecret}</pre>}
          <p className="mt-3 text-xs leading-5 text-amber-800">One-time viewing cannot stop manual copying, photography, or screenshots.</p>
        </div>
      ) : imageUrl ? (
        // Blob URLs are local verified content and cannot use the Next image optimizer.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={imageUrl} alt="Received shared image" className="mt-5 max-h-96 w-full rounded-2xl bg-slate-100 object-contain" />
      ) : null}

      {notice && <p className="mt-3 flex items-center gap-2 text-sm text-slate-600" role="status"><Check className="h-4 w-4 text-emerald-600" aria-hidden="true" />{notice}</p>}
      <div className="mt-5 flex flex-wrap gap-3">
        {content.kind === "text" ? (
          <button type="button" onClick={() => { void copyText(); }} className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"><Copy className="h-4 w-4" aria-hidden="true" />Copy received content</button>
        ) : content.kind === "secret" && revealedSecret === null ? (
          <button type="button" onClick={revealSecret} disabled={!secretBuffer} className="inline-flex items-center gap-2 rounded-xl bg-amber-700 px-4 py-2.5 text-sm font-semibold text-white disabled:bg-amber-300"><Eye className="h-4 w-4" />Reveal once</button>
        ) : imageUrl ? (
          <a href={imageUrl} download={content.kind === "image" ? content.fileName : undefined} className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"><Download className="h-4 w-4" aria-hidden="true" />Download image</a>
        ) : null}
        <button type="button" onClick={onClear} className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 ring-1 ring-inset ring-slate-300 hover:bg-slate-50"><Trash2 className="h-4 w-4" aria-hidden="true" />{content.kind === "text" ? "Clear received text" : content.kind === "secret" ? "Clear secret" : "Remove image"}</button>
      </div>
    </section>
  );
}
