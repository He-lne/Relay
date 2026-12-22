import { describe, expect, it } from "vitest";
import {
  encodePushPayload,
  isPushPayload,
  paddedLength,
  parsePushPrefs,
  pushTopic,
  wantsPush,
  PUSH_FANOUT_CAP,
} from "../push";

const G = "11111111-1111-1111-1111-111111111111";
const C = "22222222-2222-2222-2222-222222222222";

describe("push payload", () => {
  it("accepts only ids and the flag", () => {
    expect(isPushPayload({ v: 1, k: "m", g: G, c: C, n: 1 })).toBe(true);
    expect(isPushPayload({ v: 1, k: "dm", c: C, n: 1 })).toBe(true);
    expect(isPushPayload({ v: 1, k: "m", g: G, c: C, n: 1, text: "hi" })).toBe(false);
    expect(isPushPayload({ v: 2, k: "m", c: C, n: 1 })).toBe(false);
    expect(isPushPayload({ v: 1, k: "x", c: C, n: 1 })).toBe(false);
    expect(isPushPayload({ v: 1, k: "m", c: "general", n: 1 })).toBe(false);
  });
  it("pads to a multiple of 128", () => {
    const n = encodePushPayload({ v: 1, k: "mention", g: G, c: C, n: 1 }).length;
    for (const x of [n, 0, 127, 128, 300]) expect(paddedLength(x) % 128).toBe(0);
    expect(paddedLength(127)).toBe(128);
    expect(paddedLength(128)).toBe(256);
    expect(paddedLength(n)).toBe(128);
  });
  it("topic is 22 url-safe characters and stable", async () => {
    const t = await pushTopic(C);
    expect(t).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(await pushTopic(C)).toBe(t);
    expect(await pushTopic(G)).not.toBe(t);
  });
  it("cap is 25", () => expect(PUSH_FANOUT_CAP).toBe(25));
});

describe("push prefs", () => {
  it("parses a valid object and fills defaults", () => {
    expect(parsePushPrefs({ level: "mentions" })).toEqual({
      level: "mentions",
      mutedUntil: 0,
      dndUntil: 0,
      channels: [],
    });
  });
  it("rejects unknown fields, bad levels, too many overrides and oversize", () => {
    expect(parsePushPrefs({ level: "all", extra: 1 })).toBeNull();
    expect(parsePushPrefs({ level: "loud" })).toBeNull();
    expect(parsePushPrefs({ level: "all", channels: [{ channelId: C, level: "all", x: 1 }] })).toBeNull();
    const many = Array.from({ length: 21 }, (_, i) => ({
      channelId: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`,
      level: "all",
    }));
    expect(parsePushPrefs({ level: "all", channels: many })).toBeNull();
    expect(parsePushPrefs({ level: "all", channels: many.slice(0, 20) })).not.toBeNull();
    expect(
      parsePushPrefs({
        level: "all",
        channels: [
          { channelId: C, level: "all" },
          { channelId: C, level: "nothing" },
        ],
      }),
    ).toBeNull();
    expect(parsePushPrefs({ level: "all", mutedUntil: -1 })).toBeNull();
    expect(parsePushPrefs(null)).toBeNull();
  });
  it("wantsPush honours level, mute, dnd, overrides and the big-server default", () => {
    const now = 1000;
    const base = parsePushPrefs({ level: "all" })!;
    expect(wantsPush(base, C, false, now, false)).toBe(true);
    expect(wantsPush(null, C, false, now, true)).toBe(false);
    expect(wantsPush(null, C, true, now, true)).toBe(true);
    expect(wantsPush(parsePushPrefs({ level: "nothing" }), C, true, now, false)).toBe(false);
    expect(wantsPush(parsePushPrefs({ level: "all", dndUntil: 2000 }), C, true, now, false)).toBe(false);
    expect(wantsPush(parsePushPrefs({ level: "all", mutedUntil: 2000 }), C, false, now, false)).toBe(false);
    expect(wantsPush(parsePushPrefs({ level: "all", mutedUntil: 2000 }), C, true, now, false)).toBe(true);
    expect(wantsPush(parsePushPrefs({ level: "all", mutedUntil: 500 }), C, false, now, false)).toBe(true);
    const ov = parsePushPrefs({ level: "all", channels: [{ channelId: C, level: "nothing" }] });
    expect(wantsPush(ov, C, true, now, false)).toBe(false);
    expect(wantsPush(ov, G, false, now, false)).toBe(true);
  });
});
