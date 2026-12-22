// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { legacy, notifyGuildMessage, out, previewText, type GuildNotice } from "../dispatch";
import { settingsStore } from "../../settingsStore";

const G = "11111111-1111-4111-8111-111111111111";
const C = "22222222-2222-4222-8222-222222222222";
const SECRET = "the secret plaintext 5551234";
const CIPHERTEXT = "Zm9vYmFyY2lwaGVydGV4dA==";

let shown: { title: string; body: string }[];
let sounds: number[];
beforeEach(() => {
  localStorage.clear();
  shown = [];
  sounds = [];
  vi.spyOn(out, "sound").mockImplementation((v) => void sounds.push(v));
  vi.spyOn(out, "show").mockImplementation((title, body) => void shown.push({ title, body }));
  Object.assign(legacy, { presence: "online", sounds: true, notificationPreview: true, notifications: true });
  settingsStore().replace("user", {});
  settingsStore().set("userServer", "notifyMuteUntil", 0, G);
});
afterEach(() => vi.restoreAllMocks());

const notice = (over: Partial<GuildNotice> = {}): GuildNotice & { getText: ReturnType<typeof vi.fn> } => {
  const getText = vi.fn(async () => SECRET);
  return {
    guildId: G,
    channelId: C,
    title: "Ana · #general",
    pings: { user: false, role: false, everyone: false },
    focusedHere: false,
    onClick: () => {},
    ...over,
    getText: (over.getText as never) ?? getText,
  } as never;
};

describe("guild notification wiring", () => {
  it("shows decrypted text only when previews are on", async () => {
    const n = notice();
    await notifyGuildMessage(n);
    expect(shown).toEqual([{ title: "Ana · #general", body: SECRET }]);
  });

  it("with previews off: generic text, and the text is never even requested (no decrypt, no leak)", async () => {
    legacy.notificationPreview = false;
    const n = notice({ getText: vi.fn(async () => SECRET) as never });
    await notifyGuildMessage(n);
    expect(n.getText).not.toHaveBeenCalled();
    expect(shown).toHaveLength(1);
    expect(shown[0].body).toBe("New message");
    expect(JSON.stringify(shown)).not.toContain(SECRET);
  });

  it("the notice type carries no ciphertext: an undecryptable message gives the generic text", async () => {
    const n = notice({ getText: vi.fn(async () => null) as never });
    await notifyGuildMessage(n);
    expect(shown[0].body).toBe("New message");
    expect(JSON.stringify(shown)).not.toContain(CIPHERTEXT);
  });

  it("a failing decrypt never throws and falls back to the generic text", async () => {
    const n = notice({ getText: vi.fn(async () => Promise.reject(new Error("no key"))) as never });
    await expect(notifyGuildMessage(n)).resolves.toBeTruthy();
    expect(shown[0].body).toBe("New message");
  });

  it("nothing when the window is focused on that channel", async () => {
    const n = notice({ focusedHere: true });
    const d = await notifyGuildMessage(n);
    expect(d.notify).toBe(false);
    expect(shown).toEqual([]);
    expect(sounds).toEqual([]);
    expect(n.getText).not.toHaveBeenCalled();
  });

  it("Do Not Disturb silences sound and notification", async () => {
    legacy.presence = "dnd";
    await notifyGuildMessage(notice());
    expect(shown).toEqual([]);
    expect(sounds).toEqual([]);
  });

  it("a muted server is silent, then speaks again when the time passes", async () => {
    settingsStore().set("userServer", "notifyMuteUntil", 10_000, G);
    await notifyGuildMessage(notice(), 5_000);
    expect(shown).toEqual([]);
    await notifyGuildMessage(notice(), 10_001);
    expect(shown).toHaveLength(1);
  });

  it("level mentions: plain message silent, mention shown; volume reaches the sound", async () => {
    settingsStore().set("user", "notifyLevel", "mentions");
    settingsStore().set("user", "notifyVolume", 35);
    await notifyGuildMessage(notice());
    expect(shown).toEqual([]);
    await notifyGuildMessage(notice({ pings: { user: true, role: false, everyone: false } }));
    expect(shown).toHaveLength(1);
    expect(sounds).toEqual([35]);
  });

  it("desktop alerts off: sound only, no preview requested", async () => {
    legacy.notifications = false;
    const n = notice();
    await notifyGuildMessage(n);
    expect(shown).toEqual([]);
    expect(sounds).toEqual([100]);
    expect(n.getText).not.toHaveBeenCalled();
  });

  it("sounds off: notification without sound", async () => {
    legacy.sounds = false;
    await notifyGuildMessage(notice());
    expect(sounds).toEqual([]);
    expect(shown).toHaveLength(1);
  });
});

describe("previewText", () => {
  it("replaces mention tokens, spoilers and long text, one line", () => {
    const text = `hi <@${G}> <@&${C}> <#${C}> ||spoiler||\n\nline two ${"x".repeat(300)}`;
    const p = previewText(text);
    expect(p).not.toContain(G);
    expect(p).toContain("@user");
    expect(p).toContain("▒▒▒");
    expect(p).not.toContain("spoiler");
    expect(p.length).toBeLessThanOrEqual(140);
    expect(p).not.toContain("\n");
  });
});
