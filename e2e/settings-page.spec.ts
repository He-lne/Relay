import { expect, test, type Page } from "@playwright/test";
import { finishSignup, PASSWORD } from "./auth";
import { readFile } from "node:fs/promises";
import ar from "../src/i18n/ar";
import settingsAr from "../src/i18n/settings/ar";

const uid = () => Math.random().toString(36).slice(2, 8);

async function openAllSettings(page: Page) {
  // Sign-ups are rate limited per address: give each test its own.
  await page.setExtraHTTPHeaders({
    "CF-Connecting-IP": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.9`,
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Sign up" }).first().click();
  await page.getByLabel("Username").fill(`set_${uid()}`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await finishSignup(page);
  await expect(page.getByLabel("Search chats and people")).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  await page
    .getByRole("dialog", { name: "Settings" })
    .getByRole("button", { name: /^All settings/ })
    .click();
  await expect(page.getByTestId("all-settings")).toBeVisible();
}

test("search, change, reset and export in the generated settings page", async ({ page }, info) => {
  await openAllSettings(page);
  const root = page.getByTestId("all-settings");
  const count = root.getByTestId("count");

  // The page and its strings are real, translated text (not raw keys).
  await expect(root.getByRole("heading", { name: "Appearance" })).toBeVisible();
  await expect(root.getByText(/settings\.\w+\.label/)).toHaveCount(0);

  // Search by synonym (not in the label).
  const search = root.getByLabel("Search settings");
  await search.fill("night");
  await expect(root.getByRole("group", { name: /^Theme/ })).toBeVisible();
  await search.fill("zzzzqq");
  await expect(root.getByText("No setting matches. Try another word.")).toBeVisible();
  await search.fill("sounds");
  await expect(root.getByRole("group", { name: /^Sounds/ })).toBeVisible();

  // Change: switch Sounds off; it is marked modified and announced.
  const sounds = root.getByRole("switch", { name: "Sounds", exact: true });
  await expect(sounds).toHaveAttribute("aria-checked", "true");
  await sounds.click();
  await expect(sounds).toHaveAttribute("aria-checked", "false");
  await expect(root.getByTestId("say")).toHaveText("Saved.");
  const row = root.getByRole("group", { name: /^Sounds/ });
  await expect(row.getByText("Modified")).toBeVisible();

  // The "modified only" filter shows exactly this one.
  await search.fill("");
  await root.getByLabel("Modified only").check();
  await expect(count).toHaveText("1 setting");

  // Export contains the changed key.
  await root.locator("summary", { hasText: "Export and import" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    root.getByRole("button", { name: "Export" }).click(),
  ]);
  const file = JSON.parse(await readFile((await download.path())!, "utf8"));
  expect(file).toMatchObject({ format: "relay-settings", scope: "user", values: { sounds: false } });
  await expect(root.getByTestId("say")).toHaveText("Exported 1 settings.");

  // Import rejects a file with an unknown key and changes nothing.
  await root.getByTestId("import-file").setInputFiles({
    name: "bad.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "relay-settings", version: 1, scope: "user", values: { nope: 1 } })),
  });
  await expect(root.getByText("Import rejected. Nothing was changed.")).toBeVisible();
  await expect(root.getByRole("alert")).toContainText("nope");

  // Reset the one option.
  await root.getByRole("button", { name: "Reset Sounds to default" }).click();
  await expect(root.getByText("Nothing changed yet. Everything is at its default.")).toBeVisible();
  await root.getByLabel("Modified only").uncheck();
  await search.fill("sounds");
  await expect(sounds).toHaveAttribute("aria-checked", "true");

  // Layout: nothing spills sideways at this width.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-all-settings.png` });
});

test("reset section and reset all ask first", async ({ page }) => {
  await openAllSettings(page);
  const root = page.getByTestId("all-settings");
  await root.getByLabel("Search settings").fill("sounds");
  await root.getByRole("switch", { name: "Sounds", exact: true }).click();
  await root.getByLabel("Search settings").fill("");

  await root.getByRole("button", { name: "Reset Notifications section" }).click();
  const dialog = page.getByRole("dialog", { name: "Reset Notifications section" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(root.getByRole("switch", { name: "Sounds", exact: true })).toHaveAttribute("aria-checked", "false");

  await root.locator("summary", { hasText: "Export and import" }).click();
  await root.getByRole("button", { name: "Reset all settings" }).click();
  await page
    .getByRole("dialog", { name: "Reset all settings?" })
    .getByRole("button", { name: "Reset all settings" })
    .click();
  await expect(root.getByRole("switch", { name: "Sounds", exact: true })).toHaveAttribute("aria-checked", "true");
});

test("right to left in Arabic, with translated text", async ({ page }) => {
  await openAllSettings(page);
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.evaluate(() => localStorage.setItem("relay.locale", "ar"));
  await page.reload();
  await page.getByRole("button", { name: ar["sidebar.settings"], exact: true }).first().click();
  await page
    .getByRole("dialog", { name: ar["settings.title"] })
    .getByRole("button", { name: ar["settings.section.all"] })
    .first()
    .click();
  const root = page.getByTestId("all-settings");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(root.getByLabel(settingsAr["settings.ui.search"])).toBeVisible();
  await expect(root.getByText(/settings\.\w+\.(label|help)/)).toHaveCount(0);
  await expect(root.getByRole("switch").first()).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
