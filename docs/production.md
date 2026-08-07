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
- Invalid ports, message limits, timeouts, rates, wildcard origins, or path-bearing origins fail startup instead of silently falling back.
- Use structured `tracing` output and keep SDP/ICE debug logs disabled in production.
- The room registry is process-local. Use one signaling replica, sticky routing, or replace it with shared presence/routing before horizontal scaling.
- Back up no transfer data: the service intentionally stores neither files nor keys.

## Continuous integration and releases

`.github/workflows/ci.yml` runs frontend lint, TypeScript, unit tests, production build, browser UI diagnostics, Rust formatting/clippy/tests, and both Docker builds. Tags matching `v*` run the same verification in `.github/workflows/release.yml`, publish frontend/backend images to GHCR with semantic-version tags, and create generated GitHub release notes. Dependabot monitors npm, Cargo, Docker, and GitHub Actions dependencies weekly.

The release frontend image uses its Dockerfile defaults unless the workflow is customized with deployment-specific build arguments. Because `NEXT_PUBLIC_*` values are compiled into the browser bundle, rebuild the frontend image for the target HTTPS/WSS/TURN endpoints rather than expecting runtime substitution.
