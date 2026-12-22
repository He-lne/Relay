/// <reference lib="dom" />
import { expect, test, type Browser, type Page } from "@playwright/test";
import { auditSurface, fakeIp } from "./a11y";
import { finishSignup, PASSWORD } from "./auth";

/**
 * Phase 8 moderation, end to end, with two real browsers (the owner and a member) so the keys, sockets and
 * permissions are the real ones. Each spec user has its own CF-Connecting-IP so rate limits never collide.
 * Runs in every project: desktop and phone widths, light and dark.
 */
const uid = () => Math.random().toString(36).slice(2, 8);

async function signup(browser: Browser, name: string): Promise<Page> {
  const use = test.info().project.use;
  const ctx = await browser.newContext({
    viewport: use.viewport ?? undefined,
    isMobile: use.isMobile,
    hasTouch: use.hasTouch,
    deviceScaleFactor: use.deviceScaleFactor,
    userAgent: use.userAgent,
    colorScheme: use.colorScheme,
    baseURL: String(use.baseURL),
    extraHTTPHeaders: { "CF-Connecting-IP": fakeIp() },
  });
  const page = await ctx.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: "Sign up" }).first().click();
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await finishSignup(page);
  await expect(page.getByLabel("Search chats and people")).toBeVisible();
  return page;
}

const origin = (p: Page) => new URL(p.url()).origin;
const composerOf = (p: Page) => p.getByRole("combobox", { name: "Message #general" });

/** Servers area, first server, #general open (on a phone the channel list comes first). */
async function enterGeneral(p: Page) {
  await p.getByRole("button", { name: "New chat" }).click();
  await p.getByRole("menuitem", { name: /Servers/ }).click();
  await showChannel(p);
}
async function showChannel(p: Page) {
  const composer = composerOf(p);
  const general = p.getByRole("button", { name: /general/ }).first();
  await expect(general.or(composer).first()).toBeVisible({ timeout: 20_000 });
  if (!(await composer.isVisible())) await general.click();
  await expect(composer).toBeVisible({ timeout: 20_000 });
}

async function createServer(p: Page) {
  await p.getByRole("button", { name: "New chat" }).click();
  await p.getByRole("menuitem", { name: /Servers/ }).click();
  await p.getByRole("button", { name: "Add a server" }).first().click();
  await p.getByLabel(/name/i).first().fill("Mod Server");
  await p
    .getByRole("button", { name: /Create/ })
    .last()
    .click();
  await showChannel(p);
}

async function api(p: Page, method: "get" | "post", path: string, data?: unknown) {
  const res = await p.request[method](path, { headers: { Origin: origin(p) }, data });
  return { status: res.status(), json: (await res.json().catch(() => ({}))) as Record<string, any> };
}

async function newInvite(owner: Page, guildId: string) {
  const r = await api(owner, "post", `/api/guilds/${guildId}/invites`, { maxUses: 25, expiresInHours: 24 });
  expect(r.status).toBe(201);
  return r.json.invite.code as string;
}

/** The member joins through the API, then waits until the owner's client has sealed the channel key for them. */
async function joinAndWaitForKeys(member: Page, guildId: string, code: string) {
  const joined = await api(member, "post", `/api/guilds/invite/${code}/join`, { accept: true });
  expect(joined.status).toBe(200);
  const st = await api(member, "get", `/api/guilds/${guildId}/structure`);
  const channelId = st.json.structure.channels[0].id as string;
  await expect
    .poll(
      async () => (await api(member, "get", `/api/guilds/${guildId}/channels/${channelId}/keys`)).json.keys?.length,
      {
        timeout: 30_000,
      },
    )
    .toBeGreaterThan(0);
}

async function guildIdOf(p: Page) {
  const gs = await api(p, "get", "/api/guilds");
  return gs.json.guilds[0].id as string;
}

async function send(p: Page, text: string) {
  const c = composerOf(p);
  await c.fill(text);
  await c.press("Enter");
  await expect(p.locator("article", { hasText: text })).toBeVisible();
}

/** Members panel: on a phone it is a full screen reached from the channel list. */
async function openMembers(p: Page) {
  const back = p.getByRole("button", { name: "Back to channels" });
  if (await back.isVisible()) await back.click();
  const toggle = p.getByRole("button", { name: "Members", exact: true });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(p.getByRole("complementary", { name: "Members" })).toBeVisible();
}
async function closeMembers(p: Page) {
  const close = p.getByRole("complementary", { name: "Members" }).getByRole("button", { name: "Close" });
  if (await close.isVisible()) await close.click();
  await showChannel(p);
}
async function memberMenu(p: Page, user: string, item: string | RegExp) {
  await openMembers(p);
  await p.getByRole("button", { name: new RegExp(`Actions for .*${user}`) }).click();
  await p.getByRole("menuitem", { name: item }).click();
}
async function messageMenu(p: Page, text: string, item: string | RegExp) {
  const row = p.locator("article", { hasText: text });
  await row.focus(); // tapping a message focuses it: that is what shows the toolbar on touch screens
  await row.getByRole("button", { name: "More actions" }).click();
  await p.getByRole("button", { name: item, exact: true }).click();
}

