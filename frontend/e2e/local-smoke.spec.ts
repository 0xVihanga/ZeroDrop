import { expect, test } from "@playwright/test";

test("completes a same-context protocol-v2 smoke transfer", async ({ browser }) => {
  const context = await browser.newContext({ acceptDownloads: true });
  const sender = await context.newPage();
  const receiver = await context.newPage();
  const original = Buffer.from("ZeroDrop protocol v2 local smoke\n");

  await sender.goto("/");
  await sender.locator('input[type="file"]').setInputFiles({
    name: "local-smoke.txt",
    mimeType: "text/plain",
    buffer: original,
  });
  const shareUrl = (await sender.getByLabel("Private share link", { exact: true }).textContent())!;
  await receiver.goto(shareUrl);
  await expect(receiver.getByText("Waiting for sender")).toBeVisible();
  const downloadPromise = receiver.waitForEvent("download");
  await sender.getByRole("button", { name: "Encrypt & Share" }).click();
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));

  expect(Buffer.concat(chunks)).toEqual(original);
  await expect(sender.getByText("Verified and Completed")).toBeVisible();
  await expect(receiver.getByText("Verified and Completed")).toBeVisible();
  await context.close();
});
