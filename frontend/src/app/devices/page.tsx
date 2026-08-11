"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Fingerprint, Laptop, Link as LinkIcon, Plus, ShieldCheck, Trash2, X } from "lucide-react";

import ShareQrCode from "../../components/ShareQrCode";
import { DeviceIdentityStore, deviceFingerprint } from "../../core/device/deviceIdentity";
import { PairingSession, type PairingSnapshot } from "../../core/device/PairingSession";
import { PAIRING_LIFETIME_MS, type LocalDeviceIdentity, type TrustedDeviceRecord } from "../../core/device/deviceTypes";
import { randomPairingId } from "../../core/device/deviceProtocol";
import { TrustedDeviceStore } from "../../core/device/trustedDeviceStore";

const identityStore = new DeviceIdentityStore();
const trustedStore = new TrustedDeviceStore();

export default function DevicesPage() {
  const [identity, setIdentity] = useState<LocalDeviceIdentity | null>(null);
  const [trustedDevices, setTrustedDevices] = useState<TrustedDeviceRecord[]>([]);
  const [fingerprints, setFingerprints] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [pairing, setPairing] = useState<PairingSnapshot | null>(null);
  const [pairingLink, setPairingLink] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [clock, setClock] = useState(() => Date.now());
  const pairingSessionRef = useRef<PairingSession | null>(null);

  const reload = useCallback(async () => {
    const [localIdentity, records] = await Promise.all([
      identityStore.getOrCreate(),
      trustedStore.list(),
    ]);
    setIdentity(localIdentity);
    setName(localIdentity.displayName);
    setTrustedDevices(records);
    setFingerprints(Object.fromEntries(await Promise.all(records.map(async (record) => [record.deviceId, await deviceFingerprint(record.publicKey)]))));
  }, []);

  const beginPairing = useCallback(async (role: "host" | "joiner", suppliedId?: string, suppliedExpiry?: number) => {
    if (!identity || pairingSessionRef.current) return;
    setError(null);
    setNotice(null);
    const pairingId = (suppliedId ?? randomPairingId()).trim().toUpperCase();
    if (!/^[A-Z2-9]{12}$/.test(pairingId)) {
      setError("Pairing codes contain 12 uppercase letters or digits (excluding 0, 1, I, and O).");
      return;
    }
    const expiresAt = suppliedExpiry ?? Date.now() + PAIRING_LIFETIME_MS;
    const session = new PairingSession({
      pairingId,
      role,
      identity,
      expiresAt,
      trustedDevices: trustedStore,
      onPaired: () => { void reload(); },
    });
    pairingSessionRef.current = session;
    session.subscribe(setPairing);
    if (role === "host") {
      setPairingLink(`${window.location.origin}/devices#?pair=${pairingId}&expires=${expiresAt}`);
    } else {
      setPairingLink(null);
    }
    await session.start();
  }, [identity, reload]);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      void reload().catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load device identity.");
      }).finally(() => {
        if (!cancelled) setBusy(false);
      });
    });
    return () => {
      cancelled = true;
      pairingSessionRef.current?.dispose();
    };
  }, [reload]);

  useEffect(() => {
    if (!identity || pairingSessionRef.current || typeof window !== "object") return;
    const parameters = new URLSearchParams(window.location.hash.replace(/^#\??/, ""));
    const pairingId = parameters.get("pair");
    const expiry = Number(parameters.get("expires"));
    if (!pairingId) return;
    queueMicrotask(() => {
      void beginPairing("joiner", pairingId, Number.isSafeInteger(expiry) ? expiry : Date.now() + PAIRING_LIFETIME_MS);
    });
  }, [beginPairing, identity]);

  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(() => setClock(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [pairing]);

  const closePairing = () => {
    pairingSessionRef.current?.dispose();
    pairingSessionRef.current = null;
    setPairing(null);
    setPairingLink(null);
    window.history.replaceState(null, "", "/devices");
  };

  const saveName = async () => {
    setError(null);
    try {
      const updated = await identityStore.rename(name);
      setIdentity(updated);
      setName(updated.displayName);
      setNotice("Device name updated locally.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update the device name.");
    }
  };

  const resetIdentity = async () => {
    if (!window.confirm("Reset this device identity? Existing paired devices will no longer recognize it, and local trust records will be removed.")) return;
    closePairing();
    const updated = await identityStore.reset(name);
    setIdentity(updated);
    setTrustedDevices([]);
    setFingerprints({});
    setNotice("A new local identity was generated. Re-pair trusted devices.");
  };

  const removeTrusted = async (record: TrustedDeviceRecord) => {
    if (!window.confirm(`Remove trust for ${record.nickname || record.displayName}?`)) return;
    await trustedStore.remove(record.deviceId);
    await reload();
  };

  const updateTrusted = async (record: TrustedDeviceRecord, changes: { nickname?: string; autoAccept?: boolean }) => {
    await trustedStore.update(record.deviceId, changes);
    await reload();
  };

  const pairingRemaining = useMemo(() => pairing ? Math.max(0, Math.ceil((pairing.expiresAt - clock) / 1000)) : 0, [clock, pairing]);

  return (
    <main className="min-h-screen bg-gradient-to-b from-indigo-50 via-slate-50 to-white px-4 py-10 text-slate-900 sm:px-6">
      <div className="mx-auto max-w-4xl space-y-6">
        <header>
          <div className="inline-flex items-center gap-2 rounded-full border border-indigo-100 bg-white px-4 py-2 text-sm font-semibold text-indigo-700"><Laptop className="h-4 w-4" aria-hidden="true" />Local device security</div>
          <h1 className="mt-4 text-4xl font-black tracking-tight">Devices</h1>
          <p className="mt-2 max-w-2xl text-slate-600">Pair devices with signed, short-lived challenges. Private identity keys stay non-exportable in this browser.</p>
        </header>

        {error && <p role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{error}</p>}
        {notice && <p role="status" className="flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800"><Check className="h-4 w-4" aria-hidden="true" />{notice}</p>}

        <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm" aria-labelledby="this-device-heading">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div><h2 id="this-device-heading" className="text-xl font-bold">This device</h2><p className="mt-1 text-sm text-slate-500">Stored only in this browser&apos;s IndexedDB.</p></div>
            {identity && <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-700">Identity ready</span>}
          </div>
          {busy ? <p className="mt-5 text-sm text-slate-500">Creating secure device identity…</p> : identity && (
            <div className="mt-5 grid gap-4 sm:grid-cols-[1fr_auto]">
              <label className="text-sm font-semibold text-slate-700">Device name<input value={name} onChange={(event) => setName(event.target.value)} maxLength={64} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2 font-normal outline-none focus:border-indigo-500" /></label>
              <button type="button" onClick={() => { void saveName(); }} className="self-end rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Save name</button>
              <p className="break-all text-xs text-slate-500 sm:col-span-2">Device ID fingerprint: {identity.deviceId.slice(-16).match(/.{1,4}/g)?.join("-")}</p>
              <button type="button" onClick={() => { void resetIdentity(); }} className="justify-self-start text-sm font-semibold text-rose-700 hover:text-rose-900 sm:col-span-2">Reset this device identity</button>
            </div>
          )}
        </section>

        {!pairing ? (
          <section className="grid gap-4 rounded-3xl border border-indigo-200 bg-indigo-50/60 p-6 sm:grid-cols-2" aria-labelledby="pair-heading">
            <div className="sm:col-span-2"><h2 id="pair-heading" className="text-xl font-bold">Pair new device</h2><p className="mt-1 text-sm text-slate-600">Both devices must explicitly confirm the same verification code.</p></div>
            <button type="button" disabled={!identity} onClick={() => { void beginPairing("host"); }} className="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"><Plus className="h-5 w-5" aria-hidden="true" />Create pairing QR/code</button>
            <div className="flex gap-2"><label className="sr-only" htmlFor="pairing-code">Pairing code</label><input id="pairing-code" value={joinCode} onChange={(event) => setJoinCode(event.target.value.toUpperCase())} maxLength={12} placeholder="12-character code" className="min-w-0 flex-1 rounded-xl border border-indigo-200 px-3 py-2 font-mono uppercase outline-none focus:border-indigo-500" /><button type="button" disabled={!identity} onClick={() => { void beginPairing("joiner", joinCode, Date.now() + PAIRING_LIFETIME_MS); }} className="rounded-xl bg-white px-4 py-2 font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-200 disabled:opacity-50">Join</button></div>
          </section>
        ) : (
          <PairingPanel pairing={pairing} pairingLink={pairingLink} remaining={pairingRemaining} onConfirm={(matches) => { void pairingSessionRef.current?.confirmMatches(matches); }} onClose={closePairing} />
        )}

        <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm" aria-labelledby="trusted-heading">
          <div className="flex flex-wrap items-center justify-between gap-4"><div><h2 id="trusted-heading" className="text-xl font-bold">Trusted Devices</h2><p className="mt-1 text-sm text-slate-500">Trust is local and tied to each device&apos;s public signing key.</p></div>{trustedDevices.length > 0 && <button type="button" onClick={() => { if (window.confirm("Remove all trusted devices?")) void trustedStore.clear().then(reload); }} className="text-sm font-semibold text-rose-700">Remove all</button>}</div>
          {trustedDevices.length === 0 ? <p className="mt-6 rounded-2xl bg-slate-50 p-5 text-sm text-slate-600">No trusted devices yet.</p> : <div className="mt-5 grid gap-4">{trustedDevices.map((record) => <TrustedDeviceCard key={record.deviceId} record={record} fingerprint={fingerprints[record.deviceId] ?? "…"} onUpdate={updateTrusted} onRemove={removeTrusted} />)}</div>}
        </section>
      </div>
    </main>
  );
}

function PairingPanel({ pairing, pairingLink, remaining, onConfirm, onClose }: { pairing: PairingSnapshot; pairingLink: string | null; remaining: number; onConfirm: (matches: boolean) => void; onClose: () => void }) {
  return <section className="rounded-3xl border border-indigo-200 bg-white p-6 shadow-lg" aria-label="Active device pairing">
    <div className="flex items-start justify-between gap-4"><div><h2 className="text-xl font-bold">{pairing.role === "host" ? "Pairing code" : "Joining device"}</h2><p className="mt-1 text-sm text-slate-500">Expires in approximately {remaining} seconds.</p></div><button type="button" onClick={onClose} aria-label="Close pairing" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button></div>
    {pairing.role === "host" && <div className="mt-5 grid items-center gap-5 sm:grid-cols-2"><div><p className="font-mono text-2xl font-black tracking-widest text-indigo-700" aria-label="Pairing code">{pairing.pairingId}</p><p className="mt-2 text-xs leading-5 text-slate-500">The code finds this temporary room; it is not the cryptographic proof. Compare the verification code on both screens.</p></div>{pairingLink && <ShareQrCode value={pairingLink} label="QR code for temporary device pairing" fileName="zerodrop-device-pairing.png" />}</div>}
    {pairing.remoteIdentity && <div className="mt-5 rounded-2xl bg-slate-50 p-4"><p className="text-xs font-bold uppercase tracking-wide text-slate-500">Peer</p><p className="mt-1 font-semibold">{pairing.remoteIdentity.displayName}</p><p className="mt-1 text-xs text-slate-500">Untrusted until signatures and both confirmations succeed.</p></div>}
    {pairing.verificationCode && <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-center"><Fingerprint className="mx-auto h-7 w-7 text-amber-700" /><p className="mt-2 text-sm font-semibold text-amber-950">Verify this code matches on both devices</p><p className="mt-2 font-mono text-3xl font-black tracking-widest text-amber-900" aria-label="Pairing verification code">{pairing.verificationCode}</p>{!pairing.localConfirmed && <div className="mt-5 flex justify-center gap-3"><button type="button" onClick={() => onConfirm(true)} className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2.5 font-semibold text-white"><ShieldCheck className="h-4 w-4" />Matches</button><button type="button" onClick={() => onConfirm(false)} className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 font-semibold text-rose-700 ring-1 ring-inset ring-rose-300"><AlertTriangle className="h-4 w-4" />Does not match</button></div>}</div>}
    {pairing.state === "paired" && <p role="status" className="mt-5 rounded-2xl bg-emerald-50 p-4 font-semibold text-emerald-800">Trusted pairing completed on both devices.</p>}
    {(pairing.state === "failed" || pairing.state === "aborted") && <p role="alert" className="mt-5 rounded-2xl bg-rose-50 p-4 text-sm font-semibold text-rose-800">{pairing.error}</p>}
    {!pairing.verificationCode && !["failed", "aborted"].includes(pairing.state) && <p className="mt-5 text-sm text-slate-600">Waiting for signed challenge verification…</p>}
  </section>;
}

function TrustedDeviceCard({ record, fingerprint, onUpdate, onRemove }: { record: TrustedDeviceRecord; fingerprint: string; onUpdate: (record: TrustedDeviceRecord, changes: { nickname?: string; autoAccept?: boolean }) => Promise<void>; onRemove: (record: TrustedDeviceRecord) => Promise<void> }) {
  const [nickname, setNickname] = useState(record.nickname ?? record.displayName);
  return <article className="rounded-2xl border border-slate-200 p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex items-center gap-2"><h3 className="font-bold">{record.nickname || record.displayName}</h3><span className="rounded-full bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-700">Trusted</span></div><p className="mt-1 text-xs text-slate-500">Fingerprint {fingerprint}</p><p className="mt-1 text-xs text-slate-500">Trusted {new Date(record.trustEstablishedAt).toLocaleDateString()} · Last seen {new Date(record.lastSeenAt).toLocaleString()}</p></div><button type="button" aria-label={`Remove trust for ${record.nickname || record.displayName}`} onClick={() => { void onRemove(record); }} className="rounded-lg p-2 text-rose-600 hover:bg-rose-50"><Trash2 className="h-5 w-5" /></button></div><div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto]"><label className="text-xs font-semibold text-slate-600">Nickname<input value={nickname} onChange={(event) => setNickname(event.target.value)} maxLength={64} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-normal" /></label><button type="button" onClick={() => { void onUpdate(record, { nickname }); }} className="self-end rounded-xl bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-700">Rename</button><label className="flex items-start gap-3 text-sm text-slate-700 sm:col-span-2"><input type="checkbox" checked={record.autoAccept} onChange={(event) => { void onUpdate(record, { autoAccept: event.target.checked }); }} className="mt-1 h-4 w-4" /><span><strong>Auto-accept transfers from this trusted device</strong><span className="block text-xs leading-5 text-slate-500">Off by default. Applied only after a fresh signature challenge succeeds.</span></span></label></div></article>;
}
