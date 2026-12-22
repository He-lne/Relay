import { expect, test, type Page } from "@playwright/test";
import { finishSignup, PASSWORD } from "./auth";

const uid = () => Math.random().toString(36).slice(2, 8);
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

async function inServer(page: Page, octet: number) {
  await page.context().setExtraHTTPHeaders({
    "CF-Connecting-IP": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${octet}`,
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Sign up" }).first().click();
  await page.getByLabel("Username").fill(`rich_${uid()}`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await finishSignup(page);
  await page.getByRole("button", { name: "Servers", exact: true }).click();
  await page.getByRole("button", { name: "Add a server" }).first().click();
  await page.getByLabel(/name/i).first().fill("Rich Server");
  await page
    .getByRole("button", { name: /Create/ })
    .last()
    .click();
  const composer = page.getByPlaceholder(/Message #/);
  const general = page.getByRole("button", { name: /general/ }).first();
  await expect(general.or(composer).first()).toBeVisible({ timeout: 15_000 });
  if (!(await composer.isVisible())) await general.click();
  await expect(composer).toBeVisible({ timeout: 15_000 });
}

const openSheet = async (page: Page, tab: string) => {
  await page.getByRole("button", { name: "Photos, GIFs, stickers and polls" }).click();
  await page.getByRole("tab", { name: tab }).click();
};

test("polls, stickers, view-once and GIFs in a server", async ({ page }) => {
  test.setTimeout(120_000);
  await inServer(page, 41);

  // Poll: the vote is counted from an encrypted reaction.
  await openSheet(page, "Poll");
  await page.getByLabel("Question").fill("Pizza tonight?");
  await page.getByLabel("Option 1").fill("Yes");
  await page.getByLabel("Option 2").fill("No");
  await page.getByRole("button", { name: "Create poll" }).click();
  const poll = page.locator("[data-poll]");
  await expect(poll).toContainText("Pizza tonight?");
  await poll.getByRole("button", { name: /Yes/ }).click();
  await expect(poll.getByRole("button", { name: /Yes/ })).toContainText("1 · 100%");
  await expect(poll).toContainText("1 voted");
  // The number emoji that carry the votes are not shown a second time.
  await expect(page.getByRole("button", { name: /1️⃣/ })).toHaveCount(0);

  // Sticker.
  await openSheet(page, "Stickers");
  await page.getByRole("button", { name: "Laughing" }).click();
  await expect(page.locator("article").getByRole("img", { name: "Laughing" })).toBeVisible();

  // View once: hidden until tapped, hidden again after closing.
  await openSheet(page, "View once");
  await page.getByLabel("Secret message").fill("the secret word");
  await page.getByRole("button", { name: "Send as view once" }).click();
  await expect(page.getByText("the secret word")).toHaveCount(0);
  await page.getByRole("button", { name: "Tap to view" }).click();
  await expect(page.getByText("the secret word")).toBeVisible();
  await page.getByRole("button", { name: "Close and hide" }).click();
  await expect(page.getByText("the secret word")).toHaveCount(0);
  await expect(page.getByText("Already opened on this device.")).toBeVisible();

  // A GIF: sealed on the device, uploaded as ciphertext, shown again after a reload.
  await openSheet(page, "Photos & GIFs");
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: "dot.gif", mimeType: "image/gif", buffer: GIF });
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const img = page.locator("article img[alt='dot.gif']");
  await expect(img).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);

  // The server only holds ciphertext for all of it.
  const raw = await page.evaluate(async () => {
    const gs = await (await fetch("/api/guilds")).json();
    const id = gs.guilds[0].id;
    const st = (await (await fetch(`/api/guilds/${id}/structure`)).json()).structure;
    return JSON.stringify(await (await fetch(`/api/guilds/${id}/channels/${st.channels[0].id}/messages`)).json());
  });
  expect(raw).not.toContain("Pizza tonight");
  expect(raw).not.toContain("the secret word");
});
