import { describe, expect, it } from "vitest";

import { deduplicateFiles, formatFileSize } from "./FileUploader";

function file(name: string, contents: string, lastModified = 1): File {
  return new File([contents], name, { type: "text/plain", lastModified });
}

describe("FileUploader selection helpers", () => {
  it("removes identical file selections while preserving distinct same-name files", () => {
    const first = file("same.txt", "one", 10);
    const exactDuplicate = file("same.txt", "one", 10);
    const distinct = file("same.txt", "two", 11);
    expect(deduplicateFiles([first, exactDuplicate, distinct])).toEqual([first, distinct]);
  });

  it("formats aggregate byte counts for the selection summary", () => {
    expect(formatFileSize(1536)).toBe("1.5 KB");
  });
});
