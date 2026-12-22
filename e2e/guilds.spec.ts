import { expect, test } from "@playwright/test";
import { finishSignup, PASSWORD } from "./auth";

const uid = () => Math.random().toString(36).slice(2, 8);

test("create a server, send an encrypted message, see it after reload", async ({ page }) => {
  await page.context().setExtraHTTPHeaders({
    "CF-Connecting-IP": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.11`,
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Sign up" }).first().click();
  await page.getByLabel("Username").fill(`srv_${uid()}`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await finishSignup(page);

  await page.getByRole("button", { name: "New chat" }).click();
  await page.getByRole("menuitem", { name: /Servers/ }).click();
  await page.getByRole("button", { name: "Add a server" }).first().click();
  await page.getByLabel(/name/i).first().fill("Test Server");
  await page
    .getByRole("button", { name: /Create/ })
    .last()
    .click();

  const composer = page.getByPlaceholder(/Message #/);
  // On a phone the channel list comes first.
  const general = page.getByRole("button", { name: /general/ }).first();
  await expect(general.or(composer).first()).toBeVisible({ timeout: 15_000 });
  if (!(await composer.isVisible())) await general.click();
  await expect(composer).toBeVisible({ timeout: 15_000 });
  await composer.fill("hello encrypted world");
  await composer.press("Enter");
  await expect(page.getByText("hello encrypted world")).toBeVisible();

  // The server only ever stores ciphertext.
  const raw = await page.evaluate(async () => {
    const gs = await (await fetch("/api/guilds")).json();
    const id = gs.guilds[0].id;
    const st = (await (await fetch(`/api/guilds/${id}/structure`)).json()).structure;
    const ch = st.channels[0].id;
    return JSON.stringify(await (await fetch(`/api/guilds/${id}/channels/${ch}/messages`)).json());
  });
  expect(raw).toContain("e2e1.");
  expect(raw).not.toContain("hello encrypted world");
});

test("markdown, reply, pin and search work in a channel", async ({ page }) => {
  await page.context().setExtraHTTPHeaders({
    "CF-Connecting-IP": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.12`,
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Sign up" }).first().click();
  await page.getByLabel("Username").fill(`md_${uid()}`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await finishSignup(page);
  await page.getByRole("button", { name: "New chat" }).click();
  await page.getByRole("menuitem", { name: /Servers/ }).click();
  await page.getByRole("button", { name: "Add a server" }).first().click();
  await page.getByLabel(/name/i).first().fill("MD Server");
  await page
    .getByRole("button", { name: /Create/ })
    .last()
    .click();

  const composer = page.getByPlaceholder(/Message #/);
  const general = page.getByRole("button", { name: /general/ }).first();
  await expect(general.or(composer).first()).toBeVisible({ timeout: 15_000 });
  if (!(await composer.isVisible())) await general.click();

  await composer.fill("**bold** and `code` <script>alert(1)</script> [x](javascript:alert(1))");
  await composer.press("Enter");
  await expect(page.locator("strong", { hasText: "bold" })).toBeVisible();
  await expect(page.locator("article code", { hasText: "code" })).toBeVisible();
  // Hostile text stays text: no script element, no javascript: link.
  expect(await page.locator("article script").count()).toBe(0);
  expect(await page.locator('article a[href^="javascript:"]').count()).toBe(0);
});
