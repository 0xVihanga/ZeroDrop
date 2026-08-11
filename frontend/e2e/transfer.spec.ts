import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";

function reportWebRtcDiagnostics(peer: string, message: ConsoleMessage): void {
  if (
    process.env.NEXT_PUBLIC_DEBUG_LOGGING === "true"
    && message.type() === "debug"
    && message.text().startsWith('{"event":"rtc.')
  ) {
    console.log(`[${peer}] ${message.text()}`);
  }
}

async function transferFile(
  browser: Browser,
  file: { name: string; mimeType: string; buffer: Buffer },
) {
  const senderContext = await browser.newContext({ acceptDownloads: true });
  const receiverContext = await browser.newContext({ acceptDownloads: true });
  const sender = await senderContext.newPage();
  const receiver = await receiverContext.newPage();
  sender.on("console", (message) => reportWebRtcDiagnostics("sender", message));
  receiver.on("console", (message) => reportWebRtcDiagnostics("receiver", message));

  await sender.goto("/");
  await sender.locator('input[type="file"]').setInputFiles(file);
  const shareUrl = await sender.getByLabel("Private share link", { exact: true }).textContent();
  expect(shareUrl).toContain("/download/");
  expect(shareUrl).toContain("#");

  await receiver.goto(shareUrl!);
  await expect(receiver.getByText("Waiting for sender")).toBeVisible();

  const downloadPromise = receiver.waitForEvent("download");
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();
  await confirmUntrustedTransfer(sender, receiver);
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

async function confirmUntrustedTransfer(sender: Page, receiver: Page): Promise<void> {
  await expect(sender.getByLabel("Device verification code")).toHaveText(/\d{3}-\d{3}/);
  const code = await sender.getByLabel("Device verification code").textContent();
  await expect(receiver.getByLabel("Device verification code")).toHaveText(code!);
  await sender.getByRole("button", { name: "Matches" }).click();
  await receiver.getByRole("button", { name: "Matches" }).click();
  await expect(receiver.getByRole("dialog", { name: "Incoming transfer approval" })).toBeVisible();
  await receiver.getByRole("button", { name: "Accept" }).click();
}

async function pastePng(page: Page): Promise<void> {
  await expect(page.getByText("Drop files here")).toBeVisible();
  await page.evaluate(() => {
    const bytes = Uint8Array.from(
      atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X8X7WQAAAABJRU5ErkJggg=="),
      (character) => character.charCodeAt(0),
    );
    const file = new File([bytes], "screenshot.png", { type: "image/png" });
    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => file }],
      },
    });
    window.dispatchEvent(pasteEvent);
  });
}

test("transfers a deterministic text file", async ({ browser }) => {
  await transferFile(browser, {
    name: "deterministic.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("ZeroDrop deterministic browser transfer\n", "utf8"),
  });
});

test("transfers secure text into the verified receiver view", async ({ browser }) => {
  const senderContext = await browser.newContext();
  const receiverContext = await browser.newContext();
  const sender = await senderContext.newPage();
  const receiver = await receiverContext.newPage();
  const message = "Encrypted clipboard-style text 🐯";

  await sender.goto("/");
  await sender.getByRole("tab", { name: "Text" }).click();
  await sender.getByLabel("Secure text").fill(message);
  await sender.getByRole("button", { name: "Encrypt & Share text" }).click();
  const shareUrl = (await sender.getByLabel("Private share link", { exact: true }).textContent())!;
  await receiver.goto(shareUrl);

  await confirmUntrustedTransfer(sender, receiver);

  await expect(receiver.getByText("Verified text received")).toBeVisible({ timeout: 60_000 });
  await expect(receiver.getByText(message, { exact: true })).toBeVisible();
  await expect(receiver.getByRole("button", { name: "Copy received content" })).toBeVisible();
  await receiver.getByRole("button", { name: "Clear received text" }).click();
  await expect(receiver.getByText(message, { exact: true })).toHaveCount(0);

  await senderContext.close();
  await receiverContext.close();
});

test("transfers a pasted image into the verified receiver preview", async ({ browser }) => {
  const context = await browser.newContext();
  const sender = await context.newPage();
  const receiver = await context.newPage();

  await sender.goto("/");
  await pastePng(sender);
  await expect(sender.getByRole("img", { name: "Pasted clipboard preview" })).toBeVisible();
  await sender.getByRole("button", { name: "Encrypt & Share image" }).click();
  const shareUrl = (await sender.getByLabel("Private share link", { exact: true }).textContent())!;
  await receiver.goto(shareUrl);

  await confirmUntrustedTransfer(sender, receiver);

  await expect(receiver.getByText("Verified image received")).toBeVisible({ timeout: 60_000 });
  await expect(receiver.getByRole("img", { name: "Received shared image" })).toBeVisible();
  await expect(receiver.getByRole("link", { name: "Download image" })).toBeVisible();
  await receiver.getByRole("button", { name: "Remove image" }).click();
  await expect(receiver.getByText("Verified image received")).toHaveCount(0);

  await context.close();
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

test("transfers multiple files with independent downloads", async ({ browser }) => {
  const senderContext = await browser.newContext();
  const receiverContext = await browser.newContext({ acceptDownloads: true });
  const sender = await senderContext.newPage();
  const receiver = await receiverContext.newPage();
  const expected = new Map([
    ["first.txt", Buffer.from("first file")],
    ["second.bin", Buffer.alloc(2 * 1024 * 1024, 7)],
    ["third.txt", Buffer.from("third file")],
  ]);
  const received = new Map<string, Buffer>();
  let resolveDownloads!: () => void;
  const downloads = new Promise<void>((resolve) => { resolveDownloads = resolve; });
  receiver.on("download", async (download) => {
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    received.set(download.suggestedFilename(), Buffer.concat(chunks));
    if (received.size === expected.size) resolveDownloads();
  });

  await sender.goto("/");
  await sender.locator('input[type="file"]').setInputFiles(
    [...expected].map(([name, buffer]) => ({ name, mimeType: name.endsWith(".bin") ? "application/octet-stream" : "text/plain", buffer })),
  );
  const shareUrl = (await sender.getByLabel("Private share link", { exact: true }).textContent())!;
  await receiver.goto(shareUrl);
  await expect(receiver.getByText("Waiting for sender")).toBeVisible();
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();
  await confirmUntrustedTransfer(sender, receiver);
  await sender.getByRole("button", { name: "Pause" }).click();
  await expect(sender.getByText("Transfer paused")).toBeVisible();
  await expect(receiver.getByText("Transfer paused")).toBeVisible();
  await sender.getByRole("button", { name: "Resume" }).click();
  await downloads;

  expect(received).toEqual(expected);
  await expect(sender.getByText("Verified and Completed")).toBeVisible();
  await expect(receiver.getByText("Verified and Completed")).toBeVisible();
  await senderContext.close();
  await receiverContext.close();
});
