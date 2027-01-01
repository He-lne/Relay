import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  isMuted,
  MUTE_FOREVER,
  type Me,
  type Message,
  type Room,
  type SiteSettings,
  type User,
} from "../../../shared/types";
import { api, ApiError } from "../../lib/api";
import { useDrafts } from "../../lib/drafts";
import { plainText } from "../../lib/richText";
import { formatListTime } from "../../lib/format";
import { useT } from "../../i18n";
import type { PresenceMap } from "../ChatLayout";
import { PopMenu, type MenuItem } from "../Dialogs";
import { RoomAvatar, roomTitle } from "../RoomAvatar";
import {
  ArchiveIcon,
  Avatar,
  BackIcon,
  BellIcon,
  BellOffIcon,
  BookmarkIcon,
  ChatIcon,
  GlobeIcon,
  Logo,
  MegaphoneIcon,
  PencilIcon,
  PinIcon,
  SearchIcon,
  SettingsIcon,
  ShieldIcon,
  Spinner,
  TrashIcon,
  UsersIcon,
  XIcon,
} from "../ui";
import { type Folder, iconButton, MUTE_OPTIONS, isIncomingRequest, byListOrder } from "./sidebarShared";
import { RoomList, RoomSkeleton } from "./RoomList";
import { RoomItem, Highlight } from "./RoomItem";
import { SearchResults } from "./SearchResults";

export interface ChatActions {
  onPrefs: (room: Room, patch: { pinned?: boolean; archived?: boolean; mutedUntil?: number | null }) => void;
  onDelete: (room: Room) => void;
}

interface Props extends ChatActions {
  me: Me;
  rooms: Room[];
  loaded: boolean;
  activeId: string | null;
  presence: PresenceMap;
  connected: boolean;
  site: SiteSettings | null;
  onSelect: (id: string) => void;
  /** Open a chat at a specific message (search everywhere). */
  onJump: (roomId: string, messageId: string) => void;
  onOpenDm: (username: string) => Promise<void>;
  onOpenSaved: () => void;
  onNewGroup: () => void;
  onOpenAdmin?: () => void;
  onOpenSettings: () => void;
  /** Opens the servers area (lazy). */
  onOpenServers?: () => void;
  /** A minimized call, shown in the header when no chat is open. */
  callPill?: ReactNode;
}

