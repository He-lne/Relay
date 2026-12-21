import { useCallback, useEffect, useState } from "react";
import { formatBytes, type GalleryTab, type Message } from "../../../shared/types";
import { api, mediaUrl } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { formatDuration } from "../../lib/media";
import { DownloadIcon, FileIcon, LinkIcon, PlayIcon, Spinner, StarIcon } from "../ui";
import { VoicePlayer } from "./VoicePlayer";
import { type Props } from "./infoParts";

const URL_RE = /https?:\/\/[^\s<]+[^\s<.,:;"')\]!?]/g;

export function SharedContent({ room, me, onJump, onOpenImage }: Props) {
  const [tab, setTab] = useState<Tab>("media");
  const [items, setItems] = useState<Message[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setItems(null);
    const req =
      tab === "starred"
        ? api.starred(room.id).then((r) => ({ messages: r.messages, hasMore: false }))
        : api.gallery(room.id, tab);
    req
      .then((r) => {
        if (cancelled) return;
        setItems(r.messages);
        setHasMore(r.hasMore);
      })
      .catch(() => !cancelled && setItems([]));
    return () => {
      cancelled = true;
    };
  }, [room.id, tab]);

  const loadMore = useCallback(async () => {
    const last = items?.at(-1);
    if (!last || loadingMore || tab === "starred") return;
    setLoadingMore(true);
    try {
      const r = await api.gallery(room.id, tab, { createdAt: last.createdAt, id: last.id });
      setItems((prev) => [...(prev ?? []), ...r.messages]);
      setHasMore(r.hasMore);
    } finally {
      setLoadingMore(false);
    }
  }, [items, loadingMore, room.id, tab]);

  return (
    <>
      <nav
        className="no-scrollbar divider-b sticky top-0 z-10 flex overflow-x-auto bg-white px-4 dark:bg-zinc-900"
        aria-label="Shared content"
      >
        {TABS.map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            aria-current={tab === id ? "page" : undefined}
            className={`min-w-16 flex-1 shrink-0 border-b-2 py-2.5 text-sm font-medium transition ${
              tab === id
                ? "border-accent text-zinc-900 dark:text-zinc-100"
                : "border-transparent text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      <div className="p-3">
        {!items ? (
          <div className="flex justify-center py-10 text-zinc-400">
            <Spinner className="size-5" />
          </div>
        ) : items.length === 0 ? (
          <p className="py-10 text-center text-sm text-zinc-500 dark:text-zinc-400">
            {
              {
                media: "No photos or videos yet.",
                files: "No documents yet.",
                links: "No links yet.",
                voice: "No voice messages yet.",
                starred: "Long-press or right-click a message and tap Star to keep it here.",
              }[tab]
            }
          </p>
        ) : tab === "media" ? (
          <div className="grid grid-cols-3 gap-1">
            {items.map((m) => (
              <MediaTile
                key={m.id}
                message={m}
                onOpen={() => (m.kind === "image" ? onOpenImage(mediaUrl(m.roomId, m.id), m.body) : onJump(m.id))}
              />
            ))}
          </div>
        ) : (
          <ul className="space-y-1">
            {items.map((m) => (
              <li key={m.id}>
                {tab === "files" ? (
                  <FileRow message={m} meId={me.id} onJump={() => onJump(m.id)} />
                ) : tab === "links" ? (
                  <LinksRow message={m} meId={me.id} onJump={() => onJump(m.id)} />
                ) : tab === "voice" ? (
                  <VoiceRow message={m} meId={me.id} onJump={() => onJump(m.id)} />
                ) : (
                  <StarRow message={m} meId={me.id} onJump={() => onJump(m.id)} />
                )}
              </li>
            ))}
          </ul>
        )}
        {hasMore && (
          <button
            onClick={loadMore}
            disabled={loadingMore}
            className="mx-auto mt-3 flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium text-accent-fg hover:bg-accent/10"
          >
            {loadingMore && <Spinner className="size-4" />}
            Load more
          </button>
        )}
      </div>
    </>
  );
}

function MediaTile({ message: m, onOpen }: { message: Message; onOpen: () => void }) {
  const src = mediaUrl(m.roomId, m.id);
  return (
    <button
      onClick={onOpen}
      className="group relative aspect-square overflow-hidden rounded-lg bg-zinc-200 dark:bg-zinc-800"
      aria-label={m.kind === "video" ? "Play video" : "Open photo"}
    >
      {m.kind === "image" ? (
        <img
          src={src}
          alt={m.body || "Photo"}
          loading="lazy"
          decoding="async"
          className="size-full object-cover transition group-hover:scale-105"
        />
      ) : (
        <>
          <video src={`${src}#t=0.1`} preload="metadata" muted playsInline className="size-full object-cover" />
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="flex size-9 items-center justify-center rounded-full bg-black/50 text-white">
              <PlayIcon className="size-4 translate-x-px" />
            </span>
          </span>
          {m.meta?.duration ? (
            <span className="absolute right-1 bottom-1 rounded bg-black/60 px-1 text-[10px] text-white tabular-nums">
              {formatDuration(m.meta.duration)}
            </span>
          ) : null}
        </>
      )}
    </button>
  );
}

