import { expect, test, type Page } from "@playwright/test";

const VALID_KEY = "A".repeat(43);

async function confirmAndAccept(sender: Page, receiver: Page): Promise<void> {
  await expect(sender.getByLabel("Device verification code")).toHaveText(/\d{3}-\d{3}/);
  await sender.getByRole("button", { name: "Matches" }).click();
  await receiver.getByRole("button", { name: "Matches" }).click();
  await receiver.getByRole("button", { name: "Accept" }).click();
}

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
  const shareUrl = (await sender.getByLabel("Private share link", { exact: true }).textContent())!;
  await receiver.goto(shareUrl);
  await expect(receiver.getByText("Waiting for sender")).toBeVisible();
  await receiver.reload();
  await expect(receiver.getByText("Waiting for sender")).toBeVisible();
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();
  await expect(sender.getByLabel("Device verification code")).toHaveText(/\d{3}-\d{3}/);

  await third.goto(shareUrl);
  await expect(third.getByText("ROOM_FULL")).toBeVisible();
  await thirdContext.close();

  const downloadPromise = receiver.waitForEvent("download");
  await confirmAndAccept(sender, receiver);
  await downloadPromise;
  await expect(sender.getByText("Completed")).toBeVisible();

  await senderContext.close();
  await receiverContext.close();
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
  const shareUrl = (await sender.getByLabel("Private share link", { exact: true }).textContent())!;
  await receiver.goto(shareUrl);
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();
  await expect(sender.getByLabel("Device verification code")).toHaveText(/\d{3}-\d{3}/);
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
  const shareUrl = (await sender.getByLabel("Private share link", { exact: true }).textContent())!;
  await receiver.goto(shareUrl);
  await expect(receiver.getByText("Waiting for sender")).toBeVisible();
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();
  await expect(sender.getByLabel("Device verification code")).toHaveText(/\d{3}-\d{3}/);
  await receiverContext.close();
  await expect(sender.getByText(/Receiver disconnected|Failed/)).toBeVisible();
  await senderContext.close();
});

test("cancels an active transfer cleanly on both peers", async ({ browser }) => {
  const senderContext = await browser.newContext();
  const receiverContext = await browser.newContext();
  const sender = await senderContext.newPage();
  const receiver = await receiverContext.newPage();

  await sender.goto("/");
  await sender.locator('input[type="file"]').setInputFiles({
    name: "cancel.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.alloc(32 * 1024 * 1024, 5),
  });
  const shareUrl = (await sender.getByLabel("Private share link", { exact: true }).textContent())!;
  await receiver.goto(shareUrl);
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();
  await confirmAndAccept(sender, receiver);
  await expect(sender.getByText("Sending")).toBeVisible();
  await sender.getByRole("button", { name: "Cancel transfer" }).click();

  await expect(sender.getByText("Transfer cancelled")).toBeVisible();
  await expect(receiver.getByText("Transfer cancelled")).toBeVisible();
  await expect(sender.getByText("TRANSFER_CANCELLED")).not.toBeVisible();
  await senderContext.close();
  await receiverContext.close();
});

test("reports a forced WebRTC connection failure", async ({ browser }) => {
  const senderContext = await browser.newContext();
  await senderContext.addInitScript(() => {
    const NativePeerConnection = globalThis.RTCPeerConnection;
    const nativeConnectionState = Object.getOwnPropertyDescriptor(
      NativePeerConnection.prototype,
      "connectionState",
    )?.get;
    class ForcedFailurePeerConnection extends NativePeerConnection {
      private forcedFailure = false;

      constructor(configuration?: RTCConfiguration) {
        super(configuration);
        Object.defineProperty(this, "connectionState", {
          configurable: true,
          get: () => this.forcedFailure
            ? "failed"
            : nativeConnectionState?.call(this) ?? "new",
        });
      }

      override async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
        await super.setRemoteDescription(description);
        this.forcedFailure = true;
        setTimeout(() => this.dispatchEvent(new Event("connectionstatechange")), 0);
      }
    }
    Object.defineProperty(globalThis, "RTCPeerConnection", { value: ForcedFailurePeerConnection });
  });
  const receiverContext = await browser.newContext();
  const sender = await senderContext.newPage();
  const receiver = await receiverContext.newPage();

  await sender.goto("/");
  await sender.locator('input[type="file"]').setInputFiles({
    name: "failure.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("forced failure"),
  });
  const shareUrl = (await sender.getByLabel("Private share link", { exact: true }).textContent())!;
  await receiver.goto(shareUrl);
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();

  await expect(sender.getByText("ICE_FAILED")).toBeVisible();
  await senderContext.close();
  await receiverContext.close();
});
