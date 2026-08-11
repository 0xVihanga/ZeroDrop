# ZeroDrop architecture

## Ownership model

React renders immutable session snapshots and calls `start`, `cancel`, or `restart`. It never owns a `WebSocket`, `RTCPeerConnection`, or `RTCDataChannel`.

- `SignalingClient` owns one generation-guarded WebSocket, validates every inbound payload, suppresses stale callbacks, deduplicates joins, and performs at most three exponential-backoff reconnects.
- `PeerConnectionClient` owns one peer connection. The explicit sender creates four ordered, labeled DataChannels and one initial offer. The receiver installs `datachannel` handling before negotiation, accepts each required label exactly once, and creates answers. ICE received before a remote description is queued and deduplicated.
- `TransferManager` owns protocol v2, a sequential content-entry queue, encryption/decryption, validated relative-path and presentation metadata, chunk order, bounded acknowledgement windows/retry, current/smoothed throughput, configurable backpressure, pause/resume/cancellation/recovery suspension, final SHA-256 verification, and receiver `verified` results.
- `TransferSession` coordinates those services. `useTransferSession` subscribes with `useState`/`useEffect`; its deferred unmount disposal makes React StrictMode effect replay idempotent without hiding real socket failures.

## Lifecycle

1. Sender selects files, enters bounded text, or explicitly pastes/reads a supported clipboard image. The browser creates a room UUID and an extractable AES-256-GCM key.
2. The complete share URL contains the room ID in the path and Base64URL key bytes in the fragment. Fragments are not sent in HTTP or WebSocket requests.
3. Each page creates a distinct in-memory peer UUID once for that transfer session.
4. Both peers join the same normalized room. The Rust registry accepts two peers and emits `peerConnected` to both.
5. Only the sender creates the four DataChannels and SDP offer. The receiver applies it, flushes queued ICE, creates an answer, and sends it back. Duplicate initial offer/answer messages and duplicate/unknown channel labels are rejected.
6. When the channel opens, the sender sends an authenticated random key challenge. The receiver can answer only by decrypting and re-encrypting it with the same key, so an incorrect private-link secret or PIN fails before file metadata or chunks are sent.
7. After key confirmation, the sender processes the selected queue sequentially. Each file or directory entry receives its own transfer UUID and an incrementally calculated SHA-256 digest before metadata and bounded file slices are sent. Directory entries contain no payload bytes; they preserve the root, nested hierarchy, and empty directories.
8. Before payload chunks, the receiver answers each metadata record with `transfer` or `skip`. A skip is offered only for an exact digest/size match in the opt-in local verified-file catalog and requires explicit receiver confirmation. Skipped entries send no binary frames. Normal transfers continue through the existing framing path.
9. Each original file chunk is optionally compressed independently, then its binary frame carries magic/version, a 16-byte transfer UUID, a sequence number, compressed length, a unique 96-bit IV, and AES-GCM ciphertext/tag. Independent chunks preserve bounded memory and retry/resume granularity. Gzip uses native Compression Streams; Brotli is lazy-loaded from a browser WebAssembly module. Known compressed image/audio/video/archive formats always use `none`. The receiver caps decompressed output at the exact declared original chunk length before hashing or writing it. The sender combines a per-session random 64-bit prefix with a monotonic 32-bit chunk counter, preventing nonce reuse within the session. The header is authenticated as AES-GCM additional data.
10. DataChannel `bufferedAmount` limits gate every send. The sender retains at most one 16-chunk encrypted window, waits for a cumulative/selective acknowledgement, and retransmits only sequences absent from the receiver bitmap up to the configured retry bound.
11. The receiver rejects mismatched IDs, reordered entry indexes, excess lengths, unsafe filenames/relative paths/MIME types, over-limit batches, decryption failures, and inconsistent completion counts. Duplicate frames are authenticated, acknowledged, and ignored. A bounded 16-entry out-of-order map retains valid chunks beyond a gap, reports received/missing sequence lists, and flushes them into hashing/disk only when contiguous order is restored.
12. The receiver incrementally updates SHA-256 as each authenticated chunk arrives. Small automatic downloads retain a bounded-by-policy Blob fallback. Validated `text` and `image` content kinds are rendered or previewed only after the digest matches; ordinary files keep the existing download behavior. Folder and large-file links require an explicit Edge/Chrome destination-folder grant before signaling starts; their chunks are written through the File System Access writable stream before cumulative ACK advancement, so DataChannel windows also bound pending disk writes. The receiver closes the destination stream only after the digest matches and then sends `verified`.

## Phase A content presentation

