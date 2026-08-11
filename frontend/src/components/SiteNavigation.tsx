import Link from "next/link";
import { Activity, History, Laptop, Send, Settings, Wrench } from "lucide-react";
import CommandPalette from "./CommandPalette";

export default function SiteNavigation() {
  return (
    <nav aria-label="Primary navigation" className="border-b border-slate-200 bg-white/90 px-4 py-3 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4">
        <Link href="/" className="font-black tracking-tight text-slate-950">ZeroDrop</Link>
        <div className="flex flex-wrap items-center justify-end gap-1 text-sm font-semibold text-slate-600">
          <Link href="/" className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 hover:bg-slate-100 hover:text-indigo-700"><Send className="h-4 w-4" aria-hidden="true" />Share</Link>
          <Link href="/devices" className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 hover:bg-slate-100 hover:text-indigo-700"><Laptop className="h-4 w-4" aria-hidden="true" />Devices</Link>
          <Link href="/session" className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 hover:bg-slate-100 hover:text-indigo-700"><Activity className="h-4 w-4" aria-hidden="true" /><span className="hidden md:inline">Session</span></Link>
          <Link href="/history" className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 hover:bg-slate-100 hover:text-indigo-700"><History className="h-4 w-4" aria-hidden="true" /><span className="hidden md:inline">History</span></Link>
          <Link href="/diagnostics" className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 hover:bg-slate-100 hover:text-indigo-700"><Wrench className="h-4 w-4" aria-hidden="true" />Diagnostics</Link>
          <Link href="/settings" className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 hover:bg-slate-100 hover:text-indigo-700"><Settings className="h-4 w-4" aria-hidden="true" /><span className="sr-only">Settings</span></Link>
          <CommandPalette />
        </div>
      </div>
    </nav>
  );
}
