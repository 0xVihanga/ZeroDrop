import TransferHistory from "../../components/TransferHistory";

export default function HistoryPage() {
  return <main className="min-h-screen bg-slate-50 px-4 py-10"><div className="mx-auto max-w-3xl"><h1 className="text-3xl font-black text-slate-950">Transfer history</h1><p className="mt-2 text-sm text-slate-600">Optional records stored only in this browser. Privacy Mode and one-time secrets never create entries.</p><TransferHistory /></div></main>;
}
