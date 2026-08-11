"use client";

import { Activity, LockKeyhole, Network, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import type { UseTransferSessionResult } from "../../hooks/useTransferSession";

export default function SessionDashboard({ session }: { session: UseTransferSessionResult }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const initial = window.setTimeout(() => setNow(Date.now()), 0);
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, []);
  const connection = session.rtcState === "connected" ? "Connected"
    : session.rtcState === "disconnected" ? "Reconnecting"
      : ["failed", "closed"].includes(session.rtcState) ? "Disconnected" : "Connecting";
  const connectedSeconds = session.connectedAt && now ? Math.max(0, Math.floor((now - session.connectedAt) / 1_000)) : 0;
  const expirySeconds = session.expiresAt && now ? Math.max(0, Math.ceil((session.expiresAt - now) / 1_000)) : session.expiresAt ? 0 : null;
  return (
    <section id="session-dashboard" className="rounded-2xl border border-slate-200 bg-white p-5" aria-label="Session dashboard">
      <h2 className="flex items-center gap-2 font-bold"><Activity className="h-4 w-4 text-indigo-600" /> Session dashboard</h2>
      <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
        <Card icon={<Network className="h-4 w-4" />} title="Connection" rows={[
          ["Status", connection], ["Transport", session.connectionQuality?.path ?? "Measuring"], ["Quality", session.connectionQuality?.rating ?? "Measuring"],
        ]} />
        <Card icon={<ShieldCheck className="h-4 w-4" />} title="Peer & security" rows={[
          ["Device", session.peerIdentity?.displayName ?? "Unknown peer"], ["Trust", session.trustState], ["Encryption", "End-to-end encrypted"], ["Privacy Mode", session.privacyMode ? "ON" : "OFF"],
        ]} />
        <Card icon={<LockKeyhole className="h-4 w-4" />} title="Session" rows={[
          ["Room", session.transferState], ["Connected", formatDuration(connectedSeconds)], ["Expires", expirySeconds === null ? "No explicit expiry" : formatDuration(expirySeconds)],
        ]} />
        <Card icon={<Activity className="h-4 w-4" />} title="Activity" rows={[
          ["Files sent / received", `${session.activity.filesSent} / ${session.activity.filesReceived}`], ["Text / clipboard", `${session.activity.textShares} / ${session.activity.clipboardShares}`], ["Chat messages", String(session.activity.chatMessages)], ["Transferred", formatBytes(session.activity.totalBytesTransferred)],
        ]} />
      </div>
    </section>
  );
}

function Card({ icon, title, rows }: { icon: React.ReactNode; title: string; rows: Array<[string, string]> }) {
  return <div className="rounded-xl bg-slate-50 p-3"><h3 className="flex items-center gap-2 font-semibold text-slate-800">{icon}{title}</h3><dl className="mt-2 space-y-1">{rows.map(([label, value]) => <div key={label} className="flex justify-between gap-3"><dt className="text-slate-500">{label}</dt><dd className="text-right font-medium text-slate-800">{value}</dd></div>)}</dl></div>;
}

function formatDuration(seconds: number): string { return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`; }
function formatBytes(bytes: number): string { return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024 / 1024).toFixed(1)} MB`; }
