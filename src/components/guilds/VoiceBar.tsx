import { shownName } from "../../lib/guilds/names";
import type { ReactNode } from "react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { P } from "../../../shared/permissions";
import { useDynamicT } from "../../i18n/core";
import { useGuilds } from "../../lib/guilds/guildStore";
import { canChooseOutput, listDevices, startMicTest, type DeviceLists } from "../../lib/voice/audioGraph";
import { attachPushToTalk } from "../../lib/voice/ptt";
import { settingsStore } from "../../lib/settingsStore";
import {
  dismissVoiceError,
  findParticipant,
  leaveVoice,
  setPttHeld,
  toggleDeafen,
  toggleMute,
  useVoice,
} from "../../lib/voice/voiceStore";
import { keyLabel, readVoiceSettings } from "../../lib/voice/voiceSettings";
import { displayMediaSupported, gateFor } from "../../lib/voice/videoConfig";
import { startShare, stopShare, toggleCamera } from "../../lib/voice/videoStore";
import {
  CameraIcon,
  MicIcon,
  MicOffIcon,
  MonitorIcon,
  PhoneOffIcon,
  SettingsIcon,
  Spinner,
  VideoOffIcon,
  XIcon,
} from "../ui";
import { CameraPanel, Confirm4kDialog, ShareSettingsPanel } from "./CameraPanel";
import { HeadphonesIcon, HeadphonesOffIcon } from "./VoiceIcons";

const round =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-xl transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500";
const idle = "bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700";
const on = "bg-red-600 text-white hover:bg-red-700";

/** Always-mounted helpers: the push-to-talk key and the screen reader announcements. Render once. */
export function VoiceRuntime() {
  const t = useDynamicT();
  const phase = useVoice((s) => s.phase);
  const announcement = useVoice((s) => s.announcement);
  const users = useGuilds((s) => s.users);
  const meId = useGuilds((s) => s.meId);
  const channelId = useVoice((s) => s.channelId);
  const channelName = useGuilds((s) => s.structure?.channels.find((c) => c.id === channelId)?.name ?? "");
  const snap = useSyncExternalStore(settingsStore().subscribe, settingsStore().getSnapshot);
  const ptt = readVoiceSettings().pushToTalk;

  useEffect(() => {
    if (phase === "idle" || !ptt) return;
    return attachPushToTalk(window, () => readVoiceSettings().pushToTalkKey, setPttHeld);
  }, [phase, ptt, snap]);

  let text = "";
  if (announcement) {
    const u = announcement.userId ? users[announcement.userId] : undefined;
    const name = shownName(u, t("guild.voice.unknownUser"));
    if (announcement.kind === "joined") text = t("guild.voice.live.joined", { name });
    else if (announcement.kind === "left") text = t("guild.voice.live.left", { name });
    else if (announcement.kind === "connected") text = t("guild.voice.live.connected", { name: channelName });
    else if (announcement.kind === "shareStarted")
      text = t(announcement.userId === meId ? "guild.video.live.youShareStarted" : "guild.video.live.shareStarted", {
        name,
      });
    else if (announcement.kind === "shareStopped")
      text = t(announcement.userId === meId ? "guild.video.live.youShareStopped" : "guild.video.live.shareStopped", {
        name,
      });
    else if (announcement.kind === "cameraOn") text = t("guild.video.live.cameraOn");
    else if (announcement.kind === "cameraOff") text = t("guild.video.live.cameraOff");
    else text = t("guild.voice.live.disconnected");
  }
  return (
    <>
      <div role="status" aria-live="polite" className="sr-only">
        {text}
      </div>
      <Confirm4kDialog />
    </>
  );
}

