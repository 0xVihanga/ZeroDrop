import type { BrotliWasmType } from "brotli-wasm";

export type CompressionPreference = "off" | "auto" | "gzip" | "brotli";
export type CompressionAlgorithm = "none" | "gzip" | "brotli";

let cachedBrotli: Promise<BrotliWasmType> | null = null;

const ALREADY_COMPRESSED_MIME_TYPES = new Set([
  "application/gzip",
  "application/pdf",
  "application/vnd.rar",
  "application/x-7z-compressed",
  "application/x-bzip2",
  "application/x-rar-compressed",
  "application/zip",
  "audio/aac",
  "audio/flac",
  "audio/mpeg",
  "audio/ogg",
  "audio/opus",
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/mpeg",
  "video/ogg",
  "video/webm",
]);

const ALREADY_COMPRESSED_EXTENSIONS = new Set([
  "7z", "aac", "avif", "br", "bz2", "flac", "gif", "gz", "jpeg", "jpg",
  "m4a", "m4v", "mkv", "mov", "mp3", "mp4", "ogg", "opus", "pdf", "png",
  "rar", "webm", "webp", "zip",
]);

export function compressionForFile(
  file: Pick<File, "name" | "type">,
  preference: CompressionPreference,
): CompressionAlgorithm {
  if (preference === "off" || isAlreadyCompressed(file)) return "none";
  return preference === "auto" ? "gzip" : preference;
}

export function isAlreadyCompressed(file: Pick<File, "name" | "type">): boolean {
  const mimeType = file.type.toLowerCase().split(";", 1)[0];
  const extension = file.name.toLowerCase().split(".").at(-1) ?? "";
  return ALREADY_COMPRESSED_MIME_TYPES.has(mimeType)
    || mimeType.startsWith("image/") && mimeType !== "image/svg+xml"
    || mimeType.startsWith("audio/")
    || mimeType.startsWith("video/")
    || ALREADY_COMPRESSED_EXTENSIONS.has(extension);
}

export async function compressChunk(
  input: ArrayBuffer,
  algorithm: CompressionAlgorithm,
): Promise<ArrayBuffer> {
  if (algorithm === "none") return input;
  if (algorithm === "gzip") return compressGzip(input);
  const brotli = await loadBrotli();
  return isolatedArrayBuffer(brotli.compress(new Uint8Array(input), { quality: 5 }));
}

export async function decompressChunk(
  input: ArrayBuffer,
  algorithm: CompressionAlgorithm,
  maxOutputBytes = Number.MAX_SAFE_INTEGER,
): Promise<ArrayBuffer> {
  if (algorithm === "none") {
    if (input.byteLength > maxOutputBytes) throw new Error("Decompressed chunk exceeds its declared size.");
    return input;
  }
  if (algorithm === "gzip") return decompressGzip(input, maxOutputBytes);
  const brotli = await loadBrotli();
  const stream = new brotli.DecompressStream();
  const chunks: Uint8Array[] = [];
  let inputOffset = 0;
  let outputBytes = 0;
  try {
    while (true) {
      const outputSize = Math.max(1, Math.min(64 * 1024, maxOutputBytes - outputBytes + 1));
      const result = stream.decompress(new Uint8Array(input, inputOffset), outputSize);
      const output = result.buf.slice();
      const resultCode = result.code;
      inputOffset += result.input_offset;
      result.free();
      outputBytes += output.byteLength;
      if (outputBytes > maxOutputBytes) throw new Error("Decompressed chunk exceeds its declared size.");
      if (output.byteLength > 0) chunks.push(output);
      if (resultCode === brotli.BrotliStreamResultCode.ResultSuccess) break;
      if (
        resultCode === brotli.BrotliStreamResultCode.NeedsMoreInput
        && inputOffset >= input.byteLength
      ) throw new Error("Brotli chunk ended before decompression completed.");
    }
    return concatenate(chunks, outputBytes);
  } finally {
    stream.free();
  }
}

async function compressGzip(input: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([input]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

async function decompressGzip(input: ArrayBuffer, maxOutputBytes: number): Promise<ArrayBuffer> {
  const reader = new Blob([input]).stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .getReader();
  const chunks: Uint8Array[] = [];
  let outputBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      outputBytes += value.byteLength;
      if (outputBytes > maxOutputBytes) {
        await reader.cancel("Decompressed chunk exceeds its declared size.");
        throw new Error("Decompressed chunk exceeds its declared size.");
      }
      chunks.push(value);
    }
    return concatenate(chunks, outputBytes);
  } finally {
    reader.releaseLock();
  }
}

function concatenate(chunks: readonly Uint8Array[], totalBytes: number): ArrayBuffer {
  const output = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output.buffer;
}

function isolatedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function loadBrotli(): Promise<BrotliWasmType> {
  cachedBrotli ??= import("brotli-wasm").then(async (module) => {
    const candidate = module.default as unknown;
    if (
      typeof candidate === "object"
      && candidate !== null
      && "compress" in candidate
    ) return candidate as BrotliWasmType;
    return candidate as Promise<BrotliWasmType>;
  });
  return cachedBrotli;
}
