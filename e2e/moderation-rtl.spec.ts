/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";
import { auditSurface, fakeIp } from "./a11y";
import { finishSignup, PASSWORD } from "./auth";

/**
 * A moderation dialog in Arabic (right to left) with a very long, unbroken message: nothing may scroll sideways and
 * the dialog must stay accessible. Runs in every project (desktop and phone widths, light and dark).
 */
const uid = () => Math.random().toString(36).slice(2, 8);
const composerOf = (p: Page) => p.getByRole("combobox", { name: "Message #general" });
const LONG = "x".repeat(180) + "-end";

async function showChannel(p: Page) {
  const composer = composerOf(p);
  const general = p.getByRole("button", { name: /general/ }).first();
  await expect(general.or(composer).first()).toBeVisible({ timeout: 20_000 });
  if (!(await composer.isVisible())) await general.click();
  await expect(composer).toBeVisible({ timeout: 20_000 });
}

test("an Arabic moderation dialog mirrors and a long message never overflows it", async ({ page }) => {
  test.setTimeout(120_000);
  await page.context().setExtraHTTPHeaders({ "CF-Connecting-IP": fakeIp() });
  await page.goto("/");
  await page.getByRole("button", { name: "Sign up" }).first().click();
  await page.getByLabel("Username").fill(`rtl_${uid()}`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await finishSignup(page);
  await expect(page.getByLabel("Search chats and people")).toBeVisible();

  await page.getByRole("button", { name: "New chat" }).click();
  await page.getByRole("menuitem", { name: /Servers/ }).click();
  await page.getByRole("button", { name: "Add a server" }).first().click();
  await page.getByLabel(/name/i).first().fill("RTL Server");
  await page
    .getByRole("button", { name: /Create/ })
    .last()
    .click();
  await showChannel(page);
  const composer = composerOf(page);
  await composer.fill(LONG);
  await composer.press("Enter");
  await expect(page.locator("article", { hasText: LONG })).toBeVisible();

  // Switch to Arabic in place: the channel stays open, only the strings and direction change.
  await page.evaluate(() => localStorage.setItem("relay.locale", "ar"));
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  // Reloading returns to the chat list: reopen the server through the Arabic menu.
  await page.getByRole("button", { name: "محادثة جديدة" }).click();
  await page.getByRole("menuitem", { name: /الخوادم/ }).click();
  const open = page.getByRole("button", { name: "حذف عدة رسائل" });
  const general = page.getByRole("button", { name: /general/ }).first();
  await expect(general.or(open).first()).toBeVisible({ timeout: 20_000 });
  if (!(await open.isVisible())) await general.click();
  await expect(open).toBeVisible({ timeout: 20_000 });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "حذف عدة رسائل" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/^x{30}/)).toBeVisible();

  const fits = await dialog.evaluate((el) => {
    const scroller = [el, ...el.querySelectorAll<HTMLElement>("*")].filter(
      (n) => !n.matches(".sr-only") && n.scrollWidth > n.clientWidth + 1,
    );
    return scroller.map((n) => n.tagName + "." + n.className.toString().slice(0, 40));
  });
  expect(fits).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(
    true,
  );
  expect(await auditSurface(dialog)).toEqual([]);
});
