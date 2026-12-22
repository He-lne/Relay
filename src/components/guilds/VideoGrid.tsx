import { shownName } from "../../lib/guilds/names";
import type { ReactNode } from "react";
import { useState, useSyncExternalStore } from "react";
import { useDynamicT } from "../../i18n/core";
import { settingsStore } from "../../lib/settingsStore";
import { useGuilds } from "../../lib/guilds/guildStore";
import { cameraFilterCss, useCameraFilter } from "../../lib/voice/cameraFilter";
import { tileKey } from "../../lib/voice/videoConfig";
import {
  dismissVideoError,
  setStreamMuted,
  stopCamera,
  stopShare,
  unwatchStream,
  watchStream,
} from "../../lib/voice/videoStore";
import { findParticipant, useVoice } from "../../lib/voice/voiceStore";
import { readVideoSettings } from "../../lib/voice/voiceSettings";
import { MonitorIcon, Spinner, VideoIcon, XIcon } from "../ui";
import { VideoTile } from "./VideoTile";

export interface StageTile {
  key: string;
  sessionId: string;
  kind: "camera" | "screen";
  name: string;
  state: "unwatched" | "waiting" | "live";
  stream: MediaStream | null;
}

const action =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-medium ring-1 ring-zinc-300 transition hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:ring-zinc-600 dark:hover:bg-zinc-800";

/** Someone else's stream that I am not watching: who and what, no picture, one Watch button (egress is only paid when watched). */
export function WatchCard({ tile, onWatch }: { tile: StageTile; onWatch: () => void }) {
  const t = useDynamicT();
  const what = t(tile.kind === "screen" ? "guild.video.kind.screen" : "guild.video.kind.camera");
  const Icon = tile.kind === "screen" ? MonitorIcon : VideoIcon;
  return (
    <div
      data-testid="watch-card"
      className="flex min-h-40 flex-col items-center justify-center gap-3 rounded-2xl bg-zinc-100 p-4 text-center ring-1 ring-zinc-200 dark:bg-zinc-800/60 dark:ring-zinc-700"
    >
      <Icon className="size-8 text-zinc-500" />
      <p className="text-sm font-medium">{t("guild.video.cardTitle", { name: tile.name, kind: what })}</p>
      <button type="button" onClick={onWatch} className={action}>
        {t("guild.video.watch")}
        <span className="sr-only"> {t("guild.video.cardTitle", { name: tile.name, kind: what })}</span>
      </button>
    </div>
  );
}

interface LayoutProps {
  tiles: StageTile[];
  layout: "grid" | "focus";
  focus: string | null;
  setFocus: (k: string | null) => void;
  muted: Record<string, boolean>;
  local: { camera: MediaStream | null; share: MediaStream | null; mirror: boolean; filter?: string };
  onWatch: (t: StageTile) => void;
  onUnwatch: (t: StageTile) => void;
  onMute: (key: string, muted: boolean) => void;
  onStopCamera: () => void;
  onStopShare: () => void;
}

/** The pure layout: grid (all tiles equal) or focus (one big, the rest in a strip). Click a tile to focus it, click again to go back. */
export function VideoLayout(p: LayoutProps) {
  const t = useDynamicT();
  const label = (x: StageTile) =>
    t("guild.video.cardTitle", {
      name: x.name,
      kind: t(x.kind === "screen" ? "guild.video.kind.screen" : "guild.video.kind.camera"),
    });
  const items: { key: string; node: ReactNode }[] = [];
  if (p.local.camera)
    items.push({
      key: "local|camera",
      node: (
        <VideoTile
          label={t("guild.video.you.camera")}
          kind="camera"
          local
          mirror={p.local.mirror}
          filter={p.local.filter}
          stream={p.local.camera}
          focused={p.focus === "local|camera"}
          onFocus={() => p.setFocus(p.focus === "local|camera" ? null : "local|camera")}
          onClose={p.onStopCamera}
          closeLabel={t("guild.video.cameraOff")}
        />
      ),
    });
  if (p.local.share)
    items.push({
      key: "local|screen",
      node: (
        <VideoTile
          label={t("guild.video.you.screen")}
          kind="screen"
          local
          stream={p.local.share}
          focused={p.focus === "local|screen"}
          onFocus={() => p.setFocus(p.focus === "local|screen" ? null : "local|screen")}
          onClose={p.onStopShare}
          closeLabel={t("guild.video.stopShare")}
        />
      ),
    });
  for (const x of p.tiles) {
    if (x.state === "unwatched") items.push({ key: x.key, node: <WatchCard tile={x} onWatch={() => p.onWatch(x)} /> });
    else if (x.state === "waiting")
      items.push({
        key: x.key,
        node: (
          <div className="flex min-h-40 flex-col items-center justify-center gap-3 rounded-2xl bg-zinc-100 p-4 text-sm dark:bg-zinc-800/60">
            <Spinner className="size-5" />
            <span>{t("guild.video.connecting", { name: label(x) })}</span>
            <button type="button" onClick={() => p.onUnwatch(x)} className={action}>
              {t("guild.video.unwatch")}
            </button>
          </div>
        ),
      });
    else
      items.push({
        key: x.key,
        node: (
          <VideoTile
            label={label(x)}
            kind={x.kind}
            stream={x.stream}
            muted={!!p.muted[x.key]}
            focused={p.focus === x.key}
            onFocus={() => p.setFocus(p.focus === x.key ? null : x.key)}
            onToggleMute={() => p.onMute(x.key, !p.muted[x.key])}
            onClose={() => p.onUnwatch(x)}
            closeLabel={t("guild.video.unwatchNamed", { name: label(x) })}
          />
        ),
      });
  }
  const focused = p.layout === "focus" && items.find((i) => i.key === p.focus);
  if (focused)
    return (
      <div className="flex min-h-0 flex-col gap-2" data-layout="focus">
        <div className="h-[40dvh] min-h-48">{focused.node}</div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {items
            .filter((i) => i !== focused)
            .map((i) => (
              <div key={i.key} className="w-56 shrink-0">
                {i.node}
              </div>
            ))}
        </div>
      </div>
    );
  return (
    <div className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(14rem,1fr))]" data-layout="grid">
      {items.map((i) => (
        <div key={i.key} className="min-w-0">
          {i.node}
        </div>
      ))}
    </div>
  );
}

