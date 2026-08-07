# ZeroDrop Phase 2 report

Date: 2026-08-07

## Scope and baseline

Phase 2 extends the existing Rust/Axum, Next.js, WebRTC DataChannel, and browser-side AES-GCM architecture. It does not introduce a file relay, move keys into signaling, or replace the working sender/receiver ownership model. Microsoft Edge and Google Chrome are the reference browsers for this phase. Brave-specific behavior was deliberately left unchanged.

## Feature results

| Feature | Result | Principal files | Validation |
| --- | --- | --- | --- |
| Folder transfer | Preserves roots, nested relative paths, empty directories, duplicate filenames in different directories, and an explicit hidden-entry policy. The receiver can reconstruct into a selected directory. | `folderTransfer.ts`, `FileUploader.tsx`, `TransferManager.ts`, sender/receiver panels | Folder enumeration, path safety, nested/empty reconstruction, and UI selection tests pass. |
| Resumable transfer | Retains a transfer UUID, acknowledged/verified bitmap, received/missing bitmap, completed entries, and recovery deadlines across a same-page ICE reconnect. Acknowledged chunks are not resent. | `TransferManager.ts`, `transferProtocol.ts`, `TransferSession.ts` | Recovery suspension, bitmap resume, missing-only retry, duplicate handling, and retry exhaustion tests pass. |
| Deduplication | Streams SHA-256 without reading a complete large file into RAM. A receiver with a matching locally verified catalog entry explicitly chooses skip or transfer. | `integrity.ts`, `verifiedFileCatalog.ts`, history module, `TransferManager.ts` | Streaming digest and receiver-approved zero-chunk skip tests pass. |
| Streaming engine | Reads bounded file slices and writes large/folder payloads directly to File System Access API writable destinations. Limits are 64 GiB/file and 128 GiB/batch by default and are configurable. | `TransferManager.ts`, `folderTransfer.ts`, `.env.example` | Exact reconstructed-byte and no-accumulated-result-Blob tests pass. |
| Compression | Supports `none`, gzip, and Brotli per chunk. Known compressed image, audio, video, and archive types bypass compression. Decompression is output-bounded. | `compression.ts`, worker runtime, `package.json` | gzip/Brotli encrypted round trips, media bypass, and decompression-bound tests pass. |
| Parallel DataChannels | Uses one peer connection and four ordered labeled channels: control, metadata, transfer, and retry. Control traffic is isolated from bulk payload frames. | `dataChannels.ts`, `PeerConnectionClient.ts`, `TransferManager.ts` | Channel ownership, labels, routing, and one-offer tests pass. |
| Adaptive chunks | Selects 64 KiB through 1 MiB using SCTP maximum message size, buffered pressure, RTT, packet loss, and throughput. It never depends on a user-agent string. | `adaptiveChunks.ts`, `connectionQuality.ts`, `PeerConnectionClient.ts` | Threshold, cap, and quality-classification tests pass. |
| Smart retry | Tracks bounded out-of-order chunks, rejects duplicates, acknowledges verified chunks, and requests only missing sequences with configurable timeout/retry limits. | `TransferManager.ts`, `transferProtocol.ts`, `flowControl.ts` | Selective retry, timeout, duplicate, reconnect, and exhaustion tests pass. |
| STUN/TURN selection | Uses standards-compliant `RTCIceServer[]`, `iceTransportPolicy: "all"`, configurable STUN, and optional UDP/TLS TURN fallback. The UI derives Direct/Relay from the selected candidate-pair type. | `PeerConnectionClient.ts`, environment examples, diagnostics, deployment configuration | Configuration/unit tests and privacy-safe selected-pair diagnostics pass. |
| Compatibility layer | Uses runtime feature detection and negotiated capabilities. No browser-name branches were added. | `diagnostics.ts`, `PeerConnectionClient.ts`, worker and folder feature gates | Installed Edge and Chrome each pass the three reference-browser UI checks. Brave was not tested or changed. |

## Security, reliability, and product improvements

