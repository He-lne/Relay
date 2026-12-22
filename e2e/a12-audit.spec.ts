/// <reference lib="dom" />
// A12 audit (read-only): visits main screens in en/ar/fr and appends findings to A12_OUT (JSONL). Never fails on findings.
import { test, type Page } from "@playwright/test";
import { appendFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { registerBody } from "./auth";
import { auditSurface, fakeIp } from "./a11y";

const OUT = process.env.A12_OUT ?? "test-results/a12.jsonl";
const uid = () => Math.random().toString(36).slice(2, 8);
test.use({
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  permissions: ["microphone", "camera"],
});

async function texts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out = new Set<string>();
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const el = n.parentElement;
      const t = n.textContent?.trim() ?? "";
      if (!el || !t || el.closest("script,style") || el.getBoundingClientRect().width === 0) continue;
      out.add(t);
    }
    for (const el of document.querySelectorAll("[aria-label],[title],[placeholder]"))
      for (const a of ["aria-label", "title", "placeholder"]) {
        const v = el.getAttribute(a);
        if (v) out.add(v);
      }
    return [...out];
  });
}

test("a12 audit", async ({ page, playwright, baseURL }, info) => {
  test.skip(
    !process.env.A12,
    "audit collector (about 10 minutes per project); run with A12=1 npm run e2e -- e2e/a12-audit.spec.ts",
  );
  test.setTimeout(600_000);
  const proj = info.project.name;
  const names = { me: `a12_${uid()}`, friend: `a12f_${uid()}` };
  const ip = fakeIp();
  const hdr = { Origin: baseURL!, "CF-Connecting-IP": ip };
  const other = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: { ...hdr, "CF-Connecting-IP": fakeIp() },
  });
  await other.post("/api/auth/register", { data: await registerBody(names.friend, "Friend") });
  await page.context().setExtraHTTPHeaders({ "CF-Connecting-IP": ip });
  await page.request.post("/api/auth/register", { headers: hdr, data: await registerBody(names.me, "Auditor") });
  await page.request.post("/api/rooms/dm", { headers: hdr, data: { username: names.friend } });
  const rooms = (await (await other.get("/api/rooms")).json()) as { rooms: { id: string }[] };
  if (rooms.rooms[0]) await other.post(`/api/rooms/${rooms.rooms[0].id}/accept`, { data: {} });
  try {
    execSync(
      `npx wrangler d1 execute relay-chat-db --local --command "UPDATE users SET role='admin' WHERE username='${names.me}'"`,
      { stdio: "ignore" },
    );
  } catch {}

  const known = [names.me, names.friend, "Auditor", "Friend", "Relay", "Test"];
  const enSeen = new Map<string, Set<string>>();
  const rec = (locale: string, screen: string, kind: string, detail: unknown) =>
    appendFileSync(OUT, JSON.stringify({ proj, locale, screen, kind, detail }) + "\n");

  const visit = async (locale: string, screen: string, scope?: string) => {
    await page.waitForTimeout(400);
    const root = scope ? page.locator(scope).first() : page.locator("body");
    try {
      for (const f of await auditSurface(root)) rec(locale, screen, "a11y", f);
      if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth))
        rec(locale, screen, "page-overflow", "document scrolls sideways");
      const ts = await texts(page);
      if (locale === "en") enSeen.set(screen, new Set(ts));
      else {
        const lit = ts.filter((t) => /[A-Za-z]{3,}/.test(t) && !known.some((k) => t.includes(k)));
        const same = locale === "fr" ? lit.filter((t) => enSeen.get(screen)?.has(t) && t.includes(" ")) : lit;
        if (same.length) rec(locale, screen, "english", same.slice(0, 40));
      }
      await page.screenshot({ path: `test-results/a12/${proj}-${locale}-${screen}.png` });
    } catch (e) {
      rec(locale, screen, "error", String(e).slice(0, 200));
    }
  };
  const step = async (fn: () => Promise<void>, locale: string, screen: string) => {
    try {
      await fn();
    } catch (e) {
      rec(locale, screen, "skipped", String(e).slice(0, 160));
    }
  };
  const back = async () => {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  };

  for (const locale of ["en", "ar", "fr"]) {
    await page.addInitScript((l) => localStorage.setItem("relay.locale", l), locale);
    await page.goto("/");
    await page.evaluate((l) => localStorage.setItem("relay.locale", l), locale);
    await page.reload();
    await page.waitForSelector("input[type=search], input[aria-label]", { timeout: 20000 }).catch(() => {});
    await visit(locale, "shell-empty");

    await step(
      async () => {
        await page.locator("input").first().click();
        await page.keyboard.press("Tab");
        const k: string[] = [];
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press("Tab");
          const d = await page.evaluate(() => {
            const e = document.activeElement as HTMLElement;
            const s = getComputedStyle(e);
            return `${e.tagName}:${e.getAttribute("aria-label") || e.textContent?.trim().slice(0, 20)}|outline=${s.outlineStyle}${s.outlineWidth}|shadow=${s.boxShadow !== "none"}`;
          });
          k.push(d);
        }
        rec(locale, "keyboard-tab-order", "info", k);
      },
      locale,
      "keyboard",
    );

    await step(
      async () => {
        await page.locator("input").first().fill(names.friend);
        await page.getByText(names.friend).first().click();
        await visit(locale, "dm-chat");
        await step(
          async () => {
            const hdrBtns = page.locator("header button, [role=toolbar] button");
            rec(
              locale,
              "dm-toolbar",
              "info",
              await hdrBtns.evaluateAll((bs) =>
                bs.map(
                  (b) =>
                    `${b.getAttribute("aria-label") ?? "NONAME"}|${(b as HTMLElement).offsetWidth}x${(b as HTMLElement).offsetHeight}|pressed=${b.getAttribute("aria-pressed")}|expanded=${b.getAttribute("aria-expanded")}`,
                ),
              ),
            );
          },
          locale,
          "dm-toolbar",
        );
      },
      locale,
      "dm-chat",
    );

    await step(
      async () => {
        await page.locator("header button").nth(0).waitFor({ timeout: 3000 });
        const info = page
          .locator("header button")
          .filter({ hasText: names.friend })
          .or(page.locator("header [role=button]"))
          .first();
        await info.click();
        await visit(locale, "chat-info");
        await back();
      },
      locale,
      "chat-info",
    );

    await step(
      async () => {
        const call = page.locator("header button").nth(-3);
        const btns = await page.locator("header button").all();
        for (const b of btns) {
          const l = (await b.getAttribute("aria-label")) ?? "";
          if (/voice|call|صوت|vocal/i.test(l)) {
            await b.click();
            break;
          }
        }
        void call;
        await visit(locale, "call-screen");
        await page.keyboard.press("Escape");
      },
      locale,
      "call-screen",
    );

    await step(
      async () => {
        await page
          .getByRole("button", { name: /^(Settings|الإعدادات|Paramètres)$/ })
          .first()
          .click();
        await visit(locale, "settings", "[role=dialog]");
        await back();
      },
      locale,
      "settings",
    );

    await step(
      async () => {
        await page
          .getByRole("button", { name: /New chat|محادثة جديدة|Nouvelle/ })
          .first()
          .click();
        await visit(locale, "new-chat-menu");
        await back();
      },
      locale,
      "new-chat-menu",
    );

    await step(
      async () => {
        await page.reload();
        await page
          .getByRole("button", { name: /Admin|المشرف|إدارة|Administration/ })
          .first()
          .click();
        await visit(locale, "admin");
        const tabs = page.locator("[aria-label='Admin sections'] button, nav button");
        const n = Math.min(await tabs.count(), 6);
        for (let i = 0; i < n; i++) {
          await tabs
            .nth(i)
            .click()
            .catch(() => {});
          await visit(locale, `admin-tab${i}`);
        }
      },
      locale,
      "admin",
    );

    if (locale === "en") {
      await step(
        async () => {
          await page.goto("/");
          await page.getByRole("button", { name: "New chat" }).click();
          await page.getByRole("menuitem", { name: /Servers/ }).click();
          await page.getByRole("button", { name: "Add a server" }).first().click();
          await page.getByLabel(/name/i).first().fill("A12 Server");
          await page
            .getByRole("button", { name: /Create/ })
            .last()
            .click();
          const general = page.getByRole("button", { name: /general/ }).first();
          await general.waitFor({ timeout: 15000 });
          await visit(locale, "guild-channels");
          await general.click().catch(() => {});
          await visit(locale, "guild-channel");
          const m = page.getByRole("button", { name: /members/i }).first();
          if (await m.count()) {
            await m.click();
            await visit(locale, "member-panel", "aside");
          }
        },
        locale,
        "guild",
      );
    }
  }
});
