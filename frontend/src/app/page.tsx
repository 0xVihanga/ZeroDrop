"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ShieldCheck } from "lucide-react";
import Link from "next/link";

import ShareContentPicker from "../components/ShareContentPicker";
import SenderPanel from "../components/transfer/SenderPanel";
import TransferHistory from "../components/TransferHistory";
import {
  createPinProtectedKey,
  exportKeyToHash,
  generateEncryptionKey,
} from "../core/crypto/cryptoService";
import {
  requiresStreamingDestination,
  type TransferSelection,
} from "../core/transfer/folderTransfer";
import type { CompressionPreference } from "../core/transfer/compression";
import { ZERODROP_COMMAND_EVENT, type ZeroDropCommandId } from "../core/session/commandPalette";

interface ShareSession {
  selection: TransferSelection;
  key: CryptoKey;
  roomId: string;
  shareUrl: string;
  expiresAt?: number;
  oneTime: boolean;
  compressionPreference: CompressionPreference;
  privacyMode: boolean;
  secretMode: boolean;
}

export default function SenderPage() {
  const [session, setSession] = useState<ShareSession | null>(null);
  const [startToken, setStartToken] = useState(0);
  const [isPreparing, setIsPreparing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [transferPin, setTransferPin] = useState("");
  const [expiryMinutes, setExpiryMinutes] = useState(0);
  const [oneTime, setOneTime] = useState(false);
  const [compressionPreference, setCompressionPreference] = useState<CompressionPreference>("auto");
  const [privacyMode, setPrivacyMode] = useState(false);
  const [uploaderVersion, setUploaderVersion] = useState(0);
  const [completedSecurely, setCompletedSecurely] = useState(false);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transferPinRef = useRef(transferPin);
  const expiryMinutesRef = useRef(expiryMinutes);
  const oneTimeRef = useRef(oneTime);
  const compressionPreferenceRef = useRef(compressionPreference);
  const privacyModeRef = useRef(privacyMode);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 3000);
  }, []);

  useEffect(() => () => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
  }, []);

  const createShareSession = useCallback(async (
    selection: TransferSelection,
    startImmediately = false,
  ) => {
    setIsPreparing(true);
    setCompletedSecurely(false);
    try {
      const normalizedPin = transferPinRef.current.trim();
      const pinProtected = normalizedPin ? await createPinProtectedKey(normalizedPin) : null;
      const key = pinProtected?.key ?? await generateEncryptionKey();
      const parameters = new URLSearchParams();
      if (pinProtected) {
        parameters.set("pin", "1");
        parameters.set("salt", pinProtected.salt);
      } else {
        parameters.set("key", await exportKeyToHash(key));
      }
      const selectedExpiryMinutes = expiryMinutesRef.current;
      const secretMode = selection.entries.some((entry) => entry.kind === "file" && entry.contentKind === "secret");
      const selectedOneTime = oneTimeRef.current || secretMode;
      const selectedCompressionPreference = compressionPreferenceRef.current;
      const selectedPrivacyMode = privacyModeRef.current;
      const effectiveExpiryMinutes = secretMode && selectedExpiryMinutes === 0 ? 15 : selectedExpiryMinutes;
      const expiresAt = effectiveExpiryMinutes > 0
        ? Date.now() + effectiveExpiryMinutes * 60_000
        : undefined;
      if (expiresAt) parameters.set("expires", String(expiresAt));
      if (selectedOneTime) parameters.set("once", "1");
      if (selectedPrivacyMode) parameters.set("privacy", "1");
      if (selection.rootDirectoryName) parameters.set("folder", "1");
      if (requiresStreamingDestination(selection)) parameters.set("stream", "1");
      const roomId = crypto.randomUUID();
      const shareUrl = `${window.location.origin}/download/${roomId}#?${parameters}`;
      setStartToken(startImmediately ? 1 : 0);
      setSession({
        selection,
        key,
        roomId,
        shareUrl,
        expiresAt,
        oneTime: selectedOneTime,
        compressionPreference: selectedCompressionPreference,
        privacyMode: selectedPrivacyMode,
        secretMode,
      });
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Could not create an encryption key.");
    } finally {
      setIsPreparing(false);
    }
  }, [showNotice]);

  const releaseCompletedSession = useCallback(() => {
    setSession(null);
    setStartToken(0);
    transferPinRef.current = "";
    setTransferPin("");
    setUploaderVersion((current) => current + 1);
    setCompletedSecurely(true);
  }, []);

  const copyLink = useCallback(async () => {
    if (!session) return;
    try {
      await navigator.clipboard.writeText(session.shareUrl);
      showNotice("Share link copied to clipboard.");
    } catch {
      showNotice("Could not access the clipboard. Copy the link manually.");
    }
  }, [session, showNotice]);

  useEffect(() => {
    const command = (event: Event) => {
      const id = (event as CustomEvent<ZeroDropCommandId>).detail;
      if (id === "togglePrivacyMode" && !session) {
        const enabled = !privacyModeRef.current;
        privacyModeRef.current = enabled;
        setPrivacyMode(enabled);
      }
      if (id === "copyShareLink") void copyLink();
      if (id === "showQr") document.getElementById("share-qr")?.scrollIntoView({ behavior: "smooth" });
      if (id === "openChat") document.getElementById("session-chat")?.scrollIntoView({ behavior: "smooth" });
    };
    window.addEventListener(ZERODROP_COMMAND_EVENT, command);
    return () => window.removeEventListener(ZERODROP_COMMAND_EVENT, command);
  }, [copyLink, session]);

  return (
    <main className="min-h-screen bg-gradient-to-b from-indigo-50 via-slate-50 to-white px-4 py-10 text-slate-900 sm:px-6 lg:py-16">
      <div className="mx-auto max-w-2xl">
        <header className="mb-10 text-center">
          <div className="mx-auto mb-5 inline-flex items-center gap-2 rounded-full border border-indigo-100 bg-white px-4 py-2 text-sm font-semibold text-indigo-700 shadow-sm">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Private peer-to-peer sharing
          </div>
          <h1 className="text-4xl font-black tracking-tight text-slate-950 sm:text-5xl">ZeroDrop</h1>
          <p className="mx-auto mt-4 max-w-lg text-base leading-7 text-slate-600 sm:text-lg">
            Share files, text, and clipboard images directly from your browser. Content is encrypted before it leaves your device.
          </p>
        </header>

        <section className="mb-6 grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 sm:grid-cols-2">
          <label className="text-sm font-semibold text-slate-700">
            Optional transfer PIN
            <input
              type="password"
              value={transferPin}
              disabled={Boolean(session)}
              minLength={4}
              maxLength={128}
              autoComplete="new-password"
              onChange={(event) => {
                transferPinRef.current = event.target.value;
                setTransferPin(event.target.value);
              }}
              placeholder="Leave empty for link-only access"
              className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2 font-normal outline-none focus:border-indigo-500"
            />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Optional session expiry
            <select
              value={expiryMinutes}
              disabled={Boolean(session)}
              onChange={(event) => {
                const value = Number(event.target.value);
                expiryMinutesRef.current = value;
                setExpiryMinutes(value);
              }}
              className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2 font-normal outline-none focus:border-indigo-500"
            >
              <option value={0}>No explicit expiry</option>
              <option value={15}>15 minutes</option>
              <option value={60}>1 hour</option>
              <option value={1440}>24 hours</option>
            </select>
          </label>
          <label className="flex items-center gap-3 text-sm font-semibold text-slate-700 sm:col-span-2">
            <input
              type="checkbox"
              checked={oneTime}
              disabled={Boolean(session)}
              onChange={(event) => {
                oneTimeRef.current = event.target.checked;
                setOneTime(event.target.checked);
              }}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600"
            />
            Make this a one-time link
          </label>
          <label className="flex items-center gap-3 rounded-xl bg-violet-50 p-3 text-sm font-semibold text-violet-900 sm:col-span-2">
            <input
              type="checkbox"
              checked={privacyMode}
              disabled={Boolean(session)}
              onChange={(event) => {
                privacyModeRef.current = event.target.checked;
                setPrivacyMode(event.target.checked);
              }}
              className="h-4 w-4 rounded border-violet-300 text-violet-700"
            />
            Privacy Mode: {privacyMode ? "ON" : "OFF"}
          </label>
          {privacyMode && <p className="rounded-xl bg-violet-50 px-3 py-2 text-xs leading-5 text-violet-800 sm:col-span-2">Pre-approval names and previews, local session history, and notification details are suppressed. Session state is cleared aggressively on disconnect.</p>}
          <label className="text-sm font-semibold text-slate-700 sm:col-span-2">
            Optional compression
            <select
              value={compressionPreference}
              disabled={Boolean(session)}
              onChange={(event) => {
                const value = event.target.value as CompressionPreference;
                compressionPreferenceRef.current = value;
                setCompressionPreference(value);
              }}
              className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2 font-normal outline-none focus:border-indigo-500"
            >
              <option value="auto">Automatic (gzip)</option>
              <option value="off">Off</option>
              <option value="gzip">Gzip</option>
              <option value="brotli">Brotli</option>
            </select>
            <span className="mt-1 block text-xs font-normal leading-5 text-slate-500">Images, audio, video, and archives are never recompressed.</span>
          </label>
          <p className="text-xs leading-5 text-slate-500 sm:col-span-2">The sender explicitly approves transfer by selecting Encrypt &amp; Share. PIN, expiry, and one-time settings stay in the private URL fragment.</p>
        </section>

        <ShareContentPicker
          key={uploaderVersion}
          onSelectionSelected={(selection) => { void createShareSession(selection); }}
          onEncryptAndShare={(selection) => {
            if (session?.selection === selection) setStartToken((current) => current + 1);
          }}
          onImmediateShare={(selection) => { void createShareSession(selection, true); }}
          disabled={isPreparing}
          sessionActive={Boolean(session)}
        />

        {session && (
          <div className="mt-6">
            <SenderPanel
              key={session.roomId}
              roomId={session.roomId}
              encryptionKey={session.key}
              entries={session.selection.entries}
              shareUrl={session.shareUrl}
              startToken={startToken}
              expiresAt={session.expiresAt}
              oneTime={session.oneTime}
              onCopy={() => { void copyLink(); }}
              onSessionReleased={releaseCompletedSession}
              compressionPreference={session.compressionPreference}
              privacyMode={session.privacyMode}
              secretMode={session.secretMode}
            />
          </div>
        )}
        {completedSecurely && !session && (
          <section className="mt-6 rounded-3xl border border-emerald-200 bg-emerald-50 p-6 text-center" role="status">
            <ShieldCheck className="mx-auto h-8 w-8 text-emerald-600" aria-hidden="true" />
            <h2 className="mt-3 font-bold text-emerald-950">Verified and completed</h2>
            <p className="mt-2 text-sm leading-6 text-emerald-800">
              The room, encryption-key reference, selected files, and private link were released from the active session.
            </p>
          </section>
        )}
        <TransferHistory />
        <p className="mt-5 text-center text-xs text-slate-500">
          Having connection trouble? <Link href="/diagnostics" className="font-semibold text-indigo-700 hover:text-indigo-900">Run network diagnostics</Link>
        </p>
      </div>

      {notice && (
        <div className="fixed bottom-5 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-center gap-3 rounded-2xl bg-slate-900 px-4 py-3 text-sm font-medium text-white shadow-2xl" role="status">
          <Check className="h-5 w-5 shrink-0 text-emerald-400" aria-hidden="true" />
          {notice}
        </div>
      )}
    </main>
  );
}
