# Threat model

## Protected

- File bytes are encrypted per chunk with browser Web Crypto AES-256-GCM before application code sends them through the DataChannel.
- Every chunk uses a fresh random 96-bit IV. The protocol version, transfer UUID, sequence number, and declared plaintext length are authenticated as additional data.
- A final browser Web Crypto SHA-256 digest detects missing, substituted, or incorrectly reconstructed content. Sender completion requires the receiver's positive integrity result.
- WebRTC also applies DTLS transport encryption between the selected peer path or TURN relay.

## Visible metadata

The recipient necessarily learns the filename, MIME type, size, chunk sizing, digest, and transfer timing. Browser extensions, the browser process, and a compromised device can observe plaintext and key material.

The signaling service can observe IP/transport information, allowed Origin, room and peer identifiers, timing, SDP, and ICE candidates. SDP/ICE can reveal network addressing information. The service cannot observe the URL fragment, application encryption key, file metadata, DataChannel frames, or file contents.

A TURN relay can observe connection metadata, timing, and traffic volume but receives WebRTC DTLS ciphertext rather than application plaintext.

## Assumptions and exclusions

- Anyone who obtains the complete share URL has the decryption key and can attempt to join before the intended recipient. The link must be sent over a trusted channel.
- This design does not authenticate a human identity, provide anonymity, hide file size/timing, scan files, or protect against malicious files.
- The signaling server can deny service, misroute peers, or attempt traffic analysis. AES-GCM prevents it from decrypting file frames, but ZeroDrop does not provide an out-of-band peer fingerprint ceremony.
- Browser memory cannot be reliably locked or securely erased. Temporary typed arrays are cleared where practical, but garbage collection and OS paging remain outside application control.
- Random AES-GCM IV collision risk is negligible for ordinary transfers but not mathematically impossible. A new AES key is generated for every share session.
