import { useCallback, useEffect, useRef, useState } from "react";
import { DISAPPEAR_OPTIONS, LIMITS, SLOW_MODE_OPTIONS, type GroupBan, type Room } from "../../../shared/types";
import { api, ApiError } from "../../lib/api";
import { inviteLink } from "../InviteDialog";
import { prepareAvatar } from "../../lib/media";
import { RoomAvatar } from "../RoomAvatar";
import { Avatar, CameraIcon, LinkIcon, MegaphoneIcon, PencilIcon, Spinner, TimerIcon, XIcon } from "../ui";
import { Section, ToggleItem } from "./infoParts";

export function GroupName({ room, onSaved }: { room: Room; onSaved: (r: Room) => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(room.name ?? "");
  const [busy, setBusy] = useState(false);
  if (!editing) {
    return (
      <button
        onClick={() => setEditing(true)}
        className="group mt-3 max-w-full text-xl font-semibold tracking-tight break-words"
        title="Rename group"
      >
        {room.name ?? "Group"}
        <PencilIcon className="ms-1.5 inline size-4 align-[-0.1em] text-zinc-400 opacity-60 group-hover:opacity-100" />
      </button>
    );
  }
  return (
    <form
      className="mt-3 flex w-full gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const { room: updated } = await api.updateRoom(room.id, { name });
          onSaved(updated);
          setEditing(false);
        } finally {
          setBusy(false);
        }
      }}
    >
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={LIMITS.groupNameMax}
        className="min-w-0 flex-1 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent/15 dark:border-zinc-700 dark:bg-zinc-800"
      />
      <button
        disabled={busy || !name.trim()}
        className="rounded-xl bg-accent px-3 text-sm font-semibold text-accent-ink disabled:opacity-50"
      >
        {busy ? <Spinner /> : "Save"}
      </button>
    </form>
  );
}

