# Phase A: secure text and clipboard sharing

Phase A extends the existing transfer queue rather than adding a second messaging transport. Files, shared text, and pasted raster images use the same key confirmation, WebRTC DataChannels, AES-256-GCM chunk framing, acknowledgement/retry behavior, and final SHA-256 verification.

Transfer metadata adds a backward-compatible `contentKind` value: `file`, `text`, or `image`. Metadata without the field remains a normal file. The receiver validates the kind, MIME type, and size before allocating content buffers; text is decoded and rendered only after integrity verification. Peer-controlled text is rendered as a React text node and is never passed to `dangerouslySetInnerHTML`.

## Limits

- Text: 20,000 Unicode code points and 64 KiB after UTF-8 encoding.
- Clipboard/pasted images: 25 MiB; PNG, JPEG, WebP, or GIF only.
- Ordinary selected files retain the existing configurable per-file and batch limits.

The **Send clipboard** action is the only Clipboard API read. It may ask for browser permission and reports denial without retry loops. `Ctrl+V` image handling consumes only an explicit paste event. No page-load or background clipboard read exists.

Received text stays in React memory until the user clears it or leaves the page. JavaScript strings cannot be reliably overwritten, so ZeroDrop releases the reference without claiming physical memory erasure. Received image previews use local `blob:` URLs that are revoked when removed or unmounted. Neither preview type is uploaded, cached by ZeroDrop, or sent to the Rust service.

## Deferred

This phase does not add trusted devices, pairing, authenticated verification phrases, chat, a general unified content envelope, receiver approval for every incoming item, one-time secrets, privacy mode, command palette, notifications, or LAN discovery. Those remain later phases and must not be inferred from the Phase A `contentKind` extension.
