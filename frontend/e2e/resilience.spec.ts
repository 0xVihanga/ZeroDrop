import { expect, test } from "@playwright/test";

const VALID_KEY = "A".repeat(43);

test("shows clear invalid room and key errors", async ({ page }) => {
  await page.goto(`/download/bad.room#${VALID_KEY}`);
  await expect(page.getByText("This share link is invalid")).toBeVisible();
  await expect(page.getByText(/unsupported characters/)).toBeVisible();

  await page.goto("/download/11111111-2222-4333-8444-555555555555#malformed!");
  await expect(page.getByText("This share link is invalid")).toBeVisible();
  await expect(page.getByText(/not valid Base64URL/)).toBeVisible();
});

test("refreshes safely while waiting and rejects a third peer", async ({ browser }) => {
  const senderContext = await browser.newContext({ acceptDownloads: true });
  const receiverContext = await browser.newContext({ acceptDownloads: true });
  const thirdContext = await browser.newContext();
  const sender = await senderContext.newPage();
  const receiver = await receiverContext.newPage();
  const third = await thirdContext.newPage();
  const original = Buffer.from("refresh and room capacity\n");

  await sender.goto("/");
  await sender.locator('input[type="file"]').setInputFiles({ name: "refresh.txt", mimeType: "text/plain", buffer: original });
  const shareUrl = (await sender.locator(".font-mono").textContent())!;
  await receiver.goto(shareUrl);
  await expect(receiver.getByText("Waiting for sender")).toBeVisible();
  await receiver.reload();
  await expect(receiver.getByText("Waiting for sender")).toBeVisible();

  const downloadPromise = receiver.waitForEvent("download");
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();
  await downloadPromise;
  await expect(sender.getByText("Completed")).toBeVisible();

  await third.goto(shareUrl);
  await expect(third.getByText("ROOM_FULL")).toBeVisible();

  await senderContext.close();
  await receiverContext.close();
  await thirdContext.close();
});

test("reports a sender disconnect before transfer", async ({ browser }) => {
  const senderContext = await browser.newContext();
  const receiverContext = await browser.newContext();
  const sender = await senderContext.newPage();
  const receiver = await receiverContext.newPage();

  await sender.goto("/");
  await sender.locator('input[type="file"]').setInputFiles({
    name: "disconnect.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.alloc(8 * 1024 * 1024, 7),
  });
  const shareUrl = (await sender.locator(".font-mono").textContent())!;
  await receiver.goto(shareUrl);
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();
  await expect(sender.getByText(/Sending|Preparing and encrypting/)).toBeVisible();
  await senderContext.close();
  await expect(receiver.getByText(/Sender disconnected|Failed/)).toBeVisible();
  await receiverContext.close();
});

test("reports a receiver disconnect before transfer", async ({ browser }) => {
  const senderContext = await browser.newContext();
  const receiverContext = await browser.newContext();
  const sender = await senderContext.newPage();
  const receiver = await receiverContext.newPage();

  await sender.goto("/");
  await sender.locator('input[type="file"]').setInputFiles({
    name: "disconnect.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.alloc(8 * 1024 * 1024, 9),
  });
  const shareUrl = (await sender.locator(".font-mono").textContent())!;
  await receiver.goto(shareUrl);
  await expect(receiver.getByText("Waiting for sender")).toBeVisible();
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();
  await receiverContext.close();
  await expect(sender.getByText(/Receiver disconnected|Failed/)).toBeVisible();
  await senderContext.close();
});
