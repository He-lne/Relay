import { useCallback, useEffect, useState } from "react";
import { type GroupMember } from "../../../shared/types";
import { api } from "../../lib/api";
import { AddMembersDialog, PopMenu, type MenuItem } from "../Dialogs";
import { Avatar, MoreIcon, ShieldIcon, Spinner, TrashIcon, UserPlusIcon, XIcon } from "../ui";
import { type Props, Section } from "./infoParts";

export function Members({ room, me, rooms, onRoomsChanged }: Props) {
  const [members, setMembers] = useState<GroupMember[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; items: MenuItem[]; title: string } | null>(null);
  const isAdmin = room.role === "admin";

  const load = useCallback(() => {
    api
      .members(room.id)
      .then((r) => setMembers(r.members))
      .catch(() => setMembers([]));
  }, [room.id]);
  useEffect(load, [load, room.memberCount]);

  function memberMenu(m: GroupMember, at: { x: number; y: number }) {
    setMenu({
      at,
      title: m.displayName,
      items: [
        {
          icon: <ShieldIcon />,
          label: m.groupRole === "admin" ? "Remove as admin" : "Make group admin",
          onClick: () =>
            api.setMemberRole(room.id, m.id, m.groupRole === "admin" ? "member" : "admin").then(load, () => {}),
        },
        {
          icon: <TrashIcon />,
          label: "Remove from group",
          danger: true,
          onClick: () => {
            if (confirm(`Remove ${m.displayName} from the group?`))
              api.removeMember(room.id, m.id).then(
                () => (load(), onRoomsChanged()),
                () => {},
              );
          },
        },
        {
          icon: <XIcon />,
          label: "Remove and ban",
          hint: "Can't rejoin with an invite link",
          danger: true,
          onClick: () => {
            if (confirm(`Remove ${m.displayName} and ban them? Invite links won't let them back in.`))
              api.removeMember(room.id, m.id, true).then(
                () => (load(), onRoomsChanged()),
                () => {},
              );
          },
        },
      ],
    });
  }

  return (
    <Section
      title={`${room.memberCount} members`}
      action={
        isAdmin && (
          <button
            onClick={() => setAdding(true)}
            className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent/10"
          >
            <UserPlusIcon className="size-4" /> Add
          </button>
        )
      }
    >
      {!members ? (
        <div className="flex justify-center py-6 text-zinc-400">
          <Spinner />
        </div>
      ) : (
        <ul className="space-y-0.5">
          {members.map((m) => (
            <li key={m.id} className="flex items-center gap-3 rounded-xl px-2 py-1.5">
              <Avatar name={m.displayName} seed={m.id} user={m} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{m.id === me.id ? "You" : m.displayName}</span>
                <span className="block truncate text-xs text-zinc-500 dark:text-zinc-400">
                  <bdi>@{m.username}</bdi>
                </span>
              </span>
              {m.groupRole === "admin" && (
                <span className="rounded-md bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent-fg uppercase">
                  Admin
                </span>
              )}
              {isAdmin && m.id !== me.id && (
                <button
                  onClick={(e) => memberMenu(m, { x: e.clientX - 200, y: e.clientY })}
                  className="rounded-full p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800"
                  aria-label={`Options for ${m.displayName}`}
                >
                  <MoreIcon className="size-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {adding && members && (
        <AddMembersDialog
          room={room}
          rooms={rooms}
          existing={members.map((m) => m.id)}
          onAdded={() => {
            load();
            onRoomsChanged();
          }}
          onClose={() => setAdding(false)}
        />
      )}
      {menu && <PopMenu at={menu.at} title={menu.title} items={menu.items} onClose={() => setMenu(null)} />}
    </Section>
  );
}
