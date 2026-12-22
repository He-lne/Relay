import { describe, expect, it, vi } from "vitest";
import {
  countsAsMention,
  decide,
  effectiveLevel,
  inQuietHours,
  isMuted,
  type GlobalPrefs,
  type NotifyInput,
  type Pings,
  type QuietHours,
} from "../resolver";

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0); // Tuesday 2026-12-22 12:00 UTC
const none: Pings = { user: false, role: false, everyone: false };
const quietOff: QuietHours = { enabled: false, start: 1320, end: 420, days: [0, 1, 2, 3, 4, 5, 6], tz: "UTC" };
const global = (over: Partial<GlobalPrefs> = {}): GlobalPrefs => ({
  level: "inherit",
  quiet: quietOff,
  volume: 100,
  badge: "count",
  ...over,
});
const input = (over: Partial<NotifyInput> = {}): NotifyInput => ({
  now: NOW,
  global: global(),
  presence: "online",
  pings: none,
  ...over,
});

describe("level precedence: channel > server > global", () => {
  const cases: [string, Partial<NotifyInput>, string][] = [
    ["default is all", {}, "all"],
    ["global mentions", { global: global({ level: "mentions" }) }, "mentions"],
    ["server overrides global", { global: global({ level: "mentions" }), server: { level: "all" } }, "all"],
    [
      "channel overrides server",
      { global: global({ level: "all" }), server: { level: "all" }, channel: { level: "nothing" } },
      "nothing",
    ],
    ["inherit falls through", { global: global({ level: "nothing" }), server: { level: "inherit" } }, "nothing"],
    ["channel inherit uses server", { server: { level: "mentions" }, channel: { level: "inherit" } }, "mentions"],
  ];
  for (const [name, over, want] of cases)
    it(name, () => {
      const i = input(over);
      expect(effectiveLevel(i.global, i.server, i.channel)).toBe(want);
    });
});

describe("decide", () => {
  const ping = (p: Partial<Pings>): Pings => ({ ...none, ...p });
  const table: [string, Partial<NotifyInput>, boolean, string][] = [
    ["all: plain message notifies", {}, true, "level-all"],
    ["mentions: plain message is quiet", { global: global({ level: "mentions" }) }, false, "level-mentions"],
    [
      "mentions: direct mention notifies",
      { global: global({ level: "mentions" }), pings: ping({ user: true }) },
      true,
      "mention",
    ],
    [
      "mentions: role mention notifies",
      { global: global({ level: "mentions" }), pings: ping({ role: true }) },
      true,
      "mention",
    ],
    [
      "mentions: @everyone notifies",
      { global: global({ level: "mentions" }), pings: ping({ everyone: true }) },
      true,
      "mention",
    ],
    [
      "mentions: @everyone suppressed",
      { global: global({ level: "mentions", suppressEveryone: "on" }), pings: ping({ everyone: true }) },
      false,
      "level-mentions",
    ],
    [
      "server un-suppresses @everyone",
      {
        global: global({ level: "mentions", suppressEveryone: "on" }),
        server: { suppressEveryone: "off" },
        pings: ping({ everyone: true }),
      },
      true,
      "mention",
    ],
    [
      "mentions: roles suppressed at channel",
      { global: global({ level: "mentions" }), channel: { suppressRoles: "on" }, pings: ping({ role: true }) },
      false,
      "level-mentions",
    ],
    [
      "suppress roles still lets a direct mention through",
      {
        global: global({ level: "mentions" }),
        channel: { suppressRoles: "on" },
        pings: ping({ role: true, user: true }),
      },
      true,
      "mention",
    ],
    [
      "nothing: even a direct mention is silent",
      { global: global({ level: "nothing" }), pings: ping({ user: true }) },
      false,
      "level-nothing",
    ],
    ["dnd silences everything", { presence: "dnd", pings: ping({ user: true }) }, false, "dnd"],
    ["dnd still lets security alerts through", { presence: "dnd", security: true }, true, "security"],
    [
      "security alert beats level nothing and mute",
      { global: global({ level: "nothing" }), server: { muteUntil: NOW + 1e6 }, security: true },
      true,
      "security",
    ],
    ["server muted in the future", { server: { muteUntil: NOW + 60_000 } }, false, "muted"],
    ["server mute exactly now is over", { server: { muteUntil: NOW } }, true, "level-all"],
    ["server mute in the past", { server: { muteUntil: NOW - 1 } }, true, "level-all"],
    ["muteUntil 0 means unmuted", { server: { muteUntil: 0 } }, true, "level-all"],
    ["channel muted", { channel: { muteUntil: NOW + 1000 } }, false, "muted"],
    [
      "channel unmuted explicitly (past) beats a muted server",
      { server: { muteUntil: NOW + 1e6 }, channel: { muteUntil: 1 } },
      true,
      "level-all",
    ],
    [
      "muted server silences a channel without its own mute",
      { server: { muteUntil: NOW + 1e6 }, channel: { level: "all" } },
      false,
      "muted",
    ],
    ["mute beats a mention", { server: { muteUntil: NOW + 1e6 }, pings: ping({ user: true }) }, false, "muted"],
  ];
  for (const [name, over, notify, reason] of table)
    it(name, () => {
      const d = decide(input(over));
      expect({ notify: d.notify, reason: d.reason }).toEqual({ notify, reason });
    });

  it("volume 0 notifies without sound; sound follows notify", () => {
    expect(decide(input({ global: global({ volume: 0 }) }))).toMatchObject({ notify: true, sound: false });
    expect(decide(input({ global: global({ volume: 40 }) }))).toMatchObject({ notify: true, sound: true, volume: 40 });
    expect(decide(input({ presence: "dnd" }))).toMatchObject({ notify: false, sound: false });
  });

  it("is a pure function: same input, same output, input untouched", () => {
    const i = input({ server: { muteUntil: NOW + 5 } });
    const copy = structuredClone(i);
    expect(decide(i)).toEqual(decide(i));
    expect(i).toEqual(copy);
  });
});