- Pause, resume, cancel, multi-file sequencing, smoothed speed, ETA, per-file progress, overall progress, and explicit recovery/error states are integrated into the existing session UI.
- Both peers display the same independent device verification code. It is not an encryption key and is not used to derive one.
- PIN proof/key confirmation remains browser-side. File keys, plaintext, ciphertext, SDP, TURN credentials, and candidate addresses are excluded from diagnostics and application logs.
- Duplicate chunks, offers, answers, and ICE candidates are rejected or idempotently ignored at their owning layer.
- Completed sessions release frontend key/file references and atomically destroy backend peer metadata. One-time links retain only a stripped consumed tombstone so reuse can be rejected.
- Join protection, rate limits, opaque room identifiers, request-size limits, session expiry, and one-time enforcement are covered by Rust tests.
- Verified transfer history and deduplication metadata are local-only and opt-in.
- QR sharing, installable PWA metadata, offline fallback, transfer history, and status presentation were improved without changing the transfer architecture.

## Architecture update

```text
Sender UI                         Receiver UI
   |                                  |
TransferSession ---------------- TransferSession
   |       signaling only via Axum    |
   +---------- WebSocket -------------+
   |                                  |
   +====== one RTCPeerConnection =====+
          | control DataChannel |
          | metadata DataChannel|
          | transfer DataChannel|
          | retry DataChannel   |
          +---------------------+
   bounded worker pool             bounded worker pool
 hash/compress/encrypt            decrypt/decompress/hash
   bounded File slices       FileSystemWritableFileStream

Axum stores signaling/session metadata only; encrypted file frames remain peer-to-peer.
```

The detailed sequence and trust boundaries are in `docs/architecture.md` and `docs/threat-model.md`.

## Validation results

- Frontend lint: passed.
- TypeScript typecheck: passed.
- Frontend unit/component tests: 20 files, 75 tests passed.
- Next.js production build: passed.
- Rust formatting: passed.
- Rust clippy with warnings denied: passed.
- Rust locked check: passed.
- Rust tests: 17 passed.
- Installed Microsoft Edge reference UI suite: 3/3 passed.
- Installed Google Chrome reference UI suite: 3/3 passed.
- Live `/health`: HTTP 200.
- Live aggregate-only `/metrics`: HTTP 200 with no room identifier.
- Compose, CI, release, Dependabot, and Prometheus YAML: parsed successfully.
- Patch whitespace validation: passed; Git reported only the repository's existing LF-to-CRLF checkout warnings.

Docker is not installed on this workstation, so the frontend/backend image builds and `docker compose config` were not run locally. CI contains both image builds. The configuration itself was parsed locally.

The full two-tab browser transfer test could not establish a usable ICE pair in this runner. The trace reaches stable offer/answer exchange, installs both remote descriptions, and accepts both host candidates. ICE then stays `new`, all four DataChannels stay `connecting`, and no server-reflexive or relay candidate is produced. This is the first failing state in the automated environment and is consistent with unavailable public STUN/mDNS routing between its browser contexts. Transfer bytes, pause/resume/cancel, retry, reconnect, multi-file, folder, compression, worker, key confirmation, and final integrity behavior pass through linked-DataChannel integration tests. This environmental result is not treated as an Edge or Chrome product regression.

## Manual reference-browser checklist

1. Start Axum and Next.js using the environment examples. Open a private sender link in separate installed Edge and Chrome profiles.
2. Confirm both devices show the same verification code before accepting.
3. Send multiple files, including duplicate filenames, and compare final SHA-256 verification results.
4. Select a nested folder containing an empty folder; repeat with hidden entries disabled and enabled. Choose a receiver destination and compare the reconstructed tree.
5. During a large transfer, exercise pause, resume, and cancel. Confirm speed/ETA settle, UI remains responsive, and cancellation closes writable destinations cleanly.
6. Interrupt the network without reloading either page, restore it before expiry, and confirm only missing chunks resume.
7. Enable local history, complete a file, resend it, and verify that skip is offered only after a matching verified entry.
8. Test no PIN, valid PIN, invalid PIN, expired session, and consumed one-time link behavior.
9. Run diagnostics with STUN only, then with valid TURN credentials. Confirm Direct/Relay changes without exposing addresses or credentials.
10. For 10+ GiB, 20+ GiB, and 50+ GiB files, use a writable receiver destination and monitor browser memory while completing final digest verification. These sizes require real files and sufficient local disk space and were not physically exercised on this workstation.

