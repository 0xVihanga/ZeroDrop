# ZeroDrop architecture

## Ownership model

React renders immutable session snapshots and calls `start`, `cancel`, or `restart`. It never owns a `WebSocket`, `RTCPeerConnection`, or `RTCDataChannel`.

- `SignalingClient` owns one generation-guarded WebSocket, validates every inbound payload, suppresses stale callbacks, deduplicates joins, and performs at most three exponential-backoff reconnects.
- `PeerConnectionClient` owns one peer connection. The explicit sender creates one ordered DataChannel and one initial offer. The receiver installs `datachannel` handling before negotiation and creates answers. ICE received before a remote description is queued and deduplicated.
- `TransferManager` owns the versioned framing protocol, encryption/decryption, chunk order, cumulative acknowledgements, progress/throughput estimates, backpressure, cancellation, final SHA-256 verification, and the receiver integrity result.
- `TransferSession` coordinates those services. `useTransferSession` subscribes with `useState`/`useEffect`; its deferred unmount disposal makes React StrictMode effect replay idempotent without hiding real socket failures.

## Lifecycle

1. Sender selects a file. The browser creates a room UUID and an extractable AES-256-GCM key.
2. The complete share URL contains the room ID in the path and Base64URL key bytes in the fragment. Fragments are not sent in HTTP or WebSocket requests.
3. Each page creates a distinct in-memory peer UUID once for that transfer session.
4. Both peers join the same normalized room. The Rust registry accepts two peers and emits `peerConnected` to both.
5. Only the sender creates a DataChannel and SDP offer. The receiver applies it, flushes queued ICE, creates an answer, and sends it back. Duplicate initial offer/answer messages are ignored.
6. When the channel opens, the sender computes SHA-256, sends versioned metadata, then reads/encrypts one file slice at a time.
7. Each binary frame carries magic/version, a 16-byte transfer UUID, a sequence number, plaintext length, a fresh 96-bit IV, and AES-GCM ciphertext/tag. The header is authenticated as AES-GCM additional data.
8. DataChannel `bufferedAmount` limits gate every send. At most the current chunk plus the browser's bounded send buffer is queued by application code.
9. The receiver rejects mismatched IDs, duplicates, gaps, excess lengths, decryption failures, and inconsistent completion counts. It sends cumulative acknowledgements.
10. The receiver reconstructs a Blob, computes SHA-256, compares it with the authenticated metadata value, and sends `integrityResult`. The sender reports completion only after this result succeeds. The receiver then starts the browser download and later revokes the object URL.

## State machines

Signaling, RTC, and transfer each use named transition tables. Invalid transitions are deliberately ignored and emitted only through opt-in development logging. UI labels are derived from the combined snapshot instead of independent booleans.

## Rust signaling boundary

Rust receives room/peer identifiers, origin and network connection metadata, offer/answer SDP, ICE candidates, connection timing, and disconnect events. It never receives the URL fragment, AES key, filename, file metadata, encrypted chunks, plaintext, or final file digest.

The in-memory registry retains its two-slot semantics. Join order does not assign WebRTC initiator authority: offer, answer, and ICE are forwarded symmetrically, while frontend roles are explicit.

## Production deployment

- Terminate TLS at a trusted reverse proxy and forward WebSocket upgrades to `/ws`.
- Set `NEXT_PUBLIC_SIGNALING_URL=wss://…/ws` at frontend build time.
- Set a narrow `ALLOWED_ORIGINS`; never use `*` with this endpoint.
- Use ephemeral TURN credentials issued by a protected service. Public `NEXT_PUBLIC_*` values are visible to every browser and must not contain durable secrets.
- Keep proxy body/frame/time limits aligned with `WS_MAX_MESSAGE_BYTES`, preserve WebSocket ping/pong, and set an idle timeout longer than the backend heartbeat interval.
- A multi-instance backend needs shared presence/routing or sticky sessions. The current registry is deliberately process-local.
