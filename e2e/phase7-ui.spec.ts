/// <reference lib="dom" />
import { expect, test, type Locator, type Page } from "@playwright/test";
import { finishSignup, PASSWORD } from "./auth";
import { auditSurface, fakeIp, focusStaysInside } from "./a11y";
import { en } from "../src/i18n/en";
import ar from "../src/i18n/ar";
import fr from "../src/i18n/fr";
import appEn from "../src/i18n/appearance/en";
import appAr from "../src/i18n/appearance/ar";
import appFr from "../src/i18n/appearance/fr";
import socEn from "../src/i18n/social/en";
import socAr from "../src/i18n/social/ar";
import socFr from "../src/i18n/social/fr";
import shEn from "../src/i18n/guilds/shell.en";
import shAr from "../src/i18n/guilds/shell.ar";
import shFr from "../src/i18n/guilds/shell.fr";
import tabEn from "../src/i18n/tabs/en";
import tabAr from "../src/i18n/tabs/ar";
import tabFr from "../src/i18n/tabs/fr";
import setEn from "../src/i18n/settings/en";
import setAr from "../src/i18n/settings/ar";
import setFr from "../src/i18n/settings/fr";

type Locale = "en" | "ar" | "fr";
const dicts: Record<Locale, Record<string, string>> = {
  en: { ...en, ...appEn, ...socEn, ...shEn, ...setEn, ...tabEn },
  ar: { ...ar, ...appAr, ...socAr, ...shAr, ...setAr, ...tabAr },
  fr: { ...fr, ...appFr, ...socFr, ...shFr, ...setFr, ...tabFr },
};
const tr = (l: Locale, key: string, vars: Record<string, string> = {}) =>
  (dicts[l][key] ?? `MISSING:${key}`).replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const uid = () => Math.random().toString(36).slice(2, 8);

const noPageOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

