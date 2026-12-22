/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";
import { auditSurface, fakeIp } from "./a11y";
import { finishSignup, PASSWORD } from "./auth";

// The dev server serves source modules, so a test can use the real passcode code in the page.
const PASSCODE_MODULE = "/src/lib/passcode.ts";
const uid = () => Math.random().toString(36).slice(2, 8);

/** Sign up, make a server, and land in #general with the composer ready. */
async function inChannel(page: Page, tag: string) {
  await page.context().setExtraHTTPHeaders({ "CF-Connecting-IP": fakeIp() });
  await page.goto("/");
  await page.getByRole("button", { name: "Sign up" }).first().click();
  await page.getByLabel("Username").fill(`${tag}_${uid()}`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await finishSignup(page);
  await page.getByRole("button", { name: "Servers", exact: true }).click();
  await page.getByRole("button", { name: "Add a server" }).first().click();
  await page.getByLabel(/name/i).first().fill("Offline Server");
  await page
    .getByRole("button", { name: /Create/ })
    .last()
    .click();
  const composer = page.getByPlaceholder(/Message #/);
  const general = page.getByRole("button", { name: /general/ }).first();
  await expect(general.or(composer).first()).toBeVisible({ timeout: 15_000 });
  if (!(await composer.isVisible())) await general.click();
  await expect(composer).toBeVisible({ timeout: 15_000 });
  return composer;
}

const serverMessages = (page: Page) =>
  page.evaluate(async () => {
    const gs = await (await fetch("/api/guilds")).json();
    const id = gs.guilds[0].id;
    const st = (await (await fetch(`/api/guilds/${id}/structure`)).json()).structure;
    const ch = st.channels[0].id;
    const msgs = (await (await fetch(`/api/guilds/${id}/channels/${ch}/messages`)).json()).messages;
    return { guildId: id as string, channelId: ch as string, count: msgs.length as number };
  });

const offlineRows = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const open = indexedDB.open("relay-offline");
        open.onerror = () => resolve("");
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("msgs")) return resolve("");
          const all = db.transaction("msgs").objectStore("msgs").getAll();
          all.onsuccess = () => resolve(JSON.stringify(all.result));
        };
      }),
  );

test("offline: read saved ciphertext, queue a send, deliver exactly once when back online", async ({
  page,
  context,
}) => {
  const composer = await inChannel(page, "off");
  await composer.fill("first online message");
  await composer.press("Enter");
  await expect(page.getByText("first online message")).toBeVisible();

  // Rows saved for offline reading are ciphertext only.
  await expect.poll(() => offlineRows(page)).toContain("e2e1.");
  const rows = await offlineRows(page);
  expect(rows).not.toContain("first online message");

  await context.setOffline(true);
  await expect(page.getByTestId("offline-banner")).toBeVisible();
  await expect(page.getByText("first online message")).toBeVisible(); // still readable

  await composer.fill("written while offline");
  await composer.press("Enter");
  const row = page.locator("article", { hasText: "written while offline" });
  await expect(row).toBeVisible();
  await expect(row.locator("[data-pending=queued]")).toContainText("Not sent yet");
  expect(await auditSurface(row)).toEqual([]);
  // The queue in IndexedDB is ciphertext, never the typed text.
  const queue = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const open = indexedDB.open("relay-offline");
        open.onsuccess = () => {
          const all = open.result.transaction("outbox").objectStore("outbox").getAll();
          all.onsuccess = () => resolve(JSON.stringify(all.result));
        };
      }),
  );
  expect(queue).toContain("e2e1.");
  expect(queue).not.toContain("written while offline");

  await context.setOffline(false);
  await expect(row.locator("[data-pending]")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId("offline-banner")).toHaveCount(0);

  // Exactly one copy on the server, and it stays one (the socket copy and the flush never duplicate it).
  await expect.poll(async () => (await serverMessages(page)).count).toBe(2);
  await page.waitForTimeout(1500);
  expect((await serverMessages(page)).count).toBe(2);
  await expect(page.getByText("written while offline")).toHaveCount(1);
});

test("offline: a queued message can be deleted before it is ever sent", async ({ page, context }) => {
  const composer = await inChannel(page, "offdel");
  await composer.fill("hello");
  await composer.press("Enter");
  await expect(page.getByText("hello", { exact: true })).toBeVisible();
  await context.setOffline(true);
  await composer.fill("never sent");
  await composer.press("Enter");
  const row = page.locator("article", { hasText: "never sent" });
  await expect(row.locator("[data-pending]")).toBeVisible();
  const del = row.getByRole("button", { name: "Delete this unsent message" });
  await del.click();
  // Deleting asks first: the message is still there, and Keep puts focus back on Delete.
  await expect(row.getByText("Delete this unsent message?")).toBeVisible();
  await expect(row.getByRole("button", { name: "Keep" })).toBeFocused();
  await row.getByRole("button", { name: "Keep" }).click();
  await expect(row.locator("[data-pending]")).toBeVisible();
  await expect(del).toBeFocused();
  await del.click();
  await row.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(composer).toBeFocused(); // focus never falls to the page
  await context.setOffline(false);
  await page.waitForTimeout(1500);
  expect((await serverMessages(page)).count).toBe(1);
});

