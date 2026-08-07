"use client";

import { useRef, useState } from "react";
import { FileIcon, FolderOpen, ShieldCheck, UploadCloud, X } from "lucide-react";

import {
  chooseSourceDirectory,
  createFileSelection,
  type TransferSelection,
} from "../core/transfer/folderTransfer";

export interface FileUploaderProps {
  onSelectionSelected: (selection: TransferSelection) => void;
  onEncryptAndShare: (selection: TransferSelection) => void;
  disabled?: boolean;
}

export function formatFileSize(bytes: number): string {
  if (bytes === 0) return "0 B";

  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

export function deduplicateFiles(files: readonly File[]): File[] {
  const seen = new Set<string>();
  return files.filter((file) => {
    const identity = `${file.name}\u0000${file.size}\u0000${file.type}\u0000${file.lastModified}`;
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

export default function FileUploader({
  onSelectionSelected,
  onEncryptAndShare,
  disabled = false,
}: FileUploaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [selection, setSelection] = useState<TransferSelection | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [includeHidden, setIncludeHidden] = useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);

  const applySelection = (nextSelection: TransferSelection) => {
    if (nextSelection.entries.length === 0 || disabled) return;
    setSelection(nextSelection);
    setSelectionError(null);
    onSelectionSelected(nextSelection);
  };

  const selectFiles = (nextFiles: FileList | readonly File[] | null | undefined) => {
    const selected = nextFiles ? deduplicateFiles(Array.from(nextFiles)) : [];
    if (selected.length === 0 || disabled) return;
    applySelection(createFileSelection(selected));
  };

  const selectFolder = async () => {
    if (disabled) return;
    try {
      applySelection(await chooseSourceDirectory(includeHidden));
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setSelectionError(error instanceof Error ? error.message : "Could not read the selected folder.");
    }
  };

  const clearFiles = () => {
    setSelection(null);
    setSelectionError(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  return (
    <section className="w-full rounded-3xl border border-slate-200 bg-white p-5 shadow-xl shadow-slate-200/50 sm:p-7">
      <input
        ref={inputRef}
        className="sr-only"
        type="file"
        multiple
        onChange={(event) => selectFiles(event.target.files)}
      />

      {!selection ? (
        <div
          onDragEnter={(event) => {
            event.preventDefault();
            if (!disabled) setIsDragging(true);
          }}
          onDragOver={(event) => event.preventDefault()}
          onDragLeave={(event) => {
            event.preventDefault();
            setIsDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setIsDragging(false);
            selectFiles(event.dataTransfer.files);
          }}
          className={`group flex min-h-72 w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 text-center transition ${
            isDragging
              ? "border-indigo-500 bg-indigo-50"
              : "border-slate-200 bg-slate-50 hover:border-indigo-400 hover:bg-indigo-50/50"
          } ${disabled ? "cursor-not-allowed opacity-60" : ""}`}
        >
          <span className="mb-5 rounded-2xl bg-indigo-100 p-4 text-indigo-600 transition group-hover:scale-105">
            <UploadCloud className="h-8 w-8" aria-hidden="true" />
          </span>
          <span className="text-lg font-semibold text-slate-900">Drop files here</span>
          <span className="mt-2 text-sm text-slate-500">or choose files or a complete folder</span>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              disabled={disabled}
              onClick={() => inputRef.current?.click()}
              className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-indigo-300"
            >
              Choose files
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => { void selectFolder(); }}
              className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-200 transition hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <FolderOpen className="h-4 w-4" aria-hidden="true" />
              Choose folder
            </button>
          </div>
          <label className="mt-4 flex items-center gap-2 text-xs font-medium text-slate-500">
            <input
              type="checkbox"
              checked={includeHidden}
              disabled={disabled}
              onChange={(event) => setIncludeHidden(event.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600"
            />
            Include hidden files and folders
          </label>
          {selectionError && <span className="mt-3 text-sm font-medium text-rose-700" role="alert">{selectionError}</span>}
          <span className="mt-5 inline-flex items-center gap-2 text-xs font-medium text-slate-400">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            End-to-end encrypted before transfer
          </span>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
          <div className="flex items-start gap-4">
            <span className="rounded-xl bg-indigo-100 p-3 text-indigo-600">
              <FileIcon className="h-6 w-6" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold text-slate-900">
                {selection.rootDirectoryName
                  ? selection.rootDirectoryName
                  : selection.fileCount === 1
                    ? selection.entries[0].relativePath
                    : `${selection.fileCount} files selected`}
              </p>
              <p className="mt-1 text-sm text-slate-500">
                {selection.rootDirectoryName
                  ? `${selection.fileCount} files · ${selection.directoryCount} folders · ${formatFileSize(selection.totalBytes)}`
                  : formatFileSize(selection.totalBytes)}
              </p>
            </div>
            <button
              type="button"
              onClick={clearFiles}
              disabled={disabled}
              className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-200 hover:text-slate-700 disabled:cursor-not-allowed"
              aria-label="Remove selected files"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            disabled={disabled}
            onClick={() => onEncryptAndShare(selection)}
            className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white shadow-lg shadow-indigo-200 transition hover:bg-indigo-700 focus:outline-none focus:ring-4 focus:ring-indigo-200 disabled:cursor-not-allowed disabled:bg-indigo-300"
          >
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            Encrypt &amp; Share
          </button>
        </div>
      )}
    </section>
  );
}
