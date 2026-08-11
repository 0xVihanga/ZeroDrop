"use client";

import { CheckCircle2, CircleAlert, LoaderCircle, LockKeyhole, Radio, XCircle } from "lucide-react";

import type { SessionSnapshot } from "../../core/TransferSession";
import { formatFileSize } from "../FileUploader";
import TransferError from "./TransferError";
import TransferProgress from "./TransferProgress";
import DeviceVerificationCode from "./DeviceVerificationCode";

function statusLabel(snapshot: SessionSnapshot, idleLabel?: string): string {
  const { role, transferState, signalingState, rtcState } = snapshot;
  if (snapshot.error?.code === "INTEGRITY_FAILED") return "Integrity failed";
  if (transferState === "idle") return idleLabel ?? "Ready";
  if (transferState === "waitingForPeer") return role === "sender" ? "Waiting for receiver" : "Waiting for sender";
  if (transferState === "connecting") {
    if (signalingState === "peerAvailable" && rtcState === "waitingForPeer") {
      return role === "sender" ? "Receiver connected" : "Sender connected";
    }
    return "Establishing secure connection";
  }
  if (transferState === "preparing") return "Preparing and encrypting";
  if (transferState === "transferring") return role === "sender" ? "Sending" : "Receiving and decrypting";
  if (transferState === "paused") return "Transfer paused";
  if (transferState === "reconnecting") return "Reconnecting...";
  if (transferState === "verifying") return "Verifying integrity";
  if (transferState === "completed") {
    return snapshot.verificationState === "verified" ? "Verified and Completed" : "Completed";
  }
  if (transferState === "cancelled") return "Transfer cancelled";
  if (snapshot.error?.code === "PEER_DISCONNECTED") {
    return role === "sender" ? "Receiver disconnected" : "Sender disconnected";
  }
  return "Failed";
}

export default function TransferStatus({
  snapshot,
  onRestart,
  onCancel,
  onPause,
  onResume,
  onConfirmDeviceVerification,
  idleLabel,
}: {
  snapshot: SessionSnapshot;
  onRestart: () => void;
  onCancel?: () => void;
  onPause?: () => void;
  onResume?: () => void;
  onConfirmDeviceVerification?: (matches: boolean) => void;
  idleLabel?: string;
}) {
  const active = ["waitingForPeer", "connecting", "preparing", "transferring", "paused", "reconnecting", "verifying"].includes(snapshot.transferState);
  const failed = snapshot.transferState === "failed";
  const completed = snapshot.transferState === "completed";
  const cancelled = snapshot.transferState === "cancelled";
  const Icon = completed ? CheckCircle2 : failed ? CircleAlert : cancelled ? XCircle : snapshot.transferState === "transferring" ? LockKeyhole : active ? LoaderCircle : Radio;
  const tone = completed ? "text-emerald-600" : failed || cancelled ? "text-rose-600" : "text-indigo-600";
  const folderTransfer = snapshot.files.some((entry) => entry.entryKind === "directory");

  return (
    <section className="w-full rounded-3xl border border-slate-200 bg-white p-5 shadow-lg shadow-slate-200/40 sm:p-6" aria-live="polite">
      <div className="flex items-center justify-between gap-4">
        <div className={`flex min-w-0 items-center gap-3 font-semibold ${tone}`}>
          <Icon className={`h-5 w-5 shrink-0 ${active && snapshot.transferState !== "transferring" ? "animate-spin" : ""}`} aria-hidden="true" />
          <span>{statusLabel(snapshot, idleLabel)}</span>
        </div>
        <span className="shrink-0 text-lg font-bold tabular-nums text-slate-900">{Math.round(snapshot.progress)}%</span>
      </div>

      <TransferProgress
        progress={snapshot.progress}
        speed={snapshot.speed}
        currentSpeed={snapshot.currentSpeed}
        smoothedSpeed={snapshot.smoothedSpeed}
        elapsedSeconds={snapshot.elapsedSeconds}
        estimatedRemainingSeconds={snapshot.estimatedRemainingSeconds}
        failed={failed}
        completed={completed}
      />

      <DeviceVerificationCode
        code={snapshot.identityVerificationCode}
        trustState={snapshot.trustState}
        peerIdentity={snapshot.peerIdentity}
        confirmed={snapshot.identityVerificationConfirmed}
        autoAccept={snapshot.trustedAutoAccept}
        onConfirm={onConfirmDeviceVerification ?? (() => {})}
      />

      {snapshot.connectionQuality && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
          <span className="font-semibold text-slate-700">Connection: {snapshot.connectionQuality.rating}</span>
          <span className="font-semibold text-indigo-700">{snapshot.connectionQuality.path}</span>
          {snapshot.connectionQuality.rttMs !== null && (
            <span className="text-slate-500">RTT {Math.round(snapshot.connectionQuality.rttMs)} ms</span>
          )}
        </div>
      )}

      {snapshot.totalBytes > 0 && (
        <p className="mt-3 text-sm tabular-nums text-slate-600">
          {formatFileSize(snapshot.transferredBytes)} of {formatFileSize(snapshot.totalBytes)}
        </p>
      )}

      {snapshot.files.length > 0 && (
        <div className="mt-4">
          <p className="mb-2 text-xs font-semibold text-slate-500">
            {folderTransfer ? "Folder entry" : "File"} {Math.min((snapshot.currentFileIndex ?? 0) + 1, snapshot.files.length)} of {snapshot.files.length} · {snapshot.completedFiles} completed
          </p>
          <ul className="max-h-52 space-y-2 overflow-y-auto" aria-label="Transfer queue">
            {snapshot.files.map((file, index) => (
              <li key={file.transferId ?? `${file.fileName}-${index}`} className={`rounded-xl px-3 py-2 text-xs ${snapshot.currentFileIndex === index ? "bg-indigo-50 ring-1 ring-inset ring-indigo-200" : "bg-slate-50"}`}>
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate font-medium text-slate-700" title={file.relativePath}>
                    {file.contentKind === "text" ? "Shared text" : file.contentKind === "image" ? "Pasted image" : file.relativePath}
                  </span>
                  <span className="shrink-0 text-slate-500">{file.state} · {file.entryKind === "directory" ? "folder" : formatFileSize(file.totalBytes)}</span>
                </div>
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-slate-200" aria-label={`${file.fileName} progress`}>
                  <div className="h-full rounded-full bg-indigo-500" style={{ width: `${file.totalBytes === 0 ? (["completed", "skipped"].includes(file.state) ? 100 : 0) : Math.min(100, (file.transferredBytes / file.totalBytes) * 100)}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="mt-4 text-xs text-slate-500">AES-256-GCM encrypted peer-to-peer transfer</p>
      {active && (
        <div className="mt-4 flex items-center gap-4">
          {snapshot.role === "sender" && snapshot.transferState === "transferring" && onPause && (
            <button type="button" onClick={onPause} className="text-sm font-semibold text-slate-600 hover:text-indigo-700">Pause</button>
          )}
          {snapshot.role === "sender" && snapshot.transferState === "paused" && onResume && (
            <button type="button" onClick={onResume} className="text-sm font-semibold text-indigo-700 hover:text-indigo-900">Resume</button>
          )}
          {onCancel && (
            <button type="button" onClick={onCancel} className="text-sm font-semibold text-slate-500 hover:text-rose-700">Cancel transfer</button>
          )}
        </div>
      )}
      {snapshot.error && <TransferError error={snapshot.error} onRestart={onRestart} />}
    </section>
  );
}