test("deep link while the app is locked: lock screen first, then the channel opens; bad ids fall back", async ({
  page,
}) => {
  const composer = await inChannel(page, "deep");
  const { guildId, channelId } = await serverMessages(page);
  await page.evaluate(async (mod) => {
    const me = await (await fetch("/api/me")).json();
    const pc = await import(/* @vite-ignore */ mod);
    await pc.setPasscode(me.user.id, "2468", 0);
  }, PASSCODE_MODULE);
  await composer.waitFor();

  await page.goto(`/?guild=${guildId}&channel=${channelId}`);
  const lock = page.getByRole("dialog", { name: "Relay is locked" });
  await expect(lock).toBeVisible();
  expect(page.url()).not.toContain("channel="); // ids are not left in the address bar
  await expect(page.getByPlaceholder(/Message #/)).toHaveCount(0);
  await page.keyboard.type("2468");
  await page.keyboard.press("Enter");
  await expect(lock).toHaveCount(0);
  await expect(page.getByPlaceholder(/Message #/)).toBeVisible({ timeout: 15_000 });

  // A chat that is not mine leaves the normal home view.
  await page.goto(`/?guild=11111111-1111-4111-8111-111111111111&channel=22222222-2222-4222-8222-222222222222`);
  await expect(lock).toBeVisible();
  await page.keyboard.type("2468");
  await page.keyboard.press("Enter");
  await expect(lock).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New chat" })).toBeVisible();
  await page.evaluate(async (mod) => (await import(/* @vite-ignore */ mod)).clearPasscode(), PASSCODE_MODULE);
});

test("share target: a shared text waits behind the lock, then fills a channel's composer", async ({ page }) => {
  await inChannel(page, "share");
  const { guildId, channelId } = await serverMessages(page);
  // The worker answers the OS's POST. Wait until it controls the page, then post like the OS does.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => new Promise((r) => setTimeout(r, 300))));
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.evaluate(() => {
    const f = document.createElement("form");
    f.method = "POST";
    f.action = "/share-target";
    f.enctype = "multipart/form-data";
    for (const [k, v] of Object.entries({ title: "A page", text: "check this out", url: "https://example.com/x" })) {
      const i = document.createElement("input");
      i.name = k;
      i.value = v;
      f.append(i);
    }
    document.body.append(f);
    f.submit();
  });
  const picker = page.getByRole("dialog", { name: "Send to a channel" });
  await expect(picker).toBeVisible({ timeout: 20_000 });
  await expect(picker).toContainText("check this out");
  expect(await auditSurface(picker)).toEqual([]);
  await picker.getByRole("button", { name: "Continue" }).click();
  expect(page.url()).not.toContain("share=");
  await expect(page.getByPlaceholder(/Message #/)).toHaveValue(/check this out[\s\S]*https:\/\/example\.com\/x/, {
    timeout: 20_000,
  });
  expect(guildId && channelId).toBeTruthy();
});

test.describe("settings: Notifications and About", () => {
  async function openSettings(page: Page, tag: string) {
    await page.context().setExtraHTTPHeaders({ "CF-Connecting-IP": fakeIp() });
    await page.goto("/");
    await page.getByRole("button", { name: "Sign up" }).first().click();
    await page.getByLabel("Username").fill(`${tag}_${uid()}`);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await finishSignup(page);
    await expect(page.getByLabel("Search chats and people")).toBeVisible();
    await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    return page.getByRole("dialog", { name: "Settings" });
  }
  const noOverflow = (page: Page) =>
    page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

  test("About: version, update check, install card, offline data", async ({ page }) => {
    const dialog = await openSettings(page, "about");
    await dialog.getByRole("button", { name: /^About/ }).click();
    const about = page.getByTestId("about-panel");
    await expect(about).toBeVisible();
    await expect(page.getByTestId("about-version")).not.toBeEmpty();
    await expect(about.getByText("Install Relay")).toBeVisible();
    await about.getByRole("button", { name: "Check for updates" }).click();
    await expect(about.getByText(/latest version|new version is ready|Couldn't check/)).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId("about-cache")).toContainText("messages");
    const clearBtn = about.getByRole("button", { name: "Clear offline data" });
    await clearBtn.click();
    const confirm = page.getByRole("dialog", { name: "Clear offline data?" });
    await expect(confirm).toContainText("Messages you wrote but haven't sent yet are kept");
    await expect(about.getByText("Offline data cleared.")).toHaveCount(0); // nothing happens until confirmed
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(clearBtn).toBeFocused();
    await clearBtn.click();
    await confirm.getByRole("button", { name: "Clear offline data" }).click();
    await expect(about.getByText("Offline data cleared.")).toBeVisible();
    expect(await auditSurface(about)).toEqual([]);
    expect(await noOverflow(page)).toBe(true);
  });

  test("Notifications: no permission prompt on opening the tab; badge switch", async ({ page, context }) => {
    await context.addInitScript(() => {
      (window as unknown as { __asked: number }).__asked = 0;
      const real = Notification.requestPermission.bind(Notification);
      Notification.requestPermission = (...a: []) => {
        (window as unknown as { __asked: number }).__asked++;
        return real(...a);
      };
    });
    const dialog = await openSettings(page, "notif");
    await dialog.getByRole("button", { name: /^Notifications/ }).click();
    expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(0);
    const badge = dialog.getByRole("switch", { name: "Unread count on the app icon" });
    await expect(badge).toBeChecked();
    await badge.click();
    await expect(badge).not.toBeChecked();
    expect(await noOverflow(page)).toBe(true);
    expect(await auditSurface(dialog.locator("section").first())).toEqual([]);
  });
});

/** From a channel, back to the channel list (phones show one pane at a time). */
const toChannelList = async (page: Page) => {
  const back = page.getByRole("button", { name: "Back to channels" }).first();
  if (await back.isVisible()) await back.click();
};

test("deep link: tapping the same notification again reopens that channel after moving elsewhere", async ({ page }) => {
  await inChannel(page, "deeptwice");
  const { guildId, channelId } = await serverMessages(page);
  await toChannelList(page);
  await page.getByRole("button", { name: "Offline Server menu" }).click();
  await page.getByRole("menuitem", { name: "Create channel" }).click();
  await page.getByLabel("Channel name").fill("second");
  await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();
  const tap = () =>
    page.evaluate(
      async ([mod, g, c]) =>
        (await import(/* @vite-ignore */ mod)).setDeepLink({ kind: "guild", guildId: g, channelId: c }),
      ["/src/lib/deepLink.ts", guildId, channelId],
    );
  await tap();
  await expect(page.getByPlaceholder("Message #general")).toBeVisible({ timeout: 15_000 });
  // Move to the other channel, then tap the very same notification again: it has to open #general again.
  await toChannelList(page);
  await expect(async () => {
    await page.getByRole("button", { name: "second", exact: true }).click();
    await expect(page.getByPlaceholder("Message #second")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await tap();
  await expect(page.getByPlaceholder("Message #general")).toBeVisible({ timeout: 15_000 });
});

test("share picker: choosing another server swaps its channels at once and Continue lands in that server", async ({
  page,
}) => {
  await inChannel(page, "sharesw");
  await toChannelList(page);
  await page.getByRole("button", { name: "Add a server" }).first().click();
  await page.getByLabel(/name/i).first().fill("Second Server");
  await page
    .getByRole("button", { name: /Create/ })
    .last()
    .click();
  await expect.poll(() => page.evaluate(async () => (await (await fetch("/api/guilds")).json()).guilds.length)).toBe(2);
  const ids = await page.evaluate(async () => {
    const gs = (await (await fetch("/api/guilds")).json()).guilds as { id: string; name: string }[];
    const out: Record<string, string> = {};
    for (const g of gs) {
      const st = (await (await fetch(`/api/guilds/${g.id}/structure`)).json()).structure;
      out[g.name] = st.channels[0].id;
    }
    return { out, gs };
  });
  const shareId = await page.evaluate(async (mod) => {
    const { idb } = await import(/* @vite-ignore */ mod);
    const id = crypto.randomUUID();
    await idb().put("share", [
      { id, createdAt: Date.now(), title: "", text: "shared into the second server", url: "", files: [] },
    ]);
    return id;
  }, "/src/lib/offline/db.ts");
  await page.goto(`/?share=${shareId}`);
  const picker = page.getByRole("dialog", { name: "Send to a channel" });
  await expect(picker).toBeVisible({ timeout: 20_000 });
  await expect(picker.getByRole("heading", { name: "Send to a channel" })).toBeFocused();
  expect(await auditSurface(picker)).toEqual([]);
  const server = picker.getByLabel("Server");
  const channel = picker.getByLabel("Channel");
  await expect(channel).toBeEnabled();
  const first = await channel.inputValue();
  await server.selectOption({ label: "Second Server" });
  await expect(channel).toBeEnabled();
  await expect.poll(() => channel.inputValue()).toBe(ids.out["Second Server"]);
  expect(first).not.toBe(ids.out["Second Server"]);
  await picker.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByPlaceholder(/Message #/)).toHaveValue(/shared into the second server/, { timeout: 20_000 });
});