## Known limitations

- Resume survives same-page ICE/signaling reconnects. A complete page reload intentionally cannot recover the non-exported key, sender `File` objects, or receiver writable handle; those secrets and capabilities are not persisted.
- Large and folder reconstruction depends on the File System Access API in the current Edge/Chrome phase. Small-file download fallback remains available.
- Browser-side `NEXT_PUBLIC_` TURN credentials are public build configuration. Production should use short-lived credentials and rotation.
- Firefox and Safari were not part of the current reference-browser validation. Capability checks degrade unsupported optional features without user-agent branching.
- Browser runtimes and JavaScript cannot guarantee forensic memory erasure; ZeroDrop drops references and destroys session metadata on completion.
- Physical 10–50 GiB, real network interruption, symmetric-NAT, and TLS TURN drills remain deployment-environment manual tests.

## Changed-file inventory

Principal modified files:

- Root/configuration: `.env.example`, `.gitignore`, `README.md`.
- Backend: `src/config.rs`, `src/main.rs`, `src/routes/mod.rs`, `src/signaling/handler.rs`, `src/signaling/protocol.rs`, `src/state.rs`.
- Documentation: `docs/architecture.md`, `docs/threat-model.md`.
- Frontend configuration/tests: `.env.example`, `next-env.d.ts`, `next.config.mjs`, `package.json`, `package-lock.json`, `playwright.config.ts`, `vitest.config.mjs`, `e2e/resilience.spec.ts`, `e2e/transfer.spec.ts`.
- Frontend pages/components: `src/app/page.tsx`, `src/app/layout.tsx`, `src/app/globals.css`, `src/app/download/[fileId]/page.tsx`, `src/components/FileUploader.tsx`, all existing transfer panels/status/progress components.
- Frontend core: `TransferSession.ts`, crypto/integrity, signaling client/protocol/tests, `TransferManager.ts`, flow control/protocol/state/tests, `PeerConnectionClient.ts` and tests, and `useTransferSession.ts`.

New files and groups:

- Deployment/automation: `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `.github/dependabot.yml`, both `.dockerignore` files, both `Dockerfile` files, `docker-compose.yml`, and `deploy/{nginx,coturn,prometheus}` configuration.
- Backend: `src/metrics.rs`, `src/routes/metrics.rs`.
- Documentation: `docs/baseline.md`, `docs/production.md`, `docs/testing.md`, this report.
- Frontend product surface: `proxy.ts`, `public/` PWA assets, diagnostics and offline routes, manifest/PWA registration, QR, history, verification-code, and component tests.
- Frontend transfer core: adaptive chunks, compression, compute engine/protocol/tests, worker/runtime, channel roles, folder transfer/tests, verified catalog/tests, verification code/tests, diagnostics/quality/tests, and local history modules.

No source file was removed. Existing modules were extended; `docker-compose.yml` was replaced with the Phase 2 production-oriented service definition.

The exact tracked patch is available with `git diff`; new-file content is visible through `git status --short` until it is staged.

## Brave WebRTC compatibility

Deferred by explicit scope. A later compatibility task should capture privacy-safe signaling, ICE gathering/connection, selected candidate-type, remote-description, and DataChannel state timelines side-by-side with Edge/Chrome; verify host-candidate filtering and local-network permission behavior; test configured STUN and UDP/TLS TURN under Brave Shields and WebRTC IP-handling policies; and validate strict `RTCIceCandidate` parsing. It must begin from the browser-neutral configuration already present and should not introduce a browser-name hack unless a reproducible standards gap leaves no alternative.
