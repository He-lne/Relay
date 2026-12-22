/// <reference lib="dom" />
import { expect, test, type Browser, type Page } from "@playwright/test";
import { auditSurface, fakeIp } from "./a11y";
import { finishSignup, PASSWORD } from "./auth";

/**
 * Phase 8f/8g end to end with two real browsers: the owner and a member. Each browser context carries its own
 * CF-Connecting-IP so rate limits never collide. Runs at desktop and phone widths, light and dark.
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

async function showChannel(p: Page) {
  const composer = composerOf(p);
  const general = p.getByRole("button", { name: /general/ }).first();
  await expect(general.or(composer).first()).toBeVisible({ timeout: 20_000 });
  if (!(await composer.isVisible())) await general.click();
  await expect(composer).toBeVisible({ timeout: 20_000 });
}
async function enterGeneral(p: Page) {
  await p.getByRole("button", { name: "New chat" }).click();
  await p.getByRole("menuitem", { name: /Servers/ }).click();
  await showChannel(p);
}
async function createServer(p: Page) {
  await p.getByRole("button", { name: "New chat" }).click();
  await p.getByRole("menuitem", { name: /Servers/ }).click();
  await p.getByRole("button", { name: "Add a server" }).first().click();
  await p.getByLabel(/name/i).first().fill("Rules Server");
  await p
    .getByRole("button", { name: /Create/ })
    .last()
    .click();
  await showChannel(p);
}

async function api(p: Page, method: "get" | "post" | "put" | "patch" | "delete", path: string, data?: unknown) {
  const res = await p.request[method](path, { headers: { Origin: origin(p) }, data });
  return { status: res.status(), json: (await res.json().catch(() => ({}))) as Record<string, any> };
}
async function guildIdOf(p: Page) {
  return (await api(p, "get", "/api/guilds")).json.guilds[0].id as string;
}
async function joinAndWaitForKeys(member: Page, guildId: string, code: string) {
  expect((await api(member, "post", `/api/guilds/invite/${code}/join`, { accept: true })).status).toBe(200);
  const st = await api(member, "get", `/api/guilds/${guildId}/structure`);
  const channelId = st.json.structure.channels[0].id as string;
  await expect
    .poll(
      async () => (await api(member, "get", `/api/guilds/${guildId}/channels/${channelId}/keys`)).json.keys?.length,
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
}
async function newInvite(p: Page, guildId: string) {
  const r = await api(p, "post", `/api/guilds/${guildId}/invites`, { maxUses: 25, expiresInHours: 24 });
  expect(r.status).toBe(201);
  return r.json.invite.code as string;
}

/** On a phone the channel list is a separate screen: go back to it, then open the server menu item. */
async function serverMenu(p: Page, item: string | RegExp) {
  const back = p.getByRole("button", { name: "Back to channels" });
  if (await back.isVisible()) await back.click();
  await p.getByRole("button", { name: /^Rules Server menu$/ }).click();
  await p.getByRole("menuitem", { name: item }).click();
}
const clean = async (dialog: ReturnType<Page["getByRole"]>) => expect(await auditSurface(dialog)).toEqual([]);