function RowMeta({ message: m, meId, onJump }: { message: Message; meId: string; onJump: () => void }) {
  return (
    <span className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
      <span className="truncate">
        {m.userId === meId ? "You" : m.displayName} · {formatDateTime(m.createdAt)}
      </span>
      <button onClick={onJump} className="shrink-0 font-medium text-accent-fg hover:underline">
        Show in chat
      </button>
    </span>
  );
}

function FileRow({ message: m, meId, onJump }: { message: Message; meId: string; onJump: () => void }) {
  const name = m.meta?.name ?? "Document";
  return (
    <div className="flex items-center gap-3 rounded-xl p-2 hover:bg-zinc-50 dark:hover:bg-zinc-800/60">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent-fg">
        <FileIcon className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{name}</span>
        <span className="block text-xs text-zinc-500 dark:text-zinc-400">{formatBytes(m.meta?.size ?? 0)}</span>
        <RowMeta message={m} meId={meId} onJump={onJump} />
      </span>
      <a
        href={mediaUrl(m.roomId, m.id)}
        download={name}
        className="rounded-full p-2 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
        aria-label={`Download ${name}`}
      >
        <DownloadIcon className="size-5" />
      </a>
    </div>
  );
}

function LinksRow({ message: m, meId, onJump }: { message: Message; meId: string; onJump: () => void }) {
  const links = [...new Set(m.body.match(URL_RE) ?? [])];
  return (
    <div className="space-y-1 rounded-xl p-2 hover:bg-zinc-50 dark:hover:bg-zinc-800/60">
      {links.map((href) => {
        let host = href;
        try {
          host = new URL(href).hostname.replace(/^www\./, "");
        } catch {
          // keep raw
        }
        return (
          <a
            key={href}
            href={href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="flex items-center gap-3"
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
              <LinkIcon className="size-5" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{host}</span>
              <span className="block truncate text-xs text-accent-fg">{href}</span>
            </span>
          </a>
        );
      })}
      <div className="pl-13">
        <RowMeta message={m} meId={meId} onJump={onJump} />
      </div>
    </div>
  );
}

function VoiceRow({ message: m, meId, onJump }: { message: Message; meId: string; onJump: () => void }) {
  return (
    <div className="rounded-xl bg-zinc-50 p-3 dark:bg-zinc-800/60">
      <VoicePlayer id={`gallery-${m.id}`} src={mediaUrl(m.roomId, m.id)} meta={m.meta} mine={false} />
      <div className="mt-1.5">
        <RowMeta message={m} meId={meId} onJump={onJump} />
      </div>
    </div>
  );
}

function StarRow({ message: m, meId, onJump }: { message: Message; meId: string; onJump: () => void }) {
  const text =
    m.kind === "text"
      ? m.body
      : m.kind === "image"
        ? `📷 ${m.body || "Photo"}`
        : m.kind === "video"
          ? `🎥 ${m.body || "Video"}`
          : m.kind === "voice"
            ? "🎤 Voice message"
            : m.kind === "file"
              ? `📄 ${m.meta?.name ?? "Document"}`
              : "Message";
  return (
    <div className="flex gap-3 rounded-xl p-2 hover:bg-zinc-50 dark:hover:bg-zinc-800/60">
      <StarIcon filled className="mt-0.5 size-4 shrink-0 text-amber-500" />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-3 text-sm whitespace-pre-wrap">{text}</span>
        <RowMeta message={m} meId={meId} onJump={onJump} />
      </span>
    </div>
  );
}

type Tab = GalleryTab | "starred";

const TABS: [Tab, string][] = [
  ["media", "Media"],
  ["files", "Files"],
  ["links", "Links"],
  ["voice", "Voice"],
  ["starred", "Starred"],
];
