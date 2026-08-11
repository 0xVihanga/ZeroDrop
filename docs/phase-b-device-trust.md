# Phase B: local identity and trusted devices

Phase B adds optional, browser-local device identity and pairing without making the signaling service a key server. File, text, clipboard, and image bytes still use the existing ephemeral AES-GCM/WebRTC transfer path.

## Identity key design

- Each browser profile creates a high-entropy `device_<128-bit UUID>` identifier.
- Web Crypto generates an ECDSA P-256 signing key pair.
- The private `CryptoKey` is non-exportable and is structured-cloned directly into IndexedDB.
- Only the public P-256 JWK is exported. Validation permits `kty=EC`, `crv=P-256`, 256-bit `x`/`y` coordinates, and no private `d` field.
- The signing key authenticates continuity and fresh challenges. It is never used as a content-encryption key.
- Resetting identity deletes local trust records and creates a new key pair and device ID.

Edge and Chrome persist non-exportable `CryptoKey` objects in IndexedDB. Clearing site data, private browsing, storage eviction, or browser-profile migration can destroy the identity. ZeroDrop does not export a recovery copy because that would weaken the non-exportable-key design.

## Pairing protocol

Pairing reuses an ordinary two-peer signaling room and the existing WebRTC control DataChannel. The creator selects a random 12-character Base32 room code (60 bits) and a five-minute, one-time server policy. A QR link carries only the pairing room code and expiry; it contains no private key.

Both peers exchange a validated `deviceHello`/`pairingRequest` containing their device ID, normalized display name, public JWK, and fresh 256-bit nonce. Each peer creates a separate 256-bit challenge nonce. ECDSA signatures are domain-separated and bind the protocol version, pairing ID, challenge ID/nonce, both device IDs, and both public keys.

Only after both signatures verify does each browser derive the same six-digit verification value from SHA-256 over the canonical, sorted pairing transcript. Users must compare it and select **Matches** on both devices. **Does not match** aborts without saving trust. Trust is saved only after both signed verification and both confirmations complete.

The human code is the out-of-band MITM check. The short pairing code is only a rendezvous identifier and is not treated as cryptographic proof.

## Versioned control messages

Phase B control envelopes use protocol version 1 and one of `deviceHello`, `pairingRequest`, `pairingChallenge`, `pairingSignature`, `pairingConfirm`, `deviceAuthChallenge`, `deviceAuthSignature`, `deviceVerified`, or `pairingAbort`.

Every envelope has a UUID message ID, session ID, timestamp, optional pairing ID, and bounded payload. Runtime parsing rejects unknown versions/types, oversized messages, malformed public keys/names/signatures, mismatched session IDs, expired messages, and duplicate message IDs. A bounded replay guard retains the most recent 256 IDs per session.

## Trusted-device storage

`TrustedDeviceStore` persists only remote device ID, normalized display name, public JWK, trust/last-seen timestamps, optional nickname, and `autoAccept`. It never stores remote private keys, ephemeral session keys, or transferred content.

Auto-accept is off by default. Enabling it only changes the decision after a later session successfully verifies a fresh signed challenge against the stored public key.

## Later trusted sessions and approval

Once the WebRTC control channel opens, both peers send fresh identity nonces. A known public key triggers a new signed challenge-response. Only a valid signature changes the session state to **Trusted / Verified**. A known device ID with a different public key produces **Device identity changed**, blocks transfer, and requires removal of old trust plus explicit re-pairing.

Untrusted sessions derive a new comparison code from both public identities, fresh session nonces, and the room ID. Both users confirm it. The receiver then receives a separate Accept/Reject request before content bytes are sent.

Trusted and verified peers still require manual acceptance by default. Stored auto-accept is honored only after fresh authentication.

## Backend role and abuse controls

The Rust service remains only a signaling coordinator. It enforces two-peer membership, creator-defined expiry/one-time policy, message size, origin checks, and per-WebSocket rate limits. It has no device registry, public-key directory, pairing secret store, or trusted-device database, so device enumeration is unavailable.

For short-code pairing, a joiner may omit room policy values. The creator's server-side expiry/one-time policy remains authoritative and cannot be weakened by the joiner.

## Manual pairing

1. Open **Devices** on both browsers.
2. Give each identity a recognizable name.
3. On device A choose **Create pairing QR/code**.
4. On device B scan the QR or enter the 12-character code and choose **Join**.
5. Wait for signed challenge verification.
6. Compare the verification codes over a separate visual/verbal channel.
7. Choose **Matches** on both devices. If they differ, choose **Does not match**.
8. Confirm each browser lists the other under **Trusted Devices**.
9. On a later transfer, confirm **Trusted** and **Identity: Verified** before accepting content.

Phase C has not been started.
