import { expect, test } from "@playwright/test";

test("creates an optional secured share link and exports its QR code", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Optional transfer PIN").fill("7429");
  await page.getByLabel("Optional session expiry").selectOption("15");
  await page.getByLabel("Make this a one-time link").check();
  await page.getByLabel("Save local history").check();
  await page.locator('input[type="file"]').setInputFiles({
    name: "edge-one.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Edge UI smoke one"),
  });

  const shareUrl = await page.getByLabel("Private share link", { exact: true }).textContent();
  expect(shareUrl).toContain("#?pin=1");
  expect(shareUrl).toContain("expires=");
  expect(shareUrl).toContain("once=1");
  expect(shareUrl).not.toContain("7429");

  await page.getByText("Show QR code").click();
  await expect(page.getByLabel("QR code containing the complete private share link")).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download QR" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("zerodrop-private-link.png");

  expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({
    "zerodrop.transfer-history.enabled": "1",
  });
});

test("shows the same verification code on sender and receiver", async ({ browser }) => {
  const context = await browser.newContext();
  const sender = await context.newPage();
  const receiver = await context.newPage();
  await sender.goto("/");
  await sender.locator('input[type="file"]').setInputFiles([
    { name: "one.txt", mimeType: "text/plain", buffer: Buffer.from("one") },
    { name: "two.txt", mimeType: "text/plain", buffer: Buffer.from("two") },
    { name: "three.txt", mimeType: "text/plain", buffer: Buffer.from("three") },
  ]);
  await expect(sender.getByText("3 files selected")).toBeVisible();
  const shareUrl = (await sender.getByLabel("Private share link", { exact: true }).textContent())!;
  await receiver.goto(shareUrl);
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();
  await expect(sender.getByLabel("Device verification code")).toHaveText(/\d{3}-\d{3}/);
  const senderCode = await sender.getByLabel("Device verification code").textContent();
  await expect(receiver.getByLabel("Device verification code")).toHaveText(senderCode!);
  await context.close();
});

test("exposes the PWA manifest and privacy-safe diagnostics", async ({ page }) => {
  const manifest = await page.request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBe(true);
  expect(await manifest.json()).toMatchObject({ short_name: "ZeroDrop", display: "standalone" });

  await page.goto("/diagnostics");
  await page.getByRole("button", { name: "Run diagnostics" }).click();
  await expect(page.getByText("Candidate types", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("RTCPeerConnection")).toBeVisible();
  await expect(page.getByText("DataChannel", { exact: true })).toBeVisible();
  await expect(page.getByText(/192\.168\.|10\.\d+\.|candidate:/)).toHaveCount(0);
});

test("prepares bounded secure text and explicit screenshot paste", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "Text" }).click();
  await page.getByLabel("Secure text").fill("Phase A private note 🐯");
  await expect(page.getByText(/22 \/ 20,000 characters/)).toBeVisible();
  await page.getByRole("button", { name: "Encrypt & Share text" }).click();
  await expect(page.getByLabel("Private share link", { exact: true })).toContainText("/download/");

  await page.reload();
  await expect(page.getByText("Drop files here")).toBeVisible();
  await page.evaluate(() => {
    const bytes = Uint8Array.from(
      atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X8X7WQAAAABJRU5ErkJggg=="),
      (character) => character.charCodeAt(0),
    );
    const file = new File([bytes], "screenshot.png", { type: "image/png" });
    const pasteEvent = new Event("paste", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => file }],
      },
    });
    window.dispatchEvent(pasteEvent);
  });
  await expect(page.getByRole("img", { name: "Pasted clipboard preview" })).toBeVisible();
  await expect(page.getByText("image/png")).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove pasted image" })).toBeVisible();
});
