"use client";

import { useCallback, useEffect } from "react";

import type { ReceivedFile } from "../../core/transfer/TransferManager";
import { useTransferSession } from "../../hooks/useTransferSession";
import TransferStatus from "./TransferStatus";

export default function ReceiverPanel({ roomId, encryptionKey }: { roomId: string; encryptionKey: CryptoKey }) {
  const download = useCallback((file: ReceivedFile) => {
    const objectUrl = URL.createObjectURL(file.blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = file.fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  }, []);
  const session = useTransferSession({ role: "receiver", roomId, key: encryptionKey, onFileReceived: download });
  const start = session.start;

  useEffect(() => {
    void start();
  }, [start]);

  return <TransferStatus snapshot={session} onRestart={session.restart} onCancel={session.cancel} />;
}
