import { expect, test, type Browser } from "@playwright/test";

async function transferFile(
  browser: Browser,
  file: { name: string; mimeType: string; buffer: Buffer },
) {
  const senderContext = await browser.newContext({ acceptDownloads: true });
  const receiverContext = await browser.newContext({ acceptDownloads: true });
  const sender = await senderContext.newPage();
  const receiver = await receiverContext.newPage();

  await sender.goto("/");
  await sender.locator('input[type="file"]').setInputFiles(file);
  const shareUrl = await sender.locator(".font-mono").textContent();
  expect(shareUrl).toContain("/download/");
  expect(shareUrl).toContain("#");

  await receiver.goto(shareUrl!);
  await expect(receiver.getByText("Waiting for sender")).toBeVisible();

  const downloadPromise = receiver.waitForEvent("download");
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(file.name);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks)).toEqual(file.buffer);
  await expect(sender.getByText("Completed")).toBeVisible();
  await expect(receiver.getByText("Completed")).toBeVisible();

  await senderContext.close();
  await receiverContext.close();
}

test("transfers a deterministic text file", async ({ browser }) => {
  await transferFile(browser, {
    name: "deterministic.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("ZeroDrop deterministic browser transfer\n", "utf8"),
  });
});

test("transfers a small image", async ({ browser }) => {
  await transferFile(browser, {
    name: "pixel.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZVZsAAAAASUVORK5CYII=", "base64"),
  });
});

test("transfers a moderately sized binary file", async ({ browser }) => {
  const buffer = Buffer.alloc(2 * 1024 * 1024);
  for (let index = 0; index < buffer.length; index += 1) buffer[index] = index % 251;
  await transferFile(browser, {
    name: "moderate.bin",
    mimeType: "application/octet-stream",
    buffer,
  });
});
