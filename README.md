# ZeroDrop

ZeroDrop transfers an encrypted file directly between two browsers. A Rust WebSocket service forwards only WebRTC signaling messages; file metadata and encrypted binary chunks travel through a reliable WebRTC DataChannel.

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

## Documentation

- [Architecture](docs/architecture.md)
- [Threat model](docs/threat-model.md)

## Known limitations

- Rooms and sessions live in one Rust process; horizontal deployment needs a shared signaling registry or sticky routing.
- The receiver reconstructs the plaintext file in browser memory. Web Crypto has no incremental SHA-256 API, so final hashing also requires a complete browser buffer. Very large files are therefore bounded by browser memory.
- WebRTC connectivity depends on network policy. STUN alone is insufficient on some NAT/firewall combinations; TURN is required for reliable production connectivity.
- A refreshed transfer creates a new peer connection and starts over; resumable transfers are not implemented.
- ZeroDrop provides confidentiality and peer possession of the URL secret, not recipient identity, anonymity, malware scanning, or protection from a compromised browser/device.
