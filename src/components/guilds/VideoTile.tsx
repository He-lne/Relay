import { useEffect, useRef, useState } from "react";
import { useDynamicT } from "../../i18n/core";
import { pipSupported } from "../../lib/voice/videoConfig";
import { MonitorIcon, VideoIcon, XIcon } from "../ui";
import { SpeakerIcon } from "./VoiceIcons";

const btn =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-zinc-900/70 text-white transition hover:bg-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 aria-pressed:bg-red-600";

export interface VideoTileProps {
  /** Who and what: "Ann, screen". */
  label: string;
  kind: "camera" | "screen";
  stream: MediaStream | null;
  /** My own tile: mirrored and filtered only here, never sent anywhere; audio never plays. */
  local?: boolean;
  mirror?: boolean;
  filter?: string;
  /** This stream's audio is muted for me (the share's system sound). */
  muted?: boolean;
  focused?: boolean;
  onFocus?: () => void;
  onToggleMute?: () => void;
  /** Remote tiles: stop watching. Local tiles: stop camera / stop sharing. */
  onClose?: () => void;
  closeLabel?: string;
}

const hasAudio = (s: MediaStream | null) => !!s && s.getAudioTracks().length > 0;

/** One live video with its own controls: focus (click the picture), mute its sound, picture-in-picture, fullscreen, stop. */
export function VideoTile(p: VideoTileProps) {
  const t = useDynamicT();
  const box = useRef<HTMLDivElement>(null);
  const vid = useRef<HTMLVideoElement>(null);
  const [fs, setFs] = useState(false);
  const [pip, setPip] = useState(false);

  useEffect(() => {
    const v = vid.current;
    if (!v) return;
    if (v.srcObject !== p.stream) v.srcObject = p.stream;
    if (p.stream) void v.play?.().catch(() => {});
  }, [p.stream]);
  // Let go of the decoder when the tile goes away (the tracks themselves belong to the store).
  useEffect(() => {
    const v = vid.current;
    return () => {
      if (v) v.srcObject = null;
    };
  }, []);
  useEffect(() => {
    const on = () => setFs(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  useEffect(() => {
    const v = vid.current;
    if (!v) return;
    const enter = () => setPip(true);
    const leave = () => setPip(false);
    v.addEventListener("enterpictureinpicture", enter);
    v.addEventListener("leavepictureinpicture", leave);
    return () => {
      v.removeEventListener("enterpictureinpicture", enter);
      v.removeEventListener("leavepictureinpicture", leave);
    };
  }, []);

  const togglePip = async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await vid.current?.requestPictureInPicture();
    } catch {
      /* the browser refused (no video yet, or policy) */
    }
  };
  const toggleFs = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await box.current?.requestFullscreen?.();
    } catch {
      /* not allowed */
    }
  };

  const Icon = p.kind === "screen" ? MonitorIcon : VideoIcon;
  const audio = !p.local && hasAudio(p.stream);
  return (
    <div
      ref={box}
      data-testid="video-tile"
      className="group relative flex min-h-40 min-w-0 items-center justify-center overflow-hidden rounded-2xl bg-zinc-950 ring-1 ring-zinc-800"
    >
      <video
        ref={vid}
        autoPlay
        playsInline
        muted={p.local || p.muted}
        aria-label={p.label}
        style={{
          ...(p.local && p.mirror ? { transform: "scaleX(-1)" } : {}),
          ...(p.local && p.filter ? { filter: p.filter } : {}),
        }}
        className={`size-full ${p.kind === "screen" ? "object-contain" : "object-cover"}`}
      />
      {/* The picture itself is the focus button: a real button so the keyboard can use it. */}
      {p.onFocus && (
        <button
          type="button"
          onClick={p.onFocus}
          aria-pressed={!!p.focused}
          aria-label={
            p.focused ? t("guild.video.unfocus", { name: p.label }) : t("guild.video.focus", { name: p.label })
          }
          className="absolute inset-0 cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-sky-400"
        />
      )}
      <span className="pointer-events-none absolute start-2 top-2 flex max-w-[70%] items-center gap-1 rounded-lg bg-zinc-900/70 px-2 py-1 text-xs text-white">
        <Icon className="size-3.5 shrink-0" />
        <span className="truncate">{p.label}</span>
      </span>
      <div className="absolute inset-x-2 bottom-2 flex flex-wrap items-center justify-end gap-1">
        {audio && p.onToggleMute && (
          <button
            type="button"
            aria-pressed={!!p.muted}
            aria-label={
              p.muted
                ? t("guild.video.unmuteStream", { name: p.label })
                : t("guild.video.muteStream", { name: p.label })
            }
            title={
              p.muted
                ? t("guild.video.unmuteStream", { name: p.label })
                : t("guild.video.muteStream", { name: p.label })
            }
            onClick={p.onToggleMute}
            className={btn}
          >
            <SpeakerIcon className="size-5" />
          </button>
        )}
        {!p.local && pipSupported() && (
          <button
            type="button"
            aria-pressed={pip}
            aria-label={t("guild.video.pip", { name: p.label })}
            title={t("guild.video.pip", { name: p.label })}
            onClick={() => void togglePip()}
            className={btn}
          >
            <PipIcon />
          </button>
        )}
        <button
          type="button"
          aria-pressed={fs}
          aria-label={t("guild.video.fullscreen", { name: p.label })}
          title={t("guild.video.fullscreen", { name: p.label })}
          onClick={() => void toggleFs()}
          className={btn}
        >
          <FullscreenIcon />
        </button>
        {p.onClose && (
          <button
            type="button"
            aria-label={p.closeLabel}
            title={p.closeLabel}
            onClick={p.onClose}
            className={`${btn} bg-red-700/80 hover:bg-red-700`}
          >
            <XIcon className="size-5" />
          </button>
        )}
      </div>
    </div>
  );
}

const svg = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  viewBox: "0 0 24 24",
  "aria-hidden": true,
  className: "size-5",
} as const;
const PipIcon = () => (
  <svg {...svg}>
    <rect x="3" y="4" width="18" height="14" rx="2" />
    <rect x="12" y="11" width="7" height="5" rx="1" />
  </svg>
);
const FullscreenIcon = () => (
  <svg {...svg}>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </svg>
);
