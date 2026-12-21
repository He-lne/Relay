/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "correct-Horse-9-battery";
const uid = () => Math.random().toString(36).slice(2, 8);
// A fresh client address per sign-up keeps the per-IP register limit (10 / 15 min) out of the way.
const fakeIp = () =>
  `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const shot = (page: Page, name: string, project: string) =>
  page.screenshot({ path: `${process.env.BASELINE ? "e2e/baseline" : "test-results/shots"}/${project}-${name}.png` });

/** The page must never scroll sideways: that is the usual sign of a layout that does not mirror. */
const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

for (const locale of ["ar", "fr"] as const) {
  test.describe(`language: ${locale}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((l) => localStorage.setItem("relay.locale", l), locale);
    });

    test("sign-in screen is translated, mirrored and fits", async ({ page }, info) => {
      await page.goto("/");
      const html = page.locator("html");
      await expect(html).toHaveAttribute("lang", locale);
      await expect(html).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
      await expect(
        page.getByRole("button", { name: locale === "ar" ? "تسجيل الدخول" : "Se connecter" }).first(),
      ).toBeVisible();
      expect(await noOverflow(page)).toBe(true);
      await shot(page, `signin-${locale}`, info.project.name);
    });

    test("shell and settings fit after signing up", async ({ page, baseURL }, info) => {
      const reg = await page.request.post("/api/auth/register", {
        headers: { Origin: baseURL!, "CF-Connecting-IP": fakeIp() },
        data: { username: `${locale}_${uid()}`, password: PASSWORD, displayName: "Tester" },
      });
      expect(reg.ok()).toBeTruthy();
      await page.goto("/");
      const search = page.getByLabel(
        locale === "ar" ? "ابحث في المحادثات والأشخاص" : "Rechercher des conversations et des personnes",
      );
      await expect(search).toBeVisible();
      expect(await noOverflow(page)).toBe(true);
      await shot(page, `shell-${locale}`, info.project.name);

      await page
        .getByRole("button", { name: locale === "ar" ? "الإعدادات" : "Paramètres", exact: true })
        .first()
        .click();
      await expect(page.getByRole("dialog", { name: locale === "ar" ? "الإعدادات" : "Paramètres" })).toBeVisible();
      expect(await noOverflow(page)).toBe(true);
      await shot(page, `settings-${locale}`, info.project.name);
    });
  });
}

test("the language picker switches language and direction live", async ({ page, baseURL }) => {
  const reg = await page.request.post("/api/auth/register", {
    headers: { Origin: baseURL!, "CF-Connecting-IP": fakeIp() },
    data: { username: `pick_${uid()}`, password: PASSWORD, displayName: "Tester" },
  });
  expect(reg.ok()).toBeTruthy();
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: /Language & region/ }).click();
  await dialog.getByRole("radio", { name: "العربية" }).click();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByRole("dialog", { name: "الإعدادات" })).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
});
