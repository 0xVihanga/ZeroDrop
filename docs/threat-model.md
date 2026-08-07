# Threat model

## Protected

- File bytes are encrypted per chunk with browser Web Crypto AES-256-GCM before application code sends them through the DataChannel.
- Every chunk uses a unique 96-bit IV made from a random per-session prefix and monotonic counter. The protocol version, transfer UUID, sequence number, and declared plaintext length are authenticated as additional data.
- A final browser Web Crypto SHA-256 digest detects missing, substituted, or incorrectly reconstructed content. Sender completion requires the receiver's positive integrity result.
- Optional PIN mode derives a non-extractable AES-256 key with PBKDF2-HMAC-SHA-256, 310,000 iterations, and a random 128-bit salt. The PIN is not placed in the URL or signaling messages.
- WebRTC also applies DTLS transport encryption between the selected peer path or TURN relay.

## Visible metadata

The recipient necessarily learns the filename, MIME type, size, chunk sizing, digest, and transfer timing. Browser extensions, the browser process, and a compromised device can observe plaintext and key material.

The signaling service can observe IP/transport information, allowed Origin, room and peer identifiers, timing, SDP, and ICE candidates. SDP/ICE can reveal network addressing information. The service cannot observe the URL fragment, application encryption key, file metadata, DataChannel frames, or file contents.

A TURN relay can observe connection metadata, timing, and traffic volume but receives WebRTC DTLS ciphertext rather than application plaintext.

## Assumptions and exclusions

- Anyone who obtains the complete share URL has the decryption key and can attempt to join before the intended recipient. The link must be sent over a trusted channel.
- In PIN mode, an attacker who captures the fragment salt and encrypted DataChannel traffic can attempt offline PIN guesses. Use a long, unpredictable PIN; the feature does not turn a short numeric PIN into a high-entropy secret.
- Expiration is checked by participating pages and by the process-local signaling room policy. It is not a durable cross-restart revocation record and cannot control a modified client after a direct peer connection is already established.
- This design does not authenticate a human identity, provide anonymity, hide file size/timing, scan files, or protect against malicious files.
- The signaling server can deny service, misroute peers, or attempt traffic analysis. AES-GCM prevents it from decrypting file frames, but ZeroDrop does not provide an out-of-band peer fingerprint ceremony.
- Browser memory cannot be reliably locked or securely erased. Temporary typed arrays are cleared where practical; completed sessions drop application references to keys, selected files, destination handles, and protocol metadata, but garbage collection and OS paging remain outside application control.
- A new AES key and nonce prefix are generated for every share session. The sender stops rather than wrapping its 32-bit per-session chunk counter.
