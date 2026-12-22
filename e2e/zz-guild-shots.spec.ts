import { expect, test, type Page } from "@playwright/test";
import { finishSignup, PASSWORD } from "./auth";
const uid = () => Math.random().toString(36).slice(2, 8);
for (const loc of ["en", "ar"] as const) {
  test(`shots ${loc}`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await page.addInitScript((l) => localStorage.setItem("relay.locale", l), loc);
    const out = (n: string) =>
      page.screenshot({
        path: `/tmp/claude-1000/-home-anas-Anas-Claude/ffd497cd-8641-403b-a83a-5690d3a931d7/scratchpad/shots/${info.project.name}-${loc}-${n}.png`,
      });
    await page.goto("/");
    await page
      .locator("button")
      .filter({ hasText: /Sign up|إنشاء حساب|حساب/ })
      .first()
      .click();
    await page.locator("input").first().fill(`srv_${uid()}`);
    await page.locator('input[type="password"]').first().fill(PASSWORD);
    await page.locator("form button[type=submit], button[type=submit]").first().click();
    await page.getByRole("checkbox").check();
    await page
      .locator("button.bg-accent, button[type=submit], button")
      .filter({ hasText: /Continue|متابعة/ })
      .first()
      .click();
    await page.getByRole("button", { name: /New chat|محادثة جديدة/ }).click();
    await page
      .getByRole("menuitem")
      .filter({ hasText: /Servers|الخوادم|خوادم/ })
      .click();
    await page
      .locator('button[aria-label*="Add a server"], button[aria-label="Add a server"]')
      .first()
      .or(page.getByRole("button", { name: /Create a server|إنشاء/ }).first())
      .click()
      .catch(() => {});
    await page.waitForTimeout(500);
    await out("0-welcome");
    await page
      .locator("[role=dialog] input, dialog input")
      .first()
      .fill("Test Server")
      .catch(() => {});
    await out("1-create");
    await page.getByRole("dialog").getByRole("button").last().click();
    await page.waitForTimeout(2500);
    await out("2-shell");
    const phone = (page.viewportSize()?.width ?? 1000) < 700;
    const composer = page.locator("textarea").first();
    if (!(await composer.isVisible()))
      await page
        .locator("aside button")
        .filter({ hasText: /general/ })
        .first()
        .click();
    await composer.fill("hello encrypted world");
    await composer.press("Enter");
    await page.waitForTimeout(500);
    await composer.fill("second message with a longer body to check wrapping across the width of the pane");
    await composer.press("Enter");
    await page.waitForTimeout(1000);
    await out("3-channel");
    if (phone)
      await page
        .getByRole("button", { name: /Back|رجوع|عودة/ })
        .first()
        .click()
        .catch(() => {});
    await page
      .getByRole("button", { name: /Members|الأعضاء/ })
      .first()
      .click();
    await page.waitForTimeout(800);
    await out("4-members");
    await page
      .getByRole("button", { name: /Close members|إغلاق/ })
      .first()
      .click()
      .catch(() => {});
    await page.locator("button[aria-haspopup=menu]").first().click();
    await page.waitForTimeout(300);
    await out("5-servermenu");
    await page.getByRole("menuitem").nth(0).click();
    await page.waitForTimeout(1500);
    await out("6-invite");
    await page.keyboard.press("Escape");
    await page.locator("button[aria-haspopup=menu]").first().click();
    await page.getByRole("menuitem").nth(1).click();
    await page.waitForTimeout(1500);
    await out("7-settings");
    const tabs = page.getByRole("tab");
    await tabs.nth(1).click();
    await page.waitForTimeout(800);
    await out("8-roles");
  });
}
