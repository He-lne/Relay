import { expect, test } from "@playwright/test";

test("the sign-in screen loads", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Relay");
  await expect(page.getByRole("button", { name: "Sign in" }).first()).toBeVisible();
});