/** Connection status and controls for the voice channel I am in; also shows voice errors and the "not set up" state. */
export function VoiceBar() {
  const t = useDynamicT();
  const phase = useVoice((s) => s.phase);
  const channelId = useVoice((s) => s.channelId);
  const quality = useVoice((s) => s.quality);
  const selfMuted = useVoice((s) => s.selfMuted);
  const selfDeafened = useVoice((s) => s.selfDeafened);
  const pttHeld = useVoice((s) => s.pttHeld);
  const error = useVoice((s) => s.error);
  const notConfigured = useVoice((s) => s.notConfigured);
  const meId = useGuilds((s) => s.meId);
  const me = useVoice((s) => (meId ? findParticipant(s.channels, meId) : null));
  const channelName = useGuilds((s) => s.structure?.channels.find((c) => c.id === channelId)?.name ?? "");
  const [panel, setPanel] = useState(false);
  const [videoPanel, setVideoPanel] = useState(false);
  const cameraOn = useVoice((s) => s.cameraOn);
  const cameraBusy = useVoice((s) => s.cameraBusy);
  const sharing = useVoice((s) => s.sharing);
  const perms = useGuilds((s) => s.structure?.me.perms ?? null);
  const hasVoiceChannel = useGuilds((s) => !!s.structure?.channels.some((c) => c.type === "voice"));
  useSyncExternalStore(settingsStore().subscribe, settingsStore().getSnapshot);
  const prefs = readVoiceSettings();

  const banner = error ? (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300"
    >
      <span className="min-w-0 flex-1">{t(error)}</span>
      <button
        type="button"
        onClick={dismissVoiceError}
        aria-label={t("guild.voice.dismiss")}
        title={t("guild.voice.dismiss")}
        className="-m-2 inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-red-100 dark:hover:bg-red-900"
      >
        <XIcon className="size-4" />
      </button>
    </div>
  ) : null;

  if (phase === "idle")
    return banner || notConfigured || hasVoiceChannel ? (
      <div className="space-y-2 p-2">
        {banner}
        {hasVoiceChannel && (
          <>
            <button
              type="button"
              aria-expanded={videoPanel}
              onClick={() => setVideoPanel((v) => !v)}
              className="inline-flex min-h-11 w-full items-center gap-2 rounded-xl px-3 text-sm text-zinc-600 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <CameraIcon className="size-4" />
              {t("guild.video.testCamera")}
            </button>
            {videoPanel && (
              <div className="max-h-[60dvh] overflow-y-auto">
                <CameraPanel />
              </div>
            )}
          </>
        )}
      </div>
    ) : null;

  const deaf = selfDeafened || !!me?.srvDeafened;
  const mutedNow = selfMuted || deaf || !!me?.srvMuted;
  const status =
    phase === "joining"
      ? t("guild.voice.joining")
      : phase === "reconnecting"
        ? t("guild.voice.reconnecting")
        : phase === "failed"
          ? t("guild.voice.failed")
          : [t("guild.voice.connected"), quality ? t(`guild.voice.quality.${quality}`) : ""]
              .filter(Boolean)
              .join(" · ");

  return (
    <section
      aria-label={t("guild.voice.bar")}
      className="space-y-2 border-t border-zinc-200 bg-white p-2 dark:border-zinc-800 dark:bg-zinc-900"
    >
      {banner}
      <div className="min-w-0">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{t("guild.voice.inChannel", { name: channelName })}</p>
          <p
            className={`flex items-center gap-1 text-xs ${
              phase === "connected" && quality !== "poor"
                ? "text-emerald-700 dark:text-emerald-400"
                : "text-zinc-500 dark:text-zinc-400"
            }`}
          >
            {phase === "joining" || phase === "reconnecting" ? <Spinner className="size-3" /> : null}
            <span>{status}</span>
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-pressed={mutedNow}
          aria-label={selfMuted || deaf ? t("guild.voice.unmute") : t("guild.voice.mute")}
          title={selfMuted || deaf ? t("guild.voice.unmute") : t("guild.voice.mute")}
          onClick={toggleMute}
          className={`${round} ${mutedNow ? on : idle}`}
        >
          {mutedNow ? <MicOffIcon className="size-5" /> : <MicIcon className="size-5" />}
        </button>
        <button
          type="button"
          aria-pressed={deaf}
          aria-label={selfDeafened ? t("guild.voice.undeafen") : t("guild.voice.deafen")}
          title={selfDeafened ? t("guild.voice.undeafen") : t("guild.voice.deafen")}
          onClick={toggleDeafen}
          className={`${round} ${deaf ? on : idle}`}
        >
          {deaf ? <HeadphonesOffIcon className="size-5" /> : <HeadphonesIcon className="size-5" />}
        </button>
        <VideoButton
          pressed={cameraOn}
          busy={cameraBusy}
          gate={gateFor(perms, P.video)}
          label={cameraOn ? t("guild.video.cameraOff") : t("guild.video.cameraOn")}
          reason={t("guild.video.needsVideo")}
          onClick={() => void toggleCamera()}
          icon={cameraOn ? <CameraIcon className="size-5" /> : <VideoOffIcon className="size-5" />}
        />
        <VideoButton
          pressed={sharing === "on"}
          busy={sharing === "starting"}
          gate={gateFor(perms, P.stream)}
          unsupported={!displayMediaSupported()}
          label={sharing === "on" ? t("guild.video.stopShare") : t("guild.video.startShare")}
          reason={t("guild.video.needsStream")}
          unsupportedReason={t("guild.video.err.share.unsupported")}
          onClick={() => void (sharing === "on" ? stopShare() : startShare())}
          icon={<MonitorIcon className="size-5" />}
        />
        <button
          type="button"
          aria-expanded={panel}
          aria-label={t("guild.voice.settings")}
          title={t("guild.voice.settings")}
          onClick={() => setPanel((p) => !p)}
          className={`${round} ${panel ? "bg-accent/15 text-accent-fg" : idle}`}
        >
          <SettingsIcon className="size-5" />
        </button>
        <button
          type="button"
          aria-label={t("guild.voice.leave")}
          title={t("guild.voice.leave")}
          onClick={leaveVoice}
          className={`${round} bg-red-600 text-white hover:bg-red-700`}
        >
          <PhoneOffIcon className="size-5" />
        </button>
      </div>
      {(gateFor(perms, P.video) !== "ok" || gateFor(perms, P.stream) !== "ok") && (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {[
            gateFor(perms, P.video) !== "ok" ? t("guild.video.needsVideo") : "",
            gateFor(perms, P.stream) !== "ok" ? t("guild.video.needsStream") : "",
          ]
            .filter(Boolean)
            .join(" ")}
        </p>
      )}
      {me?.srvMuted && <p className="text-xs text-red-700 dark:text-red-400">{t("guild.voice.serverMutedYou")}</p>}
      {me?.srvDeafened && (
        <p className="text-xs text-red-700 dark:text-red-400">{t("guild.voice.serverDeafenedYou")}</p>
      )}
      {prefs.pushToTalk && (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {t("guild.voice.ptt", { key: keyLabel(prefs.pushToTalkKey) })}
          {pttHeld && (
            <strong className="ms-2 text-emerald-700 dark:text-emerald-400">{t("guild.voice.pttTalking")}</strong>
          )}
        </p>
      )}
      <p className="text-xs text-zinc-500 dark:text-zinc-400">{t("guild.voice.notice")}</p>
      {panel && (
        <div className="max-h-[60dvh] space-y-2 overflow-y-auto">
          <VoiceSettingsPanel />
          <CameraPanel />
          <ShareSettingsPanel />
        </div>
      )}
    </section>
  );
}

