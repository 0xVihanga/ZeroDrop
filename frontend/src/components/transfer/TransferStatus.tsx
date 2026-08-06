"use client";

import { CheckCircle2, CircleAlert, LoaderCircle, LockKeyhole, Radio, XCircle } from "lucide-react";

import type { SessionSnapshot } from "../../core/TransferSession";
import TransferError from "./TransferError";
import TransferProgress from "./TransferProgress";

function statusLabel(snapshot: SessionSnapshot, idleLabel?: string): string {
  const { role, transferState, signalingState, rtcState } = snapshot;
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
  if (transferState === "verifying") return "Verifying";
  if (transferState === "completed") return "Completed";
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
  idleLabel,
}: {
  snapshot: SessionSnapshot;
  onRestart: () => void;
  onCancel?: () => void;
  idleLabel?: string;
}) {
  const active = ["waitingForPeer", "connecting", "preparing", "transferring", "verifying"].includes(snapshot.transferState);
  const failed = snapshot.transferState === "failed";
  const completed = snapshot.transferState === "completed";
  const cancelled = snapshot.transferState === "cancelled";
  const Icon = completed ? CheckCircle2 : failed ? CircleAlert : cancelled ? XCircle : snapshot.transferState === "transferring" ? LockKeyhole : active ? LoaderCircle : Radio;
  const tone = completed ? "text-emerald-600" : failed || cancelled ? "text-rose-600" : "text-indigo-600";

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
        elapsedSeconds={snapshot.elapsedSeconds}
        estimatedRemainingSeconds={snapshot.estimatedRemainingSeconds}
        failed={failed}
        completed={completed}
      />

      <p className="mt-4 text-xs text-slate-500">AES-256-GCM encrypted peer-to-peer transfer</p>
      {active && onCancel && (
        <button type="button" onClick={onCancel} className="mt-4 text-sm font-semibold text-slate-500 hover:text-rose-700">
          Cancel transfer
        </button>
      )}
      {snapshot.error && <TransferError error={snapshot.error} onRestart={onRestart} />}
    </section>
  );
}
