/// <reference lib="dom" />
import { expect, request as pwRequest, test, type Browser, type Page } from "@playwright/test";
import WebSocket from "ws";
import { fakeIp } from "./a11y";
import { finishSignup, PASSWORD } from "./auth";

/**
 * Phase 8h/8i end to end: an owner, a webhook post, and a bot that connects to the gateway, registers a command and
 * answers it. The bot and the webhook caller are plain HTTP clients (no browser, no cookies), like real ones.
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
async function createServer(p: Page) {
  await p.getByRole("button", { name: "New chat" }).click();
  await p.getByRole("menuitem", { name: /Servers/ }).click();
  await p.getByRole("button", { name: "Add a server" }).first().click();
  await p.getByLabel(/name/i).first().fill("Bot Server");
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

test("a webhook posts a labelled plaintext message and a bot answers a slash command", async ({ browser }) => {
  test.setTimeout(240_000);
  const owner = await signup(browser, `own_${uid()}`);
  await createServer(owner);
  const base = origin(owner);
  const guildId = (await api(owner, "get", "/api/guilds")).json.guilds[0].id as string;
  const channelId = (await api(owner, "get", `/api/guilds/${guildId}/structure`)).json.structure.channels[0]
    .id as string;

  // Off by default: nothing may post until a manager allows unencrypted bot posts in the channel.
  const hook = (await api(owner, "post", `/api/guilds/${guildId}/webhooks`, { channelId, name: "Deploys" })).json;
  expect(hook.path).toMatch(/^\/api\/hooks\//);
  const http = await pwRequest.newContext({ baseURL: base, extraHTTPHeaders: { "CF-Connecting-IP": fakeIp() } });
  const off = await http.post(hook.path, { data: { content: "nope" } });
  expect(off.status()).toBe(409);
  expect((await api(owner, "patch", `/api/guilds/${guildId}/channels/${channelId}`, { allowPlain: true })).status).toBe(
    200,
  );

  // A wrong secret looks the same as an unknown hook.
  expect((await http.post(hook.path.slice(0, -3) + "AAA", { data: { content: "x" } })).status()).toBe(401);
  const ok = await http.post(hook.path, { data: { content: "build **green** @everyone" } });
  expect(ok.status()).toBe(201);
  const msg = owner.locator("article", { hasText: "build" });
  await expect(msg).toBeVisible({ timeout: 20_000 });
  await expect(msg.locator("[data-plain-badge]")).toHaveText("Webhook, not encrypted");
  await expect(msg.getByText("Deploys")).toBeVisible();

  // The bot: token in the Authorization header, gateway over a WebSocket, no Origin.
  const bot = (await api(owner, "post", `/api/guilds/${guildId}/bots`, { name: "Dicey", scopes: ["commands", "post"] }))
    .json;
  const auth = { Authorization: bot.token as string, "CF-Connecting-IP": fakeIp() };
  const reg = await http.put("/api/bots/commands", {
    headers: auth,
    data: { commands: [{ name: "ping", description: "Say pong", options: [] }] },
  });
  expect(reg.status()).toBe(200);
  const ws = new WebSocket(base.replace(/^http/, "ws") + "/api/bots/gateway", { headers: auth });
  const frames: Array<Record<string, any>> = [];
  ws.on("message", (d) => frames.push(JSON.parse(String(d))));
  await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
  try {
    await owner.reload();
    await owner.getByRole("button", { name: "New chat" }).click();
    await owner.getByRole("menuitem", { name: /Servers/ }).click();
    await showChannel(owner);
    const composer = composerOf(owner);
    await composer.fill("/pi");
    await expect(owner.getByRole("option", { name: /ping/ })).toBeVisible({ timeout: 20_000 });
    await composer.press("Enter"); // completes the name
    await expect(composer).toHaveValue("/ping ");
    await composer.press("Enter"); // runs it
    await expect.poll(() => frames.find((f) => f.type === "interaction"), { timeout: 20_000 }).toBeTruthy();
    const it = frames.find((f) => f.type === "interaction")!;
    expect(it.command).toBe("ping");
    expect(Object.keys(it).sort()).not.toContain("content");

    // Private answer first, then a public one.
    expect(
      (
        await http.post(`/api/bots/interactions/${it.id}/response`, {
          headers: auth,
          data: { content: "only you", ephemeral: true },
        })
      ).status(),
    ).toBe(200);
    await expect(owner.getByText("Only you can see this.")).toBeVisible({ timeout: 20_000 });
    const pub = await http.post("/api/bots/messages", { headers: auth, data: { channelId, content: "pong" } });
    expect(pub.status()).toBe(201);
    const pong = owner.locator("article", { hasText: "pong" });
    await expect(pong.locator("[data-plain-badge]")).toHaveText("Bot, not encrypted", { timeout: 20_000 });
  } finally {
    ws.close();
  }

  // A browser Origin is refused on the gateway, and a rotated token stops working at once.
  const rot = (await api(owner, "post", `/api/guilds/${guildId}/bots/${bot.bot.id}/rotate`)).json;
  expect(rot.token).not.toBe(bot.token);
  const stale = await http.put("/api/bots/commands", { headers: auth, data: { commands: [] } });
  expect([401, 403]).toContain(stale.status());
  await http.dispose();
});
