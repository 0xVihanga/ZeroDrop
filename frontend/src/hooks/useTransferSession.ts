"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  TransferSession,
  type SessionSnapshot,
  type TransferSessionOptions,
} from "../core/TransferSession";
import type { TransferSourceEntry } from "../core/transfer/folderTransfer";

export interface UseTransferSessionResult extends SessionSnapshot {
  start: (files?: File | readonly File[] | readonly TransferSourceEntry[]) => Promise<void>;
  cancel: () => void;
  pause: () => void;
  resume: () => void;
  confirmDeviceVerification: (matches: boolean) => Promise<void>;
  sendChat: (text: string) => Promise<void>;
  clearConversation: () => void;
  markChatRead: () => void;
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
      // A completed session keeps only its key-free transports briefly so the
      // peer's final reliable control frame and signaling completion can drain.
      const delayMs = session.getSnapshot().transferState === "completed" ? 2_000 : 0;
      disposeTimer.current = setTimeout(() => session.dispose(), delayMs);
    };
  }, [session]);

  const start = useCallback(
    (files?: File | readonly File[] | readonly TransferSourceEntry[]) => session.start(files),
    [session],
  );
  const cancel = useCallback(() => session.cancel(), [session]);
  const pause = useCallback(() => session.pause(), [session]);
  const resume = useCallback(() => session.resume(), [session]);
  const confirmDeviceVerification = useCallback(
    (matches: boolean) => session.confirmDeviceVerification(matches),
    [session],
  );
  const sendChat = useCallback((text: string) => session.sendChat(text), [session]);
  const clearConversation = useCallback(() => session.clearConversation(), [session]);
  const markChatRead = useCallback(() => session.markChatRead(), [session]);
  const restart = useCallback(() => window.location.reload(), []);

  return {
    ...snapshot,
    start,
    cancel,
    pause,
    resume,
    confirmDeviceVerification,
    sendChat,
    clearConversation,
    markChatRead,
    restart,
  };
}
