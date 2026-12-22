import { expect, test } from "@playwright/test";
import { finishSignup, PASSWORD } from "./auth";

// Needs the production headers, so it only runs against the built app: `E2E_PREVIEW=1 npm run e2e -- csp`.
// (The dev server injects inline scripts for hot reload, which a strict CSP rightly blocks.)
test.skip(!process.env.E2E_PREVIEW, "CSP is only enforced on the built app (set E2E_PREVIEW=1)");

test("the app runs under the strict CSP without a single violation", async ({ page }) => {
  const problems: string[] = [];
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      console.error(
        `CSP-VIOLATION ${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}:${e.columnNumber} sample=${e.sample}`,
      );
    });
  });
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  page.on("pageerror", (e) => problems.push(e.message));

  const res = await page.goto("/");
  expect(res?.headers()["content-security-policy"]).toContain("require-trusted-types-for 'script'");
  expect(res?.headers()["cross-origin-embedder-policy"]).toBe("credentialless");

  await page.getByRole("button", { name: "Sign up" }).first().click();
  await page.getByLabel("Username").fill(`csp_${Math.random().toString(36).slice(2, 8)}`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await finishSignup(page);
  await expect(page.getByLabel("Search chats and people")).toBeVisible();

  const back = page.getByRole("button", { name: "Back to conversations" });
  if (await back.isVisible()) await back.click();
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();

  expect(problems.filter((p) => /CSP-VIOLATION|Content Security Policy|Trusted Type|Refused to/i.test(p))).toEqual([]);
});
