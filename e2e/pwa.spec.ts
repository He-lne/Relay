/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";
import { auditSurface, fakeIp } from "./a11y";
import { registerBody } from "./auth";

const uid = () => Math.random().toString(36).slice(2, 8);

async function signedIn(page: Page, baseURL: string, tag: string) {
  const reg = await page.request.post("/api/auth/register", {
    headers: { Origin: baseURL, "CF-Connecting-IP": fakeIp() },
    data: await registerBody(`${tag}_${uid()}`, "Tester"),
  });
  expect(reg.ok()).toBeTruthy();
}

/** What Chromium fires when the app is installable. */
const fireInstallable = (page: Page) =>
  page.evaluate(() => {
    const e = new Event("beforeinstallprompt", { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: string }>;
    };
    e.prompt = async () => void ((window as unknown as { __prompted: boolean }).__prompted = true);
    e.userChoice = Promise.resolve({ outcome: "accepted" });
    window.dispatchEvent(e);
  });

const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test.describe("install UX", () => {
  test("no banner on the first visit", async ({ page, baseURL }) => {
    await signedIn(page, baseURL!, "inst1");
    await page.goto("/");
    await expect(page.getByRole("button", { name: /Settings|Search/ }).first()).toBeVisible();
    await fireInstallable(page);
    await expect(page.getByTestId("install-banner")).toHaveCount(0);
  });

  test("second visit shows an accessible banner; Install calls the browser prompt; Not now snoozes", async ({
    page,
    baseURL,
  }) => {
    await signedIn(page, baseURL!, "inst2");
    await page.addInitScript(() => {
      if (!localStorage.getItem("relay.install.visits")) localStorage.setItem("relay.install.visits", "1");
    });
    await page.goto("/");
    await fireInstallable(page);
    const banner = page.getByTestId("install-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Install Relay");
    expect(await auditSurface(banner)).toEqual([]);
    expect(await noOverflow(page)).toBe(true);

    await banner.getByRole("button", { name: "Install" }).click();
    expect(await page.evaluate(() => (window as unknown as { __prompted?: boolean }).__prompted)).toBe(true);
    await expect(banner).toHaveCount(0);

    // Dismissal snoozes 30 days: a new installable event on the next load shows nothing.
    await page.evaluate(() => localStorage.removeItem("relay.install.snoozeUntil"));
    await fireInstallable(page);
    await expect(banner).toBeVisible();
    await banner.getByRole("button", { name: "Not now" }).click();
    await expect(banner).toHaveCount(0);
    await page.reload();
    await fireInstallable(page);
    await expect(banner).toHaveCount(0);
  });

  test("Arabic: banner is translated, mirrored and fits", async ({ page, baseURL }) => {
    await signedIn(page, baseURL!, "inst3");
    await page.addInitScript(() => {
      localStorage.setItem("relay.locale", "ar");
      if (!localStorage.getItem("relay.install.visits")) localStorage.setItem("relay.install.visits", "1");
    });
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await fireInstallable(page);
    const banner = page.getByTestId("install-banner");
    await expect(banner).toContainText("تثبيت Relay");
    expect(await auditSurface(banner)).toEqual([]);
    expect(await noOverflow(page)).toBe(true);
  });
});

test.describe("update UX", () => {
  test("a waiting worker shows the toast; Update activates it and reloads once", async ({ page, baseURL }) => {
    await signedIn(page, baseURL!, "upd1");
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);

    // Registering a different script URL for the same scope makes the browser park it as the waiting worker,
    // exactly like a deployed new build.
    await page.evaluate(() => {
      (window as unknown as { __marker: number }).__marker = 1;
      return navigator.serviceWorker.register("/sw.js?next=1", { scope: "/" });
    });

    const toast = page.getByTestId("update-toast");
    await expect(toast).toBeVisible({ timeout: 15_000 });
    await expect(toast).toContainText("A new version of Relay is ready.");
    expect(await auditSurface(toast)).toEqual([]);
    expect(await noOverflow(page)).toBe(true);

    await toast.getByRole("button", { name: "Update" }).click();
    await page.waitForFunction(() => !(window as unknown as { __marker?: number }).__marker, null, {
      timeout: 15_000,
    });
  });

  test("on a 390px screen the toast spans the width, clear of the edges and the install banner", async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signedIn(page, baseURL!, "upd4"); // a fresh CF-Connecting-IP per sign-up (fakeIp)
    await page.addInitScript(() => {
      if (!localStorage.getItem("relay.install.visits")) localStorage.setItem("relay.install.visits", "1");
    });
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.evaluate(() => navigator.serviceWorker.register("/sw.js?next=2", { scope: "/" }));
    await fireInstallable(page);
    const toast = page.getByTestId("update-toast");
    const banner = page.getByTestId("install-banner");
    await expect(toast).toBeVisible({ timeout: 15_000 });
    await expect(banner).toBeVisible();
    const t = (await toast.boundingBox())!;
    const b = (await banner.boundingBox())!;
    expect(t.width).toBeGreaterThanOrEqual(350); // was about half the screen
    expect(t.x).toBeGreaterThanOrEqual(8);
    expect(t.x + t.width).toBeLessThanOrEqual(390 - 8);
    expect(t.y + t.height).toBeLessThanOrEqual(b.y); // stacked, not overlapping
    expect(await noOverflow(page)).toBe(true);
  });

  test("minBuild blocks the app with an accessible update screen", async ({ page, baseURL }) => {
    await signedIn(page, baseURL!, "upd2");
    await page.route("**/version.json", (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ build: "999999999999", minBuild: "999999999999" }),
      }),
    );
    await page.goto("/");
    const screen = page.getByRole("alertdialog", { name: "Update required" });
    await expect(screen).toBeVisible({ timeout: 15_000 });
    expect(await auditSurface(screen)).toEqual([]);
    await expect(screen.getByRole("button", { name: "Update now" })).toBeFocused();
    expect(await noOverflow(page)).toBe(true);
  });

  test("minBuild screen in French", async ({ page, baseURL }) => {
    await signedIn(page, baseURL!, "upd3");
    await page.addInitScript(() => localStorage.setItem("relay.locale", "fr"));
    await page.route("**/version.json", (route) =>
      route.fulfill({ contentType: "application/json", body: JSON.stringify({ minBuild: "999999999999" }) }),
    );
    await page.goto("/");
    await expect(page.getByRole("alertdialog", { name: "Mise à jour requise" })).toBeVisible({ timeout: 15_000 });
  });
});
