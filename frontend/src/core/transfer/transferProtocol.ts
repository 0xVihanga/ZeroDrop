import { decryptChunk, encryptChunk } from "../crypto/cryptoService";

export const TRANSFER_PROTOCOL_VERSION = 1;
export const DEFAULT_CHUNK_SIZE = 64 * 1024;
export const MAX_CHUNK_SIZE = 256 * 1024;

const MAGIC = new Uint8Array([0x5a, 0x44, 0x30, 0x31]);
const FRAME_TYPE_CHUNK = 1;
const TRANSFER_ID_BYTES = 16;
const HEADER_BYTES = 30;
const IV_BYTES = 12;

export interface TransferMetadata {
  type: "metadata";
  protocolVersion: 1;
  transferId: string;
  fileName: string;
  mimeType: string;
  totalSize: number;
  chunkSize: number;
  totalChunks: number;
  encryption: { mode: "AES-256-GCM" };
  integrity: { algorithm: "SHA-256"; digest: string };
}

export type TransferControlMessage =
  | TransferMetadata
  | { type: "acknowledgement"; transferId: string; highestSequence: number; receivedBytes: number }
  | { type: "complete"; transferId: string; totalChunks: number; totalSize: number }
  | { type: "integrityResult"; transferId: string; ok: boolean }
  | { type: "cancel"; transferId: string; reason?: string }
  | { type: "error"; transferId?: string; code: string; message: string };

function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, "");
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new Error("Transfer ID must be a UUID.");
  return Uint8Array.from({ length: TRANSFER_ID_BYTES }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  );
}

function bytesToUuid(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function createHeader(transferId: string, sequence: number, plaintextBytes: number): Uint8Array {
  if (!Number.isInteger(sequence) || sequence < 0) throw new Error("Invalid chunk sequence.");
  const header = new Uint8Array(HEADER_BYTES);
  header.set(MAGIC, 0);
  header[4] = TRANSFER_PROTOCOL_VERSION;
  header[5] = FRAME_TYPE_CHUNK;
  header.set(uuidToBytes(transferId), 6);
  const view = new DataView(header.buffer);
  view.setUint32(22, sequence);
  view.setUint32(26, plaintextBytes);
  return header;
}

export async function encodeChunkFrame(
  transferId: string,
  sequence: number,
  plaintext: ArrayBuffer,
  key: CryptoKey,
): Promise<ArrayBuffer> {
  const header = createHeader(transferId, sequence, plaintext.byteLength);
  const encrypted = await encryptChunk(plaintext, key, header);
  const frame = new Uint8Array(HEADER_BYTES + IV_BYTES + encrypted.ciphertext.byteLength);
  frame.set(header, 0);
  frame.set(encrypted.iv, HEADER_BYTES);
  frame.set(new Uint8Array(encrypted.ciphertext), HEADER_BYTES + IV_BYTES);
  return frame.buffer;
}

export interface DecodedChunk {
  transferId: string;
  sequence: number;
  plaintext: ArrayBuffer;
}

export async function decodeChunkFrame(frame: ArrayBuffer, key: CryptoKey): Promise<DecodedChunk> {
  if (frame.byteLength < HEADER_BYTES + IV_BYTES + 16) throw new Error("Chunk frame is too short.");
  const bytes = new Uint8Array(frame);
  if (!MAGIC.every((byte, index) => bytes[index] === byte)) throw new Error("Chunk frame magic is invalid.");
  if (bytes[4] !== TRANSFER_PROTOCOL_VERSION || bytes[5] !== FRAME_TYPE_CHUNK) {
    throw new Error("Chunk frame version or type is unsupported.");
  }
  const view = new DataView(frame);
  const sequence = view.getUint32(22);
  const expectedPlaintextBytes = view.getUint32(26);
  const header = bytes.slice(0, HEADER_BYTES);
  const iv = bytes.slice(HEADER_BYTES, HEADER_BYTES + IV_BYTES);
  const ciphertext = frame.slice(HEADER_BYTES + IV_BYTES);
  const plaintext = await decryptChunk(ciphertext, iv, key, header);
  if (plaintext.byteLength !== expectedPlaintextBytes) throw new Error("Chunk plaintext length is invalid.");
  return { transferId: bytesToUuid(bytes.slice(6, 22)), sequence, plaintext };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validTransferId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function parseControlMessage(data: string): TransferControlMessage {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    throw new Error("Transfer control message is invalid JSON.");
  }
  if (!isObject(value) || typeof value.type !== "string") throw new Error("Invalid transfer control envelope.");
  if (value.type === "error") {
    if ((value.transferId === undefined || validTransferId(value.transferId)) && typeof value.code === "string" && typeof value.message === "string") {
      return value as unknown as TransferControlMessage;
    }
  } else if (value.type === "cancel") {
    if (validTransferId(value.transferId) && (value.reason === undefined || typeof value.reason === "string")) return value as unknown as TransferControlMessage;
  } else if (value.type === "integrityResult") {
    if (validTransferId(value.transferId) && typeof value.ok === "boolean") return value as unknown as TransferControlMessage;
  } else if (value.type === "acknowledgement") {
    if (validTransferId(value.transferId) && nonNegativeInteger(value.highestSequence) && nonNegativeInteger(value.receivedBytes)) return value as unknown as TransferControlMessage;
  } else if (value.type === "complete") {
    if (validTransferId(value.transferId) && nonNegativeInteger(value.totalChunks) && nonNegativeInteger(value.totalSize)) return value as unknown as TransferControlMessage;
  } else if (value.type === "metadata") {
    const encryption = value.encryption;
    const integrity = value.integrity;
    if (
      value.protocolVersion === TRANSFER_PROTOCOL_VERSION &&
      validTransferId(value.transferId) &&
      typeof value.fileName === "string" && value.fileName.length > 0 && value.fileName.length <= 255 &&
      typeof value.mimeType === "string" &&
      nonNegativeInteger(value.totalSize) &&
      nonNegativeInteger(value.chunkSize) && value.chunkSize > 0 && value.chunkSize <= MAX_CHUNK_SIZE &&
      nonNegativeInteger(value.totalChunks) &&
      isObject(encryption) && encryption.mode === "AES-256-GCM" &&
      isObject(integrity) && integrity.algorithm === "SHA-256" && typeof integrity.digest === "string"
    ) return value as unknown as TransferMetadata;
  }
  throw new Error(`Invalid ${value.type} transfer control message.`);
}