describe("isMuted", () => {
  it("treats 0, past, missing and junk as unmuted", () => {
    expect(isMuted(NOW)).toBe(false);
    expect(isMuted(NOW, {})).toBe(false);
    expect(isMuted(NOW, { muteUntil: 0 })).toBe(false);
    expect(isMuted(NOW, { muteUntil: NOW - 5 })).toBe(false);
    expect(isMuted(NOW, { muteUntil: Number.NaN })).toBe(false);
    expect(isMuted(NOW, { muteUntil: NOW + 5 })).toBe(true);
  });
  it("expires by the clock alone (no stored change)", () => {
    const s = { muteUntil: NOW + 1000 };
    expect(isMuted(NOW, s)).toBe(true);
    expect(isMuted(NOW + 1000, s)).toBe(false);
  });
});

describe("countsAsMention", () => {
  it("honours the suppress switches", () => {
    expect(countsAsMention({ ...none, everyone: true }, {})).toBe(true);
    expect(countsAsMention({ ...none, everyone: true }, { suppressEveryone: "on" })).toBe(false);
    expect(countsAsMention({ ...none, role: true }, {}, { suppressRoles: "on" })).toBe(false);
    expect(countsAsMention({ ...none, user: true }, { suppressEveryone: "on", suppressRoles: "on" })).toBe(true);
  });
});