/** Signs up in English (one unique client address per test), creates a server, then reloads in `locale`. */
async function setup(page: Page, locale: Locale, withServer: boolean) {
  await page.context().setExtraHTTPHeaders({ "CF-Connecting-IP": fakeIp() });
  await page.goto("/");
  await page.getByRole("button", { name: "Sign up" }).first().click();
  await page.getByLabel("Username").fill(`p7_${uid()}`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await finishSignup(page);
  await expect(page.getByLabel("Search chats and people")).toBeVisible();
  if (withServer) {
    await page.getByRole("button", { name: "Servers", exact: true }).click();
    await page.getByRole("button", { name: "Add a server" }).first().click();
    await page.getByLabel(/name/i).first().fill("Test Server");
    await page
      .getByRole("button", { name: /Create/ })
      .last()
      .click();
    await expect(
      page
        .getByRole("button", { name: /general/ })
        .first()
        .or(page.getByPlaceholder(/Message #/))
        .first(),
    ).toBeVisible({
      timeout: 15_000,
    });
  }
  // A profile with something in every field the card shows.
  const origin = new URL(page.url()).origin;
  const res = await page.request.patch("/api/account", {
    headers: { Origin: origin },
    data: {
      pronouns: "she/her",
      statusText: "Heads down",
      statusEmoji: "🎮",
      statusExpiresAt: Date.now() + 3_600_000,
      bannerColor: "#7c3aed",
      profileAccent: "#f59e0b",
      bio: "Hello **there**",
    },
  });
  expect(res.ok()).toBeTruthy();
  await page.addInitScript((l) => localStorage.setItem("relay.locale", l), locale);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
  await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
}

/** On a phone the section list and a section are separate screens: go back to the list first. */
async function gotoSection(dialog: Locator, l: Locale, section: string) {
  const btn = dialog.getByRole("button", { name: new RegExp(`^${esc(tr(l, `settings.section.${section}`))}`) }).first();
  if (!(await btn.isVisible())) await dialog.getByRole("button", { name: tr(l, "settings.backTo") }).click();
  await btn.click();
}

async function openSettings(page: Page, l: Locale, section: "profile" | "appearance" | "notifications") {
  const opener = page.getByRole("button", { name: tr(l, "settings.title"), exact: true }).first();
  await opener.click();
  const dialog = page.getByRole("dialog", { name: tr(l, "settings.title") });
  await expect(dialog).toBeVisible();
  await gotoSection(dialog, l, section);
  return { dialog, opener };
}

async function expectClean(label: string, scope: Locator) {
  const issues = await auditSurface(scope);
  expect(issues, `${label}\n${issues.join("\n")}`).toEqual([]);
}

/** Escape closes the dialog and keyboard focus goes back to the control that opened it. */
async function escapeReturnsFocus(page: Page, dialog: Locator, opener: Locator) {
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
}

for (const locale of ["en", "ar", "fr"] as const) {
  test.describe(`phase 7 settings surfaces (${locale})`, () => {
    test("theme builder, profile editor and notifications are usable and accessible", async ({ page }, info) => {
      test.setTimeout(120_000);
      await setup(page, locale, false);

      // ----- Appearance: accessibility options and the theme builder -----
      const { dialog, opener } = await openSettings(page, locale, "appearance");
      expect(await focusStaysInside(page, dialog, 12)).toBe(true);
      const builderTitle = tr(locale, "appearance.builder.title");
      await dialog.locator("summary").filter({ hasText: builderTitle }).click();
      const builder = dialog.getByTestId("theme-builder");
      await expect(builder).toBeVisible();
      await expectClean(`theme builder ${locale}`, builder);

      // Colour fields have names, a bad hex is flagged, a low-contrast pair blocks Apply and says why.
      const accentHex = builder.getByLabel(tr(locale, "appearance.token.accent"), { exact: true }).nth(1);
      await accentHex.fill("#zzz");
      await expect(accentHex).toHaveAttribute("aria-invalid", "true");
      await accentHex.fill("#4f46e5");
      const text = builder.getByLabel(tr(locale, "appearance.token.text"), { exact: true }).nth(1);
      await text.fill("#f4f4f5");
      await expect(builder.getByTestId("contrast")).toContainText(tr(locale, "appearance.contrastError"));
      await expect(builder.getByRole("button", { name: tr(locale, "appearance.apply") })).toBeDisabled();
      await text.fill("#18181b");
      await expect(builder.getByRole("button", { name: tr(locale, "appearance.apply") })).toBeEnabled();
      // Save a preset: it is announced, then removing it is announced too.
      await builder.getByLabel(tr(locale, "appearance.name"), { exact: false }).first().fill("Mine");
      await builder.getByRole("button", { name: tr(locale, "appearance.savePreset") }).click();
      await expect(builder.getByTestId("say")).toContainText("Mine");
      await expectClean(`theme builder with preset ${locale}`, builder);
      expect(await noPageOverflow(page)).toBe(true);
      await page.screenshot({ path: `test-results/shots/${info.project.name}-theme-${locale}.png` });

      // ----- Profile: status editor, banner, accent -----
      await gotoSection(dialog, locale, "profile");
      const statusGroup = dialog.getByRole("group", { name: tr(locale, "social.profile.status"), exact: true });
      await expect(statusGroup).toBeVisible();
      await expectClean(`profile tab ${locale}`, dialog.locator("form").first());
      await statusGroup.getByLabel(tr(locale, "social.profile.statusText")).fill("In a meeting");
      await statusGroup.getByRole("button", { name: "💻" }).click();
      await expect(statusGroup.getByRole("button", { name: "💻" })).toHaveAttribute("aria-pressed", "true");
      const accent = dialog.getByLabel(tr(locale, "social.profile.hex", { name: tr(locale, "social.profile.accent") }));
      await accent.fill("#12");
      await expect(dialog.getByRole("alert").filter({ hasText: tr(locale, "social.profile.hexBad") })).toBeVisible();
      await accent.fill("#4f46e5");
      // The banner is picked from live presets or a colour picker; a solid colour shows straight away.
      await dialog.getByLabel(tr(locale, "social.profile.bannerSolid"), { exact: true }).first().fill("#0e7490");
      await expect(dialog.getByTestId("profile-banner")).toHaveCSS("background-color", "rgb(14, 116, 144)");
      await dialog.getByRole("button", { name: tr(locale, "tab.profile.save") }).click();
      await expect(dialog.getByText(tr(locale, "tab.profile.saved"))).toBeVisible();
      expect(await noPageOverflow(page)).toBe(true);
      await page.screenshot({ path: `test-results/shots/${info.project.name}-profile-${locale}.png` });

      // ----- Notifications: quiet hours, levels, volume -----
      await gotoSection(dialog, locale, "notifications");
      const quiet = dialog.getByRole("switch", { name: tr(locale, "settings.notifyQuiet.label"), exact: true });
      if ((await quiet.getAttribute("aria-checked")) !== "true") await quiet.click();
      await expect(dialog.getByRole("group", { name: tr(locale, "settings.notifyQuietDays.label") })).toBeVisible();
      const global = dialog
        .locator("section")
        .filter({ hasText: tr(locale, "social.notify.globalTitle") })
        .first();
      await expectClean(`global notifications ${locale}`, global);
      const mentions = dialog.getByRole("radio", { name: tr(locale, "social.notify.level.mentions") }).first();
      await mentions.check();
      await expect(mentions).toBeChecked();
      expect(await noPageOverflow(page)).toBe(true);
      await page.screenshot({ path: `test-results/shots/${info.project.name}-notify-global-${locale}.png` });

      // Trap held across tabs; Escape closes and focus returns to Settings.
      expect(await focusStaysInside(page, dialog, 30)).toBe(true);
      // On a phone the first Escape steps back from the section to the list.
      if (info.project.name.startsWith("phone")) await page.keyboard.press("Escape");
      await escapeReturnsFocus(page, dialog, opener);
    });
  });

  test.describe(`phase 7 server dialogs (${locale})`, () => {
    test("profile card, nickname and notification dialogs", async ({ page }, info) => {
      test.setTimeout(120_000);
      await setup(page, locale, true);
      // The reload returned to the chat list: go back into the server (in this language).
      await page.getByRole("button", { name: tr(locale, "sidebar.menu.servers"), exact: true }).click();
      const serverMenu = page.getByRole("button", {
        name: tr(locale, "guild.shell.serverMenu", { name: "Test Server" }),
      });
      if (!(await serverMenu.isVisible({ timeout: 3000 }).catch(() => false)))
        await page
          .getByRole("button", { name: /Test Server/ })
          .first()
          .click();
      await expect(serverMenu).toBeVisible({ timeout: 15_000 });

      // ----- Notification dialog (server menu) -----
      await serverMenu.click();
      await page.getByRole("menuitem", { name: tr(locale, "social.notify.menu") }).click();
      const notify = page.getByRole("dialog", {
        name: tr(locale, "social.notify.titleServer", { name: "Test Server" }),
      });
      await expect(notify).toBeVisible();
      await expectClean(`notify dialog ${locale}`, notify);
      await notify.getByRole("radio", { name: tr(locale, "social.notify.level.nothing") }).check();
      await notify.getByRole("button", { name: tr(locale, "social.notify.mute60") }).click();
      await expect(notify.getByRole("status")).not.toHaveText(tr(locale, "social.notify.notMuted"));
      expect(await focusStaysInside(page, notify, 20)).toBe(true);
      await page.screenshot({ path: `test-results/shots/${info.project.name}-notify-dialog-${locale}.png` });
      await page.keyboard.press("Escape");
      await expect(notify).toBeHidden();
      await expect(serverMenu).toBeFocused();

      // ----- Nickname dialog -----
      await serverMenu.click();
      await page.getByRole("menuitem", { name: tr(locale, "social.nick.menu") }).click();
      const nick = page.getByRole("dialog", { name: tr(locale, "social.nick.titleSelf") });
      await expect(nick).toBeVisible();
      await expectClean(`nickname dialog ${locale}`, nick);
      const input = nick.getByLabel(tr(locale, "social.nick.label"));
      await expect(input).toBeFocused();
      await input.fill("Capitano");
      expect(await focusStaysInside(page, nick, 10)).toBe(true);
      await page.screenshot({ path: `test-results/shots/${info.project.name}-nickname-${locale}.png` });
      await input.press("Enter");
      await expect(nick).toBeHidden();

      // ----- Profile card (member panel) -----
      await page
        .getByRole("button", { name: tr(locale, "guild.shell.members"), exact: true })
        .first()
        .click();
      const row = page.getByRole("button", { name: /Capitano/ }).first();
      await expect(row).toBeVisible({ timeout: 10_000 });
      await row.click();
      const card = page.getByRole("dialog", { name: tr(locale, "social.card.label", { name: "Capitano" }) });
      await expect(card).toBeVisible();
      await expect(card.getByTestId("profile-status")).toContainText("Heads down");
      await expect(card.getByTestId("profile-pronouns")).toHaveText("she/her");
      await expect(card.getByText(tr(locale, "social.card.loading"))).toBeHidden({ timeout: 10_000 });
      await expectClean(`profile card ${locale}`, card);
      expect(await noPageOverflow(page)).toBe(true);
      // Mirrored: the close button sits at the inline end of the card.
      const cb = await card.getByRole("button", { name: tr(locale, "social.card.close") }).boundingBox();
      const cardBox = await card.boundingBox();
      expect(cb && cardBox).toBeTruthy();
      const rtl = locale === "ar";
      if (cb && cardBox) {
        const mid = cardBox.x + cardBox.width / 2;
        expect(cb.x + cb.width / 2 > mid).toBe(!rtl);
      }
      expect(await focusStaysInside(page, card, 6)).toBe(true);
      await page.screenshot({ path: `test-results/shots/${info.project.name}-card-${locale}.png` });
      await escapeReturnsFocus(page, card, row);
    });
  });
}
