import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useDynamicT } from "../../i18n/core";
import { settingsStore } from "../../lib/settingsStore";
import { cameraFilterCss, setCameraFilter, useCameraFilter } from "../../lib/voice/cameraFilter";
import { cameraFpsCap, cameraPlan, screenPlan } from "../../lib/voice/videoConfig";
import { answer4kConfirm, startPreview, stopPreview } from "../../lib/voice/videoStore";
import { readVideoSettings } from "../../lib/voice/voiceSettings";
import { useVoice } from "../../lib/voice/voiceStore";
import { useDialog } from "../useDialog";

const field =
  "mt-1 min-h-11 w-full rounded-xl border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-800";
const set = (key: string, value: unknown) => settingsStore().set("user", key, value);

async function videoInputs(): Promise<MediaDeviceInfo[]> {
  try {
    return ((await navigator.mediaDevices?.enumerateDevices?.()) ?? []).filter((d) => d.kind === "videoinput");
  } catch {
    return [];
  }
}

function Select(p: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: [string, string, boolean?][];
}) {
  return (
    <label className="block text-sm font-medium">
      {p.label}
      <select value={p.value} onChange={(e) => p.onChange(e.target.value)} className={field}>
        {p.options.map(([v, text, off]) => (
          <option key={v} value={v} disabled={off}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Camera device, quality, mirror, brightness/contrast (local preview only) and a test preview. Works before joining too. */
export function CameraPanel() {
  const t = useDynamicT();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const preview = useVoice((s) => s.preview);
  const live = useVoice((s) => s.cameraStream);
  const error = useVoice((s) => s.videoError);
  const egress = useVoice((s) => s.egress);
  const filter = useCameraFilter();
  const vid = useRef<HTMLVideoElement>(null);
  useSyncExternalStore(settingsStore().subscribe, settingsStore().getSnapshot);
  const s = readVideoSettings();
  const shown = live ?? preview;
  const plan = cameraPlan(s, egress);

  useEffect(() => {
    let on = true;
    const load = () => void videoInputs().then((d) => on && setDevices(d));
    load();
    navigator.mediaDevices?.addEventListener?.("devicechange", load);
    return () => {
      on = false;
      navigator.mediaDevices?.removeEventListener?.("devicechange", load);
    };
  }, []);
  useEffect(() => () => stopPreview(), []);
  useEffect(() => {
    const v = vid.current;
    if (v && v.srcObject !== shown) v.srcObject = shown;
  }, [shown]);

  const res = (v: number) => [String(v), `${v}p`] as [string, string];
  return (
    <div className="space-y-3 rounded-xl bg-zinc-50 p-3 ring-1 ring-zinc-200 dark:bg-zinc-800/60 dark:ring-zinc-700">
      <div className="relative aspect-video overflow-hidden rounded-xl bg-zinc-950">
        <video
          ref={vid}
          autoPlay
          playsInline
          muted
          aria-label={t("guild.video.previewLabel")}
          style={{ transform: s.cameraMirror ? "scaleX(-1)" : undefined, filter: cameraFilterCss(filter) }}
          className="size-full object-cover"
        />
        {!shown && (
          <p className="absolute inset-0 flex items-center justify-center p-3 text-center text-sm text-zinc-400">
            {t("guild.video.previewOff")}
          </p>
        )}
      </div>
      {!live && (
        <button
          type="button"
          aria-pressed={!!preview}
          onClick={() => (preview ? stopPreview() : void startPreview())}
          className="min-h-11 rounded-xl px-4 text-sm font-medium ring-1 ring-zinc-300 hover:bg-zinc-100 aria-pressed:bg-accent/15 dark:ring-zinc-600 dark:hover:bg-zinc-700"
        >
          {preview ? t("guild.video.previewStop") : t("guild.video.previewStart")}
        </button>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {t(error)}
        </p>
      )}
      <label className="block text-sm font-medium">
        {t("guild.video.device")}
        <select
          value={s.deviceId}
          onChange={(e) => settingsStore().set("device", "videoInputDevice", e.target.value)}
          className={field}
        >
          <option value="">{t("guild.voice.defaultDevice")}</option>
          {devices.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || t("guild.video.cameraFallback", { n: i + 1 })}
            </option>
          ))}
        </select>
      </label>
      <Select
        label={t("guild.video.resolution")}
        value={String(s.cameraResolution)}
        onChange={(v) => set("cameraResolution", v)}
        options={[360, 480, 720, 1080].map(res)}
      />
      <Select
        label={t("guild.video.fps")}
        value={String(plan.fps)}
        onChange={(v) => set("cameraFps", v)}
        options={[
          ["15", "15"],
          ["30", "30"],
          ["60", "60", cameraFpsCap(s.cameraResolution) < 60],
        ]}
      />
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={s.cameraMirror}
          onChange={(e) => set("cameraMirror", e.target.checked)}
          className="size-5"
        />
        {t("guild.video.mirror")}
      </label>
      <label className="block text-sm font-medium">
        {t("guild.video.brightness")}
        <input
          type="range"
          min={50}
          max={150}
          step={5}
          value={filter.brightness}
          onChange={(e) => setCameraFilter({ brightness: Number(e.target.value) })}
          className="mt-1 h-11 w-full"
        />
      </label>
      <label className="block text-sm font-medium">
        {t("guild.video.contrast")}
        <input
          type="range"
          min={50}
          max={150}
          step={5}
          value={filter.contrast}
          onChange={(e) => setCameraFilter({ contrast: Number(e.target.value) })}
          className="mt-1 h-11 w-full"
        />
      </label>
      <p className="text-xs text-zinc-500 dark:text-zinc-400">{t("guild.video.filterNote")}</p>
    </div>
  );
}

/** Screen share quality: resolution, fps, bitrate cap, content hint, system audio, codec. */
export function ShareSettingsPanel() {
  const t = useDynamicT();
  const egress = useVoice((s) => s.egress);
  useSyncExternalStore(settingsStore().subscribe, settingsStore().getSnapshot);
  const s = readVideoSettings();
  const plan = screenPlan(s, egress);
  const o = (...v: [string, string][]) => v;
  return (
    <div className="space-y-3 rounded-xl bg-zinc-50 p-3 ring-1 ring-zinc-200 dark:bg-zinc-800/60 dark:ring-zinc-700">
      <Select
        label={t("guild.video.share.resolution")}
        value={String(s.screenResolution)}
        onChange={(v) => set("screenResolution", v)}
        options={o(["720", "720p"], ["1080", "1080p"], ["1440", "1440p"], ["2160", "4K"])}
      />
      <Select
        label={t("guild.video.fps")}
        value={String(s.screenFps)}
        onChange={(v) => set("screenFps", v)}
        options={o(["15", "15"], ["30", "30"], ["60", "60"])}
      />
      <label className="block text-sm font-medium">
        {t("guild.video.share.bitrate", { kbps: plan.maxKbps })}
        <input
          type="range"
          min={1000}
          max={20000}
          step={500}
          value={s.screenBitrateKbps}
          onChange={(e) => set("screenBitrateKbps", Number(e.target.value))}
          className="mt-1 h-11 w-full"
        />
      </label>
      {plan.qualityLimited && (
        <p className="text-xs text-amber-700 dark:text-amber-400">{t("guild.video.share.limited")}</p>
      )}
      {egress !== "ok" && (
        <p className="text-xs text-amber-700 dark:text-amber-400">{t("guild.video.share.reduced")}</p>
      )}
      <Select
        label={t("guild.video.share.hint")}
        value={s.screenContentHint}
        onChange={(v) => set("screenContentHint", v)}
        options={o(["motion", t("guild.video.share.hint.motion")], ["detail", t("guild.video.share.hint.detail")])}
      />
      <Select
        label={t("guild.video.codec")}
        value={s.codec}
        onChange={(v) => set("videoCodecPreference", v)}
        options={o(["auto", t("guild.video.codec.auto")], ["av1", "AV1"], ["vp9", "VP9"], ["h264", "H.264"])}
      />
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={s.screenShareAudio}
          onChange={(e) => set("screenShareAudio", e.target.checked)}
          className="size-5"
        />
        {t("guild.video.share.audio")}
      </label>
    </div>
  );
}

/** Asks before a 4K (or above 12 Mbps) share, because one viewer uses about 6-11 GB an hour. */
export function Confirm4kDialog() {
  const t = useDynamicT();
  const open = useVoice((s) => s.confirm4k);
  if (!open) return null;
  return <Confirm4kBody onAnswer={answer4kConfirm} title={t("guild.video.confirm4k.title")} />;
}

function Confirm4kBody({ onAnswer, title }: { onAnswer: (ok: boolean) => void; title: string }) {
  const t = useDynamicT();
  const dialog = useDialog(() => onAnswer(false));
  return (
    <div
      className="fade-in fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/50 p-3 backdrop-blur-sm"
      onClick={() => onAnswer(false)}
    >
      <div
        {...dialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="v4k-title"
        aria-describedby="v4k-body"
        onClick={(e) => e.stopPropagation()}
        className="pop-in w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl ring-1 ring-zinc-900/10 dark:bg-zinc-900 dark:ring-white/10"
      >
        <h2 id="v4k-title" className="text-lg font-semibold">
          {title}
        </h2>
        <p id="v4k-body" className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">
          {t("guild.video.confirm4k.body")}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => onAnswer(false)}
            className="min-h-11 rounded-xl px-4 text-sm font-medium ring-1 ring-zinc-300 hover:bg-zinc-100 dark:ring-zinc-600 dark:hover:bg-zinc-800"
          >
            {t("guild.video.confirm4k.cancel")}
          </button>
          <button
            type="button"
            onClick={() => onAnswer(true)}
            className="min-h-11 rounded-xl bg-accent px-4 text-sm font-semibold text-accent-ink hover:opacity-90"
          >
            {t("guild.video.confirm4k.ok")}
          </button>
        </div>
      </div>
    </div>
  );
}