/** Video area of the open server: banners, layout buttons and the tiles. Renders nothing when nobody is sharing anything. */
export function VideoStage() {
  const t = useDynamicT();
  const phase = useVoice((s) => s.phase);
  const channelId = useVoice((s) => s.channelId);
  const people = useVoice((s) => (s.channelId ? s.channels[s.channelId] : undefined));
  const watching = useVoice((s) => s.watching);
  const streams = useVoice((s) => s.streams);
  const muted = useVoice((s) => s.streamMuted);
  const cameraStream = useVoice((s) => s.cameraStream);
  const shareStream = useVoice((s) => s.shareStream);
  const egress = useVoice((s) => s.egress);
  const videoError = useVoice((s) => s.videoError);
  const meId = useGuilds((s) => s.meId);
  const users = useGuilds((s) => s.users);
  const me = useVoice((s) => (meId ? findParticipant(s.channels, meId) : null));
  const filter = useCameraFilter();
  const [layout, setLayout] = useState<"grid" | "focus">("grid");
  const [focus, setFocus] = useState<string | null>(null);
  useSyncExternalStore(settingsStore().subscribe, settingsStore().getSnapshot);

  if (phase === "idle" || !channelId) return null;
  const tiles: StageTile[] = [];
  for (const pr of people ?? []) {
    if (!pr.sessionId || pr.sessionId === me?.sessionId) continue;
    const u = users[pr.userId];
    const name = shownName(u, t("guild.voice.unknownUser"));
    for (const kind of ["screen", "camera"] as const) {
      if (!pr.media?.some((m) => m.kind === kind)) continue;
      const key = tileKey(pr.sessionId, kind);
      tiles.push({
        key,
        sessionId: pr.sessionId,
        kind,
        name,
        stream: streams[key] ?? null,
        state: !watching[key] ? "unwatched" : streams[key] ? "live" : "waiting",
      });
    }
  }
  const banner =
    egress === "warn"
      ? "guild.video.egress.warn"
      : egress === "critical" || egress === "full"
        ? "guild.video.egress.critical"
        : null;
  const any = tiles.length > 0 || !!cameraStream || !!shareStream;
  if (!any && !banner && !videoError) return null;
  const setMode = (m: "grid" | "focus") => {
    setLayout(m);
    if (m === "grid") setFocus(null);
  };
  const pick = (k: string | null) => {
    setFocus(k);
    setLayout(k ? "focus" : "grid");
  };
  const modeBtn = (m: "grid" | "focus", key: string) => (
    <button
      type="button"
      aria-pressed={layout === m}
      onClick={() => setMode(m)}
      className={`${action} aria-pressed:bg-accent/15`}
    >
      {t(key)}
    </button>
  );
  return (
    <section
      aria-label={t("guild.video.stage")}
      className="max-h-[60dvh] space-y-2 overflow-y-auto border-b border-zinc-200 bg-white p-2 dark:border-zinc-800 dark:bg-zinc-900"
    >
      {banner && (
        <p
          role="status"
          className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"
        >
          {t(banner)}
        </p>
      )}
      {videoError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300"
        >
          <span className="min-w-0 flex-1">{t(videoError)}</span>
          <button
            type="button"
            onClick={dismissVideoError}
            aria-label={t("guild.voice.dismiss")}
            title={t("guild.voice.dismiss")}
            className="-m-2 inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-red-100 dark:hover:bg-red-900"
          >
            <XIcon className="size-4" />
          </button>
        </div>
      )}
      {any && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label={t("guild.video.layout")} className="flex gap-1">
              {modeBtn("grid", "guild.video.layout.grid")}
              {modeBtn("focus", "guild.video.layout.focus")}
            </div>
            <p className="min-w-0 flex-1 text-xs text-zinc-500 dark:text-zinc-400">{t("guild.video.notice")}</p>
          </div>
          <VideoLayout
            tiles={tiles}
            layout={layout}
            focus={focus}
            setFocus={pick}
            muted={muted}
            local={{
              camera: cameraStream,
              share: shareStream,
              mirror: readVideoSettings().cameraMirror,
              filter: cameraFilterCss(filter),
            }}
            onWatch={(x) => watchStream(x.sessionId, x.kind)}
            onUnwatch={(x) => {
              if (focus === x.key) pick(null);
              unwatchStream(x.sessionId, x.kind);
            }}
            onMute={setStreamMuted}
            onStopCamera={() => void stopCamera()}
            onStopShare={() => void stopShare()}
          />
        </>
      )}
    </section>
  );
}
