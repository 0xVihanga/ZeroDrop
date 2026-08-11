"use client";

import { CheckCheck, MessageCircle, Send, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SessionChatMessage } from "../../core/session/SessionContentManager";
import { MAX_CHAT_CHARACTERS } from "../../core/session/contentProtocol";

export default function ChatPanel({
  messages,
  connected,
  onSend,
  onClear,
  onRead,
}: {
  messages: readonly SessionChatMessage[];
  connected: boolean;
  onSend: (text: string) => Promise<void>;
  onClear: () => void;
  onRead: () => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    onRead();
  }, [messages, onRead]);

  const send = async () => {
    const value = text.trim();
    if (!value) return;
    setError(null);
    try {
      await onSend(value);
      setText("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not send chat message.");
    }
  };

  return (
    <section id="session-chat" className="rounded-2xl border border-slate-200 bg-white p-5" aria-label="Temporary secure chat">
      <div className="flex items-center justify-between gap-3">
        <div><h2 className="flex items-center gap-2 font-bold"><MessageCircle className="h-4 w-4" /> Temporary chat</h2><p className="mt-1 text-xs text-slate-500">Encrypted peer-to-peer and cleared with this session.</p></div>
        <button type="button" onClick={onClear} disabled={messages.length === 0} className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 disabled:opacity-40"><Trash2 className="h-3.5 w-3.5" />Clear</button>
      </div>
      <div className="mt-4 max-h-72 min-h-32 space-y-2 overflow-y-auto rounded-xl bg-slate-50 p-3" aria-live="polite">
        {messages.length === 0 && <p className="py-8 text-center text-sm text-slate-500">No session messages yet.</p>}
        {messages.map((message) => (
          <div key={message.id} className={`max-w-[85%] rounded-xl px-3 py-2 text-sm ${message.direction === "sent" ? "ml-auto bg-indigo-600 text-white" : "bg-white text-slate-800 ring-1 ring-slate-200"}`}>
            <p className="whitespace-pre-wrap break-words font-mono">{message.text}</p>
            <p className={`mt-1 flex items-center justify-end gap-1 text-[10px] ${message.direction === "sent" ? "text-indigo-100" : "text-slate-400"}`}>{new Date(message.timestamp).toLocaleTimeString()} {message.direction === "sent" && <><CheckCheck className="h-3 w-3" />{message.deliveryState}</>}</p>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <form className="mt-3 flex gap-2" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <textarea value={text} onChange={(event) => setText(event.target.value)} disabled={!connected} maxLength={MAX_CHAT_CHARACTERS} rows={2} aria-label="Chat message" placeholder={connected ? "Message this peer…" : "Chat becomes available when connected"} className="min-w-0 flex-1 resize-none rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-500 disabled:bg-slate-50" />
        <button type="submit" disabled={!connected || !text.trim()} aria-label="Send chat message" className="self-stretch rounded-xl bg-indigo-600 px-4 text-white disabled:bg-indigo-300"><Send className="h-4 w-4" /></button>
      </form>
      {error && <p className="mt-2 text-sm text-rose-700" role="alert">{error}</p>}
    </section>
  );
}
