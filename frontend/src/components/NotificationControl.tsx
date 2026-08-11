"use client";

import { Bell } from "lucide-react";
import { useState } from "react";
import { requestNotificationPermission } from "../core/session/notifications";

export default function NotificationControl() {
  const [status, setStatus] = useState<string>(() => typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  const enable = async () => setStatus(await requestNotificationPermission());
  return <button type="button" onClick={() => { void enable(); }} disabled={status === "granted" || status === "unsupported"} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-60"><Bell className="h-4 w-4" />{status === "granted" ? "Notifications enabled" : status === "denied" ? "Notifications denied" : status === "unsupported" ? "Notifications unavailable" : "Enable notifications"}</button>;
}
