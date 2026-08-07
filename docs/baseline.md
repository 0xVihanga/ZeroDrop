# ZeroDrop v2 baseline

Recorded on 2026-08-07 before ZeroDrop v2 feature work.

## Validation

- `cargo check`: passed.
- `cargo test`: 11 passed.
- `npm.cmd run build`: passed with `/` statically rendered and `/download/[fileId]` dynamically rendered.
- `npm.cmd run typecheck`: passed.
- Existing frontend unit suite: 18 passed during the immediately preceding WebRTC compatibility work.

The branded-browser WebRTC diagnostic run was network-limited: clean Edge and Brave both exchanged valid mDNS host candidates, applied remote descriptions, and then remained in ICE `new` because the test environment obtained no server-reflexive candidate. This is not recorded as a Brave-only product regression.

## Flow map

### Signaling

`TransferSession` owns one `SignalingClient`. The client owns one generation-guarded WebSocket, validates incoming JSON, deduplicates joins, ignores callbacks from replaced sockets, and reconnects with bounded backoff. The Rust service validates Origin and identifiers, assigns two room slots, and forwards only offer, answer, and ICE payloads.

### WebRTC

`TransferSession` owns one `PeerConnectionClient`. The explicit sender creates the sole ordered DataChannel and initial offer. The receiver installs its DataChannel listener before applying the offer and creating the answer. Remote ICE is deduplicated and queued until `remoteDescription` exists. One sender-side ICE restart is allowed after failure.

### Transfer

`TransferManager` owns the DataChannel message listener. JSON control frames carry metadata, acknowledgements, completion, verification result, cancellation, and errors. Encrypted chunks use binary frames. Sequence, transfer ID, lengths, and completion totals are validated. Browser send buffering is bounded with `bufferedAmountLowThreshold`.

### Encryption and integrity

Each share session generates a fresh AES-256-GCM key with Web Crypto. The key is exported only into the URL fragment and is never signaled. Every chunk receives a fresh random 96-bit IV and authenticates its binary header as additional data. The sender supplies a SHA-256 digest inside authenticated metadata; the receiver reconstructs the file, recalculates the digest, and acknowledges success before either side reports completion.

### Frontend state

React owns no transport objects. `useTransferSession` subscribes to immutable `SessionSnapshot` values and defers disposal across the React StrictMode effect replay. UI labels and actions derive from signaling, RTC, transfer, and error state.

## Baseline gaps against the v2 specification

- Protocol constant and control vocabulary are still v1; pause/resume and a `verified` control message are missing.
- Backpressure thresholds are constants rather than environment-configurable values.
- Throughput is lifetime-average only; current and smoothed rates are not separated.
- The UI and protocol support one file, not a transfer queue.
- QR pairing and optional one-time/expiry/PIN/approval controls are absent.
- Browser tests do not yet cover cancel and forced WebRTC failure.
- Production guidance lacks Docker, reverse-proxy examples, environment-validation behavior, and a dedicated testing guide.

