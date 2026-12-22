import { describe, expect, it } from "vitest";
import { REGISTRY } from "../../../shared/settings";
import ar from "../guilds/video.ar";
import en from "../guilds/video.en";
import fr from "../guilds/video.fr";
import { mediaErrorKey, pullErrorKey } from "../../lib/voice/videoConfig";
import settingsAr from "../settings/ar";
import settingsEn from "../settings/en";
import settingsFr from "../settings/fr";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const VIDEO_KEYS = [
  "videoInputDevice",
  "cameraResolution",
  "cameraFps",
  "cameraMirror",
  "screenResolution",
  "screenFps",
  "screenBitrateKbps",
  "screenContentHint",
  "screenShareAudio",
  "videoCodecPreference",
  "autoWatchStreams",
  "confirm4kShare",
];

describe("video strings", () => {
  for (const [code, dict] of Object.entries({ ar, fr })) {
    it(`${code} has exactly the English keys and placeholders`, () => {
      expect(Object.keys(dict).sort()).toEqual(Object.keys(en).sort());
      for (const k of Object.keys(en)) expect(placeholders(dict[k]), k).toEqual(placeholders(en[k]));
    });
  }
  it("Arabic is real Arabic, not English", () => {
    for (const [k, v] of Object.entries(ar)) expect(/[\u0600-\u06FF]/.test(v) || /^\{|^\d/.test(v), k).toBe(true);
  });
  it("has a message for every error code the server can send", () => {
    for (const c of [
      "not_in_call",
      "forbidden",
      "deafened",
      "undeclared",
      "already_pulled",
      "rate_limited",
      "voice_limit",
      "video_limit",
      "video_quality",
      "too_many_videos",
      "too_much_video",
      "other",
    ])
      expect(en[pullErrorKey(c)], c).toBeTruthy();
    for (const c of [
      "not_in_call",
      "rate_limited",
      "bad_descriptor",
      "no_permission",
      "too_fast",
      "needs_confirm4k",
      "too_many_shares",
      "stripped",
      "other",
    ])
      expect(en[mediaErrorKey(c)], c).toBeTruthy();
  });
  it("states the transit-only encryption and the 4K cost", () => {
    for (const d of [en, ar, fr]) {
      expect(d["guild.video.notice"]).toBeTruthy();
      expect(d["guild.video.confirm4k.body"]).toBeTruthy();
    }
    expect(en["guild.video.err.pull.video_limit"]).toBe("Video limit reached for today.");
  });
});

describe("video settings", () => {
  it("are all registered with labels and help in every language", () => {
    for (const key of VIDEO_KEYS) {
      const def = REGISTRY.find((d) => d.key === key);
      expect(def, key).toBeTruthy();
      for (const dict of [settingsEn, settingsAr, settingsFr]) {
        expect((dict as Record<string, string>)[`settings.${key}.label`], key).toBeTruthy();
        expect((dict as Record<string, string>)[`settings.${key}.help`], key).toBeTruthy();
        if (def!.type === "enum")
          for (const o of def!.options)
            expect((dict as Record<string, string>)[`settings.${key}.option.${o}`], `${key}.${o}`).toBeTruthy();
      }
    }
  });
  it("has the right defaults and limits", () => {
    const get = (k: string) => REGISTRY.find((d) => d.key === k)!;
    expect(get("autoWatchStreams").default).toBe(false);
    expect(get("confirm4kShare").default).toBe(true);
    expect(get("videoInputDevice")).toMatchObject({ pageHidden: true, scopes: ["device"] });
    expect(get("screenBitrateKbps")).toMatchObject({ min: 1000, max: 20000, step: 500 });
    expect(get("videoCodecPreference")).toMatchObject({ options: ["auto", "av1", "vp9", "h264"], default: "auto" });
  });
});
