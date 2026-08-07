import Link from "next/link";
import { WifiOff } from "lucide-react";

export default function OfflinePage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 text-slate-900">
      <section className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-xl shadow-slate-200/50">
        <WifiOff className="mx-auto h-10 w-10 text-indigo-600" aria-hidden="true" />
        <h1 className="mt-4 text-2xl font-black">ZeroDrop is offline</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">
          The app shell is available, but signaling and peer-to-peer file transfer require a network connection.
        </p>
        <Link href="/" className="mt-6 inline-flex rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white">Try again</Link>
      </section>
    </main>
  );
}
