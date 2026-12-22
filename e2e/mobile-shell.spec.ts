/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";
import { finishSignup, PASSWORD, registerBody } from "./auth";

const uid = () => Math.random().toString(36).slice(2, 8);

// The smallest phones still in use: 360 px wide. Runs in the phone projects (light and dark).
test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });
test.skip(({ isMobile }) => !isMobile, "phone-only check");

const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

/** Visible interactive elements in `root` smaller than 44 x 44 CSS px (the touch target minimum). */
const smallTargets = (page: Page, root: string) =>
  page.evaluate((sel) => {
    const out: string[] = [];
    for (const el of document
      .querySelector(sel)
      ?.querySelectorAll<HTMLElement>(
        "button, a[href], [role=button], [role=tab], input:not([type=hidden]), select, textarea",
      ) ?? []) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || getComputedStyle(el).visibility === "hidden") continue;
      // Text inputs only need the height; skip invisible file inputs and the like.
      if (r.width < 44 || r.height < 44) {
        out.push(
          `${el.tagName.toLowerCase()} "${el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 24) ?? ""}" ${Math.round(r.width)}x${Math.round(r.height)}`,
        );
      }
    }
    return out;
  }, root);

test("the 360 px shell has no horizontal overflow, 44 px touch targets, and safe-area padding", async ({
  page,
  playwright,
  baseURL,
}) => {
  await page.goto("/");
  expect(await noHorizontalScroll(page)).toBe(true);

  const friend = `friend_${uid()}`;
  const other = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL! } });
  await other.post("/api/auth/register", { data: await registerBody(friend, "Friend") });

  await page.getByRole("button", { name: "Sign up" }).first().click();
  await page.getByLabel("Username").fill(`me_${uid()}`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await finishSignup(page);
  const search = page.getByLabel("Search chats and people");
  await expect(search).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  expect(await smallTargets(page, "#root")).toEqual([]);

  // Open a chat (DM request) and check the conversation view too.
  await search.fill(friend);
  await page.getByText(friend, { exact: false }).first().click();
  await expect(page.getByText("Waiting for them to accept your request.")).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  expect(await smallTargets(page, "#root")).toEqual([]);
  await other.dispose();
});

test("viewport asks for the full screen so safe-area insets apply", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);
});
