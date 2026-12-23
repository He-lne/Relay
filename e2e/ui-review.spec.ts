import { expect, test, type Page } from "@playwright/test";
import { finishSignup, PASSWORD, registerBody } from "./auth";

// Opt-in screenshot collector for docs/UI_REVIEW.md: UIR=1 UIR_OUT=dir npm run e2e -- e2e/ui-review.spec.ts
test.skip(!process.env.UIR, "opt-in (UIR=1)");
test.setTimeout(240_000);
const uid = () => Math.random().toString(36).slice(2, 8);
const OUT = process.env.UIR_OUT ?? "test-results/ui-review";

for (const locale of ["en", "ar"]) {
  test(`ui review ${locale}`, async ({ page, playwright, baseURL }, info) => {
    const tag = `${info.project.name}-${locale}`;
    const shot = (name: string) => page.screenshot({ path: `${OUT}/${tag}-${name}.png` });
    const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.21`;
    await page.context().setExtraHTTPHeaders({ "CF-Connecting-IP": ip });
    await page.addInitScript((l) => localStorage.setItem("relay.locale", l), locale);
    const friend = `fr_${uid()}`;
    const other = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: { Origin: baseURL!, "CF-Connecting-IP": ip },
    });
    expect(
      (await other.post("/api/auth/register", { data: await registerBody(friend, "Friend Person") })).ok(),
    ).toBeTruthy();

    await page.goto("/");
    await shot("signin");
    await page
      .locator("button")
      .filter({ hasText: /sign up|إنشاء|inscri/i })
      .first()
      .click();
    await page.locator("input").first().fill(`me_${uid()}`);
    await page.locator('input[type="password"]').first().fill(PASSWORD);
    await shot("signup");
    await page.locator("form button[type=submit]").first().click();
    await finishSignup(page).catch(async () => {
      await page.getByRole("checkbox").check();
      await page
        .locator("button")
        .filter({ hasText: /continue|متابعة|continuer/i })
        .click();
    });
    await shot("chat-list-empty");

    // DM with the friend
    await page.locator('input[type="search"], input[aria-label]').first().fill(friend);
    await page.getByText(friend).first().click();
    const rooms = (await (await other.get("/api/rooms")).json()) as { rooms: { id: string }[] };
    await other.post(`/api/rooms/${rooms.rooms[0].id}/accept`, { data: {} });
    await page.reload();
    await page.locator('input[type="search"], input[aria-label]').first().fill(friend);
    await page.getByText(friend).first().click();
    const composer = page.locator("textarea").last();
    for (const m of ["hello there", "this is a longer message to see how the bubble wraps on small screens ok", "👍"]) {
      await composer.fill(m);
      await composer.press("Enter");
    }
    await page.waitForTimeout(500);
    await shot("dm");
    await composer.click({ button: "right" }).catch(() => {});

    await clickBack(page);
    await shot("chat-list");
    await openSettings(page);
    await shot("settings");
    for (const id of ["appearance", "chats", "notifications", "privacy"]) {
      const b = page
        .locator(`[data-section="${id}"], button`)
        .filter({ hasText: new RegExp(id, "i") })
        .first();
      if (locale === "en" && (await b.count())) {
        await b.click().catch(() => {});
        await page.waitForTimeout(300);
        await shot(`settings-${id}`);
      }
    }
    await page.keyboard.press("Escape");

    // server (best effort: a failure here must not lose the screenshots above)
    if (locale === "en") {
      page.setDefaultTimeout(8_000);
      try {
        await clickBack(page);
        await page
          .getByRole("button", { name: /servers|الخوادم|serveurs/i })
          .first()
          .click();
        await page
          .getByRole("button", { name: /add a server|إضافة|ajouter/i })
          .first()
          .click()
          .catch(() => {});
        await page
          .getByLabel(/name|الاسم|nom/i)
          .first()
          .fill("Test Server");
        await page
          .getByRole("button", { name: /create|إنشاء|créer/i })
          .last()
          .click();
        const sc = page.locator("textarea").last();
        await page.waitForTimeout(1500);
        if (!(await sc.isVisible()))
          await page
            .getByRole("button", { name: /general/ })
            .first()
            .click()
            .catch(() => {});
        await shot("server-channel-list-or-view");
        if (await sc.isVisible()) {
          for (const m of ["first message **bold**", "second `code` message", "@everyone hi"]) {
            await sc.fill(m);
            await sc.press("Enter");
          }
          await page.waitForTimeout(600);
          await shot("server-channel");
        }
      } catch {
        await shot("server-flow-failed");
      }
    }
    await other.dispose();
  });
}

async function clickBack(page: Page) {
  const back = page.getByRole("button", { name: /back to conversations|العودة|retour/i });
  if (
    await back
      .first()
      .isVisible()
      .catch(() => false)
  )
    await back.first().click();
}
async function openSettings(page: Page) {
  await page
    .getByRole("button", { name: /^(settings|الإعدادات|paramètres)$/i })
    .first()
    .click();
  await expect(page.getByRole("dialog").first()).toBeVisible();
}