Protocol v2 metadata includes an optional `contentKind` discriminator. Missing values default to `file` for backward compatibility. `text` is restricted to plain text, 20,000 Unicode code points, and 64 KiB UTF-8; `image` is restricted to PNG, JPEG, WebP, or GIF and 25 MiB. The discriminator changes only receiver presentation. Payload bytes still use the existing encrypted chunk frames and never cross the signaling backend.

## Phase B identity and trust plane

Phase B adds a client-only identity plane on the existing WebRTC control DataChannel. `DeviceIdentityStore` persists a non-exportable ECDSA P-256 key in IndexedDB, `TrustedDeviceStore` persists remote public records, and versioned device-control envelopes perform pairing and fresh session authentication. The transfer engine still owns content framing; it delegates validated device-control envelopes and waits for authentication plus receiver disposition before sending content. The signaling backend remains unaware of device keys and trust decisions.

Clipboard reads occur only after the user chooses **Send clipboard**. Screenshot capture occurs only in response to an explicit paste event. Preview URLs use local `blob:` resources and are revoked when cleared. Received text is rendered as plain React content without HTML interpretation.

## Folder-transfer extension

```text
Source directory picker
        |
        v
ordered {kind, relativePath, File?} entries
        |
        v
existing key confirmation -> metadata -> encrypted chunk windows
        |
        v
relative-path validation + SHA-256 verification
        |
        v
user-approved destination handle -> reconstructed directory tree
```

The folder marker is non-secret URL-fragment policy metadata. It is never sent in HTTP requests. File bytes remain encrypted DataChannel traffic and never cross the Rust signaling boundary. Hidden entries are enumerated only when the sender explicitly opts in.

## Streaming large-file path

```text
File.stream() -> incremental SHA-256 -> bounded encrypted window
                                             |
                                             v
                              decrypt one chunk at a time
                                             |
                                             v
                         incremental SHA-256 + destination writable
                                             |
                                             v
                                  cumulative ACK / final verified
```

The private URL fragment carries a non-secret `stream=1` marker when any selected file meets `NEXT_PUBLIC_STREAMING_THRESHOLD_BYTES`; folders always use streaming. This lets the receiver obtain a user-activated destination handle before WebRTC starts. Default limits are 64 GiB per file and 128 GiB per batch. Normal small-file transfer remains compatible with automatic downloads.

## Compression

The sender chooses off, automatic gzip, gzip, or Brotli before creating the session. Compression is performed per bounded source chunk before AES-GCM encryption. Metadata declares only the algorithm needed by the receiver; compressed bytes remain peer-to-peer. JPEG, PNG, WebP, AVIF, audio, video, ZIP, RAR, 7z, PDF, gzip, Brotli, and similar formats bypass compression automatically.

## Adaptive chunks

At each file boundary, a pure policy selects 64, 128, 256, 512 KiB, or 1 MiB using current RTT, packet loss, available outgoing bitrate, optional heap-pressure capability data, and the negotiated `RTCSctpTransport.maxMessageSize`. Poor/measuring or memory-constrained paths use 64 KiB; only high-throughput, low-loss paths reach the larger sizes. No user-agent value participates. A file keeps one declared chunk size so sequence offsets and resume bitmaps remain deterministic.

## Transfer compute workers

When module Web Workers are available, each transfer owns a pool sized from `navigator.hardwareConcurrency`, reserving a UI thread and capping the pool at four workers. Whole-file streaming SHA-256, receiver incremental SHA-256, per-chunk gzip/Brotli work, AES-GCM frame encryption, and frame decryption/decompression execute in those workers. Hash state stays pinned to one worker while the existing 16-chunk window is prepared concurrently across the pool; `Promise.all` restores sequence order before the unchanged ordered DataChannel send path. Plaintext and encrypted `ArrayBuffer` values use transferable ownership where the main thread no longer needs them. Receiver hashing copies only the current bounded chunk because the original buffer must also be written to the user-approved destination.

Runtimes without Worker support use the same tested streaming/compression/crypto functions on the main thread. Worker selection is capability-based, never user-agent-based. Worker failure retires that worker, rejects its active operation, and never silently bypasses integrity or encryption validation. All workers and hash state are terminated with the transfer session.

Optional PIN links carry only a random PBKDF2 salt and PIN marker in the fragment; both peers independently derive the same non-extractable AES key. Optional expiration and one-time policy also live in the fragment. Their non-secret policy values are sent with `join`, allowing signaling to reject expired rooms. Successful end-to-end verification reports completion for every transfer. The signaling registry atomically removes ordinary rooms and all peer/WebSocket sender references; one-time rooms retain only a stripped consumed tombstone so their identifier cannot be reused during the signaling process lifetime. Completion is accepted only while both authenticated room memberships are present. The sender's `Encrypt & Share` click remains the explicit approval gate.

