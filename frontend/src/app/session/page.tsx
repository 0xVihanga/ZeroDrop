import Link from "next/link";
import { Activity } from "lucide-react";

export default function SessionPage() {
  return <main className="min-h-screen bg-slate-50 px-4 py-10"><section className="mx-auto max-w-2xl rounded-3xl border border-slate-200 bg-white p-7"><Activity className="h-8 w-8 text-indigo-600" /><h1 className="mt-4 text-3xl font-black">Session dashboard</h1><p className="mt-3 leading-7 text-slate-600">The live dashboard is attached to the active sender or receiver session so it shares the same coordinator, peer connection, authentication state, and cleanup lifecycle.</p><Link href="/" className="mt-5 inline-flex rounded-xl bg-indigo-600 px-4 py-2.5 font-semibold text-white">Open Quick Share</Link></section></main>;
}
