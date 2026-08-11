import {
  validateSharedImage,
  validateSharedText,
  type ShareContentKind,
} from "./contentTypes";
import type { TransferSelection, TransferSourceFile } from "../transfer/folderTransfer";

export type ClipboardSharePayload =
  | { kind: "text"; text: string }
  | { kind: "image"; file: File };

export type ReceivedShareContent =
  | {
    kind: "text";
    text: string;
    fileName: string;
    mimeType: string;
    totalSize: number;
  }
  | {
    kind: "image";
    blob: Blob;
    fileName: string;
    mimeType: string;
    totalSize: number;
  }
  | {
    kind: "secret";
    secret: string;
    expiresAt?: number;
    totalSize: number;
  };

interface ClipboardItemReader {
  readonly types: readonly string[];
  getType(type: string): Promise<Blob>;
}

interface ClipboardReader {
  read?: () => Promise<readonly ClipboardItemReader[]>;
  readText?: () => Promise<string>;
}

export function createTextSelection(text: string): TransferSelection {
  validateSharedText(text);
  const file = new File([text], "shared-text.txt", {
    type: "text/plain;charset=utf-8",
    lastModified: Date.now(),
  });
  return singleContentSelection(file, "text");
}

export function createClipboardTextSelection(text: string): TransferSelection {
  validateSharedText(text);
  return singleContentSelection(new File([text], "clipboard-text.txt", {
    type: "text/plain;charset=utf-8",
    lastModified: Date.now(),
  }), "clipboard");
}

export function createOneTimeSecretSelection(secret: string): TransferSelection {
  validateSharedText(secret);
  return singleContentSelection(new File([secret], "one-time-secret.txt", {
    type: "text/plain;charset=utf-8",
    lastModified: Date.now(),
  }), "secret");
}

export function createImageSelection(file: File): TransferSelection {
  validateSharedImage(file);
  return singleContentSelection(file, "image");
}

export function clipboardImageFile(blob: Blob): File {
  validateSharedImage(blob);
  const extension = imageExtension(blob.type);
  return new File([blob], `pasted-image.${extension}`, {
    type: blob.type.toLowerCase(),
    lastModified: Date.now(),
  });
}

export async function readClipboardSharePayload(
  clipboard: ClipboardReader | undefined,
): Promise<ClipboardSharePayload> {
  if (!clipboard) throw new Error("Clipboard access is unavailable in this browser.");

  if (clipboard.read) {
    const items = await clipboard.read();
    for (const item of items) {
      const imageType = item.types.find((type) => type.toLowerCase().startsWith("image/"));
      if (imageType) return { kind: "image", file: clipboardImageFile(await item.getType(imageType)) };
    }
    for (const item of items) {
      if (item.types.includes("text/plain")) {
        const text = await (await item.getType("text/plain")).text();
        validateSharedText(text);
        return { kind: "text", text };
      }
    }
  }

  if (clipboard.readText) {
    const text = await clipboard.readText();
    validateSharedText(text);
    return { kind: "text", text };
  }
  throw new Error("The clipboard does not contain supported text or image content.");
}

function singleContentSelection(file: File, contentKind: ShareContentKind): TransferSelection {
  const entry: TransferSourceFile = {
    kind: "file",
    relativePath: file.name,
    file,
    contentKind,
  };
  return {
    entries: [entry],
    rootDirectoryName: null,
    fileCount: 1,
    directoryCount: 0,
    totalBytes: file.size,
  };
}

function imageExtension(mimeType: string): string {
  switch (mimeType.toLowerCase()) {
    case "image/jpeg": return "jpg";
    case "image/webp": return "webp";
    case "image/gif": return "gif";
    default: return "png";
  }
}