describe("quiet hours", () => {
  const q = (over: Partial<QuietHours> = {}): QuietHours => ({ ...quietOff, enabled: true, ...over });
  const at = (iso: string) => Date.parse(iso);
  const TUE = [2];

  it("same-day window", () => {
    const w = q({ start: 9 * 60, end: 17 * 60 });
    expect(inQuietHours(w, at("2026-12-22T09:00:00Z"))).toBe(true);
    expect(inQuietHours(w, at("2026-12-22T16:59:00Z"))).toBe(true);
    expect(inQuietHours(w, at("2026-12-22T17:00:00Z"))).toBe(false);
    expect(inQuietHours(w, at("2026-12-22T08:59:00Z"))).toBe(false);
  });

  it("window crossing midnight (22:00 to 07:00)", () => {
    const w = q();
    expect(inQuietHours(w, at("2026-12-22T21:59:00Z"))).toBe(false);
    expect(inQuietHours(w, at("2026-12-22T22:00:00Z"))).toBe(true);
    expect(inQuietHours(w, at("2026-12-22T23:59:00Z"))).toBe(true);
    expect(inQuietHours(w, at("2026-12-23T00:00:00Z"))).toBe(true);
    expect(inQuietHours(w, at("2026-12-23T06:59:00Z"))).toBe(true);
    expect(inQuietHours(w, at("2026-12-23T07:00:00Z"))).toBe(false);
  });

  it("days are the day the window starts", () => {
    const w = q({ days: TUE });
    expect(inQuietHours(w, at("2026-12-22T23:00:00Z"))).toBe(true); // Tue evening: started Tuesday
    expect(inQuietHours(w, at("2026-12-23T03:00:00Z"))).toBe(true); // Wed 03:00: still Tuesday's window
    expect(inQuietHours(w, at("2026-12-22T03:00:00Z"))).toBe(false); // Tue 03:00: Monday's window, Monday not selected
    expect(inQuietHours(w, at("2026-12-23T23:00:00Z"))).toBe(false); // Wed evening: Wednesday not selected
  });

  it("start equals end never fires; disabled never fires; no days never fires", () => {
    expect(inQuietHours(q({ start: 600, end: 600 }), NOW)).toBe(false);
    expect(inQuietHours({ ...q(), enabled: false }, at("2026-12-22T23:00:00Z"))).toBe(false);
    expect(inQuietHours(q({ days: [] }), at("2026-12-22T23:00:00Z"))).toBe(false);
  });

  it("time zone offsets move the window", () => {
    const w = q({ start: 22 * 60, end: 7 * 60, tz: "Asia/Tokyo" });
    expect(inQuietHours(w, at("2026-12-22T12:00:00Z"))).toBe(false); // 21:00 in Tokyo
    expect(inQuietHours(w, at("2026-12-22T13:00:00Z"))).toBe(true); // 22:00 in Tokyo
    expect(inQuietHours(w, at("2026-12-21T21:00:00Z"))).toBe(true); // 06:00 on Dec 22 in Tokyo, the window that started Dec 21 22:00
  });

  it("America/New_York crosses the date line the other way (UTC-5 in December)", () => {
    const w = q({ start: 22 * 60, end: 7 * 60, tz: "America/New_York", days: TUE });
    expect(inQuietHours(w, at("2026-12-23T03:30:00Z"))).toBe(true); // Tue 22:30 in New York, started Tuesday
    expect(inQuietHours(w, at("2026-12-23T13:00:00Z"))).toBe(false); // Wed 08:00
    expect(inQuietHours(w, at("2026-12-24T03:30:00Z"))).toBe(false); // Wed 22:30, Wednesday not selected
  });

  it("an unknown zone falls back to the device zone instead of throwing", () => {
    expect(() => inQuietHours(q({ tz: "Not/AZone" }), NOW)).not.toThrow();
  });

  it("quiet hours silence the decision and also the sound", () => {
    const d = decide(input({ now: at("2026-12-22T23:00:00Z"), global: global({ quiet: q() }) }));
    expect(d).toMatchObject({ notify: false, sound: false, reason: "quiet" });
    // security alerts and nothing else still pass
    expect(
      decide(input({ now: at("2026-12-22T23:00:00Z"), global: global({ quiet: q() }), security: true })).notify,
    ).toBe(true);
  });
});

describe("quiet hours cost", () => {
  it("builds one Intl.DateTimeFormat per zone, not one per message", () => {
    const real = Intl.DateTimeFormat;
    const spy = vi.spyOn(Intl, "DateTimeFormat");
    const w: QuietHours = { enabled: true, start: 60, end: 120, days: [0, 1, 2, 3, 4, 5, 6], tz: "Asia/Tokyo" };
    for (let i = 0; i < 50; i++) inQuietHours(w, Date.parse("2026-12-22T00:00:00Z") + i * 60000);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
    spy.mockRestore();
    expect(Intl.DateTimeFormat).toBe(real);
  });
});

describe("server default level (set by the server's managers)", () => {
  it("applies only when the person chose nothing at any scope", () => {
    expect(effectiveLevel(global(), undefined, undefined, "mentions")).toBe("mentions");
    expect(effectiveLevel(global({ level: "all" }), undefined, undefined, "nothing")).toBe("all"); // own global choice wins
    expect(effectiveLevel(global(), { level: "all" }, undefined, "nothing")).toBe("all");
    expect(effectiveLevel(global(), { level: "inherit" }, { level: "inherit" }, "nothing")).toBe("nothing");
    expect(effectiveLevel(global())).toBe("all");
  });
  it("decide() uses it: a quiet default silences a plain message but not a mention", () => {
    const quiet = input({ serverDefault: "mentions" });
    expect(decide(quiet).notify).toBe(false);
    expect(decide({ ...quiet, pings: { ...none, user: true } }).notify).toBe(true);
    expect(decide({ ...quiet, serverDefault: "nothing", pings: { ...none, user: true } }).notify).toBe(false);
  });
});
