"use client";

import { Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";

export default function ShareQrCode({
  value,
  label = "QR code containing the complete private share link",
  fileName = "zerodrop-private-link.png",
}: {
  value: string;
  label?: string;
  fileName?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    setError(false);
    setReady(false);
    void QRCode.toCanvas(canvas, value, {
      errorCorrectionLevel: "Q",
      margin: 1,
      width: 224,
      color: { dark: "#0f172a", light: "#ffffff" },
    }).then(() => {
      if (!cancelled) setReady(true);
    }).catch(() => {
      if (!cancelled) setError(true);
    });
    return () => { cancelled = true; };
  }, [value]);

  if (error) return <p className="text-sm text-rose-700">Could not generate the QR code.</p>;
  const download = () => {
    const canvas = canvasRef.current;
    if (!canvas || !ready) return;
    const link = document.createElement("a");
    link.href = canvas.toDataURL("image/png");
    link.download = fileName;
    link.click();
  };
  return (
    <div>
      <canvas ref={canvasRef} className="mx-auto h-56 w-56 rounded-xl" aria-label={label} />
      <button type="button" disabled={!ready} onClick={download} className="mx-auto mt-3 inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 disabled:text-slate-400">
        <Download className="h-3.5 w-3.5" aria-hidden="true" /> Download QR
      </button>
    </div>
  );
}
