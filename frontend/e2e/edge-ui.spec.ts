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