export function Sidebar({
  me,
  rooms,
  loaded,
  activeId,
  presence,
  connected,
  site,
  onSelect,
  onOpenDm,
  onOpenSaved,
  onNewGroup,
  onOpenAdmin,
  onOpenSettings,
  onOpenServers,
  onPrefs,
  onDelete,
  callPill,
  onJump,
}: Props) {
  const t = useT();
  const [showRequests, setShowRequests] = useState(false);
  const [showArchive, setShowArchive] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<User[]>([]);
  const [messageHits, setMessageHits] = useState<Message[]>([]);
  const [searching, setSearching] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [folder, setFolder] = useState<Folder>("all");
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; title?: string; items: MenuItem[] } | null>(null);
  const [hiddenBanner, setHiddenBanner] = useState(() => {
    try {
      return Number(localStorage.getItem("relay:banner-dismissed")) || 0;
    } catch {
      return 0;
    }
  });
  const searchRef = useRef<HTMLInputElement>(null);
  const s = me.settings;
  const drafts = useDrafts();

  const [mailOpening, setMailOpening] = useState(false);
  const [pendingMailRoom, setPendingMailRoom] = useState<string | null>(null);

  const requests = rooms.filter((r) => isIncomingRequest(r, me.id));
  const visible = rooms.filter((r) => !isIncomingRequest(r, me.id));
  const archived = visible.filter((r) => r.archived).sort(byListOrder);
  const main = visible.filter((r) => !r.archived).sort(byListOrder);
  const hasSecret = main.some((r) => r.secret);
  const unreadCount = main.filter((r) => r.unreadCount > 0).length;

  const folderRooms = useMemo(() => {
    switch (folder) {
      case "unread":
        return main.filter((r) => r.unreadCount > 0);
      case "personal":
        return main.filter((r) => r.type === "dm");
      case "groups":
        return main.filter((r) => r.type === "group");
      case "secret":
        return main.filter((r) => r.secret);
      default:
        return main;
    }
  }, [folder, main]);
  const listed = showArchive ? archived : folderRooms;

  const q = query.trim();
  const chatMatches = q ? visible.filter((r) => roomTitle(r).toLowerCase().includes(q.toLowerCase())).slice(0, 8) : [];
  const onlineNow = main.filter((r) => r.status === "accepted" && !r.secret && r.peer && presence[r.peer.id]?.online);
  const banner = site?.announcement && site.announcement.createdAt !== hiddenBanner ? site.announcement : null;

  // Ctrl/Cmd+K jumps to the search box from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Messages in all your chats (never secret chats, which the server can't read).
  useEffect(() => {
    if (q.length < 2) return setMessageHits([]);
    const ctrl = new AbortController();
    const t = window.setTimeout(() => {
      api.searchEverywhere(q, ctrl.signal).then(
        (r) => setMessageHits(r.messages),
        () => {},
      );
    }, 300);
    return () => {
      ctrl.abort();
      window.clearTimeout(t);
    };
  }, [q]);

  // Debounced user search.
  useEffect(() => {
    if (!q) return;
    let cancelled = false;
    const t = window.setTimeout(async () => {
      setSearching(true);
      try {
        const { users } = await api.searchUsers(q);
        if (!cancelled) setResults(users);
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [q]);

  async function startChat(user: User) {
    setOpening(user.id);
    setError(null);
    try {
      await onOpenDm(user.username);
      setQuery("");
      setResults([]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("sidebar.openError"));
    } finally {
      setOpening(null);
    }
  }

  async function startMailChat(email: string) {
    setMailOpening(true);
    setError(null);
    setPendingMailRoom(null);
    try {
      const res = await fetch("/api/mail/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = (await res.json().catch(() => ({}))) as { roomId?: string; error?: string };
      if (!res.ok || !data.roomId) {
        throw new Error(data.error || t("sidebar.openError"));
      }

      const roomId: string = data.roomId;
      setQuery("");
      setResults([]);

      if (rooms.some((r) => r.id === roomId)) {
        onSelect(roomId);
        setMailOpening(false);
      } else {
        setPendingMailRoom(roomId);
        window.setTimeout(() => {
          setPendingMailRoom((cur) => {
            if (cur === roomId) {
              onSelect(roomId);
              return null;
            }
            return cur;
          });
          setMailOpening(false);
        }, 2000);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("sidebar.openError"));
      setMailOpening(false);
    }
  }

  useEffect(() => {
    if (!pendingMailRoom) return;
    if (rooms.some((r) => r.id === pendingMailRoom)) {
      onSelect(pendingMailRoom);
      setPendingMailRoom(null);
      setMailOpening(false);
    }
  }, [pendingMailRoom, rooms, onSelect]);

  function clearSearch() {
    setQuery("");
    setResults([]);
  }

  /** Right-click / long-press menu for a chat. */
  function openChatMenu(room: Room, at: { x: number; y: number }) {
    const muted = isMuted(room);
    const items: MenuItem[] = [];
    if (!room.archived) {
      items.push({
        icon: <PinIcon />,
        label: room.pinned ? t("menu.unpin") : t("menu.pin"),
        onClick: () => onPrefs(room, { pinned: !room.pinned }),
      });
    }
    if (!room.saved) {
      items.push({
        icon: muted ? <BellIcon /> : <BellOffIcon />,
        label: muted ? t("menu.unmute") : t("menu.mute"),
        onClick: () =>
          muted
            ? onPrefs(room, { mutedUntil: null })
            : setMenu({
                at,
                title: t("menu.muteTitle", { name: roomTitle(room) }),
                items: [
                  ...MUTE_OPTIONS.map(([label, ms]) => ({
                    label: t(label),
                    onClick: () => onPrefs(room, { mutedUntil: Date.now() + ms }),
                  })),
                  { label: t("menu.muteForever"), onClick: () => onPrefs(room, { mutedUntil: MUTE_FOREVER }) },
                ],
              }),
      });
    }
    items.push({
      icon: <ArchiveIcon />,
      label: room.archived ? t("menu.unarchive") : t("menu.archive"),
      onClick: () => onPrefs(room, { archived: !room.archived }),
    });
    if (room.status === "accepted") {
      items.push({
        icon: <TrashIcon />,
        label:
          room.type === "group"
            ? room.role === "admin"
              ? t("menu.deleteGroup")
              : t("menu.leaveGroup")
            : room.secret
              ? t("menu.endSecret")
              : t("menu.deleteChat"),
        danger: true,
        onClick: () => onDelete(room),
      });
    }
    setMenu({ at, title: roomTitle(room), items });
  }

  const folders: [Folder, string, number?][] = [
    ["all", t("sidebar.folder.all")],
    ["unread", t("sidebar.folder.unread"), unreadCount],
    ["personal", t("sidebar.folder.personal")],
    ["groups", t("sidebar.folder.groups")],
    ...(hasSecret ? ([["secret", t("sidebar.folder.secret")]] as [Folder, string][]) : []),
  ];

  return (
    <aside className="safe-top flex h-full flex-col bg-white dark:bg-zinc-900">
      <header className="flex items-center justify-between gap-2 px-3 pt-3 pb-2 md:px-4 md:pt-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <Logo size={28} />
          <span className="text-lg font-semibold tracking-tight">Relay</span>
          {!connected && loaded && (
            <span className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400" role="status">
              <Spinner className="size-3" /> {t("sidebar.connecting")}
            </span>
          )}
        </div>
        {callPill}
        <div className={`flex items-center ${callPill ? "max-sm:hidden" : ""}`}>
          {onOpenServers && (
            <button onClick={onOpenServers} className={iconButton} aria-label={t("sidebar.menu.servers")}>
              <GlobeIcon className="size-5" />
            </button>
          )}
          <button
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({
                at: { x: r.left - 180, y: r.bottom + 6 },
                items: [
                  {
                    icon: <UsersIcon />,
                    label: t("sidebar.menu.newGroup"),
                    hint: t("sidebar.menu.newGroupHint"),
                    onClick: onNewGroup,
                  },
                  {
                    icon: <BookmarkIcon />,
                    label: t("sidebar.menu.saved"),
                    hint: t("sidebar.menu.savedHint"),
                    onClick: onOpenSaved,
                  },
                  {
                    icon: <SearchIcon />,
                    label: t("sidebar.menu.find"),
                    hint: t("sidebar.menu.findHint"),
                    onClick: () => searchRef.current?.focus(),
                  },
                ],
              });
            }}
            className={iconButton}
            title={t("sidebar.newChat")}
            aria-label={t("sidebar.newChat")}
          >
            <PencilIcon className="size-5" />
          </button>
          {onOpenAdmin && (
            <button
              onClick={onOpenAdmin}
              className={iconButton}
              title={t("sidebar.adminPanel")}
              aria-label={t("sidebar.adminPanel")}
            >
              <ShieldIcon className="size-5" />
            </button>
          )}
          <button
            onClick={onOpenSettings}
            className={iconButton}
            title={t("sidebar.settings")}
            aria-label={t("sidebar.settings")}
          >
            <SettingsIcon className="size-5" />
          </button>
        </div>
      </header>

      {banner && (
        <div
          className="fade-in mx-3 mb-2 flex items-start gap-2.5 rounded-xl bg-accent/10 px-3 py-2.5 text-sm md:mx-4"
          role="status"
        >
          <MegaphoneIcon className="mt-0.5 size-4 shrink-0 text-accent-fg" />
          <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">{banner.text}</p>
          <button
            onClick={() => {
              setHiddenBanner(banner.createdAt);
              try {
                localStorage.setItem("relay:banner-dismissed", String(banner.createdAt));
              } catch {
                // fine
              }
            }}
            className="-m-3 flex size-11 shrink-0 items-center justify-center rounded-full text-zinc-500 hover:bg-black/5 hover:text-zinc-900 dark:hover:bg-white/10 dark:hover:text-zinc-100"
            aria-label={t("sidebar.dismissAnnouncement")}
          >
            <XIcon className="size-4" />
          </button>
        </div>
      )}

      <div className="px-3 pb-2 md:px-4">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 start-3.5 size-4 -translate-y-1/2 text-muted" />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                clearSearch();
                e.currentTarget.blur();
              }
            }}
            title={t("sidebar.search.title")}
            placeholder={t("sidebar.search.placeholder")}
            aria-label={t("sidebar.search.placeholder")}
            className="w-full rounded-full bg-zinc-100 py-2.5 pe-10 ps-10 text-sm max-md:py-3 outline-none transition placeholder:text-zinc-500 focus:bg-white focus:ring-2 focus:ring-accent/40 dark:bg-zinc-800 dark:placeholder:text-zinc-400 dark:focus:bg-zinc-800"
          />
          {query && (
            <button
              onClick={clearSearch}
              className="absolute top-1/2 end-0 flex size-11 -translate-y-1/2 items-center justify-center rounded-full text-zinc-500 hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-200"
              aria-label={t("sidebar.search.clear")}
            >
              <XIcon className="size-4" />
            </button>
          )}
        </div>
        {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      </div>

      {!q && !showArchive && loaded && main.length > 0 && (
        <div
          className="no-scrollbar fade-x flex shrink-0 gap-1.5 overflow-x-auto px-3 pb-2 md:px-4"
          role="group"
          aria-label={t("sidebar.folders")}
        >
          {folders.map(([f, label, count]) => (
            <button
              key={f}
              aria-pressed={folder === f}
              onClick={() => setFolder(f)}
              className={`inline-flex min-h-11 shrink-0 items-center rounded-full px-3 py-1.5 text-xs font-medium transition ${
                folder === f
                  ? "bg-accent text-accent-ink"
                  : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
              }`}
            >
              {label}
              {count ? <span className="ms-1 opacity-80">{count}</span> : null}
            </button>
          ))}
        </div>
      )}

      <nav className="flex-1 overflow-y-auto overscroll-contain px-2 pb-2">
        {q ? (
          <>
            {chatMatches.length > 0 && (
              <>
                <p className="px-3 pt-1 pb-2 text-xs font-medium tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
                  {t("sidebar.section.chats")}
                </p>
                <ul className="mb-2 space-y-0.5">
                  {chatMatches.map((room) => (
                    <li key={room.id}>
                      <RoomItem
                        room={room}
                        meId={me.id}
                        active={room.id === activeId}
                        online={!!(room.peer && presence[room.peer.id]?.online)}
                        previews={s.listPreviews}
                        draft={drafts[room.id]}
                        onSelect={(id) => {
                          clearSearch();
                          onSelect(id);
                        }}
                        onMenu={openChatMenu}
                      />
                    </li>
                  ))}
                </ul>
              </>
            )}
            <SearchResults
              results={results}
              searching={searching}
              opening={opening}
              onPick={startChat}
              query={q}
              emailOpening={mailOpening}
              onPickEmail={startMailChat}
            />
            {messageHits.length > 0 && (
              <>
                <p className="px-3 pt-3 pb-2 text-xs font-medium tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
                  {t("sidebar.section.messages")}
                </p>
                <ul className="space-y-0.5">
                  {messageHits.map((m) => {
                    const room = rooms.find((r) => r.id === m.roomId);
                    if (!room) return null;
                    return (
                      <li key={m.id}>
                        <button
                          onClick={() => {
                            clearSearch();
                            onJump(m.roomId, m.id);
                          }}
                          className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-start transition hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
                        >
                          <RoomAvatar room={room} size="sm" />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-baseline justify-between gap-2">
                              <span className="truncate text-sm font-medium">{roomTitle(room)}</span>
                              <span className="shrink-0 text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                                {formatListTime(m.createdAt)}
                              </span>
                            </span>
                            <span className="block truncate text-sm text-muted">
                              {room.type === "group"
                                ? t("common.sender", { name: m.userId === me.id ? t("common.you") : m.displayName })
                                : m.userId === me.id
                                  ? t("common.sender", { name: t("common.you") })
                                  : ""}
                              <Highlight text={plainText(m.body)} q={q} />
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </>
        ) : !loaded ? (
          <RoomSkeleton />
        ) : showArchive ? (
          <>
            <button
              onClick={() => setShowArchive(false)}
              className="mb-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
            >
              <BackIcon className="size-4" /> {t("sidebar.archived")}
            </button>
            <RoomList
              rooms={listed}
              me={me}
              activeId={activeId}
              presence={presence}
              onSelect={onSelect}
              onMenu={openChatMenu}
              empty={t("sidebar.archived.empty")}
            />
          </>
        ) : rooms.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <span className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-accent/10 text-accent-fg">
              <ChatIcon className="size-7" />
            </span>
            <p className="mt-4 font-medium">{t("sidebar.empty.title")}</p>
            <p className="mt-1 text-sm text-muted">{t("sidebar.empty.hint")}</p>
            <button
              onClick={onOpenSaved}
              className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl bg-accent/10 px-4 py-2 text-sm font-medium text-accent-fg hover:bg-accent/15"
            >
              <BookmarkIcon className="size-4" /> {t("sidebar.empty.openSaved")}
            </button>
          </div>
        ) : (
          <>
            {s.showOnlineRow && onlineNow.length > 0 && folder === "all" && (
              <div className="mb-2 px-2">
                <p className="mb-1.5 px-1 text-xs font-medium text-muted">{t("sidebar.onlineNow")}</p>
                <ul className="no-scrollbar flex gap-3 overflow-x-auto pb-1">
                  {onlineNow.map((room) => (
                    <li key={room.id}>
                      <button
                        onClick={() => onSelect(room.id)}
                        title={t("sidebar.openChatWith", { name: roomTitle(room) })}
                        className="flex w-14 flex-col items-center gap-1 rounded-xl py-1 transition hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
                      >
                        <Avatar name={roomTitle(room)} seed={room.peer!.id} user={room.peer} online />
                        <span className="w-full truncate text-center text-[11px] text-zinc-600 dark:text-zinc-300">
                          {roomTitle(room).split(" ")[0]}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {folder === "all" && archived.length > 0 && (
              <button
                onClick={() => setShowArchive(true)}
                className="row-pad flex w-full items-center gap-3 rounded-xl px-3 text-start transition hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
              >
                <span className="avatar-shape flex size-10 items-center justify-center bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                  <ArchiveIcon className="size-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{t("sidebar.archived")}</span>
                  <span className="block truncate text-sm text-muted">{archived.map(roomTitle).join(", ")}</span>
                </span>
                {archived.some((r) => r.unreadCount > 0) && (
                  <span
                    role="img"
                    className="size-2.5 rounded-full bg-zinc-500"
                    aria-label={t("sidebar.unreadLabel")}
                  />
                )}
              </button>
            )}
            {requests.length > 0 && folder === "all" && (
              <div className="mb-1">
                <button
                  onClick={() => setShowRequests((v) => !v)}
                  aria-expanded={showRequests}
                  className="row-pad flex w-full items-center gap-3 rounded-xl px-3 text-start transition hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
                >
                  <span className="avatar-shape flex size-10 items-center justify-center bg-accent/15 text-accent-fg">
                    <ChatIcon className="size-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">{t("sidebar.requests")}</span>
                    <span className="block text-sm text-muted">
                      {t("sidebar.requests.sub", { count: requests.length })}
                    </span>
                  </span>
                  <span className="pop-in flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-[11px] font-semibold text-accent-ink">
                    {requests.length}
                  </span>
                </button>
                {showRequests && (
                  <ul className="fade-in mt-0.5 space-y-0.5 border-s-2 border-accent/30 ps-2">
                    {requests.map((room) => (
                      <li key={room.id}>
                        <RoomItem
                          room={room}
                          meId={me.id}
                          active={room.id === activeId}
                          online={false}
                          previews
                          onSelect={onSelect}
                          onMenu={openChatMenu}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <RoomList
              rooms={listed}
              me={me}
              activeId={activeId}
              presence={presence}
              onSelect={onSelect}
              onMenu={openChatMenu}
              empty={
                folder === "unread"
                  ? t("sidebar.empty.unreadFolder")
                  : folder === "groups"
                    ? t("sidebar.empty.groupsFolder")
                    : t("sidebar.empty.folder")
              }
            />
          </>
        )}
      </nav>

      <footer className="divider-t px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <button
          onClick={onOpenSettings}
          className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-start transition hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
          title={t("sidebar.profileSettings")}
        >
          <Avatar name={me.displayName} seed={me.id} size="sm" user={me} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{me.displayName}</p>
            <p className="flex items-center gap-1 truncate text-xs text-muted">
              {s.presence !== "online" && (
                <span
                  className={`size-2 shrink-0 rounded-full ${s.presence === "dnd" ? "bg-red-500" : "bg-zinc-400 ring-2 ring-inset ring-zinc-200 dark:ring-zinc-700"}`}
                  aria-hidden="true"
                />
              )}
              <span className="truncate">
                {me.statusText ||
                  (s.presence === "dnd"
                    ? t("sidebar.status.dnd")
                    : s.presence === "invisible"
                      ? t("sidebar.status.invisible")
                      : `\u2066@${me.username}\u2069`)}
              </span>
            </p>
          </div>
          {me.superAdmin ? (
            <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 uppercase dark:bg-amber-900/50 dark:text-amber-300">
              {t("common.owner")}
            </span>
          ) : me.role === "admin" ? (
            <span className="rounded-md bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent-fg uppercase">
              {t("common.admin")}
            </span>
          ) : null}
        </button>
      </footer>

      {menu && <PopMenu at={menu.at} title={menu.title} items={menu.items} onClose={() => setMenu(null)} />}
    </aside>
  );
}