const clean = async (dialog: ReturnType<Page["getByRole"]>) => expect(await auditSurface(dialog)).toEqual([]);

test("timeout locks the composer with a countdown; delete with a reason; bulk delete; audit log", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const owner = await signup(browser, `own_${uid()}`);
  const bob = `bob_${uid()}`;
  await createServer(owner);
  const guildId = await guildIdOf(owner);
  const member = await signup(browser, bob);
  await joinAndWaitForKeys(member, guildId, await newInvite(owner, guildId));
  await enterGeneral(member);

  await send(member, "first words");
  await expect(owner.locator("article", { hasText: "first words" })).toBeVisible({ timeout: 20_000 });

  // --- timeout
  await memberMenu(owner, bob, "Time out...");
  const tdlg = owner.getByRole("dialog", { name: new RegExp(`Time out .*${bob}`) });
  await clean(tdlg);
  await tdlg.getByLabel("How long").selectOption("5");
  await tdlg.getByLabel("Reason (optional)").fill("cool off");
  await tdlg.getByRole("button", { name: "Time out", exact: true }).click();
  await expect(tdlg).toBeHidden();

  await expect(composerOf(member)).toBeDisabled({ timeout: 20_000 });
  await expect(composerOf(member)).toHaveAttribute("placeholder", "You are timed out");
  await expect(member.getByText(/You are timed out until/)).toBeVisible();
  await expect(member.getByTestId("timeout-countdown")).toContainText(/[0-4]:\d\d/);
  await expect(member.getByRole("alert")).toHaveCount(0);

  await memberMenu(owner, bob, "Remove timeout");
  await expect(composerOf(member)).toBeEnabled({ timeout: 20_000 });
  await closeMembers(owner);

  // --- delete with a reason
  await messageMenu(owner, "first words", "Delete");
  const ddlg = owner.getByRole("dialog", { name: "Delete this message" });
  await clean(ddlg);
  await ddlg.getByLabel("Reason (optional)").fill("off topic");
  await ddlg.getByRole("button", { name: "Delete message" }).click();
  await expect(ddlg).toBeHidden();
  await expect(owner.locator("article", { hasText: "first words" })).toHaveCount(0);
  await expect(member.locator("article", { hasText: "first words" })).toHaveCount(0, { timeout: 20_000 });
  await expect(member.getByText("A moderator removed one of your messages. Reason: off topic")).toBeVisible();
  await member.getByRole("button", { name: "Dismiss this notice" }).click();
  await expect(member.getByText(/A moderator removed one of your messages/)).toHaveCount(0);

  // --- bulk delete
  await send(member, "noise one");
  await send(member, "noise two");
  await expect(owner.locator("article", { hasText: "noise two" })).toBeVisible({ timeout: 20_000 });
  await owner.getByRole("button", { name: "Delete several messages" }).click();
  const bdlg = owner.getByRole("dialog", { name: "Delete several messages" });
  await clean(bdlg);
  await bdlg.getByRole("checkbox", { name: /noise one/ }).check();
  await bdlg.getByRole("checkbox", { name: /noise two/ }).check();
  await bdlg.getByRole("button", { name: "Delete selected (2)" }).click();
  await bdlg.getByRole("button", { name: "Yes, delete (2)" }).click();
  await expect(bdlg).toBeHidden();
  await expect(member.locator("article", { hasText: /noise (one|two)/ })).toHaveCount(0, { timeout: 20_000 });
  await expect(owner.locator("article", { hasText: /noise (one|two)/ })).toHaveCount(0);

  // --- audit log
  await openMembers(owner);
  await owner.getByRole("button", { name: "Audit log" }).click();
  const adlg = owner.getByRole("dialog", { name: "Audit log" });
  await expect(adlg.getByText(new RegExp(`timed out .*${bob}`))).toBeVisible();
  await expect(adlg.getByText(/deleted a message/)).toBeVisible();
  await expect(adlg.getByText(/deleted several messages/)).toBeVisible();
  await expect(adlg.getByText("Reason: off topic")).toBeVisible();
  await clean(adlg);
  await adlg.getByLabel("Action").selectOption("member.untimeout");
  await expect(adlg.getByText(/deleted several messages/)).toHaveCount(0);
  await expect(adlg.getByText(/removed the timeout of/)).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(adlg).toBeHidden();
  await expect(owner.getByRole("button", { name: "Audit log" })).toBeFocused();
});

