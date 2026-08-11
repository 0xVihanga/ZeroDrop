# Production deployment

## Required topology

Serve the Next.js frontend over HTTPS and proxy the signaling endpoint over WSS. Browsers may disable Web Crypto or WebRTC on an insecure non-loopback origin.

The frontend values prefixed with `NEXT_PUBLIC_` are compiled into browser JavaScript. They are public configuration and must never contain durable secrets. TURN credentials placed there should be short-lived and rotated by rebuilding/redeploying; a larger deployment should issue ephemeral TURN credentials from a protected service.

Minimum production configuration:

```dotenv
NEXT_PUBLIC_SIGNALING_URL=wss://drop.example.com/ws
NEXT_PUBLIC_STUN_URLS=stun:stun.example.com:3478
NEXT_PUBLIC_TURN_URLS=turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp
NEXT_PUBLIC_TURN_USERNAME=short-lived-username
NEXT_PUBLIC_TURN_CREDENTIAL=short-lived-credential
ALLOWED_ORIGINS=https://drop.example.com
```

STUN-only mode remains supported, but it cannot reliably connect symmetric NATs, UDP-blocked networks, or restrictive browser privacy policies. Supply UDP TURN plus TLS/TCP TURN fallback for production.

## Deployment modes

### Localhost development

Run the backend and frontend in separate terminals:

```powershell
cd backend
$env:ALLOWED_ORIGINS='http://127.0.0.1:3000,http://localhost:3000'
cargo run
```

```powershell
cd frontend
Copy-Item .env.example .env.local
npm install
npm run dev -- --hostname 127.0.0.1
```

The development default is `ws://127.0.0.1:8080/ws`. Loopback origins are secure-context exceptions in Chromium, so Web Crypto and WebRTC remain available.

### LAN testing

Bind both services to all interfaces and replace `192.0.2.10` with the host's LAN address:

```powershell
cd backend
$env:ALLOWED_ORIGINS='http://192.0.2.10:3000'
$env:PORT='8080'
cargo run
```

Create `frontend/.env.local` with `NEXT_PUBLIC_SIGNALING_URL=ws://192.0.2.10:8080/ws`, then run:

```powershell
cd frontend
npm run dev -- --hostname 0.0.0.0
```

This verifies LAN routing and signaling. For an actual encrypted transfer, serve the LAN frontend through a locally trusted HTTPS certificate and expose signaling as WSS; non-loopback plain HTTP is not a browser secure context. Set `ALLOWED_ORIGINS` to the exact HTTPS origin. Do not disable browser security checks as a substitute for trusted TLS.

### Public production

Build deployment images with target-specific public values:

```bash
docker build -t zerodrop-signaling ./backend
docker build -t zerodrop-frontend \
  --build-arg NEXT_PUBLIC_SIGNALING_URL=wss://signal.example.com/ws \
  --build-arg NEXT_PUBLIC_STUN_URLS=stun:turn.example.com:3478 \
  --build-arg NEXT_PUBLIC_TURN_URLS=turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp \
  --build-arg NEXT_PUBLIC_TURN_USERNAME=short-lived-username \
  --build-arg NEXT_PUBLIC_TURN_CREDENTIAL=short-lived-credential \
  ./frontend
```

Run the signaling image behind a TLS-terminating load balancer or reverse proxy:

```bash
docker run --rm -p 8080:8080 \
  -e PORT=8080 \
  -e ALLOWED_ORIGINS=https://drop.example.com \
  -e RUST_LOG=backend=info,tower_http=info \
  -e WS_IDLE_TIMEOUT_SECONDS=45 \
  -e WS_MAX_MESSAGE_BYTES=65536 \
  zerodrop-signaling
docker run --rm -p 3000:3000 zerodrop-frontend
```

Terminate HTTPS/WSS at the public proxy, preserve WebSocket upgrade and Origin headers, and allow the TURN listener and relay UDP range through the firewall. Rebuild the frontend whenever a `NEXT_PUBLIC_*` value changes because Next.js embeds those values at build time.

## Reverse proxy

Example nginx routing:

```nginx
server {
    listen 443 ssl http2;
    server_name drop.example.com;

    add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;

    location / {
        proxy_pass http://frontend:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
    }

    location /ws {
        proxy_pass http://signaling:8080/ws;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header Origin $http_origin;
        proxy_read_timeout 90s;
        client_max_body_size 64k;
    }
}
```

