import { describe, expect, it } from "vitest";

import {
  MAX_SHARED_IMAGE_BYTES,
  MAX_SHARED_TEXT_BYTES,
  MAX_SHARED_TEXT_CHARACTERS,
  sharedTextMetrics,
  validateSharedImage,
  validateSharedText,
} from "./contentTypes";
import {
  createImageSelection,
  createTextSelection,
  readClipboardSharePayload,
} from "./shareContent";

describe("Phase A share content", () => {
  it("creates bounded text content without changing its plaintext", async () => {
    const text = "Hello 🐯\nhttps://example.com";
    const selection = createTextSelection(text);
    const entry = selection.entries[0];
    expect(entry.kind).toBe("file");
    if (entry.kind !== "file") throw new Error("expected file entry");
    expect(entry.contentKind).toBe("text");
    expect(entry.file.type).toBe("text/plain;charset=utf-8");
    expect(await entry.file.text()).toBe(text);
    expect(sharedTextMetrics("🐯")).toEqual({ characters: 1, bytes: 4 });
  });

  it("enforces both character and UTF-8 byte limits", () => {
    expect(() => validateSharedText("a".repeat(MAX_SHARED_TEXT_CHARACTERS + 1))).toThrow(/characters/i);
    expect(() => validateSharedText("🐯".repeat(Math.floor(MAX_SHARED_TEXT_BYTES / 4) + 1))).toThrow(/bytes/i);
    expect(() => validateSharedText("")).toThrow(/enter text/i);
  });

  it("accepts bounded raster clipboard images and rejects unsafe types or sizes", () => {
    const image = new File([new Uint8Array([1, 2, 3])], "screen.png", { type: "image/png" });
    expect(createImageSelection(image).entries[0]).toMatchObject({ kind: "file", contentKind: "image" });
    expect(() => validateSharedImage(new Blob(["<svg/>"], { type: "image/svg+xml" }))).toThrow(/PNG, JPEG, WebP, or GIF/i);
    expect(() => validateSharedImage({ type: "image/png", size: MAX_SHARED_IMAGE_BYTES + 1 })).toThrow(/25 MB/i);
  });

  it("reads clipboard content only through the explicitly invoked helper", async () => {
    const text = await readClipboardSharePayload({ readText: async () => "clipboard note" });
    expect(text).toEqual({ kind: "text", text: "clipboard note" });

    const image = await readClipboardSharePayload({
      read: async () => [{
        types: ["image/png"],
        getType: async () => new Blob([new Uint8Array([1])], { type: "image/png" }),
      }],
    });
    expect(image.kind).toBe("image");
    if (image.kind === "image") expect(image.file.type).toBe("image/png");
  });
});
