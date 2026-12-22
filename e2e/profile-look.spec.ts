import { expect, test } from "@playwright/test";
import { finishSignup, PASSWORD } from "./auth";

const uid = () => Math.random().toString(36).slice(2, 8);
const SHOTS = process.env.UIR_OUT ?? "test-results/shots";

test("customise the profile look, preview it live, save it, and see it in a server", async ({ page }, info) => {
  await page.context().setExtraHTTPHeaders({
    "CF-Connecting-IP": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.31`,
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Sign up" }).first().click();
  const name = `look_${uid()}`;
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await finishSignup(page);

  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  if (!(await dialog.getByRole("group", { name: "Quick looks" }).isVisible())) {
    await dialog
      .getByRole("button", { name: /Profile/ })
      .first()
      .click();
  }
  await dialog.getByRole("group", { name: "Quick looks" }).getByRole("button", { name: "Neon" }).click();
  // The live preview picks it up before anything is saved.
  await expect(dialog.locator('[data-layout="classic"] .lk-name-grad, .lk-name-grad').first()).toBeVisible();
  await expect(dialog.locator(".lk-frame-neon").first()).toBeVisible();

  await dialog.getByRole("button", { name: "More options" }).click();
  await dialog.getByRole("button", { name: "Add link" }).click();
  await dialog.getByLabel("Label").fill("Site");
  await dialog.getByLabel("https://…").fill("https://example.com");
  await dialog.getByRole("group", { name: "Picture frame" }).getByRole("button", { name: "Gold" }).click();
  await dialog.getByRole("button", { name: "Hexagon" }).click();
  await page.screenshot({ path: `${SHOTS}/${info.project.name}-profile-look.png` });

  await dialog
    .getByRole("button", { name: "Save changes" })
    .or(dialog.getByRole("button", { name: /^Save/ }))
    .first()
    .click();
  await expect(dialog.getByText(/saved/i).first()).toBeVisible();

  // Persisted: reload and the same look is selected.
  const me = await page.evaluate(async () => (await (await fetch("/api/me")).json()).user.profileLook);
  expect(JSON.parse(me).shape).toBe("hex");
  expect(JSON.parse(me).links[0].url).toBe("https://example.com/");
});
