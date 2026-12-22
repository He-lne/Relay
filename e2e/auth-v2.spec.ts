import { expect, test, type Page } from "@playwright/test";
import { finishSignup, PASSWORD } from "./auth";

const uid = () => Math.random().toString(36).slice(2, 8);
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const ip = (page: Page, last: number) =>
  page.setExtraHTTPHeaders({
    "CF-Connecting-IP": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${last}`,
  });

async function signOut(page: Page) {
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("dialog", { name: "Sign out?" }).getByRole("button", { name: "Sign out" }).click();
}

test("sign up shows the recovery key once, then the same password signs in again", async ({ page }) => {
  await ip(page, 11);
  const name = `v2_${uid()}`;
  const posts: string[] = [];
  page.on("request", (r) => r.postData() && posts.push(r.postData()!));

  await page.goto("/");
  await page.getByRole("button", { name: "Sign up" }).first().click();
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();

  const group = page.getByRole("group", { name: "Recovery key" });
  await expect(group).toBeVisible();
  expect(((await group.innerText()).replace(/\s/g, "").match(/[0-9A-Z]{7}/g) ?? []).length).toBe(8);
  expect(await fits(page)).toBe(true);
  const cont = page.getByRole("button", { name: "Continue" });
  await expect(cont).toBeDisabled();
  for (const b of [page.getByRole("button", { name: "Copy" }), page.getByRole("button", { name: "Download" }), cont])
    expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await finishSignup(page);
  await expect(page.getByLabel("Search chats and people")).toBeVisible();

  expect(posts.some((b) => b.includes(PASSWORD))).toBe(false);
  expect(posts.some((b) => b.includes("authKey"))).toBe(true);

  await signOut(page);
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).last().click();
  await expect(page.getByLabel("Search chats and people")).toBeVisible();
});

test("a wrong password is refused", async ({ page }) => {
  await ip(page, 12);
  await page.goto("/");
  await page.getByLabel("Username").fill(`nobody_${uid()}`);
  await page.getByLabel("Password").fill("not-the-right-Password-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).last().click();
  await expect(page.getByRole("alert")).toBeVisible();
  expect(await fits(page)).toBe(true);
});

test("add a passkey, sign in with it, then unlock the keys with the password", async ({ page, context }) => {
  await ip(page, 13);
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const name = `pk_${uid()}`;
  await page.goto("/");
  await page.getByRole("button", { name: "Sign up" }).first().click();
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await finishSignup(page);
  await expect(page.getByLabel("Search chats and people")).toBeVisible();

  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: /Privacy/ }).click();
  await dialog.getByRole("button", { name: "Add a passkey" }).click();
  await dialog.getByLabel("Passkey name").fill("Test key");
  await dialog.getByLabel("Your password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Create passkey" }).click();
  await expect(dialog.getByText("Test key")).toBeVisible();
  // Escape closes Settings (focus is back on the passkey button); on phones it only steps back to the list.
  await page.keyboard.press("Escape");
  if (await dialog.isVisible()) await dialog.getByRole("button", { name: /^Close/ }).click();
  await expect(dialog).toBeHidden();

  await signOut(page);
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await expect(page.getByRole("heading", { name: "Unlock your messages" })).toBeVisible();
  expect(await fits(page)).toBe(true);
  await page.getByLabel("Password").fill("wrong-Password-123");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByLabel("Search chats and people")).toBeVisible();
});
