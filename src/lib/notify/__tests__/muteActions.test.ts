// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_PER_SCOPE_IDS, serializeBlob } from "../../../../shared/settings";
import { ApiError } from "../../api";
import { settingsStore } from "../../settingsStore";
import { mute, MUTE_FOREVER, muteUntilFor, unmute, writeNotify } from "../muteActions";
import { nicknameErrorKey } from "../../../components/guilds/NicknameDialog";
import { EMPTY_LOOK, parseLook } from "../../../../shared/profileLook";
import { profilePatch } from "../../../components/settings/ProfileTab";

const id = (n: number) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const S = id(1);

beforeEach(() => {
  localStorage.clear();
  const snap = settingsStore().getSnapshot();
  for (const scope of ["userServer", "userChannel"] as const)
    for (const k of Object.keys(snap.doc[scope])) {
      settingsStore().set(scope, "notifyMuteUntil", 0, k);
      settingsStore().set(scope, "notifyLevel", "inherit", k);
    }
});

describe("mute actions", () => {
  it("durations are absolute times; until-I-turn-it-on is far in the future", () => {
    expect(muteUntilFor(15, 1000)).toBe(1000 + 15 * 60_000);
    expect(muteUntilFor(1440, 0)).toBe(24 * 3600_000);
    expect(muteUntilFor("forever", 5)).toBe(MUTE_FOREVER);
    expect(MUTE_FOREVER).toBeGreaterThan(Date.UTC(2090, 0, 1));
  });

  it("mute stores the value, and unmute overwrites with a past time instead of deleting the key", () => {
    expect(mute("userServer", S, 60, 1_000_000)).toEqual({ ok: true });
    expect(settingsStore().getSnapshot().doc.userServer[S].notifyMuteUntil).toBe(1_000_000 + 3600_000);
    expect(unmute("userServer", S)).toEqual({ ok: true });
    const kept = settingsStore().getSnapshot().doc.userServer[S];
    expect(kept).toBeDefined();
    expect(kept.notifyMuteUntil).toBe(1); // past, present: a sync merge cannot resurrect the old mute
    expect(JSON.parse(serializeBlob(settingsStore().getSnapshot().doc)).userServer[S].notifyMuteUntil).toBe(1);
  });

  it("refuses a 65th override with the too_many reason and keeps the first 64", () => {
    for (let n = 0; n < MAX_PER_SCOPE_IDS; n++)
      expect(writeNotify("userChannel", id(100 + n), "notifyLevel", "mentions").ok).toBe(true);
    const r = writeNotify("userChannel", id(999), "notifyLevel", "mentions");
    expect(r).toEqual({ ok: false, reason: "too_many" });
    expect(Object.keys(settingsStore().getSnapshot().doc.userChannel)).toHaveLength(MAX_PER_SCOPE_IDS);
    // editing an existing override is still fine
    expect(writeNotify("userChannel", id(100), "notifyLevel", "nothing").ok).toBe(true);
  });

  it("rejects bad ids and values as invalid, not too_many", () => {
    expect(writeNotify("userServer", "../x", "notifyLevel", "all")).toEqual({ ok: false, reason: "invalid" });
    expect(writeNotify("userServer", S, "notifyLevel", "bogus")).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("nickname errors", () => {
  it("maps nickname_taken and rate limits to their own messages", () => {
    expect(nicknameErrorKey(new ApiError(409, "x", "nickname_taken"))).toBe("social.nick.taken");
    expect(nicknameErrorKey(new ApiError(429, "slow down"))).toBe("social.nick.rate");
    expect(nicknameErrorKey(new ApiError(500, "boom"))).toBeNull();
    expect(nicknameErrorKey(new Error("x"))).toBeNull();
  });
});

describe("profilePatch", () => {
  const me = { displayName: "Ana", bio: "hi", pronouns: null, bannerColor: null, profileAccent: null };
  const form = { displayName: "Ana", bio: "hi", pronouns: "", banner: "", accent: "" };
  const now = 1_000_000;
  it("sends nothing when nothing changed", () => {
    expect(profilePatch(me, form, now)).toEqual({});
  });
  it("sends only the changed fields; empty clears with null; hex is normalised", () => {
    expect(
      profilePatch(
        { ...me, pronouns: "she/her", bannerColor: "#112233" },
        { ...form, pronouns: "", banner: "#ABC", accent: "#336699" },
        now,
      ),
    ).toEqual({
      pronouns: null,
      bannerColor: "#aabbcc",
      profileAccent: "#336699",
    });
  });
  it("a look is sent as an object (never the stored string) and only when it changed", () => {
    const look = parseLook('{"frame":"gold","shape":"hex"}');
    expect(profilePatch(me, { ...form, look }, now)).toEqual({ profileLook: { frame: "gold", shape: "hex" } });
    expect(profilePatch({ ...me, profileLook: '{"frame":"gold","shape":"hex"}' }, { ...form, look }, now)).toEqual({});
    expect(profilePatch({ ...me, profileLook: '{"frame":"gold"}' }, { ...form, look: EMPTY_LOOK }, now)).toEqual({
      profileLook: null,
    });
  });
  it("a status carries a future expiry from the preset; clearing sends nulls", () => {
    expect(profilePatch(me, { ...form, status: { text: "Lunch", emoji: "🍕", preset: "1h" } }, now)).toEqual({
      statusText: "Lunch",
      statusEmoji: "🍕",
      statusExpiresAt: now + 3_600_000,
    });
    expect(profilePatch(me, { ...form, status: { text: "", emoji: "", preset: "1h" } }, now)).toEqual({
      statusText: null,
      statusEmoji: null,
      statusExpiresAt: null,
    });
  });
});
