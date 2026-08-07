"use client";

import { History, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import {
  clearTransferHistory,
  isTransferHistoryEnabled,
  readTransferHistory,
  setTransferHistoryEnabled,
  type TransferHistoryEntry,
} from "../core/history/transferHistory";
import { clearVerifiedFileCatalog } from "../core/transfer/verifiedFileCatalog";

export const TRANSFER_HISTORY_CHANGED_EVENT = "zerodrop:history-changed";

export default function TransferHistory() {
  const [enabled, setEnabled] = useState(false);
  const [entries, setEntries] = useState<TransferHistoryEntry[]>([]);

  const refresh = useCallback(() => {
    setEnabled(isTransferHistoryEnabled());
    setEntries(readTransferHistory());
  }, []);

  useEffect(() => {
    const initializeTimer = window.setTimeout(refresh, 0);
    window.addEventListener(TRANSFER_HISTORY_CHANGED_EVENT, refresh);
    return () => {
      window.clearTimeout(initializeTimer);
      window.removeEventListener(TRANSFER_HISTORY_CHANGED_EVENT, refresh);
    };
  }, [refresh]);

  const toggle = (next: boolean) => {
    setTransferHistoryEnabled(next);
    if (!next) clearVerifiedFileCatalog();
    refresh();
  };

  return (
    <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 font-bold text-slate-900"><History className="h-4 w-4" aria-hidden="true" /> Transfer history</h2>
          <p className="mt-1 text-xs leading-5 text-slate-500">Optional and stored only in this browser. Secrets and file contents are never saved.</p>
        </div>
        <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
          <input type="checkbox" checked={enabled} onChange={(event) => toggle(event.target.checked)} className="h-4 w-4 rounded border-slate-300 text-indigo-600" />
          Save local history
        </label>
      </div>
      {enabled && entries.length > 0 && (
        <div className="mt-4 space-y-2">
          {entries.map((entry) => (
            <div key={entry.id} className="flex items-start justify-between gap-4 rounded-xl bg-slate-50 px-3 py-2 text-sm">
              <div className="min-w-0">
                <p className="truncate font-semibold text-slate-800">{entry.fileNames.join(", ")}</p>
                <p className="text-xs text-slate-500">
                  {entry.role === "sender" ? "Sent" : "Received"} · {formatBytes(entry.totalBytes)} · {formatDuration(entry.durationSeconds)} · {entry.status} · {entry.verified ? "verified" : "unverified"} · {new Date(entry.completedAt).toLocaleString()}
                </p>
              </div>
            </div>
          ))}
          <button type="button" onClick={() => { clearTransferHistory(); clearVerifiedFileCatalog(); refresh(); }} className="inline-flex items-center gap-2 text-xs font-semibold text-rose-700 hover:text-rose-800">
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Clear history
          </button>
        </div>
      )}
    </section>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unit]}`;
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}
