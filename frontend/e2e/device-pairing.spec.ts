import { expect, test } from "@playwright/test";

test("pairs isolated device identities and freshly authenticates a later transfer", async ({ browser }) => {
  const laptopContext = await browser.newContext({ acceptDownloads: true });
  const phoneContext = await browser.newContext({ acceptDownloads: true });
  const laptop = await laptopContext.newPage();
  const phone = await phoneContext.newPage();

  await Promise.all([laptop.goto("/devices"), phone.goto("/devices")]);
  await expect(laptop.getByText("Identity ready")).toBeVisible();
  await expect(phone.getByText("Identity ready")).toBeVisible();
  await laptop.getByLabel("Device name").fill("My Laptop");
  await laptop.getByRole("button", { name: "Save name" }).click();
  await phone.getByLabel("Device name").fill("My Phone");
  await phone.getByRole("button", { name: "Save name" }).click();
  await expect(laptop.getByText("Device name updated locally.")).toBeVisible();
  await expect(phone.getByText("Device name updated locally.")).toBeVisible();

  await laptop.getByRole("button", { name: "Create pairing QR/code" }).click();
  const pairingCode = (await laptop.getByLabel("Pairing code").textContent())!;
  await phone.getByLabel("Pairing code").fill(pairingCode);
  await phone.getByRole("button", { name: "Join" }).click();

  await expect(laptop.getByLabel("Pairing verification code")).toHaveText(/\d{3}-\d{3}/, { timeout: 60_000 });
  const verificationCode = await laptop.getByLabel("Pairing verification code").textContent();
  await expect(phone.getByLabel("Pairing verification code")).toHaveText(verificationCode!);
  await laptop.getByRole("button", { name: "Matches" }).click();
  await phone.getByRole("button", { name: "Matches" }).click();
  await expect(laptop.getByText("Trusted pairing completed on both devices.")).toBeVisible();
  await expect(phone.getByText("Trusted pairing completed on both devices.")).toBeVisible();

  await laptop.getByRole("button", { name: "Close pairing" }).click();
  await phone.getByRole("button", { name: "Close pairing" }).click();
  await expect(laptop.getByRole("heading", { name: "My Phone" })).toBeVisible();
  await expect(phone.getByRole("heading", { name: "My Laptop" })).toBeVisible();

  await laptop.goto("/");
  await laptop.locator('input[type="file"]').setInputFiles({
    name: "paired-device.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("fresh trusted-device authentication\n"),
  });
  const shareUrl = (await laptop.getByLabel("Private share link", { exact: true }).textContent())!;
  await phone.goto(shareUrl);
  const downloadPromise = phone.waitForEvent("download");
  await laptop.getByRole("button", { name: "Encrypt & Share" }).click();

  await expect(laptop.getByText("Identity:").locator("..")).toContainText("Verified", { timeout: 60_000 });
  await expect(phone.getByText("Identity:").locator("..")).toContainText("Verified");
  await expect(phone.getByRole("dialog", { name: "Incoming transfer approval" })).toBeVisible();
  await phone.getByRole("button", { name: "Accept" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("paired-device.txt");
  await expect(laptop.getByText("Verified and Completed")).toBeVisible();
  await expect(phone.getByText("Verified and Completed")).toBeVisible();

  await laptopContext.close();
  await phoneContext.close();
});
