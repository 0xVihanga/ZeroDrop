import type { ShareContentKind } from "../share/contentTypes";

export type TransferSourceEntry = TransferSourceFile | TransferSourceDirectory;

export interface TransferSourceFile {
  kind: "file";
  relativePath: string;
  file: File;
  contentKind?: ShareContentKind;
}

export interface TransferSourceDirectory {
  kind: "directory";
  relativePath: string;
}

export interface TransferSelection {
  entries: readonly TransferSourceEntry[];
  rootDirectoryName: string | null;
  fileCount: number;
  directoryCount: number;
  totalBytes: number;
}

interface ReadableFileHandle {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<File>;
}

export interface ReadableDirectoryHandle {
  readonly kind: "directory";
  readonly name: string;
  values(): AsyncIterableIterator<ReadableFileHandle | ReadableDirectoryHandle>;
}

interface WritableFileHandle {
  createWritable(): Promise<{
    write(data: Blob | ArrayBuffer | Uint8Array): Promise<void>;
    close(): Promise<void>;
    abort?(): Promise<void>;
  }>;
}

export interface WritableDirectoryHandle {
  getDirectoryHandle(name: string, options: { create: true }): Promise<WritableDirectoryHandle>;
  getFileHandle(name: string, options: { create: true }): Promise<WritableFileHandle>;
}

interface DirectoryPickerWindow extends Window {
  showDirectoryPicker?: (options?: { mode?: "read" | "readwrite" }) => Promise<ReadableDirectoryHandle | WritableDirectoryHandle>;
}

export interface ReceivedFolderEntry {
  entryKind: "file" | "directory";
  relativePath: string;
  blob: Blob;
}

const DEFAULT_STREAMING_THRESHOLD_BYTES = 256 * 1024 * 1024;

export function requiresStreamingDestination(selection: TransferSelection): boolean {
  if (selection.rootDirectoryName) return true;
  const configured = Number(process.env.NEXT_PUBLIC_STREAMING_THRESHOLD_BYTES);
  const threshold = Number.isSafeInteger(configured) && configured > 0
    ? configured
    : DEFAULT_STREAMING_THRESHOLD_BYTES;
  return selection.entries.some(
    (entry) => entry.kind === "file" && entry.file.size >= threshold,
  );
}

export interface FolderEntrySink {
  write(chunk: ArrayBuffer): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export function createFileSelection(files: readonly File[]): TransferSelection {
  return {
    entries: files.map((file) => ({ kind: "file", relativePath: file.name, file })),
    rootDirectoryName: null,
    fileCount: files.length,
    directoryCount: 0,
    totalBytes: files.reduce((total, file) => total + file.size, 0),
  };
}

export async function chooseSourceDirectory(includeHidden: boolean): Promise<TransferSelection> {
  const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
  if (!picker) {
    throw new Error("Folder selection requires a current version of Microsoft Edge or Google Chrome.");
  }
  const handle = await picker.call(window, { mode: "read" }) as ReadableDirectoryHandle;
  return collectDirectorySelection(handle, includeHidden);
}

export async function collectDirectorySelection(
  root: ReadableDirectoryHandle,
  includeHidden: boolean,
): Promise<TransferSelection> {
  const entries: TransferSourceEntry[] = [{ kind: "directory", relativePath: root.name }];

  const visit = async (directory: ReadableDirectoryHandle, parentPath: string): Promise<void> => {
    const children: Array<ReadableFileHandle | ReadableDirectoryHandle> = [];
    for await (const child of directory.values()) children.push(child);
    children.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);

    for (const child of children) {
      if (!includeHidden && child.name.startsWith(".")) continue;
      const relativePath = `${parentPath}/${child.name}`;
      if (child.kind === "directory") {
        entries.push({ kind: "directory", relativePath });
        await visit(child, relativePath);
      } else {
        entries.push({ kind: "file", relativePath, file: await child.getFile() });
      }
    }
  };

  await visit(root, root.name);
  const files = entries.filter((entry): entry is TransferSourceFile => entry.kind === "file");
  return {
    entries,
    rootDirectoryName: root.name,
    fileCount: files.length,
    directoryCount: entries.length - files.length,
    totalBytes: files.reduce((total, entry) => total + entry.file.size, 0),
  };
}

export async function chooseDestinationDirectory(): Promise<WritableDirectoryHandle> {
  const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
  if (!picker) {
    throw new Error("Saving folders requires a current version of Microsoft Edge or Google Chrome.");
  }
  return picker.call(window, { mode: "readwrite" }) as Promise<WritableDirectoryHandle>;
}

export async function writeFolderEntry(
  destination: WritableDirectoryHandle,
  entry: ReceivedFolderEntry,
): Promise<void> {
  const sink = await openFolderEntrySink(destination, entry);
  if (!sink) return;
  try {
    await sink.write(await entry.blob.arrayBuffer());
    await sink.close();
  } catch (error) {
    await sink.abort();
    throw error;
  }
}

export async function openFolderEntrySink(
  destination: WritableDirectoryHandle,
  entry: Pick<ReceivedFolderEntry, "entryKind" | "relativePath">,
): Promise<FolderEntrySink | null> {
  const segments = entry.relativePath.split("/");
  if (segments.length === 0 || segments.some((segment) => !isSafePathSegment(segment))) {
    throw new Error("The received folder contains an unsafe relative path.");
  }

  let directory = destination;
  const directorySegments = entry.entryKind === "directory" ? segments : segments.slice(0, -1);
  for (const segment of directorySegments) {
    directory = await directory.getDirectoryHandle(segment, { create: true });
  }
  if (entry.entryKind === "directory") return null;

  const fileName = segments.at(-1)!;
  const fileHandle = await directory.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  return {
    write: (chunk) => writable.write(chunk),
    close: () => writable.close(),
    abort: async () => { await writable.abort?.().catch(() => undefined); },
  };
}

function isSafePathSegment(value: string): boolean {
  return value.length > 0
    && value.length <= 255
    && value !== "."
    && value !== ".."
    && !/[\\/\u0000-\u001f\u007f]/.test(value);
}
