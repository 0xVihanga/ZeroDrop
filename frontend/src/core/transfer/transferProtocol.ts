import { decryptChunk, encryptChunk } from "../crypto/cryptoService";
import type { CompressionAlgorithm } from "./compression";
import {
  MAX_SHARED_IMAGE_BYTES,
  MAX_SHARED_TEXT_BYTES,
  isShareContentKind,
  isSupportedSharedImageMimeType,
  type ShareContentKind,
} from "../share/contentTypes";

export const TRANSFER_PROTOCOL_VERSION = 2;
export const DEFAULT_CHUNK_SIZE = 64 * 1024;
export const MAX_CHUNK_SIZE = 1024 * 1024;
export const MAX_COMPRESSED_CHUNK_BYTES = MAX_CHUNK_SIZE + 64 * 1024;
export const MAX_ENCRYPTED_CHUNK_FRAME_BYTES = MAX_COMPRESSED_CHUNK_BYTES + 30 + 12 + 16;

const MAGIC = new Uint8Array([0x5a, 0x44, 0x30, 0x32]);
const FRAME_TYPE_CHUNK = 1;
const TRANSFER_ID_BYTES = 16;
const HEADER_BYTES = 30;
const IV_BYTES = 12;

export interface TransferMetadata {
  type: "metadata";
  protocolVersion: 2;
  transferId: string;
  fileIndex: number;
  fileCount: number;
  entryKind: "file" | "directory";
  relativePath: string;
  folderTransfer: boolean;
  fileName: string;
  mimeType: string;
  contentKind: ShareContentKind;
  totalSize: number;
  chunkSize: number;
  totalChunks: number;
  batchTotalSize: number;
  encryptionAlgorithm: "AES-256-GCM";
  integrityAlgorithm: "SHA-256";
  integrityDigest: string;
  compression: CompressionAlgorithm;
}

export type TransferControlMessage =
  | TransferMetadata
  | { type: "entryDisposition"; transferId: string; action: "transfer" | "skip" | "reject" }
  | {
    type: "acknowledgement";
    transferId: string;
    highestSequence: number;
    receivedBytes: number;
    receivedSequences?: number[];
    missingSequences?: number[];
  }
  | { type: "complete"; transferId: string; totalChunks: number; totalSize: number }
  | { type: "verified"; transferId: string; ok: boolean }
  | { type: "pause"; transferId: string }
  | { type: "resume"; transferId: string }
  | { type: "cancel"; transferId: string; reason?: string }
  | { type: "keyChallenge"; challengeId: string; iv: string; ciphertext: string }
  | { type: "keyConfirmation"; challengeId: string; iv: string; ciphertext: string }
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
  iv?: Uint8Array,
): Promise<ArrayBuffer> {
  const header = createHeader(transferId, sequence, plaintext.byteLength);
  const encrypted = await encryptChunk(plaintext, key, header, iv);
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

function acknowledgementSequence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= -1;
}

function validSequenceList(value: unknown): value is number[] {
  return Array.isArray(value)
    && value.length <= 64
    && value.every(nonNegativeInteger)
    && new Set(value).size === value.length;
}

function validFileName(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= 255
    && value !== "."
    && value !== ".."
    && !/[\\/\u0000-\u001f\u007f]/.test(value);
}

export function validRelativePath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096 || value.includes("\\")) {
    return false;
  }
  const segments = value.split("/");
  return segments.length <= 128 && segments.every((segment) => validFileName(segment));
}

function validMimeType(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= 255
    && /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*(?:\s*;\s*[A-Za-z0-9!#$&^_.+-]+=[A-Za-z0-9!#$&^_.+:-]+)*$/.test(value);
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
  } else if (value.type === "verified") {
    if (validTransferId(value.transferId) && typeof value.ok === "boolean") return value as unknown as TransferControlMessage;
  } else if (value.type === "entryDisposition") {
    if (
      validTransferId(value.transferId)
      && (value.action === "transfer" || value.action === "skip" || value.action === "reject")
    ) return value as unknown as TransferControlMessage;
  } else if (value.type === "keyChallenge" || value.type === "keyConfirmation") {
    if (
      validTransferId(value.challengeId)
      && typeof value.iv === "string" && /^[A-Za-z0-9_-]{16}$/.test(value.iv)
      && typeof value.ciphertext === "string" && /^[A-Za-z0-9_-]{64}$/.test(value.ciphertext)
    ) return value as unknown as TransferControlMessage;
  } else if (value.type === "pause" || value.type === "resume") {
    if (validTransferId(value.transferId)) return value as unknown as TransferControlMessage;
  } else if (value.type === "acknowledgement") {
    if (
      validTransferId(value.transferId)
      && acknowledgementSequence(value.highestSequence)
      && nonNegativeInteger(value.receivedBytes)
      && (value.receivedSequences === undefined || validSequenceList(value.receivedSequences))
      && (value.missingSequences === undefined || validSequenceList(value.missingSequences))
    ) return value as unknown as TransferControlMessage;
  } else if (value.type === "complete") {
    if (validTransferId(value.transferId) && nonNegativeInteger(value.totalChunks) && nonNegativeInteger(value.totalSize)) return value as unknown as TransferControlMessage;
  } else if (value.type === "metadata") {
    const entryKind = value.entryKind ?? "file";
    const relativePath = value.relativePath ?? value.fileName;
    const folderTransfer = value.folderTransfer ?? false;
    const compression = value.compression ?? "none";
    const contentKind = value.contentKind ?? "file";
    if (
      value.protocolVersion === TRANSFER_PROTOCOL_VERSION &&
      validTransferId(value.transferId) &&
      nonNegativeInteger(value.fileIndex) &&
      nonNegativeInteger(value.fileCount) && value.fileCount > 0 && value.fileIndex < value.fileCount &&
      (entryKind === "file" || entryKind === "directory") &&
      validRelativePath(relativePath) &&
      relativePath.split("/").at(-1) === value.fileName &&
      typeof folderTransfer === "boolean" &&
      (compression === "none" || compression === "gzip" || compression === "brotli") &&
      (folderTransfer || (entryKind === "file" && relativePath === value.fileName)) &&
      validFileName(value.fileName) &&
      validMimeType(value.mimeType) &&
      isShareContentKind(contentKind) &&
      (entryKind === "file" || contentKind === "file") &&
      (!["text", "clipboard", "secret"].includes(contentKind) || (
        value.mimeType.toLowerCase().startsWith("text/plain")
        && nonNegativeInteger(value.totalSize)
        && value.totalSize <= MAX_SHARED_TEXT_BYTES
      )) &&
      (contentKind !== "image" || (
        isSupportedSharedImageMimeType(value.mimeType)
        && nonNegativeInteger(value.totalSize)
        && value.totalSize <= MAX_SHARED_IMAGE_BYTES
      )) &&
      nonNegativeInteger(value.totalSize) &&
      nonNegativeInteger(value.chunkSize) && value.chunkSize > 0 && value.chunkSize <= MAX_CHUNK_SIZE &&
      nonNegativeInteger(value.totalChunks) &&
      nonNegativeInteger(value.batchTotalSize) && value.batchTotalSize >= value.totalSize &&
      value.encryptionAlgorithm === "AES-256-GCM" &&
      value.integrityAlgorithm === "SHA-256" &&
      typeof value.integrityDigest === "string" && /^[A-Za-z0-9_-]{43}$/.test(value.integrityDigest)
    ) return { ...value, entryKind, relativePath, folderTransfer, compression, contentKind } as unknown as TransferMetadata;
  }
  throw new Error(`Invalid ${value.type} transfer control message.`);
}
