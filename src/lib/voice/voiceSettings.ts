import { settingsStore } from "../settingsStore";
import type { MicSettings } from "./audioGraph";
import { sanitizeCameraRes, sanitizeFps, sanitizeScreenRes, type VideoSettings } from "./videoConfig";

interface VoicePrefs extends MicSettings {
  outputDevice: string;
  outputVolume: number;
  bitrateKbps: number;
  pushToTalk: boolean;
  pushToTalkKey: string;
  joinSounds: boolean;
}

/** The effective voice settings (registry values, with the registry defaults when a key is missing). */
export function readVoiceSettings(): VoicePrefs {
  const r = settingsStore().resolved();
  const v = <T>(key: string, fallback: T): T => (r[key]?.value ?? fallback) as T;
  const ns = v<string>("noiseSuppression", "ai");
  return {
    noiseSuppression: ns === "standard" || ns === "off" ? ns : "ai",
    echoCancellation: v("echoCancellation", true),
    autoGainControl: v("autoGainControl", true),
    noiseGate: v("noiseGate", false),
    deviceId: v("voiceInputDevice", ""),
    inputVolume: v("voiceInputVolume", 100),
    gateThreshold: v("voiceGateThreshold", 30),
    outputDevice: v("voiceOutputDevice", ""),
    outputVolume: v("voiceOutputVolume", 100),
    bitrateKbps: Number(v("voiceBitrate", "32")) || 32,
    pushToTalk: v("voicePushToTalk", false),
    pushToTalkKey: v("voicePushToTalkKey", "KeyV"),
    joinSounds: v("voiceJoinSounds", true),
  };
}

/** A short printable name for a KeyboardEvent.code in the push-to-talk list. */
export function keyLabel(code: string): string {
  if (code.startsWith("Key")) return code.slice(3);
  if (code === "Backquote") return "`";
  return code;
}

/** The effective camera / screenshare / watch settings (registry values, with the registry defaults when a key is missing). */
export function readVideoSettings(): VideoSettings {
  const r = settingsStore().resolved();
  const v = <T>(key: string, fallback: T): T => (r[key]?.value ?? fallback) as T;
  const codec = v<string>("videoCodecPreference", "auto");
  const hint = v<string>("screenContentHint", "motion");
  return {
    deviceId: v("videoInputDevice", ""),
    cameraResolution: sanitizeCameraRes(Number(v("cameraResolution", "720"))),
    cameraFps: sanitizeFps(Number(v("cameraFps", "30"))),
    cameraMirror: v("cameraMirror", true),
    screenResolution: sanitizeScreenRes(Number(v("screenResolution", "1080"))),
    screenFps: sanitizeFps(Number(v("screenFps", "30"))),
    screenBitrateKbps: Number(v("screenBitrateKbps", 6000)) || 6000,
    screenContentHint: hint === "detail" ? "detail" : "motion",
    screenShareAudio: v("screenShareAudio", true),
    codec: codec === "av1" || codec === "vp9" || codec === "h264" ? codec : "auto",
    autoWatch: v("autoWatchStreams", false),
    confirm4k: v("confirm4kShare", true),
  };
}
