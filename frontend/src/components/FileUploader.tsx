"use client";

import { useRef, useState } from "react";
import { FileIcon, ShieldCheck, UploadCloud, X } from "lucide-react";

export interface FileUploaderProps {
  onFileSelected: (file: File) => void;
  onEncryptAndShare: (file: File) => void;
  disabled?: boolean;
}

export function formatFileSize(bytes: number): string {
  if (bytes === 0) return "0 B";

  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

export default function FileUploader({
  onFileSelected,
  onEncryptAndShare,
  disabled = false,
}: FileUploaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const selectFile = (nextFile: File | undefined) => {
    if (!nextFile || disabled) return;
    setFile(nextFile);
    onFileSelected(nextFile);
  };

  const clearFile = () => {
    setFile(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  return (
    <section className="w-full rounded-3xl border border-slate-200 bg-white p-5 shadow-xl shadow-slate-200/50 sm:p-7">
      <input
        ref={inputRef}
        className="sr-only"
        type="file"
        onChange={(event) => selectFile(event.target.files?.[0])}
      />

      {!file ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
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
            selectFile(event.dataTransfer.files?.[0]);
          }}
          className={`group flex min-h-72 w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 text-center transition ${
            isDragging
              ? "border-indigo-500 bg-indigo-50"
              : "border-slate-200 bg-slate-50 hover:border-indigo-400 hover:bg-indigo-50/50"
          } disabled:cursor-not-allowed disabled:opacity-60`}
        >
          <span className="mb-5 rounded-2xl bg-indigo-100 p-4 text-indigo-600 transition group-hover:scale-105">
            <UploadCloud className="h-8 w-8" aria-hidden="true" />
          </span>
          <span className="text-lg font-semibold text-slate-900">Drop a file here</span>
          <span className="mt-2 text-sm text-slate-500">or click to browse from your device</span>
          <span className="mt-5 inline-flex items-center gap-2 text-xs font-medium text-slate-400">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            End-to-end encrypted before transfer
          </span>
        </button>
      ) : (
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
          <div className="flex items-start gap-4">
            <span className="rounded-xl bg-indigo-100 p-3 text-indigo-600">
              <FileIcon className="h-6 w-6" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold text-slate-900" title={file.name}>{file.name}</p>
              <p className="mt-1 text-sm text-slate-500">
                {formatFileSize(file.size)} <span className="px-1.5 text-slate-300">&bull;</span> {file.type || "Unknown file type"}
              </p>
            </div>
            <button
              type="button"
              onClick={clearFile}
              disabled={disabled}
              className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-200 hover:text-slate-700 disabled:cursor-not-allowed"
              aria-label="Remove selected file"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            disabled={disabled}
            onClick={() => onEncryptAndShare(file)}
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
