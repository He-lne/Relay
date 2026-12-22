import { expect, test, type Page } from "@playwright/test";
import { finishSignup, PASSWORD, registerBody } from "./auth";

const uid = () => Math.random().toString(36).slice(2, 8);

// Screenshots go to test-results/shots; run with BASELINE=1 to refresh the committed e2e/baseline set.
const shot = (page: Page, name: string, project: string) =>
  page.screenshot({ path: `${process.env.BASELINE ? "e2e/baseline" : "test-results/shots"}/${project}-${name}.png` });

test("the sign-in screen loads", async ({ page }, info) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Relay");
  await expect(page.getByRole("button", { name: "Sign in" }).first()).toBeVisible();
  await shot(page, "signin", info.project.name);
});

test("sign up, start a DM, send a message, open settings", async ({ page, playwright, baseURL }, info) => {
  const friend = `friend_${uid()}`;
  const me = `me_${uid()}`;

  // A second account, created through the API, to message.
  const other = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: {
      Origin: baseURL!,
      "CF-Connecting-IP": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.7`,
    },
  });
  const reg = await other.post("/api/auth/register", {
    data: await registerBody(friend, "Friend"),
  });
  expect(reg.ok()).toBeTruthy();

  await page.goto("/");
  await page.getByRole("button", { name: "Sign up" }).first().click();
  await page.getByLabel("Username").fill(me);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await finishSignup(page);

  const search = page.getByLabel("Search chats and people");
  await expect(search).toBeVisible();
  await shot(page, "empty-chat-list", info.project.name);

  // Find the friend by username and open the DM.
  await search.fill(friend);
  await page.getByText(friend, { exact: false }).first().click();

  // A DM is a request first: the friend accepts it through the API.
  await expect(page.getByText("Waiting for them to accept your request.")).toBeVisible();
  const rooms = (await (await other.get("/api/rooms")).json()) as { rooms: { id: string }[] };
  expect(rooms.rooms.length).toBe(1);
  const accepted = await other.post(`/api/rooms/${rooms.rooms[0].id}/accept`, { data: {} });
  expect(accepted.ok()).toBeTruthy();
  await page.reload();
  await search.fill(friend);
  await page.getByText(friend, { exact: false }).first().click();

  const composer = page.getByPlaceholder("Message", { exact: true });
  await expect(composer).toBeVisible();
  const text = `hello ${uid()}`;
  await composer.fill(text);
  await composer.press("Enter");
  await expect(page.getByText(text, { exact: true })).toBeVisible();
  await shot(page, "dm", info.project.name);

  // On a phone the open chat covers the sidebar: go back to the list first.
  const back = page.getByRole("button", { name: "Back to conversations" });
  if (await back.isVisible()) await back.click();
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await shot(page, "settings", info.project.name);
  await other.dispose();
});
