export type ZeroDropNotificationEvent =
  | "receiverConnected"
  | "incomingTransfer"
  | "transferCompleted"
  | "connectionLost"
  | "trustedDeviceConnected";

export interface NotificationMessage {
  title: string;
  body: string;
}

export function notificationMessage(
  event: ZeroDropNotificationEvent,
  options: { privacyMode: boolean; detail?: string } = { privacyMode: false },
): NotificationMessage {
  const title = event === "incomingTransfer" ? "Incoming ZeroDrop transfer"
    : event === "transferCompleted" ? "ZeroDrop transfer completed"
      : event === "connectionLost" ? "ZeroDrop connection lost"
        : event === "trustedDeviceConnected" ? "Trusted device connected"
          : "ZeroDrop receiver connected";
  const generic = event === "incomingTransfer" ? "Open ZeroDrop to review and accept."
    : event === "transferCompleted" ? "The peer-to-peer transfer finished."
      : event === "connectionLost" ? "Return to ZeroDrop to reconnect or close the session."
        : "Return to ZeroDrop to continue the private session.";
  return { title, body: options.privacyMode || !options.detail ? generic : options.detail };
}

export async function requestNotificationPermission(): Promise<NotificationPermission | "unsupported"> {
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission !== "default") return Notification.permission;
  return Notification.requestPermission();
}

export function showZeroDropNotification(
  event: ZeroDropNotificationEvent,
  options: { privacyMode: boolean; detail?: string } = { privacyMode: false },
): boolean {
  if (typeof Notification === "undefined" || Notification.permission !== "granted" || document.visibilityState === "visible") {
    return false;
  }
  const message = notificationMessage(event, options);
  new Notification(message.title, { body: message.body, tag: `zerodrop-${event}` });
  return true;
}
