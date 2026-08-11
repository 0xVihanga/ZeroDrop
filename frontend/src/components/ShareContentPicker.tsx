"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Clipboard, FileText, Image as ImageIcon, KeyRound, ShieldCheck, Type, X } from "lucide-react";

import FileUploader, { formatFileSize } from "./FileUploader";
import {
  clipboardImageFile,
  createImageSelection,
  createClipboardTextSelection,
  createOneTimeSecretSelection,
  createTextSelection,
  readClipboardSharePayload,
} from "../core/share/shareContent";
import {
  MAX_SHARED_TEXT_BYTES,
  MAX_SHARED_TEXT_CHARACTERS,
  sharedTextMetrics,
} from "../core/share/contentTypes";
import type { TransferSelection } from "../core/transfer/folderTransfer";
import { ZERODROP_COMMAND_EVENT, type ZeroDropCommandId } from "../core/session/commandPalette";

interface ShareContentPickerProps {
  onSelectionSelected: (selection: TransferSelection) => void;
  onEncryptAndShare: (selection: TransferSelection) => void;
  onImmediateShare: (selection: TransferSelection) => void;
  disabled?: boolean;
  sessionActive?: boolean;
}

export default function ShareContentPicker({
  onSelectionSelected,
  onEncryptAndShare,
  onImmediateShare,
  disabled = false,
  sessionActive = false,
}: ShareContentPickerProps) {
  const [mode, setMode] = useState<"files" | "text" | "secret">("files");
  const [text, setText] = useState("");
  const [textSource, setTextSource] = useState<"text" | "clipboard">("text");
  const [secret, setSecret] = useState("");
  const [imageSelection, setImageSelection] = useState<{ file: File; previewUrl: string } | null>(null);
  const [clipboardBusy, setClipboardBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textMetrics = useMemo(() => sharedTextMetrics(text), [text]);
  const textWithinLimits = textMetrics.characters > 0
    && textMetrics.characters <= MAX_SHARED_TEXT_CHARACTERS
    && textMetrics.bytes <= MAX_SHARED_TEXT_BYTES;
  const imageFile = imageSelection?.file ?? null;
  const imagePreviewUrl = imageSelection?.previewUrl ?? null;

  useEffect(() => () => {
    if (imagePreviewUrl) URL.revokeObjectURL(imagePreviewUrl);
  }, [imagePreviewUrl]);

  const selectClipboardImage = useCallback((file: File) => {
    try {
      createImageSelection(file);
      setImageSelection({ file, previewUrl: URL.createObjectURL(file) });
      setMode("files");
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not use the clipboard image.");
    }
  }, []);

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      if (disabled || sessionActive) return;
      const image = Array.from(event.clipboardData?.items ?? [])
        .find((item) => item.kind === "file" && item.type.toLowerCase().startsWith("image/"))
        ?.getAsFile();
      if (!image) return;
      event.preventDefault();
      try {
        selectClipboardImage(clipboardImageFile(image));
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Could not use the pasted image.");
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [disabled, selectClipboardImage, sessionActive]);

  const sendClipboard = async () => {
    if (disabled || sessionActive || clipboardBusy) return;
    setClipboardBusy(true);
    setError(null);
    try {
      const payload = await readClipboardSharePayload(navigator.clipboard);
      if (payload.kind === "image") selectClipboardImage(payload.file);
      else {
        setText(payload.text);
        setTextSource("clipboard");
        setMode("text");
      }
    } catch (reason) {
      const denied = reason instanceof DOMException && reason.name === "NotAllowedError";
      setError(denied
        ? "Clipboard permission was denied. Paste with Ctrl+V or allow clipboard access and try again."
        : reason instanceof Error
          ? reason.message
          : "Could not read supported clipboard content.");
    } finally {
      setClipboardBusy(false);
    }
  };

  useEffect(() => {
    const command = (event: Event) => {
      const id = (event as CustomEvent<ZeroDropCommandId>).detail;
      if (id === "sendFiles") setMode("files");
      if (id === "sendText") setMode("text");
      if (id === "pasteImage") { setMode("files"); setError("Paste the screenshot or image with Ctrl+V."); }
      if (id === "sendClipboard") void sendClipboard();
    };
    window.addEventListener(ZERODROP_COMMAND_EVENT, command);
    return () => window.removeEventListener(ZERODROP_COMMAND_EVENT, command);
  });

  const shareText = () => {
    try {
      setError(null);
      onImmediateShare(textSource === "clipboard" ? createClipboardTextSelection(text) : createTextSelection(text));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not prepare the shared text.");
    }
  };

  const shareSecret = () => {
    try {
      setError(null);
      onImmediateShare(createOneTimeSecretSelection(secret));
      setSecret("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not prepare the one-time secret.");
    }
  };

  const shareImage = () => {
    if (!imageFile) return;
    try {
      setError(null);
      onImmediateShare(createImageSelection(imageFile));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not prepare the shared image.");
    }
  };

  return (
    <section aria-label="Choose content to share">
      <div className="mb-4 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="grid grid-cols-3 rounded-xl bg-slate-100 p-1" role="tablist" aria-label="Share mode">
            <ModeButton selected={mode === "files"} onClick={() => setMode("files")} disabled={sessionActive}>
              <FileText className="h-4 w-4" aria-hidden="true" /> Files
            </ModeButton>
            <ModeButton selected={mode === "text"} onClick={() => setMode("text")} disabled={sessionActive}>
              <Type className="h-4 w-4" aria-hidden="true" /> Text
            </ModeButton>
            <ModeButton selected={mode === "secret"} onClick={() => setMode("secret")} disabled={sessionActive}>
              <KeyRound className="h-4 w-4" aria-hidden="true" /> Secret
            </ModeButton>
          </div>
          <button
            type="button"
            onClick={() => { void sendClipboard(); }}
            disabled={disabled || sessionActive || clipboardBusy}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-indigo-200 px-4 py-2.5 text-sm font-semibold text-indigo-700 hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Clipboard className="h-4 w-4" aria-hidden="true" />
            {clipboardBusy ? "Reading clipboard…" : "Send clipboard"}
          </button>
        </div>
        <p className="mt-2 text-xs leading-5 text-slate-500">Clipboard contents are read only after you choose Send clipboard or paste explicitly.</p>
        {error && <p className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700" role="alert">{error}</p>}
      </div>

      {mode === "files" ? (
        imageFile ? (
          <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xl shadow-slate-200/50 sm:p-7">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 font-semibold text-slate-900">
                <ImageIcon className="h-5 w-5 text-indigo-600" aria-hidden="true" /> Pasted image
              </div>
              <button
                type="button"
                onClick={() => setImageSelection(null)}
                disabled={disabled || sessionActive}
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-50"
                aria-label="Remove pasted image"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            {/* Blob URLs are local previews and cannot use the Next image optimizer. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {imagePreviewUrl && <img src={imagePreviewUrl} alt="Pasted clipboard preview" className="mt-4 max-h-80 w-full rounded-2xl bg-slate-100 object-contain" />}
            <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <div><dt className="text-slate-500">Size</dt><dd className="font-semibold text-slate-800">{formatFileSize(imageFile.size)}</dd></div>
              <div><dt className="text-slate-500">Type</dt><dd className="break-all font-semibold text-slate-800">{imageFile.type}</dd></div>
            </dl>
            <button
              type="button"
              disabled={disabled || sessionActive}
              onClick={shareImage}
              className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-indigo-300"
            >
              <ShieldCheck className="h-5 w-5" aria-hidden="true" /> Encrypt &amp; Share image
            </button>
          </section>
        ) : (
          <FileUploader
            onSelectionSelected={onSelectionSelected}
            onEncryptAndShare={onEncryptAndShare}
            disabled={disabled}
          />
        )
      ) : mode === "text" ? (
        <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xl shadow-slate-200/50 sm:p-7">
          <label htmlFor="secure-share-text" className="font-semibold text-slate-900">Secure text</label>
          <textarea
            id="secure-share-text"
            value={text}
            onChange={(event) => { setText(event.target.value); setTextSource("text"); }}
            disabled={disabled || sessionActive}
            rows={10}
            maxLength={MAX_SHARED_TEXT_CHARACTERS}
            placeholder="Type or paste a note, URL, code snippet, or short message…"
            className="mt-3 w-full resize-y rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 font-mono text-sm leading-6 outline-none focus:border-indigo-500 disabled:opacity-60"
          />
          <div className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-slate-500">
            <span>{textMetrics.characters.toLocaleString()} / {MAX_SHARED_TEXT_CHARACTERS.toLocaleString()} characters</span>
            <span className={textMetrics.bytes > MAX_SHARED_TEXT_BYTES ? "font-semibold text-rose-700" : ""}>
              {formatFileSize(textMetrics.bytes)} / {formatFileSize(MAX_SHARED_TEXT_BYTES)}
            </span>
          </div>
          <button
            type="button"
            disabled={disabled || sessionActive || !textWithinLimits}
            onClick={shareText}
            className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-indigo-300"
          >
            <ShieldCheck className="h-5 w-5" aria-hidden="true" /> Encrypt &amp; Share text
          </button>
        </section>
      ) : (
        <section className="rounded-3xl border border-amber-200 bg-white p-5 shadow-xl shadow-amber-100/40 sm:p-7">
          <label htmlFor="one-time-secret" className="flex items-center gap-2 font-semibold text-slate-900"><KeyRound className="h-5 w-5 text-amber-700" />Send one-time secret</label>
          <p className="mt-2 text-sm leading-6 text-slate-600">The secret is encrypted client-side, excluded from transfer history, and shown only after receiver approval and an explicit reveal.</p>
          <textarea id="one-time-secret" value={secret} onChange={(event) => setSecret(event.target.value)} disabled={disabled || sessionActive} rows={7} maxLength={10_000} placeholder="Temporary credential, recovery code, or private note…" className="mt-3 w-full resize-y rounded-2xl border border-amber-200 bg-amber-50/40 px-4 py-3 font-mono text-sm outline-none focus:border-amber-500" />
          <p className="mt-2 text-xs leading-5 text-amber-800">One-time viewing cannot stop the receiver from manually copying, photographing, or screenshotting the content.</p>
          <button type="button" disabled={disabled || sessionActive || !secret.trim()} onClick={shareSecret} className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-amber-700 px-4 py-3 font-semibold text-white hover:bg-amber-800 disabled:bg-amber-300"><ShieldCheck className="h-5 w-5" />Encrypt &amp; Send secret</button>
        </section>
      )}
    </section>
  );
}

function ModeButton({
  selected,
  onClick,
  disabled,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  disabled: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition ${selected ? "bg-white text-indigo-700 shadow-sm" : "text-slate-600 hover:text-slate-900"} disabled:opacity-50`}
    >
      {children}
    </button>
  );
}
