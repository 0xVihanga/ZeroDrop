# ZeroDrop coordinated feature layer

This pass completes the planned product feature layer on top of the existing Phase A sharing and Phase B device-trust foundations. It does not change deployment, redesign the product, or add Brave-specific workarounds.

## Session architecture

`TransferSession` remains the single browser session coordinator. It owns one signaling client, one `RTCPeerConnection`, the existing role-separated DataChannels, one `TransferManager`, Phase B's `SessionDeviceAuthenticator`, and the new session-only `SessionContentManager`. No content type creates another WebSocket, peer connection, or lifecycle hook.

The existing channels already separate control, metadata, bulk transfer, and retry traffic. Chat and session control use the control lane. Their processing queue is independent from binary decryption, while a binary frame still waits for earlier metadata validation. This preserves security ordering and prevents file computation from blocking chat/control.

## Unified content protocol

Session content uses a common envelope:

```text
protocolVersion, messageId, sessionId, type, timestamp, payload
```

The protocol recognizes file metadata/chunks, text, clipboard, image, chat, transfer request/accept/reject, one-time secret, control, acknowledgement, cancellation, and error types. Parsers enforce the version, UUID message identifiers, session binding, time window, payload shape, message-specific limits, and a 64 KiB wire limit. Replay guards reject duplicate message identifiers.

Production transfer-control messages are embedded in this envelope. Phase B identity messages remain in their own domain-separated security protocol. Bulk chunks retain the existing protocol-v2 authenticated binary header and AES-GCM framing; converting them into JSON/Base64 would add memory copies and substantial size overhead.

## Temporary encrypted chat

Chat is peer-to-peer and session-only. Text is UTF-8 and limited to 4,000 Unicode characters and 16 KiB. The payload is encrypted again with AES-256-GCM using additional data bound to the session ID, message ID, and content type. WebRTC DTLS remains the transport layer. Acknowledgements update `sent` messages to `delivered`; replay protection prevents duplicates. Messages are rendered as React text and never as HTML, persisted, or logged. Clearing, completion, disconnect under Privacy Mode, or session disposal removes the conversation.

## Approval and one-time secrets

The existing transfer metadata handshake remains the payload gate. The receiver sees a content-aware summary and explicitly accepts or rejects before the sender transmits chunks. Rejection propagates as `The receiver rejected this transfer.` Trusted-device auto-accept remains opt-in and is evaluated only after Phase B's fresh signature authentication.

One-time secrets are bounded plain-text selections encrypted through the normal AES-GCM transfer path. They automatically use a one-time signaling room and default to a 15-minute expiry unless the sender selects another expiry. The receiver must accept and explicitly reveal. The unrevealed buffer is cleared on reveal, expiration, or removal, and the parent session drops its copy. JavaScript strings cannot be reliably zeroized, so this is best-effort browser-memory cleanup rather than a DRM claim. The UI explicitly warns that the receiver can copy, photograph, or screenshot a revealed secret. Secrets never enter local history.

## Privacy Mode

Privacy Mode is selected per share and carried in the private URL fragment so both peers apply the same policy. It hides pre-approval names/previews, suppresses session history and verified-file catalog writes, never persists chat, uses generic notifications, redacts room/peer debug identifiers, and clears chat on disconnect plus all content state on disposal. It does not disable identity checks, key confirmation, integrity verification, approval, expiration, or replay protection.

## Dashboard, Quick Share, notifications, and commands

The live dashboard consumes the existing session snapshot and shows connection/recovery state, peer identity and trust, end-to-end encryption, Privacy Mode, direct/relay path, quality, expiry/connected timers, and bounded activity counters. It never exposes keys, SDP, TURN credentials, candidate addresses, or URL fragments.

Quick Share keeps file drag/drop, text, screenshot paste, clipboard, secret, PIN, expiry, compression, one-time, and Privacy Mode workflows together. Link, QR, Copy Link, and Open Session actions do not bypass settings.

Notifications are optional and requested only when the user presses Enable notifications. Denial and unsupported browsers are non-fatal. Events are shown only while the page is hidden, and Privacy Mode uses generic text. The Ctrl+K palette uses Arrow keys, Enter, and Escape and dispatches to existing actions or Next.js routes.

## LAN discovery preparation

`DeviceDiscoveryAdapter` defines the shared discovery contract. `BrowserDeviceDiscoveryAdapter` is intentionally passive: browsers cannot safely enumerate LAN services, and ZeroDrop does not scan private IP ranges. Browser fallback remains QR, pairing code, and public signaling.

A future Tauri shell can provide `TauriDeviceDiscoveryAdapter` through a narrow bridge. Desktop TODOs are mDNS service advertisement/browsing, authenticated local UDP discovery where justified, permission UX, collision handling, and binding discovered endpoints to Phase B public identities before trust or auto-accept is considered.

## Security and limitations

- Every peer message remains untrusted until runtime validation and cryptographic checks complete.
- Chat, clipboard text, secrets, file bytes, raw chunks, private keys, URL fragments, and TURN credentials are not logged.
- Peer text is rendered as text; HTML is never interpreted.
- Privacy Mode cannot hide traffic shape or content type from the participating peer or network observer.
- Browser memory and garbage collection do not guarantee zeroization for strings or Blobs.
- Notifications can reveal that ZeroDrop activity occurred even when their content is redacted.
- Browser LAN discovery remains unavailable by design.
- Brave WebRTC compatibility remains a separate candidate/privacy TODO; no Brave-specific changes were made.
