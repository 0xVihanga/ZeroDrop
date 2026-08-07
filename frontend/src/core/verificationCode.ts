export async function deriveVerificationCode(roomId: string): Promise<string> {
  if (!roomId) throw new Error("Room ID is required for device verification.");
  if (!globalThis.crypto?.subtle) throw new Error("Web Crypto is unavailable.");
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`ZeroDrop-device-verification:${roomId}`),
  );
  const value = new DataView(digest).getUint32(0) % 1_000_000;
  return value.toString().padStart(6, "0");
}