test("report to the queue, kick, rejoin, ban with purge, ban list and unban", async ({ browser }) => {
  test.setTimeout(300_000);
  const owner = await signup(browser, `own_${uid()}`);
  const bob = `bob_${uid()}`;
  await createServer(owner);
  const guildId = await guildIdOf(owner);
  const member = await signup(browser, bob);
  await joinAndWaitForKeys(member, guildId, await newInvite(owner, guildId));
  await enterGeneral(member);

  // --- report: the dialog sends a reason and a note; the moderator's device decrypts the ciphertext copy
  await send(member, "buy cheap watches");
  await expect(owner.locator("article", { hasText: "buy cheap watches" })).toBeVisible({ timeout: 20_000 });
  await messageMenu(owner, "buy cheap watches", "Report message");
  const rdlg = owner.getByRole("dialog", { name: "Report message" });
  await clean(rdlg);
  await rdlg.getByRole("radio", { name: "Spam" }).check();
  await rdlg.getByLabel("Anything else (optional)").fill("again");
  await rdlg.getByRole("button", { name: "Send report" }).click();
  await expect(rdlg.getByText("Thanks. The moderators will look at it.")).toBeVisible();
  await rdlg.getByRole("button", { name: "Close", exact: true }).first().click();
  await expect(rdlg).toBeHidden();
  await expect(composerOf(owner)).toBeFocused();

  await openMembers(owner);
  await expect(owner.getByRole("button", { name: /^Reports/ })).toContainText("1");
  await owner.getByRole("button", { name: /^Reports/ }).click();
  const qdlg = owner.getByRole("dialog", { name: "Reports" });
  await expect(qdlg.getByLabel("The reported message")).toHaveText("buy cheap watches");
  await expect(qdlg.getByText("again")).toBeVisible();
  await clean(qdlg);
  await qdlg.getByRole("button", { name: "Mark resolved" }).click();
  await expect(qdlg.getByText("No reports here.")).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(qdlg).toBeHidden();
  await expect(owner.getByRole("button", { name: /^Reports/ })).not.toContainText("1");

  // --- kick (with the confirm step), keys rotate, the member can rejoin
  await memberMenu(owner, bob, "Kick");
  const kdlg = owner.getByRole("dialog", { name: new RegExp(`Kick .*${bob}`) });
  await clean(kdlg);
  await kdlg.getByLabel("Reason (optional)").fill("calm down");
  await kdlg.getByRole("button", { name: "Review" }).click();
  await expect(kdlg.getByText(/Kick .* from this server\?/)).toBeVisible();
  await kdlg.getByRole("button", { name: new RegExp(`^Kick ${bob}`) }).click();
  await expect(kdlg).toBeHidden();
  await closeMembers(owner);
  await expect
    .poll(async () => (await api(member, "get", "/api/guilds")).json.guilds.length, { timeout: 20_000 })
    .toBe(0);

  await joinAndWaitForKeys(member, guildId, await newInvite(owner, guildId));
  await member.reload();
  await enterGeneral(member);
  await send(member, "purge me");
  await expect(owner.locator("article", { hasText: "purge me" })).toBeVisible({ timeout: 20_000 });

  // --- ban with a one-hour purge
  await memberMenu(owner, bob, "Ban");
  const bdlg = owner.getByRole("dialog", { name: new RegExp(`Ban .*${bob}`) });
  await clean(bdlg);
  await bdlg.getByLabel("Reason (optional)").fill("spam");
  await bdlg.getByRole("radio", { name: "Delete the last hour" }).check();
  await bdlg.getByRole("button", { name: "Review" }).click();
  await bdlg.getByRole("button", { name: new RegExp(`^Ban ${bob}`) }).click();
  const done = owner.getByRole("dialog", { name: new RegExp(`${bob} was banned`) });
  await expect(done.getByRole("status")).toContainText(/Messages removed: [1-9]/);
  await done.getByRole("button", { name: "Close", exact: true }).first().click();
  await expect(owner.locator("article", { hasText: "purge me" })).toHaveCount(0);
  await expect(owner.locator("article", { hasText: "buy cheap watches" })).toHaveCount(0);

  const blocked = await api(member, "post", `/api/guilds/invite/${await newInvite(owner, guildId)}/join`, {
    accept: true,
  });
  expect(blocked.status).not.toBe(200);

  // --- ban list and unban
  await openMembers(owner);
  await owner.getByRole("button", { name: "Banned members" }).click();
  const ldlg = owner.getByRole("dialog", { name: "Banned members" });
  await expect(ldlg.getByText(/spam/)).toBeVisible();
  await clean(ldlg);
  await ldlg.getByRole("button", { name: new RegExp(`Unban .*${bob}`) }).click();
  await expect(ldlg.getByText("Nobody is banned.")).toBeVisible();
  await owner.keyboard.press("Escape");
  const again = await api(member, "post", `/api/guilds/invite/${await newInvite(owner, guildId)}/join`, {
    accept: true,
  });
  expect(again.status).toBe(200);
});
