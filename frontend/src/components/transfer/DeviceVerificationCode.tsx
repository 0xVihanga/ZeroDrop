"use client";

import { useEffect, useState } from "react";

import { deriveVerificationCode } from "../../core/verificationCode";

export default function DeviceVerificationCode({ roomId }: { roomId: string }) {
  const [code, setCode] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void deriveVerificationCode(roomId).then((value) => {
      if (active) setCode(value);
    });
    return () => { active = false; };
  }, [roomId]);

  return (
    <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-center">
      <p className="text-xs font-semibold uppercase tracking-wide text-amber-800">Device verification code</p>
      <p className="mt-1 font-mono text-2xl font-black tracking-[0.3em] text-slate-900" aria-label="Device verification code">
        {code ?? "------"}
      </p>
      <p className="mt-1 text-xs text-amber-800">Verify this code matches on both devices</p>
    </div>
  );
}
