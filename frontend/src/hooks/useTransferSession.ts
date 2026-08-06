"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  TransferSession,
  type SessionSnapshot,
  type TransferSessionOptions,
} from "../core/TransferSession";

export interface UseTransferSessionResult extends SessionSnapshot {
  start: (file?: File) => Promise<void>;
  cancel: () => void;
  restart: () => void;
}

export function useTransferSession(options: TransferSessionOptions): UseTransferSessionResult {
  const [session] = useState(() => new TransferSession(options));
  const [snapshot, setSnapshot] = useState(() => session.getSnapshot());
  const disposeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (disposeTimer.current) clearTimeout(disposeTimer.current);
    disposeTimer.current = null;
    const unsubscribe = session.subscribe(setSnapshot);
    return () => {
      unsubscribe();
      // React StrictMode replays effects. Deferring disposal lets the immediate
      // replacement setup cancel cleanup while a real unmount still disposes.
      disposeTimer.current = setTimeout(() => session.dispose(), 0);
    };
  }, [session]);

  const start = useCallback((file?: File) => session.start(file), [session]);
  const cancel = useCallback(() => session.cancel(), [session]);
  const restart = useCallback(() => window.location.reload(), []);

  return { ...snapshot, start, cancel, restart };
}
