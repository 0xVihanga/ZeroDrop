"use client";

import { useCallback, useEffect, useRef } from "react";
import type { UseTransferSessionResult } from "../../hooks/useTransferSession";
import { showZeroDropNotification } from "../../core/session/notifications";
import { ZERODROP_COMMAND_EVENT, type ZeroDropCommandId } from "../../core/session/commandPalette";
import ChatPanel from "./ChatPanel";
import SessionDashboard from "./SessionDashboard";
import NotificationControl from "../NotificationControl";

export default function SessionTools({ session }: { session: UseTransferSessionResult }) {
  const previousRtc = useRef(session.rtcState);
  const previousTransfer = useRef(session.transferState);
  const previousTrust = useRef(session.trustState);
  const markChatRead = useCallback(() => session.markChatRead(), [session]);

  useEffect(() => {
    if (previousRtc.current !== "connected" && session.rtcState === "connected") {
      showZeroDropNotification("receiverConnected", { privacyMode: session.privacyMode });
    }
    if (previousRtc.current === "connected" && session.rtcState === "disconnected") {
      showZeroDropNotification("connectionLost", { privacyMode: session.privacyMode });
    }
    if (previousTransfer.current !== "completed" && session.transferState === "completed") {
      showZeroDropNotification("transferCompleted", { privacyMode: session.privacyMode });
    }
    if (previousTrust.current !== "verified" && session.trustState === "verified") {
      showZeroDropNotification("trustedDeviceConnected", { privacyMode: session.privacyMode });
    }
    previousRtc.current = session.rtcState;
    previousTransfer.current = session.transferState;
    previousTrust.current = session.trustState;
  }, [session.privacyMode, session.rtcState, session.transferState, session.trustState]);

  useEffect(() => {
    const command = (event: Event) => {
      const id = (event as CustomEvent<ZeroDropCommandId>).detail;
      if (id === "disconnectSession") session.cancel();
      if (id === "openChat") document.getElementById("session-chat")?.scrollIntoView({ behavior: "smooth" });
    };
    window.addEventListener(ZERODROP_COMMAND_EVENT, command);
    return () => window.removeEventListener(ZERODROP_COMMAND_EVENT, command);
  }, [session]);

  return (
    <div className="space-y-4">
      <div className="flex justify-end"><NotificationControl /></div>
      <SessionDashboard session={session} />
      <ChatPanel
        messages={session.chatMessages}
        connected={session.rtcState === "connected"}
        onSend={session.sendChat}
        onClear={session.clearConversation}
        onRead={markChatRead}
      />
    </div>
  );
}
