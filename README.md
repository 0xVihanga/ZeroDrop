# ZeroDrop

ZeroDrop transfers encrypted files and folders directly between two browsers. A Rust WebSocket service forwards only WebRTC signaling messages; file metadata and encrypted binary chunks travel through four role-separated WebRTC DataChannels on one peer connection. Protocol v2 supports a bounded multi-file/folder queue, nested and empty directories, optional hidden entries, pause/resume/cancel, verified-chunk resume across temporary ICE reconnects, receiver-approved verified-file deduplication, optional per-chunk gzip/Brotli compression, adaptive 64 KiB–1 MiB chunks, bounded chunk retry, streaming SHA-256 verification, a bounded compute-worker pool, optional PIN/expiry/one-time controls, device verification codes, connection-quality reporting, opt-in local history, client-side QR pairing, a PWA shell, privacy-safe network diagnostics, and aggregate Prometheus metrics.

## Local run

Prerequisites: a current Rust toolchain, Node.js 20+, and npm.

Terminal 1:

```powershell
cd backend
$env:ALLOWED_ORIGINS="http://localhost:3000,http://127.0.0.1:3000"
cargo run
```

Terminal 2:

```powershell
cd frontend
Copy-Item .env.example .env.local
npm.cmd install
npm.cmd run dev -- --hostname 127.0.0.1
```

Open `http://127.0.0.1:3000`. Select a file, copy the complete link including its `#` fragment, open the link in a private/incognito window, then click **Encrypt & Share** in the sender window.

Folder transfer uses the File System Access API in the Phase 2 reference browsers, Microsoft Edge and Google Chrome. The receiver explicitly chooses a destination before the peer session starts; ordinary file transfers retain automatic browser downloads.

On shells where PowerShell execution policy does not block npm scripts, `npm` can be used instead of `npm.cmd`.

## Validation

```powershell
cd backend
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test
cargo check

cd ../frontend
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npx.cmd playwright install chromium
npm.cmd run test:e2e
```

The Playwright test launches the Rust and Next.js development servers, creates separate sender and receiver browser contexts, transfers a deterministic text file, and compares the downloaded bytes with the original bytes.

## Configuration

See [`.env.example`](.env.example), [`frontend/.env.example`](frontend/.env.example), and [`backend/.env.example`](backend/.env.example). Production must use an HTTPS frontend and a `wss://` signaling URL. Configure at least one TURN service for peers that cannot establish a direct path; use short-lived TURN credentials rather than committing static secrets.

`ALLOWED_ORIGINS` is an explicit comma-separated allowlist. The WebSocket endpoint rejects missing or unlisted browser origins. The backend also enforces identifier length/character rules, bounded outbound queues, frame limits, per-connection message rate limits, heartbeat, and idle cleanup.

`NEXT_PUBLIC_STUN_URLS` and `NEXT_PUBLIC_TURN_URLS` accept comma-separated ICE server URLs. TURN uses `NEXT_PUBLIC_TURN_USERNAME` and `NEXT_PUBLIC_TURN_CREDENTIAL`; the legacy singular `NEXT_PUBLIC_TURN_URL` remains supported. Set `NEXT_PUBLIC_DEBUG_LOGGING=true` in development to emit capability-based WebRTC state and candidate diagnostics without logging candidate addresses.

## Documentation

- [Architecture](docs/architecture.md)
- [Baseline](docs/baseline.md)
- [Testing](docs/testing.md)
- [Production deployment](docs/production.md)
- [Threat model](docs/threat-model.md)

## Known limitations

- Rooms and sessions live in one Rust process; horizontal deployment needs a shared signaling registry or sticky routing.
- One-time-room tombstones are process-local and reset when signaling restarts; private room IDs are randomly generated and are not intentionally reused.
- Ordinary files below `NEXT_PUBLIC_STREAMING_THRESHOLD_BYTES` retain automatic browser downloads and are reconstructed in memory. Folders and larger files require a destination grant and are written and SHA-256-verified incrementally, allowing configured files up to 64 GiB and batches up to 128 GiB without a complete plaintext buffer.
- WebRTC connectivity depends on network policy. STUN alone is insufficient on some NAT/firewall combinations; TURN is required for reliable production connectivity.
- Transfer hashing, compression, encryption, decryption, and decompression use a bounded Web Worker pool when the runtime supports module workers; the protocol-compatible main-thread path remains available as a capability fallback.
- Temporary ICE recovery retains an in-memory transfer ID, verified-chunk bitmap, and completed-file list, pauses ACK/integrity deadlines, and resumes without resending acknowledged chunks. Reload-persistent resume is not supported: a page refresh or closed DataChannel requires a new transfer because browsers require the user to reauthorize source/destination file handles.
- Deduplication is available only when local history is enabled. A digest match proves the browser previously verified identical bytes, but cannot prove the user has not subsequently deleted the downloaded file; the receiver must explicitly confirm each skip.
- The PWA caches only an offline information shell. Signaling and WebRTC transfers do not work offline.
- ZeroDrop provides confidentiality and peer possession of the URL secret, not recipient identity, anonymity, malware scanning, or protection from a compromised browser/device.
