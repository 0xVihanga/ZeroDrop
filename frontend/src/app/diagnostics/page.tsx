"use client";

import Link from "next/link";
import { Activity, ArrowLeft, LoaderCircle } from "lucide-react";
import { useState } from "react";

import { runNetworkDiagnostics, type DiagnosticsResult } from "../../core/webrtc/diagnostics";

export default function DiagnosticsPage() {
  const [result, setResult] = useState<DiagnosticsResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    if (running) return;
    setRunning(true);
    setError(null);
    try {
      setResult(await runNetworkDiagnostics());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Diagnostics could not complete.");
    } finally {
      setRunning(false);
    }
  };

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-10 text-slate-900">
      <div className="mx-auto max-w-2xl">
        <Link href="/" className="inline-flex items-center gap-2 text-sm font-semibold text-indigo-700"><ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to ZeroDrop</Link>
        <header className="mt-6">
          <Activity className="h-9 w-9 text-indigo-600" aria-hidden="true" />
          <h1 className="mt-3 text-3xl font-black">Network diagnostics</h1>
          <p className="mt-2 text-sm leading-6 text-slate-600">Checks browser capabilities, signaling, a temporary loopback WebRTC path, and privacy-safe transport statistics. No addresses, keys, credentials, raw candidate strings, or SDP are displayed or retained.</p>
        </header>
        <button type="button" onClick={() => { void run(); }} disabled={running} className="mt-6 inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white disabled:bg-indigo-300">
          {running && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {running ? "Running diagnostics..." : "Run diagnostics"}
        </button>
        {error && <p className="mt-4 rounded-xl bg-rose-50 p-4 text-sm text-rose-700">{error}</p>}
        {result && (
          <dl className="mt-6 grid gap-3 rounded-2xl border border-slate-200 bg-white p-5 sm:grid-cols-2">
            <Result label="Secure context" value={yesNo(result.secureContext)} />
            <Result label="RTCPeerConnection" value={supported(result.peerConnectionSupported)} />
            <Result label="DataChannel" value={supported(result.dataChannelSupported)} />
            <Result label="Web Crypto" value={supported(result.webCryptoSupported)} />
            <Result label="Web Workers" value={supported(result.workerSupported)} />
            <Result label="Readable/Writable streams" value={supported(result.streamsSupported)} />
            <Result label="CompressionStream" value={supported(result.compressionStreamSupported)} />
            <Result label="Folder access" value={supported(result.fileSystemAccessSupported)} />
            <Result label="WebSocket signaling" value={result.signalingReachable ? "Reachable" : "Not reachable"} />
            <Result label="Signaling transport" value={result.signalingSecure ? "WSS (encrypted)" : "WS (development only)"} />
            <Result label="WebRTC loopback" value={result.peerConnectionEstablished ? "Connected" : "Not connected"} />
            <Result label="STUN" value={result.stunReachable ? "Reachable (srflx found)" : "No srflx candidate found"} />
            <Result label="TURN" value={!result.turnConfigured ? "Not configured" : result.turnReachable ? "Reachable (relay found)" : "Configured; no relay found"} />
            <Result label="ICE gathering" value={result.iceGatheringState} />
            <Result label="ICE connection" value={result.iceConnectionState} />
            <Result label="Peer connection" value={result.connectionState} />
            <Result label="DataChannel state" value={result.dataChannelState} />
            <Result label="Candidate types" value={result.candidateTypes.length ? result.candidateTypes.join(", ") : "None found"} />
            <Result
              label="Selected candidate types"
              value={result.selectedCandidateTypes
                ? `${result.selectedCandidateTypes.local} / ${result.selectedCandidateTypes.remote}`
                : "No selected pair"}
            />
            <Result label="Connection mode" value={result.connectionQuality?.path ?? "Unknown path"} />
            <Result label="Connection quality" value={result.connectionQuality?.rating ?? "Not measured"} />
            <Result label="RTT" value={result.connectionQuality?.rttMs === null || !result.connectionQuality ? "Not measured" : `${Math.round(result.connectionQuality.rttMs)} ms`} />
            <Result label="Packet loss" value={result.connectionQuality?.packetLossPercent === null || !result.connectionQuality ? "Not measured" : `${result.connectionQuality.packetLossPercent.toFixed(2)}%`} />
            <Result label="Available bitrate" value={formatBitrate(result.connectionQuality?.availableOutgoingBitrate ?? null)} />
          </dl>
        )}
      </div>
    </main>
  );
}

function Result({ label, value }: { label: string; value: string }) {
  return <div className="rounded-xl bg-slate-50 p-3"><dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</dt><dd className="mt-1 font-semibold text-slate-800">{value}</dd></div>;
}

function yesNo(value: boolean): string { return value ? "Yes" : "No"; }
function supported(value: boolean): string { return value ? "Supported" : "Unsupported"; }
function formatBitrate(value: number | null): string {
  if (value === null) return "Not measured";
  return `${(value / 1_000_000).toFixed(2)} Mbps`;
}
