# Testing ZeroDrop

## Fast validation

From `backend`:

```powershell
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test
cargo check
```

From `frontend`:

```powershell
npm run lint
npm run typecheck
npm test
npm run build
```

The unit suite covers signaling transitions, policy-preserving reconnects and stale sockets, completed-room destruction and one-time tombstones, sender/receiver negotiation ownership, four role-separated DataChannels on one peer connection, metadata/control/payload/retry routing, all-state ICE candidate deduplication and bounded restart, protocol-v2 framing, AES-GCM authentication, adaptive chunk thresholds and SCTP/memory caps, exact gzip/Brotli round trips through the encrypted manager and worker runtime, bounded worker-pool lifecycle, automatic compressed-media bypass, bounded decompression, authenticated PIN/key confirmation, incremental SHA-256 without whole-Blob buffering, incremental receiver destination writes with exact reconstructed bytes and no accumulated result Blob, verified-file catalog validation, receiver-approved zero-chunk deduplication, backpressure, pause/resume/cancel, verified-chunk bitmap retention across reconnects, suspended recovery deadlines, selective missing-only retransmission, bounded retry exhaustion, duplicate-frame handling, sequential multi-file transfer including duplicate names, folder enumeration/reconstruction including nested and empty folders plus hidden-entry policy, safe relative-path rejection, device-code consistency, connection-quality classification, Prometheus metric privacy, opt-in local history, manifest validity, and diagnostics privacy.

## Browser E2E

Install the bundled browser once and run:

```powershell
cd frontend
npx playwright install chromium
npm run test:e2e
```

The suite covers text, image, medium binary and multi-file transfers; invalid room/key fragments; waiting-page refresh; a third peer; sender and receiver tab closure; clean cancellation; and forced WebRTC failure.

Phase B adds a two-context pairing test. The contexts create isolated IndexedDB identities, exchange and verify real P-256 signatures, compare the same verification code, persist reciprocal trust, reconnect in a new transfer room, complete fresh challenge authentication, require default receiver approval, and verify the downloaded bytes. Unit coverage also includes non-exportable-key persistence, replay/expiry/oversize rejection, key-change detection, and auto-accept gating.

Known resilience limitation: after the sender browser context closes before a transfer, the receiver's peer connection can remain open beyond the current 15-second E2E assertion. ZeroDrop deliberately does not treat a signaling disconnect as fatal while the P2P DataChannel is still live, because doing so would weaken the existing reconnect path. The Phase B pairing, authentication, approval, and transfer assertions do not depend on this timing behavior.

To run the same suite against a locally installed Chromium-family browser:

```powershell
$env:ZERODROP_BROWSER_EXECUTABLE='C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
npm run test:e2e

```

Set `NEXT_PUBLIC_DEBUG_LOGGING=true` before starting the test server to print capability, ICE candidate, selected-pair, connection-state, and DataChannel traces. The logs intentionally omit candidate addresses, keys, file bytes, credentials, and SDP.

Public STUN is UDP and may be unavailable in a sandbox or corporate runner. The Playwright configuration disables Chromium's mDNS host-candidate masking only for these same-host automated contexts, because the managed Windows runner cannot resolve its generated mDNS candidates between test pages. This does not change application WebRTC configuration. Configure test TURN credentials for a representative cross-network run.

On 2026-08-11, installed Microsoft Edge and Google Chrome each passed the focused Phase A text/screenshot UI test and the deterministic protocol-v2 file-transfer test with byte-for-byte download verification under that test-only same-host ICE setting. TransferManager's linked-DataChannel tests additionally validate exact bytes, key confirmation, pause/resume/cancel, recovery suspension, retransmission, duplicate handling, multi-file sequencing, worker compute, and verification independently of host ICE.

## Brave WebRTC compatibility

Deferred until the separate compatibility phase. Suspected areas are host-candidate filtering, local-network/mDNS candidate handling, candidate privacy policy, reliance on STUN/TURN, ICE gathering delay, malformed candidate-field rejection, and failure before DataChannel establishment.

Later diagnostics should compare Edge and Brave at the same first-divergence point using capability detection rather than user-agent checks: `signalingState`, `iceGatheringState`, `iceConnectionState`, `connectionState`, generated and selected candidate types, `remoteDescription` presence, and DataChannel `readyState`. Repeat with host-only, STUN, and TURN paths plus relevant browser privacy settings. Do not add browser-specific workarounds unless the standards-compliant paths have been exhausted.

## Coordinated feature-layer coverage

Focused tests cover the common envelope and unknown-type rejection, duplicate/stale messages, encrypted chat delivery and acknowledgement, chat/secret limits and expiry, Privacy Mode redaction/history policy, notification redaction, command filtering, activity counters, browser/Tauri discovery adapters, cleanup, and high-priority session control during an active bulk transfer. Browser tests cover Ctrl+K Privacy Mode, private one-time-secret approval/reveal, and chat delivery while a file waits for approval.

On 2026-08-11, all three coordinated feature-layer browser scenarios passed in bundled Chromium, installed Microsoft Edge, and installed Google Chrome against the production build. The complete Chromium matrix passed 20 of 21 tests; the sole failure remains the documented sender-browser-close timing assertion, where a receiver-side P2P channel can stay live beyond 15 seconds.
