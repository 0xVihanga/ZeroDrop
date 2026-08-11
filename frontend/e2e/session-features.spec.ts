import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ timeout: 120_000 });

async function confirmIdentity(sender: Page, receiver: Page): Promise<void> {
  await expect(sender.getByLabel("Device verification code")).toHaveText(/\d{3}-\d{3}/);
  const code = await sender.getByLabel("Device verification code").textContent();
  await expect(receiver.getByLabel("Device verification code")).toHaveText(code!);
  await sender.getByRole("button", { name: "Matches" }).click();
  await receiver.getByRole("button", { name: "Matches" }).click();
}

async function ensureHydrated(page: Page): Promise<void> {
  const palette = page.getByRole("button", { name: "Open command palette" });
  await expect(palette).toBeVisible();
  await expect(palette).toHaveAttribute("data-command-palette-ready", "true");
  await page.keyboard.press("Control+K");
  await expect(page.getByRole("dialog", { name: "ZeroDrop command palette" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "ZeroDrop command palette" })).toBeHidden();
}

test("uses the command palette and Privacy Mode without bypassing share settings", async ({ page }) => {
  await page.goto("/");
  await ensureHydrated(page);
  await page.keyboard.press("Control+K");
  await expect(page.getByRole("dialog", { name: "ZeroDrop command palette" })).toBeVisible();
  await page.getByLabel("Search commands").fill("privacy");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Privacy Mode: ON", { exact: true })).toBeVisible();
});

test("sends an expiring private one-time secret with explicit approval and reveal", async ({ browser }) => {
  const senderContext = await browser.newContext();
  const receiverContext = await browser.newContext();
  const sender = await senderContext.newPage();
  const receiver = await receiverContext.newPage();
  await sender.goto("/");
  await ensureHydrated(sender);
  await sender.getByRole("checkbox", { name: "Privacy Mode: OFF" }).check();
  await sender.getByRole("tab", { name: "Secret" }).click();
  await sender.getByLabel("Send one-time secret").fill("recovery-code-4815");
  await sender.getByRole("button", { name: "Encrypt & Send secret" }).click();
  const shareUrl = (await sender.getByLabel("Private share link", { exact: true }).textContent())!;
  expect(shareUrl).toContain("privacy=1");
  expect(shareUrl).toContain("once=1");
  expect(shareUrl).toContain("expires=");
  await receiver.goto(shareUrl);
  await confirmIdentity(sender, receiver);
  await expect(receiver.getByRole("dialog", { name: "Incoming transfer approval" })).toContainText("Incoming secret");
  await expect(receiver.getByRole("dialog", { name: "Incoming transfer approval" })).not.toContainText("one-time-secret.txt");
  await receiver.getByRole("button", { name: "Accept" }).click();
  await expect(receiver.getByText("The secret is hidden.")).toBeVisible();
  await receiver.getByRole("button", { name: "Reveal once" }).click();
  await expect(receiver.getByText("recovery-code-4815")).toBeVisible();
  await senderContext.close();
  await receiverContext.close();
});

test("delivers encrypted chat while a transfer is awaiting approval", async ({ browser }) => {
  const senderContext = await browser.newContext({ acceptDownloads: true });
  const receiverContext = await browser.newContext({ acceptDownloads: true });
  const sender = await senderContext.newPage();
  const receiver = await receiverContext.newPage();
  await sender.goto("/");
  await ensureHydrated(sender);
  await sender.locator('input[type="file"]').setInputFiles({ name: "chat-active.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(128 * 1024, 7) });
  const shareUrl = (await sender.getByLabel("Private share link", { exact: true }).textContent())!;
  await receiver.goto(shareUrl);
  const downloadPromise = receiver.waitForEvent("download");
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();
  await confirmIdentity(sender, receiver);
  await sender.getByRole("textbox", { name: "Chat message" }).fill("control lane remains responsive");
  await sender.getByRole("button", { name: "Send chat message" }).click();
  await expect(receiver.getByText("control lane remains responsive")).toBeVisible();
  await expect(sender.getByRole("region", { name: "Temporary secure chat" })).toContainText("delivered");
  await receiver.getByRole("button", { name: "Accept" }).click();
  await downloadPromise;
  await senderContext.close();
  await receiverContext.close();
});
