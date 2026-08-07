import { describe, expect, it } from "vitest";

import {
  collectDirectorySelection,
  writeFolderEntry,
  type ReadableDirectoryHandle,
  type WritableDirectoryHandle,
} from "./folderTransfer";

class SourceFile {
  readonly kind = "file" as const;

  constructor(readonly name: string, private readonly contents: string) {}

  async getFile(): Promise<File> {
    return new File([this.contents], this.name, { type: "text/plain" });
  }
}

class SourceDirectory implements ReadableDirectoryHandle {
  readonly kind = "directory" as const;

  constructor(
    readonly name: string,
    private readonly children: Array<SourceFile | SourceDirectory> = [],
  ) {}

  async *values(): AsyncIterableIterator<SourceFile | SourceDirectory> {
    yield* this.children;
  }
}

class DestinationDirectory implements WritableDirectoryHandle {
  readonly directories = new Map<string, DestinationDirectory>();
  readonly files = new Map<string, Blob>();

  async getDirectoryHandle(name: string): Promise<DestinationDirectory> {
    let directory = this.directories.get(name);
    if (!directory) {
      directory = new DestinationDirectory();
      this.directories.set(name, directory);
    }
    return directory;
  }

  async getFileHandle(name: string) {
    return {
      createWritable: async () => ({
        write: async (data: Blob | ArrayBuffer | Uint8Array) => {
          this.files.set(name, data instanceof Blob ? data : new Blob([data]));
        },
        close: async () => undefined,
      }),
    };
  }
}

describe("folder transfer helpers", () => {
  it("preserves nested and empty directories while optionally excluding hidden entries", async () => {
    const source = new SourceDirectory("project", [
      new SourceDirectory("empty"),
      new SourceDirectory("nested", [new SourceFile("readme.txt", "hello")]),
      new SourceFile(".secret", "hidden"),
    ]);

    const withoutHidden = await collectDirectorySelection(source, false);
    expect(withoutHidden.entries.map((entry) => `${entry.kind}:${entry.relativePath}`)).toEqual([
      "directory:project",
      "directory:project/empty",
      "directory:project/nested",
      "file:project/nested/readme.txt",
    ]);
    expect(withoutHidden).toMatchObject({ fileCount: 1, directoryCount: 3, totalBytes: 5 });

    const withHidden = await collectDirectorySelection(source, true);
    expect(withHidden.entries.some((entry) => entry.relativePath === "project/.secret")).toBe(true);
  });

  it("reconstructs the same hierarchy and rejects traversal paths", async () => {
    const destination = new DestinationDirectory();
    await writeFolderEntry(destination, {
      entryKind: "directory",
      relativePath: "project/empty",
      blob: new Blob(),
    });
    await writeFolderEntry(destination, {
      entryKind: "file",
      relativePath: "project/nested/readme.txt",
      blob: new Blob(["hello"]),
    });

    const project = destination.directories.get("project")!;
    expect(project.directories.has("empty")).toBe(true);
    expect(await project.directories.get("nested")!.files.get("readme.txt")!.text()).toBe("hello");
    await expect(writeFolderEntry(destination, {
      entryKind: "file",
      relativePath: "../outside.txt",
      blob: new Blob(["unsafe"]),
    })).rejects.toThrow("unsafe relative path");
  });
});
