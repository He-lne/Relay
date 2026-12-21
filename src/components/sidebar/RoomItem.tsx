import { memo, useRef } from "react";
import { isMuted, type Room } from "../../../shared/types";
import { plainText } from "../../lib/richText";
import { formatListTime } from "../../lib/format";
import { useT } from "../../i18n";
import { RoomAvatar, roomTitle } from "../RoomAvatar";
import { BellOffIcon, LockIcon, PinIcon, UsersIcon } from "../ui";

const LONG_PRESS_MS = 450;

export const RoomItem = memo(function RoomItem({
  room,
  meId,
  active,
  online,
  previews,
  draft,
  onSelect,
  onMenu,
}: {
  room: Room;
  meId: string;
  active: boolean;
  online: boolean;
  previews: boolean;
  draft?: string;
  onSelect: (id: string) => void;
  onMenu: (room: Room, at: { x: number; y: number }) => void;
}) {
  const t = useT();
  const press = useRef<{ timer: number; fired: boolean }>({ timer: 0, fired: false });
  const title = roomTitle(room);
  const last = room.lastMessage;
  const muted = isMuted(room);
  const unread = room.unreadCount > 0 && !active;
  const preview =
    room.status === "pending"
      ? room.secret
        ? room.requestedBy === meId
          ? t("room.preview.waitingSecret")
          : t("room.preview.invitedSecret")
        : room.requestedBy === meId
          ? t("room.preview.requestSent")
          : t("room.preview.requestReceived")
      : last
        ? `${last.userId === meId && !room.saved ? t("common.sender", { name: t("common.you") }) : ""}${plainText(last.preview)}`
        : room.saved
          ? t("room.preview.saved")
          : room.secret
            ? t("room.preview.secret")
            : t("room.preview.empty");

  return (
    <button
      onClick={() => {
        if (press.current.fired) {
          press.current.fired = false;
          return;
        }
        onSelect(room.id);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(room, { x: e.clientX, y: e.clientY });
      }}
      onTouchStart={(e) => {
        const t = e.touches[0];
        press.current.fired = false;
        press.current.timer = window.setTimeout(() => {
          press.current.fired = true;
          navigator.vibrate?.(10);
          onMenu(room, { x: t.clientX, y: t.clientY });
        }, LONG_PRESS_MS);
      }}
      onTouchEnd={() => window.clearTimeout(press.current.timer)}
      onTouchMove={() => window.clearTimeout(press.current.timer)}
      aria-current={active ? "page" : undefined}
      className={`no-callout row-pad flex w-full items-center gap-3 rounded-xl px-3 text-start transition-colors ${
        active ? "bg-accent/10 dark:bg-accent/20" : "hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
      }`}
    >
      <RoomAvatar room={room} online={online} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p
            className={`flex min-w-0 items-center gap-1 truncate text-sm ${unread ? "font-semibold" : "font-medium"} ${
              room.secret ? "text-emerald-700 dark:text-emerald-400" : ""
            }`}
          >
            {room.secret && <LockIcon className="size-3.5 shrink-0" />}
            {room.type === "group" && <UsersIcon className="size-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" />}
            <span className="truncate">{title}</span>
            {muted && (
              <BellOffIcon
                className="size-3.5 shrink-0 text-zinc-500 dark:text-zinc-400"
                aria-label={t("room.muted")}
              />
            )}
          </p>
          {last && (
            <span
              className={`shrink-0 text-xs tabular-nums ${unread && !muted ? "font-semibold text-accent-fg" : "text-zinc-500 dark:text-zinc-400"}`}
            >
              {formatListTime(last.createdAt)}
            </span>
          )}
        </div>
        {previews && (
          <div className="flex items-center gap-2">
            <p
              className={`min-w-0 flex-1 truncate text-sm ${
                unread
                  ? "font-medium text-zinc-800 dark:text-zinc-200"
                  : last
                    ? "text-zinc-500 dark:text-zinc-400"
                    : "text-zinc-500 italic dark:text-zinc-400"
              }`}
            >
              {draft && !active && room.status === "accepted" ? (
                <>
                  <span className="font-medium text-red-600 dark:text-red-400">Draft: </span>
                  {draft.replace(/\s+/g, " ")}
                </>
              ) : (
                preview
              )}
            </p>
            {room.mentions > 0 && !active && (
              <span
                className="pop-in flex size-5 shrink-0 items-center justify-center rounded-full bg-accent text-[12px] font-bold text-accent-ink"
                aria-label={t("room.mentions", { count: room.mentions })}
                title={t("room.mentionedTitle")}
              >
                @
              </span>
            )}
            {unread ? (
              <span
                className={`pop-in flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums ${
                  muted ? "bg-zinc-300 text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200" : "bg-accent text-accent-ink"
                }`}
                aria-label={t("room.unread", { count: room.unreadCount })}
              >
                {room.unreadCount > 99 ? "99+" : room.unreadCount}
              </span>
            ) : (
              room.pinned && (
                <PinIcon
                  className="size-3.5 shrink-0 rotate-45 text-zinc-500 dark:text-zinc-400"
                  aria-label={t("room.pinned")}
                />
              )
            )}
          </div>
        )}
      </div>
      {!previews && unread && (
        <span
          className={`flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold ${muted ? "bg-zinc-300 dark:bg-zinc-700" : "bg-accent text-accent-ink"}`}
        >
          {room.unreadCount > 99 ? "99+" : room.unreadCount}
        </span>
      )}
    </button>
  );
});

/** Shows the part of a message around the search term, with the term in bold. */
export function Highlight({ text, q }: { text: string; q: string }) {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return <>{text}</>;
  const start = Math.max(0, i - 20);
  return (
    <>
      {start > 0 ? "…" : ""}
      {text.slice(start, i)}
      <strong className="font-semibold text-zinc-900 dark:text-zinc-100">{text.slice(i, i + q.length)}</strong>
      {text.slice(i + q.length)}
    </>
  );
}
