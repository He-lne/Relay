import { lazy, Suspense, useEffect, useState } from "react";
import { isMuted, MUTE_FOREVER, type Message, type Profile } from "../../../shared/types";
import { api, ApiError, avatarUrl } from "../../lib/api";
import { formatRelative } from "../../lib/format";
import { ReportDialog } from "./ChatExtras";
import { ImageViewer } from "../ImageViewer";
import { RoomAvatar, roomTitle } from "../RoomAvatar";
import { useT } from "../../i18n";
import {
  AlertIcon,
  ArchiveIcon,
  BellIcon,
  BellOffIcon,
  KeyIcon,
  LockIcon,
  PhoneIcon,
  PinIcon,
  Spinner,
  TrashIcon,
  VideoIcon,
  XIcon,
} from "../ui";
import { type Props, Section, InfoAction, ToggleItem, DangerButton, SecretKeyCard } from "./infoParts";
import { GroupName, GroupAdminSettings, GroupPhoto, DisappearRow } from "./GroupSettings";
import { Members } from "./Members";
import { SharedContent } from "./SharedContent";

const SafetyNumberDialog = lazy(() => import("../SafetyNumberDialog").then((m) => ({ default: m.SafetyNumberDialog })));

const joinedFmt = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });

/** Everything about a chat: profile / group, settings, secret-chat key, shared media. Side panel on desktop, full screen on phones. */
export function ChatInfo(props: Props) {
  const t = useT();
  const { room, me, presence, onClose, onCall, onBlock, onUnblock, onPrefs, onDelete, secretState } = props;
  const [profile, setProfile] = useState<Profile | null>(null);
  const [zoom, setZoom] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const peer = room.peer;
  const title = roomTitle(room);
  const isDm = room.type === "dm" && !room.saved;
  const accepted = room.status === "accepted";
  const canChange = room.type === "dm" || room.role === "admin";
  const muted = isMuted(room);

  useEffect(() => {
    if (peer && !room.saved)
      api
        .profile(peer.id)
        .then((r) => setProfile(r.profile))
        .catch(() => {});
  }, [peer, room.saved]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(null);
    }
  }

  const status = room.saved
    ? "Only you can see this chat"
    : room.type === "group"
      ? `${room.memberCount} members`
      : profile?.dnd && presence?.online
        ? "Do not disturb"
        : presence?.online
          ? "Online"
          : (presence?.lastSeenAt ?? profile?.lastSeenAt)
            ? `Last seen ${formatRelative((presence?.lastSeenAt ?? profile?.lastSeenAt)!)}`
            : "Last seen recently";
  const picture = peer && !room.saved ? avatarUrl(peer) : null;
  const [reporting, setReporting] = useState(false);
  const [safety, setSafety] = useState(false);
  const heading = room.saved
    ? "Saved Messages"
    : room.secret
      ? "Secret chat"
      : room.type === "group"
        ? "Group info"
        : "Contact info";

  return (
    <>
      {/* Tablets and small laptops: the panel slides over the chat (there isn't room for three columns). */}
      <div
        className="fade-in fixed inset-0 z-30 hidden bg-zinc-950/30 backdrop-blur-[2px] md:block xl:hidden"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        className="panel slide-up safe-top fixed inset-0 z-40 flex flex-col bg-white md:inset-y-2 md:end-2 md:start-auto md:w-[24rem] md:shadow-2xl xl:static xl:z-auto xl:w-96 xl:shrink-0 xl:shadow-none dark:bg-zinc-900"
        aria-label={heading}
      >
        <div className="flex items-center justify-between px-4 py-3">
          <h2 className="font-semibold">{heading}</h2>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            aria-label="Close"
          >
            <XIcon className="size-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain">
          {/* Profile */}
          <div className="flex flex-col items-center px-6 pt-2 pb-4 text-center">
            {room.type === "group" && room.role === "admin" ? (
              <GroupPhoto room={room} onChanged={props.onRoomsChanged} />
            ) : picture ? (
              <button
                onClick={() => setZoom(true)}
                className="avatar-shape cursor-zoom-in"
                aria-label="View profile picture"
              >
                <RoomAvatar room={room} size="xl" online={isDm && !room.secret ? presence?.online : undefined} />
              </button>
            ) : (
              <RoomAvatar room={room} size="xl" online={isDm && !room.secret ? presence?.online : undefined} />
            )}
            {room.type === "group" && room.role === "admin" ? (
              <GroupName room={room} onSaved={props.onRoomUpdated} />
            ) : (
              <h3
                className={`mt-3 flex max-w-full items-center justify-center gap-1.5 text-xl font-semibold tracking-tight break-words ${room.secret ? "text-emerald-700 dark:text-emerald-400" : ""}`}
              >
                {room.secret && <LockIcon className="size-5" />}
                {title}
              </h3>
            )}
            {peer && isDm && (
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                <bdi>@{peer.username}</bdi>
              </p>
            )}
            <p
              className={`mt-1 text-sm ${presence?.online && isDm ? (profile?.dnd ? "text-red-600 dark:text-red-400" : "text-accent-fg") : "text-zinc-500 dark:text-zinc-400"}`}
            >
              {status}
            </p>
            {isDm && (profile?.statusText || peer?.statusText) && (
              <p className="mt-2 max-w-full rounded-full bg-zinc-100 px-3 py-1 text-sm break-words dark:bg-zinc-800">
                {profile?.statusText || peer?.statusText}
              </p>
            )}

            {/* Quick actions */}
            {accepted && (
              <div className="mt-4 flex w-full max-w-sm justify-center gap-2">
                {peer && isDm && !room.blocked && !room.blockedMe && (
                  <>
                    <InfoAction icon={<PhoneIcon className="size-5" />} label="Voice" onClick={() => onCall(false)} />
                    <InfoAction icon={<VideoIcon className="size-5" />} label="Video" onClick={() => onCall(true)} />
                  </>
                )}
                {!room.saved && (
                  <InfoAction
                    icon={muted ? <BellIcon className="size-5" /> : <BellOffIcon className="size-5" />}
                    label={muted ? "Unmute" : "Mute"}
                    onClick={() => onPrefs(room, { mutedUntil: muted ? null : MUTE_FOREVER })}
                  />
                )}
                {isDm && !room.secret && !room.blocked && !room.blockedMe && (
                  <InfoAction
                    icon={busy === "secret" ? <Spinner className="size-5" /> : <LockIcon className="size-5" />}
                    label="Secret chat"
                    tone="emerald"
                    onClick={() => run("secret", () => props.onStartSecret(room))}
                  />
                )}
              </div>
            )}
            {error && <p className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}

            {room.secret && <SecretKeyCard state={secretState} name={peer?.displayName ?? title} />}

            {profile && isDm && (
              <div className="mt-4 w-full space-y-3 rounded-2xl bg-zinc-50 p-4 text-start dark:bg-zinc-800/60">
                <div>
                  <p className="text-xs font-medium tracking-wide text-zinc-400 uppercase">Bio</p>
                  <p className={`mt-0.5 text-sm whitespace-pre-wrap ${profile.bio ? "" : "text-zinc-400 italic"}`}>
                    {profile.bio || "No bio yet."}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium tracking-wide text-zinc-400 uppercase">Joined</p>
                  <p className="mt-0.5 text-sm">{joinedFmt.format(profile.createdAt)}</p>
                </div>
              </div>
            )}
          </div>

          {/* Chat settings */}
          {accepted && (
            <div className="mx-4 mb-4 divide-y divide-zinc-100 overflow-hidden rounded-2xl ring-1 ring-zinc-200 dark:divide-zinc-800 dark:ring-zinc-800">
              <DisappearRow room={room} canChange={canChange} onSaved={props.onRoomUpdated} />
              {!room.archived && (
                <ToggleItem
                  icon={<PinIcon className="size-5" />}
                  label="Pin to top of chat list"
                  checked={room.pinned}
                  onChange={() => onPrefs(room, { pinned: !room.pinned })}
                />
              )}
              <ToggleItem
                icon={<ArchiveIcon className="size-5" />}
                label="Archived"
                checked={room.archived}
                onChange={() => onPrefs(room, { archived: !room.archived })}
              />
            </div>
          )}

          {peer && isDm && accepted && (
            <div className="mx-4 mb-4 overflow-hidden rounded-2xl ring-1 ring-zinc-200 dark:ring-zinc-800">
              <button
                type="button"
                onClick={() => setSafety(true)}
                className="flex min-h-11 w-full items-center gap-3 px-4 py-3 text-start text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
              >
                <KeyIcon className="size-5 shrink-0 text-zinc-500 dark:text-zinc-400" />
                <span className="min-w-0 flex-1">
                  <span className="block">{t("safety.open")}</span>
                  <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                    {t("safety.openHint", { name: peer.displayName })}
                  </span>
                </span>
              </button>
            </div>
          )}

          {room.type === "group" && room.role === "admin" && (
            <GroupAdminSettings room={room} onSaved={props.onRoomUpdated} />
          )}

          {/* Pinned messages */}
          {props.pinned.length > 0 && (
            <Section title="Pinned messages">
              <ul className="space-y-1">
                {props.pinned.map((m) => (
                  <li key={m.id}>
                    <button
                      onClick={() => props.onJump(m.id)}
                      className="w-full rounded-xl px-3 py-2 text-start hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
                    >
                      <span className="block text-xs font-semibold text-accent-fg">
                        {m.userId === me.id ? "You" : m.displayName}
                      </span>
                      <span className="block truncate text-sm">
                        {(m as Message & { locked?: boolean }).locked ? "🔒 Encrypted message" : m.body || m.kind}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {room.type === "group" && <Members {...props} />}

          {/* Shared content (secret chats are text-only and can't be searched by the server) */}
          {!room.secret && accepted && <SharedContent {...props} />}

          {/* Danger zone */}
          <div className="space-y-2 px-4 pt-2 pb-8">
            {peer && isDm && !room.blockedMe && !room.secret && (
              <DangerButton
                tone={room.blocked ? "accent" : "red"}
                onClick={() => {
                  if (room.blocked) void onUnblock(peer);
                  else if (
                    confirm(
                      `Block ${title}? They won't be able to message or call you, and you won't see each other's online status.`,
                    )
                  )
                    void onBlock(peer);
                }}
              >
                <span className="truncate">{room.blocked ? `Unblock ${title}` : `Block ${title}`}</span>
              </DangerButton>
            )}
            {peer && isDm && !room.saved && (
              <DangerButton tone="red" onClick={() => setReporting(true)}>
                <AlertIcon className="size-4" />
                <span className="truncate">Report {title}</span>
              </DangerButton>
            )}
            {accepted && (
              <DangerButton tone="red" onClick={() => onDelete(room)}>
                <TrashIcon className="size-4" />
                {room.type === "group"
                  ? room.role === "admin"
                    ? "Delete group"
                    : "Leave group"
                  : room.secret
                    ? "End secret chat"
                    : room.saved
                      ? "Clear Saved Messages"
                      : "Delete chat"}
              </DangerButton>
            )}
          </div>
        </div>

        {zoom && picture && <ImageViewer src={picture} onClose={() => setZoom(false)} />}
        {reporting && peer && (
          <ReportDialog target={{ userId: peer.id, name: title }} onClose={() => setReporting(false)} />
        )}
        {safety && peer && (
          <Suspense fallback={null}>
            <SafetyNumberDialog username={peer.username} name={peer.displayName} onClose={() => setSafety(false)} />
          </Suspense>
        )}
      </aside>
    </>
  );
}
