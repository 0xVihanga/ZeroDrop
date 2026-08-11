"use client";

import { AlertTriangle, ShieldCheck } from "lucide-react";

import type { DeviceTrustState, PublicDeviceIdentity } from "../../core/device/deviceTypes";

export default function DeviceVerificationCode({
  code,
  trustState,
  peerIdentity,
  confirmed,
  autoAccept,
  onConfirm,
}: {
  code: string | null;
  trustState: DeviceTrustState;
  peerIdentity: PublicDeviceIdentity | null;
  confirmed: boolean;
  autoAccept: boolean;
  onConfirm: (matches: boolean) => void;
}) {
  if (trustState === "verified") {
    return (
      <div className="mt-4 grid gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm sm:grid-cols-2">
        <p><span className="text-emerald-700">Peer:</span> <strong>{peerIdentity?.displayName ?? "Trusted device"}</strong></p>
        <p><span className="text-emerald-700">Trust:</span> <strong>Trusted</strong></p>
        <p><span className="text-emerald-700">Identity:</span> <strong>Verified</strong></p>
        <p><span className="text-emerald-700">Security:</span> <strong>Encrypted</strong>{autoAccept ? " · Auto-accept enabled" : ""}</p>
      </div>
    );
  }

  if (trustState === "identityChanged" || trustState === "verificationFailed") {
    return (
      <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-center text-sm font-semibold text-rose-800" role="alert">
        <AlertTriangle className="mx-auto mb-2 h-5 w-5" aria-hidden="true" />
        {trustState === "identityChanged" ? "Device identity changed. Remove old trust and pair again." : "Device identity verification failed."}
      </div>
    );
  }

  return (
    <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-center">
      <p className="text-xs font-semibold uppercase tracking-wide text-amber-800">Untrusted device verification</p>
      {peerIdentity && <p className="mt-1 text-sm font-semibold text-slate-800">Peer: {peerIdentity.displayName}</p>}
      <p className="mt-1 font-mono text-2xl font-black tracking-[0.2em] text-slate-900" aria-label="Device verification code">
        {code ?? "--- ---"}
      </p>
      <p className="mt-1 text-xs text-amber-800">Verify this code matches on both devices</p>
      {code && !confirmed && (
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <button type="button" onClick={() => onConfirm(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white"><ShieldCheck className="h-4 w-4" aria-hidden="true" />Matches</button>
          <button type="button" onClick={() => onConfirm(false)} className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-2 text-xs font-bold text-rose-700 ring-1 ring-inset ring-rose-300"><AlertTriangle className="h-4 w-4" aria-hidden="true" />Does not match</button>
        </div>
      )}
      {confirmed && <p className="mt-2 text-xs font-bold text-emerald-700">Code confirmed for this session</p>}
    </div>
  );
}