test("automod: a blocked word stops the sender, collapses for readers, and rules are explained honestly", async ({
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

  await serverMenu(owner, "Server settings");
  const settings = owner.getByRole("dialog", { name: "Server settings" });
  await settings.getByRole("tab", { name: "Automod" }).click();
  await expect(settings.getByText("Enforced by the server")).toBeVisible();
  await expect(settings.getByText("Checked on each device (advisory)")).toBeVisible();
  await clean(settings);
  await settings.getByLabel("Blocked words").fill("zebra*\nunicorn");
  await settings.getByRole("button", { name: "Save rules" }).click();
  await expect(settings.getByText("Rules saved.")).toBeVisible();
  await settings.getByRole("button", { name: "Close", exact: true }).first().click();
  await expect(settings).toBeHidden();

  // The member's app picks the rules up from the structure frame; wait for them to arrive.
  await expect
    .poll(
      async () => (await api(member, "get", `/api/guilds/${guildId}/structure`)).json.structure.automod?.words?.length,
      { timeout: 20_000 },
    )
    .toBe(2);
  await member.reload(); // a fresh load is the surest way to have the new rules in the app
  await enterGeneral(member);
  const composer = composerOf(member);
  await composer.fill("look at that Zebras herd");
  await composer.press("Enter");
  await expect(member.getByText("Your message has a word this server doesn't allow.")).toBeVisible({ timeout: 20_000 });
  await expect(member.locator("article", { hasText: "Zebras herd" })).toHaveCount(0);
  await expect(composer).toHaveValue("look at that Zebras herd"); // nothing is lost

  await composer.fill("a horse is fine");
  await composer.press("Enter");
  await expect(member.locator("article", { hasText: "a horse is fine" })).toBeVisible();

  // A moderator can still post the word (moderators are not filtered); readers see it collapsed.
  const oc = composerOf(owner);
  await showChannel(owner);
  await oc.fill("unicorn talk");
  await oc.press("Enter");
  await expect(owner.locator("article", { hasText: "unicorn talk" })).toBeVisible();
  const hidden = member.locator("article", { hasText: "Hidden by this server's filter." });
  await expect(hidden).toBeVisible({ timeout: 20_000 });
  await expect(member.locator("article", { hasText: "unicorn talk" })).toHaveCount(0); // collapsed: the text is not shown
  await hidden.getByRole("button", { name: "Show" }).click();
  await expect(member.locator("article", { hasText: "unicorn talk" })).toContainText("unicorn talk");
});

test("slow mode presets and server send-rate limit", async ({ browser }) => {
  test.setTimeout(240_000);
  const owner = await signup(browser, `own_${uid()}`);
  const bob = `bob_${uid()}`;
  await createServer(owner);
  const guildId = await guildIdOf(owner);
  const member = await signup(browser, bob);
  await joinAndWaitForKeys(member, guildId, await newInvite(owner, guildId));
  await enterGeneral(member);

  // preset through the channel permissions dialog
  const back = owner.getByRole("button", { name: "Back to channels" });
  if (await back.isVisible()) await back.click();
  await owner.getByRole("button", { name: /Permissions for general/ }).click();
  const dlg = owner.getByRole("dialog", { name: /Permissions for general/ });
  await owner.waitForTimeout(500); // let the dialog finish fading in before measuring contrast
  await clean(dlg);
  await dlg.getByRole("radio", { name: "15 seconds" }).click();
  await expect(dlg.getByRole("radio", { name: "15 seconds" })).toBeChecked();
  await expect(dlg.getByText("Saved", { exact: true })).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(member.getByText("Slow mode: one message every 15 seconds.")).toBeVisible({ timeout: 20_000 });
  const first = composerOf(member);
  await first.fill("one");
  await first.press("Enter");
  await expect(member.locator("article", { hasText: "one" })).toBeVisible();
  await first.fill("two");
  await first.press("Enter");
  await expect(member.getByText(/Slow mode is on/)).toBeVisible({ timeout: 20_000 });

  // the server's own send-rate rule (API: the web composer is slower than the 10 s window)
  const put = await api(owner, "put", `/api/guilds/${guildId}/automod`, {
    rate: { on: true, max: 5, action: "reject", minutes: 5 },
    mentions: { on: false, max: 8, action: "reject", minutes: 5 },
    words: [],
    links: { mode: "off", hosts: [] },
    caps: { on: false, percent: 80 },
    repeat: { on: false, count: 3 },
    client: "both",
    autoReport: false,
    exemptRoles: [],
    exemptChannels: [],
  });
  expect(put.status).toBe(200);
  expect(
    (
      await api(
        owner,
        "patch",
        `/api/guilds/${guildId}/channels/${(await api(owner, "get", `/api/guilds/${guildId}/structure`)).json.structure.channels[0].id}`,
        { slowMode: 0 },
      )
    ).status,
  ).toBe(200);
  const audit = await api(owner, "get", `/api/guilds/${guildId}/audit`);
  const actions = (audit.json.entries as { action: string }[]).map((e) => e.action);
  expect(actions).toContain("channel.slowmode");
  expect(actions).toContain("automod.update");
});

test("invites: the manager lists creators, revokes, pauses and revokes all; a plain member only sees their own", async ({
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
  await newInvite(member, guildId); // bob's own invite

  // the member's manager: only their own invites, no pause switch
  await serverMenu(member, "Invite people");
  const mine = member.getByRole("dialog", { name: "Invite people" });
  await expect(mine.getByText("You see only your own invites.")).toBeVisible();
  await expect(mine.getByRole("checkbox", { name: /Pause invites/ })).toHaveCount(0);
  await clean(mine);
  await member.keyboard.press("Escape");

  // the owner sees creators and can revoke bob's invite
  await serverMenu(owner, "Invite people");
  const dlg = owner.getByRole("dialog", { name: "Invite people" });
  await expect(dlg.getByText(`by ${bob}`)).toBeVisible();
  await clean(dlg);
  await dlg
    .getByText(`by ${bob}`)
    .locator("xpath=ancestor::li[1]")
    .getByRole("button", { name: /Revoke invite/ })
    .click();
  await owner.getByRole("dialog", { name: "Revoke" }).getByRole("button", { name: "Revoke", exact: true }).click();
  await expect(dlg.getByText(`by ${bob}`)).toHaveCount(0);

  // pause: nobody can create or join
  await dlg.getByRole("checkbox", { name: /Pause invites/ }).click();
  await expect(dlg.getByRole("checkbox", { name: /Pause invites/ })).toBeChecked();
  await expect(dlg.getByText(/Invites are paused\./)).toBeVisible();
  const create = await api(member, "post", `/api/guilds/${guildId}/invites`, {});
  expect(create.status).toBe(409);
  await dlg.getByRole("checkbox", { name: /Pause invites/ }).click();
  await expect(dlg.getByRole("checkbox", { name: /Pause invites/ })).not.toBeChecked();
  expect((await api(member, "post", `/api/guilds/${guildId}/invites`, {})).status).toBe(201);

  // revoke all
  await dlg.getByRole("button", { name: "Revoke all invites" }).click();
  await owner
    .getByRole("dialog", { name: "Revoke all invites" })
    .getByRole("button", { name: "Revoke all invites" })
    .click();
  await expect(dlg.getByText("No active invites.")).toBeVisible();
  const log = (await api(owner, "get", `/api/guilds/${guildId}/audit`)).json.entries as { action: string }[];
  for (const a of ["invite.revoke", "invites.pause", "invite.revoke_all"])
    expect(log.map((e) => e.action)).toContain(a);
});
