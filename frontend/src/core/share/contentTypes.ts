export const MAX_SHARED_TEXT_CHARACTERS = 20_000;
export const MAX_SHARED_TEXT_BYTES = 64 * 1024;
export const MAX_SHARED_IMAGE_BYTES = 25 * 1024 * 1024;

export type ShareContentKind = "file" | "text" | "clipboard" | "image" | "secret";

const SHARED_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export function isShareContentKind(value: unknown): value is ShareContentKind {
  return value === "file" || value === "text" || value === "clipboard"
    || value === "image" || value === "secret";
}

export function isSupportedSharedImageMimeType(value: string): boolean {
  return SHARED_IMAGE_MIME_TYPES.has(value.toLowerCase());
}

export function sharedTextMetrics(value: string): { characters: number; bytes: number } {
  return {
    characters: Array.from(value).length,
    bytes: new TextEncoder().encode(value).byteLength,
  };
}

export function validateSharedText(value: string): { characters: number; bytes: number } {
  const metrics = sharedTextMetrics(value);
  if (metrics.characters === 0) throw new Error("Enter text before sharing.");
  if (metrics.characters > MAX_SHARED_TEXT_CHARACTERS) {
    throw new Error(`Shared text is limited to ${MAX_SHARED_TEXT_CHARACTERS.toLocaleString()} characters.`);
  }
  if (metrics.bytes > MAX_SHARED_TEXT_BYTES) {
    throw new Error(`Shared text is limited to ${MAX_SHARED_TEXT_BYTES.toLocaleString()} UTF-8 bytes.`);
  }
  return metrics;
}

export function validateSharedImage(blob: Pick<Blob, "size" | "type">): void {
  if (!isSupportedSharedImageMimeType(blob.type)) {
    throw new Error("Clipboard images must be PNG, JPEG, WebP, or GIF.");
  }
  if (blob.size <= 0) throw new Error("The clipboard image is empty.");
  if (blob.size > MAX_SHARED_IMAGE_BYTES) {
    throw new Error("Clipboard images are limited to 25 MB.");
  }
}