/** Group admins: invite link, announcement mode and slow mode (like Telegram / Discord). */
export function GroupAdminSettings({ room, onSaved }: { room: Room; onSaved: (r: Room) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function run(label: string, fn: () => Promise<{ room: Room }>) {
    setBusy(label);
    setError(null);
    try {
      onSaved((await fn()).room);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't change that.");
    } finally {
      setBusy(null);
    }
  }

  const link = room.inviteCode ? inviteLink(room.inviteCode) : null;
  return (
    <Section title="Group settings">
      <div className="divide-y divide-zinc-100 overflow-hidden rounded-2xl ring-1 ring-zinc-200 dark:divide-zinc-800 dark:ring-zinc-800">
        <div className="px-4 py-3">
          <div className="flex items-center gap-3 text-sm">
            <LinkIcon className="size-5 text-zinc-500 dark:text-zinc-400" />
            <span className="flex-1">Invite link</span>
            {busy === "invite" && <Spinner className="size-4 text-zinc-400" />}
          </div>
          {link ? (
            <>
              <p
                className="mt-2 truncate rounded-lg bg-zinc-100 px-3 py-2 font-mono text-xs dark:bg-zinc-800"
                title={link}
              >
                {link}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  onClick={() =>
                    navigator.clipboard?.writeText(link).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    })
                  }
                  className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:opacity-90"
                >
                  {copied ? "Copied ✓" : "Copy link"}
                </button>
                <button
                  onClick={() => run("invite", () => api.setInvite(room.id, true))}
                  disabled={!!busy}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium ring-1 ring-zinc-200 hover:bg-zinc-50 dark:ring-zinc-700 dark:hover:bg-zinc-800"
                >
                  Reset link
                </button>
                <button
                  onClick={() => run("invite", () => api.setInvite(room.id, false))}
                  disabled={!!busy}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium text-red-600 ring-1 ring-red-600/25 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  Turn off
                </button>
              </div>
              <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                Anyone with the link can join. Resetting it stops the old link working.
              </p>
            </>
          ) : (
            <button
              onClick={() => run("invite", () => api.setInvite(room.id, true))}
              disabled={!!busy}
              className="mt-2 rounded-lg px-3 py-1.5 text-xs font-semibold text-accent-fg ring-1 ring-accent/30 hover:bg-accent/10"
            >
              Create invite link
            </button>
          )}
        </div>
        <ToggleItem
          icon={busy === "admins" ? <Spinner className="size-5" /> : <MegaphoneIcon className="size-5" />}
          label="Only admins can send messages"
          checked={room.adminsOnly}
          onChange={() => run("admins", () => api.updateRoom(room.id, { adminsOnly: !room.adminsOnly }))}
        />
        <label className="flex items-center gap-3 px-4 py-3 text-sm">
          <TimerIcon className="size-5 text-zinc-500 dark:text-zinc-400" />
          <span className="flex-1">
            Slow mode
            <span className="block text-xs text-zinc-500">Members wait between messages</span>
          </span>
          {busy === "slow" && <Spinner className="size-4 text-zinc-400" />}
          <select
            value={room.slowModeMs}
            disabled={!!busy}
            onChange={(e) => run("slow", () => api.updateRoom(room.id, { slowModeMs: Number(e.target.value) }))}
            className="rounded-lg bg-zinc-100 px-2 py-1.5 text-sm outline-none focus:ring-2 focus:ring-accent/40 dark:bg-zinc-800"
          >
            {SLOW_MODE_OPTIONS.map((o) => (
              <option key={o.ms} value={o.ms}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <p className="mt-2 px-1 text-sm text-red-600 dark:text-red-400">{error}</p>}
      <BannedList room={room} />
    </Section>
  );
}

function BannedList({ room }: { room: Room }) {
  const [bans, setBans] = useState<GroupBan[] | null>(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => {
    api.bans(room.id).then(
      (r) => setBans(r.bans),
      () => setBans([]),
    );
  }, [room.id]);
  useEffect(load, [load, room.memberCount]);
  if (!bans?.length) return null;
  return (
    <div className="mt-3 overflow-hidden rounded-2xl ring-1 ring-zinc-200 dark:ring-zinc-800">
      <button
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-3 px-4 py-3 text-start text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
        aria-expanded={open}
      >
        <XIcon className="size-5 text-zinc-500 dark:text-zinc-400" />
        <span className="flex-1">Banned</span>
        <span className="text-xs text-zinc-500">{bans.length}</span>
      </button>
      {open && (
        <ul className="divide-y divide-zinc-100 border-t border-zinc-100 dark:divide-zinc-800 dark:border-zinc-800">
          {bans.map((b) => (
            <li key={b.id} className="flex items-center gap-3 px-4 py-2.5">
              <Avatar name={b.displayName} seed={b.id} user={b} size="sm" />
              <span className="min-w-0 flex-1 truncate text-sm">{b.displayName}</span>
              <button
                onClick={() => api.unban(room.id, b.id).then(load, () => {})}
                className="rounded-lg px-2.5 py-1 text-xs font-semibold text-accent-fg ring-1 ring-accent/30 hover:bg-accent/10"
              >
                Unban
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Group admins tap the group's picture to change it. */
export function GroupPhoto({ room, onChanged }: { room: Room; onChanged: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function upload(file: File) {
    setBusy(true);
    setError(null);
    try {
      await api.setGroupPhoto(room.id, await prepareAvatar(file));
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't change the photo.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col items-center">
      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        className="group avatar-shape relative"
        aria-label="Change group photo"
        disabled={busy}
      >
        <RoomAvatar room={room} size="xl" />
        <span className="avatar-shape absolute inset-0 flex items-center justify-center bg-black/40 text-white opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">
          {busy ? <Spinner className="size-6" /> : <CameraIcon className="size-6" />}
        </span>
      </button>
      {room.avatarVersion && (
        <button
          onClick={() => api.removeGroupPhoto(room.id).then(onChanged, () => {})}
          className="mt-1 text-xs text-zinc-500 hover:underline"
        >
          Remove photo
        </button>
      )}
      {error && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p>}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void upload(f);
          e.target.value = "";
        }}
      />
    </div>
  );
}

export function DisappearRow({
  room,
  canChange,
  onSaved,
}: {
  room: Room;
  canChange: boolean;
  onSaved: (r: Room) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <label className="flex items-center gap-3 px-4 py-3 text-sm">
      <TimerIcon className="size-5 text-zinc-500 dark:text-zinc-400" />
      <span className="flex-1">
        Disappearing messages
        {!canChange && <span className="block text-xs text-zinc-500">Only group admins can change this</span>}
      </span>
      {busy && <Spinner className="size-4 text-zinc-400" />}
      <select
        value={room.disappearMs ?? ""}
        disabled={!canChange || busy}
        onChange={async (e) => {
          setBusy(true);
          try {
            const { room: updated } = await api.updateRoom(room.id, {
              disappearMs: e.target.value ? Number(e.target.value) : null,
            });
            onSaved(updated);
          } finally {
            setBusy(false);
          }
        }}
        className="rounded-lg bg-zinc-100 px-2 py-1.5 text-sm outline-none focus:ring-2 focus:ring-accent/40 disabled:opacity-60 dark:bg-zinc-800"
      >
        {DISAPPEAR_OPTIONS.map((o) => (
          <option key={o.label} value={o.ms ?? ""}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
