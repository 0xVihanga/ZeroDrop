import { describe, expect, it } from "vitest";

import {
  compressChunk,
  compressionForFile,
  decompressChunk,
  isAlreadyCompressed,
  type CompressionAlgorithm,
} from "./compression";

describe("optional transfer compression", () => {
  it.each<CompressionAlgorithm>(["gzip", "brotli"])("round-trips %s chunks", async (algorithm) => {
    const source = new TextEncoder().encode("compressible payload ".repeat(100)).buffer;
    const compressed = await compressChunk(source, algorithm);
    const restored = await decompressChunk(compressed, algorithm);
    expect(new Uint8Array(restored)).toEqual(new Uint8Array(source));
    expect(compressed.byteLength).toBeLessThan(source.byteLength);
  });

  it("automatically disables compression for media and archives", () => {
    expect(isAlreadyCompressed({ name: "photo.jpg", type: "image/jpeg" })).toBe(true);
    expect(isAlreadyCompressed({ name: "movie.mp4", type: "video/mp4" })).toBe(true);
    expect(isAlreadyCompressed({ name: "bundle.zip", type: "application/zip" })).toBe(true);
    expect(compressionForFile({ name: "photo.jpg", type: "image/jpeg" }, "brotli")).toBe("none");
    expect(compressionForFile({ name: "notes.txt", type: "text/plain" }, "auto")).toBe("gzip");
    expect(compressionForFile({ name: "notes.txt", type: "text/plain" }, "off")).toBe("none");
  });
});