/** Camera / share toggle. Without the permission it stays visible but disabled, with the reason in text. */
function VideoButton(p: {
  pressed: boolean;
  busy: boolean;
  gate: "ok" | "needsPermission";
  unsupported?: boolean;
  label: string;
  reason: string;
  unsupportedReason?: string;
  onClick: () => void;
  icon: ReactNode;
}) {
  const blocked = p.gate !== "ok" || !!p.unsupported;
  const why = p.gate !== "ok" ? p.reason : p.unsupported ? p.unsupportedReason : undefined;
  return (
    <button
      type="button"
      aria-pressed={p.pressed}
      aria-disabled={blocked || p.busy || undefined}
      aria-label={why ? `${p.label}. ${why}` : p.label}
      title={why ?? p.label}
      onClick={blocked || p.busy ? undefined : p.onClick}
      className={`${round} ${p.pressed ? "bg-emerald-600 text-white hover:bg-emerald-700" : idle} ${blocked ? "opacity-50" : ""}`}
    >
      {p.busy ? <Spinner className="size-5" /> : p.icon}
    </button>
  );
}

function VoiceSettingsPanel() {
  const t = useDynamicT();
  const [devices, setDevices] = useState<DeviceLists>({ inputs: [], outputs: [] });
  const [level, setLevel] = useState(0);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState(false);
  const stop = useRef<(() => void) | null>(null);
  useSyncExternalStore(settingsStore().subscribe, settingsStore().getSnapshot);
  const prefs = readVoiceSettings();

  useEffect(() => {
    let live = true;
    void listDevices().then((d) => live && setDevices(d));
    const onChange = () => void listDevices().then((d) => live && setDevices(d));
    navigator.mediaDevices?.addEventListener?.("devicechange", onChange);
    return () => {
      live = false;
      navigator.mediaDevices?.removeEventListener?.("devicechange", onChange);
    };
  }, []);
  useEffect(() => () => stop.current?.(), []);

  async function toggleTest() {
    if (testing) {
      stop.current?.();
      stop.current = null;
      setTesting(false);
      return;
    }
    setTestError(false);
    try {
      stop.current = await startMicTest(prefs, setLevel);
      setTesting(true);
    } catch {
      setTestError(true);
    }
  }

  const field =
    "mt-1 min-h-11 w-full rounded-xl border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-800";
  const label = (d: MediaDeviceInfo, i: number) =>
    d.label || t(d.kind === "audioinput" ? "guild.voice.micFallback" : "guild.voice.speakerFallback", { n: i + 1 });
  return (
    <div className="space-y-3 rounded-xl bg-zinc-50 p-3 ring-1 ring-zinc-200 dark:bg-zinc-800/60 dark:ring-zinc-700">
      <label className="block text-sm font-medium">
        {t("guild.voice.inputDevice")}
        <select
          value={prefs.deviceId}
          onChange={(e) => settingsStore().set("device", "voiceInputDevice", e.target.value)}
          className={field}
        >
          <option value="">{t("guild.voice.defaultDevice")}</option>
          {devices.inputs.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {label(d, i)}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm font-medium">
        {t("guild.voice.outputDevice")}
        <select
          value={prefs.outputDevice}
          disabled={!canChooseOutput()}
          onChange={(e) => settingsStore().set("device", "voiceOutputDevice", e.target.value)}
          className={`${field} disabled:opacity-60`}
        >
          <option value="">{t("guild.voice.defaultDevice")}</option>
          {devices.outputs.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {label(d, i)}
            </option>
          ))}
        </select>
        {!canChooseOutput() && (
          <span className="mt-1 block text-xs font-normal text-zinc-500 dark:text-zinc-400">
            {t("guild.voice.outputUnsupported")}
          </span>
        )}
      </label>
      <div>
        <button
          type="button"
          aria-pressed={testing}
          onClick={() => void toggleTest()}
          className="min-h-11 rounded-xl px-4 text-sm font-medium ring-1 ring-zinc-300 hover:bg-zinc-100 aria-pressed:bg-accent/15 dark:ring-zinc-600 dark:hover:bg-zinc-700"
        >
          {testing ? t("guild.voice.micTestStop") : t("guild.voice.micTest")}
        </button>
        <div
          role="meter"
          aria-label={t("guild.voice.micLevel")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(level)}
          className="mt-2 h-2 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700"
        >
          <div className="h-full bg-emerald-500 transition-[width] duration-100" style={{ width: `${level}%` }} />
        </div>
        {testError && (
          <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
            {t("guild.voice.micTestFailed")}
          </p>
        )}
      </div>
    </div>
  );
}
