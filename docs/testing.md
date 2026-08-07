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
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

The unit suite covers signaling transitions, policy-preserving reconnects and stale sockets, completed-room destruction and one-time tombstones, sender/receiver negotiation ownership, four role-separated DataChannels on one peer connection, metadata/control/payload/retry routing, all-state ICE candidate deduplication and bounded restart, protocol-v2 framing, AES-GCM authentication, adaptive chunk thresholds and SCTP/memory caps, exact gzip/Brotli round trips through the encrypted manager and worker runtime, bounded worker-pool lifecycle, automatic compressed-media bypass, bounded decompression, authenticated PIN/key confirmation, incremental SHA-256 without whole-Blob buffering, incremental receiver destination writes with exact reconstructed bytes and no accumulated result Blob, verified-file catalog validation, receiver-approved zero-chunk deduplication, backpressure, pause/resume/cancel, verified-chunk bitmap retention across reconnects, suspended recovery deadlines, selective missing-only retransmission, bounded retry exhaustion, duplicate-frame handling, sequential multi-file transfer including duplicate names, folder enumeration/reconstruction including nested and empty folders plus hidden-entry policy, safe relative-path rejection, device-code consistency, connection-quality classification, Prometheus metric privacy, opt-in local history, manifest validity, and diagnostics privacy.

## Browser E2E

Install the bundled browser once and run:

```powershell
cd frontend
npx.cmd playwright install chromium
npm.cmd run test:e2e
```

The suite covers text, image, medium binary and multi-file transfers; invalid room/key fragments; waiting-page refresh; a third peer; sender and receiver tab closure; clean cancellation; and forced WebRTC failure.

To run the same suite against a locally installed Chromium-family browser:

```powershell
$env:ZERODROP_BROWSER_EXECUTABLE='C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
npm.cmd run test:e2e

```

Set `NEXT_PUBLIC_DEBUG_LOGGING=true` before starting the test server to print capability, ICE candidate, selected-pair, connection-state, and DataChannel traces. The logs intentionally omit candidate addresses, keys, file bytes, credentials, and SDP.

Public STUN is UDP and may be unavailable in a sandbox or corporate runner. A branded-browser failure in which only mDNS host candidates appear and ICE remains `new` is an environment limitation, not a passing browser-compatibility result. Configure test TURN credentials for a reliable cross-network run.

On 2026-08-07, installed Microsoft Edge passed all three `edge-ui.spec.ts` checks: secured-link/history/QR behavior; three-file selection with matching sender/receiver verification codes; and PWA manifest plus privacy-safe diagnostics. Installed Google Chrome also passed the expanded diagnostics check. The automated full two-tab Edge transfer remains constrained by this host's recorded STUN/mDNS resolution limitation. Its exact trace reaches stable offer/answer exchange and accepts both host candidates, then remains at `iceConnectionState=new`/`connectionState=new` with only mDNS host candidates and all DataChannels `connecting`; no srflx or relay candidate is generated. TransferManager's linked-DataChannel tests validate exact bytes, key confirmation, pause/resume/cancel, recovery suspension, retransmission, duplicate handling, multi-file sequencing, worker compute, and verification independently of host ICE.

## Brave WebRTC compatibility

Deferred until the separate compatibility phase. Suspected areas are host-candidate filtering, local-network/mDNS candidate handling, candidate privacy policy, reliance on STUN/TURN, ICE gathering delay, malformed candidate-field rejection, and failure before DataChannel establishment.

Later diagnostics should compare Edge and Brave at the same first-divergence point using capability detection rather than user-agent checks: `signalingState`, `iceGatheringState`, `iceConnectionState`, `connectionState`, generated and selected candidate types, `remoteDescription` presence, and DataChannel `readyState`. Repeat with host-only, STUN, and TURN paths plus relevant browser privacy settings. Do not add browser-specific workarounds unless the standards-compliant paths have been exhausted.
