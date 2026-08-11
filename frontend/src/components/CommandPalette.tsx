"use client";

import { Command, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import {
  dispatchZeroDropCommand,
  filterCommands,
  type ZeroDropCommandId,
} from "../core/session/commandPalette";

const ROUTES: Partial<Record<ZeroDropCommandId, string>> = {
  openDevices: "/devices",
  openSessionDashboard: "/session",
  openDiagnostics: "/diagnostics",
  openTransferHistory: "/history",
};

export default function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const commands = useMemo(() => filterCommands(query), [query]);
  const openPalette = useCallback(() => {
    setQuery("");
    setSelected(0);
    setOpen(true);
  }, []);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openPalette();
      } else if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", keydown);
    launcherRef.current?.setAttribute("data-command-palette-ready", "true");
    const launcher = launcherRef.current;
    return () => {
      window.removeEventListener("keydown", keydown);
      launcher?.removeAttribute("data-command-palette-ready");
    };
  }, [openPalette]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const run = (id: ZeroDropCommandId) => {
    setOpen(false);
    const route = ROUTES[id];
    if (route) router.push(route);
    else dispatchZeroDropCommand(id);
  };

  return (
    <>
      <button ref={launcherRef} type="button" onClick={openPalette} aria-label="Open command palette" className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 hover:text-indigo-700">
        <Command className="h-4 w-4" aria-hidden="true" /> <span className="hidden sm:inline">Commands</span><kbd className="hidden rounded bg-slate-100 px-1.5 py-0.5 text-[10px] sm:inline">Ctrl K</kbd>
      </button>
      {open && (
        <div className="fixed inset-0 z-[100] bg-slate-950/40 px-4 pt-[12vh]" role="presentation" onMouseDown={(event) => { if (event.currentTarget === event.target) setOpen(false); }}>
          <section className="mx-auto max-w-xl overflow-hidden rounded-2xl bg-white shadow-2xl" role="dialog" aria-modal="true" aria-label="ZeroDrop command palette">
            <div className="flex items-center gap-3 border-b border-slate-200 px-4">
              <Search className="h-5 w-5 text-slate-400" aria-hidden="true" />
              <input
                ref={inputRef}
                value={query}
                onChange={(event) => { setQuery(event.target.value); setSelected(0); }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") { event.preventDefault(); setSelected((value) => Math.min(value + 1, commands.length - 1)); }
                  if (event.key === "ArrowUp") { event.preventDefault(); setSelected((value) => Math.max(value - 1, 0)); }
                  if (event.key === "Enter" && commands[selected]) { event.preventDefault(); run(commands[selected].id); }
                }}
                aria-label="Search commands"
                placeholder="Type a command…"
                className="min-w-0 flex-1 py-4 outline-none"
              />
              <button type="button" onClick={() => setOpen(false)} aria-label="Close command palette"><X className="h-5 w-5" /></button>
            </div>
            <div className="max-h-80 overflow-y-auto p-2" role="listbox" aria-label="Commands">
              {commands.map((command, index) => (
                <button key={command.id} type="button" role="option" aria-selected={index === selected} onMouseEnter={() => setSelected(index)} onClick={() => run(command.id)} className={`block w-full rounded-xl px-3 py-3 text-left text-sm font-semibold ${index === selected ? "bg-indigo-50 text-indigo-800" : "text-slate-700 hover:bg-slate-50"}`}>
                  {command.label}
                </button>
              ))}
              {commands.length === 0 && <p className="px-3 py-8 text-center text-sm text-slate-500">No matching commands.</p>}
            </div>
          </section>
        </div>
      )}
    </>
  );
}
