import { type Me, type Room } from "../../../shared/types";
import { useDrafts } from "../../lib/drafts";
import type { PresenceMap } from "../ChatLayout";
import { RoomItem } from "./RoomItem";

export function RoomList({
  rooms,
  me,
  activeId,
  presence,
  onSelect,
  onMenu,
  empty,
}: {
  rooms: Room[];
  me: Me;
  activeId: string | null;
  presence: PresenceMap;
  onSelect: (id: string) => void;
  onMenu: (room: Room, at: { x: number; y: number }) => void;
  empty: string;
}) {
  const drafts = useDrafts();
  if (rooms.length === 0)
    return <p className="px-4 py-8 text-center text-sm text-zinc-500 dark:text-zinc-400">{empty}</p>;
  return (
    <ul className="space-y-0.5">
      {rooms.map((room) => (
        <li key={room.id}>
          <RoomItem
            room={room}
            meId={me.id}
            active={room.id === activeId}
            online={!!(room.peer && !room.secret && presence[room.peer.id]?.online)}
            previews={me.settings.listPreviews}
            draft={drafts[room.id]}
            onSelect={onSelect}
            onMenu={onMenu}
          />
        </li>
      ))}
    </ul>
  );
}

export function RoomSkeleton() {
  return (
    <ul className="space-y-1 px-1" aria-hidden="true">
      {Array.from({ length: 6 }, (_, i) => (
        <li key={i} className="flex items-center gap-3 px-2 py-2.5">
          <span className="avatar-shape size-10 animate-pulse bg-zinc-200 dark:bg-zinc-800" />
          <span className="flex-1 space-y-2">
            <span className="block h-3 w-1/2 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
            <span className="block h-3 w-3/4 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800/60" />
          </span>
        </li>
      ))}
    </ul>
  );
}