Preserve WebSocket ping/pong frames and configure the proxy timeout above `WS_IDLE_TIMEOUT_SECONDS`. Do not rewrite or discard the browser `Origin` header; the backend validates it against `ALLOWED_ORIGINS`.

## Containers

For a local container smoke test:

```powershell
$env:PUBLIC_ORIGINS='http://localhost,http://localhost:3000'
$env:NEXT_PUBLIC_SIGNALING_URL='ws://localhost/ws'
$env:TURN_CREDENTIAL='replace-the-development-default'
docker compose up --build
```

The Compose topology starts the frontend, signaling backend, Nginx gateway, Coturn relay, and Prometheus. The development TURN credential and loopback external IP are intentionally unusable production defaults: set `TURN_USERNAME`, a strong/rotated `TURN_CREDENTIAL`, `TURN_REALM`, and the public `TURN_EXTERNAL_IP`. For production, pass HTTPS/WSS values through the build arguments shown in `docker-compose.yml`, merge the example TLS directives under `deploy/nginx` and `deploy/coturn`, mount certificates as secrets, and never commit TURN credentials or private keys.

`deploy/prometheus/prometheus.yml` scrapes the backend directly on the internal network. Prometheus is exposed on port 9090 for local inspection; restrict or remove that host mapping in production.

## Operations

- `/health` returns signaling-service liveness.
- `/metrics` returns Prometheus text for aggregate connection, message, rate-limit, and room counts. It contains no room IDs, peer IDs, candidates, SDP, filenames, or keys.
- Rust handles Ctrl+C and SIGTERM graceful shutdown.
- Shuttle remains available as an opt-in build (`cargo shuttle run --features shuttle`); the default binary uses `PORT` and is portable across container and VM hosts.
- Invalid ports, message limits, timeouts, rates, wildcard origins, or path-bearing origins fail startup instead of silently falling back.
- Use structured `tracing` output and keep SDP/ICE debug logs disabled in production.
- The room registry is process-local. Use one signaling replica, sticky routing, or replace it with shared presence/routing before horizontal scaling.
- Back up no transfer data: the service intentionally stores neither files nor keys.

## Continuous integration and releases

`.github/workflows/ci.yml` runs frontend lint, TypeScript, unit tests, production build, browser UI diagnostics, Rust formatting/clippy/tests, and both Docker builds. Tags matching `v*` run the same verification in `.github/workflows/release.yml`, publish frontend/backend images to GHCR with semantic-version tags, and create generated GitHub release notes. Dependabot monitors npm, Cargo, Docker, and GitHub Actions dependencies weekly.

The release frontend image uses its Dockerfile defaults unless the workflow is customized with deployment-specific build arguments. Because `NEXT_PUBLIC_*` values are compiled into the browser bundle, rebuild the frontend image for the target HTTPS/WSS/TURN endpoints rather than expecting runtime substitution.

## Public cross-network acceptance test

Localhost or two tabs on one machine are not production acceptance. Use current Microsoft Edge or Google Chrome on two devices with genuinely different egress networks, such as Wi-Fi and mobile data:

1. Open the public HTTPS URL on the sender and confirm `/diagnostics` reports a secure context, reachable WSS signaling, configured STUN/TURN, and DataChannel support.
2. Select a deterministic test file and generate the complete share link. Preserve its `#` fragment; confirm server and proxy access logs do not contain the fragment.
3. Open the link on the receiver's other network and confirm both peers reach `peerConnected`, offer, answer, and ICE exchange.
4. Confirm the DataChannel opens and diagnostics reports the selected candidate types plus Direct or Relay without showing addresses, raw SDP, credentials, or keys.
5. Transfer the file, wait for integrity verification, and compare the downloaded bytes or SHA-256 digest with the source.
6. Disconnect one peer and confirm the other receives a clean disconnect. For one-time mode, confirm reopening the same room is rejected while the signaling process retains its tombstone.
7. Repeat once with direct/STUN connectivity and once on a restrictive path that selects a relay candidate. A deployment that cannot demonstrate TURN relay fallback is not yet validated for broad Internet use.

Record browser versions, networks, candidate types, Direct/Relay status, RTT, final byte count/digest match, and the first failing state if a run fails. Brave WebRTC compatibility remains the separate future task described in `docs/testing.md` and does not block this Edge/Chrome deployment phase.