After terminal callbacks record any explicitly enabled local history, the frontend drops its `CryptoKey`, selected `File` objects, destination handle, transfer/resume metadata, and protocol callback references. The receiver also removes the private URL fragment and room path from the visible history entry. Browsers do not expose a primitive that overwrites a `CryptoKey` or guarantees garbage-collector/OS memory erasure, so ZeroDrop releases all reachable application references and zeroes owned typed arrays instead of claiming physical erasure.

Transfer history is disabled by default. When enabled, it stores only role, file names, aggregate size, and completion time in local browser storage. The receiver additionally retains a bounded digest/size catalog solely to offer deduplication. Clearing or disabling history clears that catalog. Neither store contains room/transfer identifiers, links, key material, PINs, file contents, or network metadata.

Both pages derive a six-digit human-verification code from the non-secret room ID. It is only a visual same-session check and is not authentication or key material. While connected, a privacy-safe `getStats()` adapter retains only quality class, RTT, aggregate packet loss, available bitrate, and direct/relay classification; raw addresses and reports are discarded.

Temporary RTC disconnection suspends new chunk production, ACK and integrity deadlines, displays `Reconnecting...`, and permits one sender-led ICE restart on the existing peer connection. Both managers retain per-transfer IDs, authenticated-chunk bitmaps, verified-chunk counts, and completed-file paths in memory. Transfer resumes only when that connection and its original DataChannel are open; acknowledged chunks and completed files are not resent. A closed DataChannel or page refresh remains terminal because a new page must obtain user permission for source and destination file handles again.

The production service worker caches only `/offline`. Private download routes, URL fragments, transfer metadata, and file data are never cached. `/diagnostics` uses temporary signaling/peer objects and retains candidate types rather than candidate strings.

## State machines

Signaling, RTC, and transfer each use named transition tables. Invalid transitions are deliberately ignored and emitted only through opt-in development logging. UI labels are derived from the combined snapshot instead of independent booleans.

## DataChannel roles

```text
one RTCPeerConnection / one SDP negotiation
  |-- zerodrop-control   key confirmation, ACK, pause/resume/cancel, decisions
  |-- zerodrop-metadata  one authenticated transfer metadata envelope per entry
  |-- zerodrop-transfer  initial encrypted chunk frames
  `-- zerodrop-retry     only unacknowledged retransmission frames
```

Transfer starts only after all four channels are attached and open. Each channel is ordered, but the manager still validates transfer IDs and sequence numbers. Separating retry and payload traffic prevents a retransmission backlog from blocking control messages.

## Rust signaling boundary

Rust receives room/peer identifiers, origin and network connection metadata, offer/answer SDP, ICE candidates, connection timing, and disconnect events. It never receives the URL fragment, AES key, filename, file metadata, encrypted chunks, plaintext, or final file digest.

The in-memory registry retains its two-slot semantics plus optional expiry and one-time state. Join order does not assign WebRTC initiator authority: offer, answer, and ICE are forwarded symmetrically, while frontend roles are explicit.

The backend exposes `/health` for liveness and `/metrics` in Prometheus text format. Metrics are aggregate counters/gauges only (connections, messages, rate-limit closures, and room/tombstone count); labels never include session or network metadata.

## Production deployment

- Terminate TLS at a trusted reverse proxy and forward WebSocket upgrades to `/ws`.
- Set `NEXT_PUBLIC_SIGNALING_URL=wss://…/ws` at frontend build time.
- Set a narrow `ALLOWED_ORIGINS`; never use `*` with this endpoint.
- Use ephemeral TURN credentials issued by a protected service. Public `NEXT_PUBLIC_*` values are visible to every browser and must not contain durable secrets.
- Keep proxy body/frame/time limits aligned with `WS_MAX_MESSAGE_BYTES`, preserve WebSocket ping/pong, and set an idle timeout longer than the backend heartbeat interval.
- A multi-instance backend needs shared presence/routing or sticky sessions. The current registry is deliberately process-local.
- `proxy.ts` generates a fresh per-request CSP nonce. This intentionally opts pages into dynamic rendering so Next.js can nonce its framework scripts.

## Coordinated session feature layer

`TransferSession` remains the only session coordinator. `SessionContentManager` shares its AES key and control DataChannel, providing encrypted temporary chat and acknowledgements without another connection or state machine. Transfer control is carried in the versioned common content envelope, while authenticated binary chunk framing remains optimized on the bulk/retry channels. Privacy, dashboard, notifications, approval, and activity are projections or policies over the same session snapshot.
