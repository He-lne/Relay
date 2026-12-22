import { useState } from "react";
import type { ChannelInfo, Structure } from "../../../shared/types/guilds";
import { useDynamicT } from "../../i18n/core";
import { createChannel } from "../../lib/guilds/guildStore";
import { joinVoice, useVoice } from "../../lib/voice/voiceStore";
import { canInvite, canManageChannels, canManageServer, channelSections } from "../../lib/guilds/shellActions";
import { PopMenu, type MenuItem } from "../Dialogs";
import { useDialog } from "../useDialog";
import { useBadgeStyle } from "../../lib/notify/useNotifyPrefs";
import { SpeakerIcon } from "./VoiceIcons";
import { VoiceParticipants } from "./VoiceParticipants";
import {
  BellIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LockIcon,
  LogoutIcon,
  MegaphoneIcon,
  PlusIcon,
  SettingsIcon,
  Spinner,
  UserPlusIcon,
  UsersIcon,
} from "../ui";

const iconBtn =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 md:size-9 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100";

function Hash({ c }: { c: ChannelInfo }) {
  if (c.type === "voice") return <SpeakerIcon className="size-4 shrink-0 opacity-70" />;
  if (c.isPrivate) return <LockIcon className="size-4 shrink-0 opacity-70" />;
  if (c.type === "announcement") return <MegaphoneIcon className="size-4 shrink-0 opacity-70" />;
  return (
    <span aria-hidden="true" className="w-4 shrink-0 text-center text-base leading-none opacity-70">
      #
    </span>
  );
}

export function UnreadBadge({ count, mention = false }: { count: number; mention?: boolean }) {
  const t = useDynamicT();
  const style = useBadgeStyle();
  if (count <= 0 || style === "none") return null;
  const label = mention ? t("guild.chan.mentionsBadge", { count }) : t("guild.shell.unread", { count });
  if (style === "dot")
    return (
      <span
        role="img"
        aria-label={label}
        className={`size-2.5 shrink-0 rounded-full ${mention ? "bg-red-700" : "ms-auto bg-accent"}`}
      />
    );
  return (
    <span
      aria-label={label}
      className={`min-w-5 shrink-0 rounded-full px-1.5 py-0.5 text-center text-[0.7rem] leading-none font-semibold ${
        mention ? "bg-red-700 text-white" : "ms-auto bg-accent text-accent-ink"
      }`}
    >
      {mention && "@"}
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** Server header (name + menu), collapsible categories, channel rows (44px targets) with unread badges. */
export function ChannelTree({
  guildName,
  structure,
  activeChannel,
  membersOpen,
  onSelect,
  onToggleMembers,
  onInvite,
  onSettings,
  onLeave,
  onChannelPerms,
  onNickname,
  onNotify,
}: {
  guildName: string;
  structure: Structure | null;
  activeChannel: string | null;
  membersOpen: boolean;
  onSelect: (id: string) => void;
  onToggleMembers: () => void;
  onInvite: () => void;
  onSettings: () => void;
  onLeave: () => void;
  onChannelPerms: (id: string) => void;
  /** Change my nickname in this server. */
  onNickname: () => void;
  /** Notification settings for the server (no id) or one channel. */
  onNotify: (channelId?: string) => void;
}) {
  const t = useDynamicT();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [creating, setCreating] = useState<{ categoryId: string | null } | null>(null);
  const manage = canManageChannels(structure?.me);
  const voiceChannel = useVoice((s) => s.channelId);
  const voiceChannels = useVoice((s) => s.channels);

  const [chanMenu, setChanMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const items: MenuItem[] = [];
  if (structure) {
    items.push({ icon: <BellIcon />, label: t("social.notify.menu"), onClick: () => onNotify() });
    items.push({ icon: <UsersIcon />, label: t("social.nick.menu"), onClick: onNickname });
  }
  if (canInvite(structure?.me))
    items.push({ icon: <UserPlusIcon />, label: t("guild.shell.menu.invite"), onClick: onInvite });
  if (canManageServer(structure?.me))
    items.push({ icon: <SettingsIcon />, label: t("guild.shell.menu.settings"), onClick: onSettings });
  if (manage)
    items.push({
      icon: <PlusIcon />,
      label: t("guild.shell.newChannel"),
      onClick: () => setCreating({ categoryId: null }),
    });
  if (!structure?.me.isOwner)
    items.push({ icon: <LogoutIcon />, label: t("guild.shell.menu.leave"), danger: true, onClick: onLeave });

  const sections = structure ? channelSections(structure) : [];
  const toggle = (id: string) =>
    setCollapsed((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });

  return (
    <aside
      aria-label={t("guild.shell.tree")}
      className="safe-top flex h-full min-h-0 min-w-0 flex-1 flex-col bg-white dark:bg-zinc-900"
    >
      <header className="flex items-center gap-1 border-b border-zinc-200 px-2 py-2 dark:border-zinc-800">
        <button
          aria-haspopup="menu"
          aria-label={t("guild.shell.serverMenu", { name: guildName })}
          disabled={items.length === 0}
          aria-expanded={menu ? true : undefined}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.left, y: r.bottom + 4 });
          }}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-1 rounded-lg px-2 text-start text-base font-semibold transition hover:bg-zinc-100 dark:hover:bg-zinc-800"
        >
          <span className="truncate">{guildName}</span>
          <ChevronDownIcon className="size-4 shrink-0 opacity-60" />
        </button>
        <button
          onClick={onToggleMembers}
          aria-pressed={membersOpen}
          title={t("guild.shell.members")}
          aria-label={t("guild.shell.members")}
          className={`${iconBtn} ${membersOpen ? "bg-accent/15 text-accent-fg" : ""}`}
        >
          <UsersIcon className="size-5" />
        </button>
      </header>

      <div className="flex-1 overflow-y-auto px-2 py-2">
        {!structure ? (
          <p role="status" className="flex items-center gap-2 p-3 text-sm text-zinc-500">
            <Spinner className="size-4" /> {t("guild.shell.loading")}
          </p>
        ) : sections.length === 0 ? (
          <p className="p-3 text-sm text-zinc-500 dark:text-zinc-400">{t("guild.shell.noChannels")}</p>
        ) : (
          sections.map((sec) => {
            const open = sec.id === null || !collapsed.has(sec.id);
            return (
              <section key={sec.id ?? "_"} className="mb-2">
                {sec.id !== null && (
                  <div className="flex items-center">
                    <button
                      onClick={() => toggle(sec.id!)}
                      aria-expanded={open}
                      className="flex min-h-11 min-w-0 flex-1 items-center gap-1 rounded-lg px-2 text-start text-xs font-semibold tracking-wide text-zinc-500 uppercase hover:text-zinc-900 md:min-h-8 dark:text-zinc-400 dark:hover:text-zinc-100"
                    >
                      {open ? <ChevronDownIcon className="size-3.5" /> : <ChevronRightIcon className="size-3.5" />}
                      <span className="truncate">{sec.name}</span>
                      {!open && sec.unread > 0 && <UnreadBadge count={sec.unread} />}
                    </button>
                    {manage && (
                      <button
                        onClick={() => setCreating({ categoryId: sec.id })}
                        title={t("guild.shell.newChannel")}
                        aria-label={t("guild.shell.newChannelIn", { name: sec.name ?? "" })}
                        className={iconBtn}
                      >
                        <PlusIcon className="size-4" />
                      </button>
                    )}
                  </div>
                )}
                {open && (
                  <ul>
                    {sec.channels.map((c) => {
                      const isVoice = c.type === "voice";
                      const on = isVoice ? c.id === voiceChannel : c.id === activeChannel;
                      const here = voiceChannels[c.id]?.length ?? 0;
                      return (
                        <li
                          key={c.id}
                          className="group flex flex-wrap items-center"
                          onContextMenu={(e) => {
                            if (isVoice) return;
                            e.preventDefault();
                            setChanMenu({ id: c.id, x: e.clientX, y: e.clientY });
                          }}
                        >
                          <button
                            // Voice channels join on click (phone and desktop); they have no message view.
                            onClick={() => (isVoice ? void joinVoice(c.id) : onSelect(c.id))}
                            aria-label={isVoice ? t("guild.voice.joinChannel", { name: c.name }) : undefined}
                            aria-current={on ? (isVoice ? "true" : "page") : undefined}
                            className={`flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-start text-sm transition ${
                              on
                                ? "bg-accent/15 font-semibold text-accent-fg"
                                : c.unread > 0
                                  ? "font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
                                  : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
                            }`}
                          >
                            <Hash c={c} />
                            <span className="truncate">{c.name}</span>
                            {isVoice && here > 0 && (
                              <span className="ms-auto text-xs text-zinc-500 dark:text-zinc-400">
                                {t("guild.voice.count", { count: here })}
                              </span>
                            )}
                            {c.mentions > 0 ? (
                              <span className="ms-auto flex items-center gap-1">
                                <UnreadBadge count={c.mentions} mention />
                                <UnreadBadge count={c.unread} />
                              </span>
                            ) : (
                              <UnreadBadge count={c.unread} />
                            )}
                          </button>
                          {!isVoice && (
                            <button
                              onClick={() => onNotify(c.id)}
                              aria-label={t("social.notify.channel", { name: c.name })}
                              title={t("social.notify.channel", { name: c.name })}
                              className={`${iconBtn} md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100`}
                            >
                              <BellIcon className="size-4" />
                            </button>
                          )}
                          {manage && (
                            <button
                              onClick={() => onChannelPerms(c.id)}
                              aria-label={t("guild.shell.channelPerms", { name: c.name })}
                              title={t("guild.shell.channelPerms", { name: c.name })}
                              className={`${iconBtn} md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100`}
                            >
                              <SettingsIcon className="size-4" />
                            </button>
                          )}
                          {isVoice && (
                            <div className="w-full">
                              <VoiceParticipants channelId={c.id} channelName={c.name} />
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })
        )}
      </div>

      {menu && <PopMenu at={menu} title={guildName} items={items} onClose={() => setMenu(null)} />}
      {chanMenu && (
        <PopMenu
          at={chanMenu}
          title={structure?.channels.find((c) => c.id === chanMenu.id)?.name}
          items={[{ icon: <BellIcon />, label: t("social.notify.menu"), onClick: () => onNotify(chanMenu.id) }]}
          onClose={() => setChanMenu(null)}
        />
      )}
      {creating && structure && (
        <CreateChannelDialog
          categories={structure.categories}
          initialCategory={creating.categoryId}
          onClose={() => setCreating(null)}
        />
      )}
    </aside>
  );
}

function CreateChannelDialog({
  categories,
  initialCategory,
  onClose,
}: {
  categories: Structure["categories"];
  initialCategory: string | null;
  onClose: () => void;
}) {
  const t = useDynamicT();
  const dialog = useDialog<HTMLFormElement>(onClose);
  const [name, setName] = useState("");
  const [categoryId, setCategoryId] = useState(initialCategory ?? "");
  const [isPrivate, setPrivate] = useState(false);
  const [isVoice, setVoice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clean = name.trim().toLowerCase().replace(/\s+/g, "-").slice(0, 40);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      await createChannel(clean, { categoryId: categoryId || null, isPrivate, type: isVoice ? "voice" : "text" });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("guild.shell.error"));
      setBusy(false);
    }
  }

  const field =
    "mt-1 min-h-11 w-full rounded-xl border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-800";
  return (
    <div
      className="fade-in fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/50 p-3 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        {...dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="gs-newch"
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="pop-in w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl ring-1 ring-zinc-900/10 dark:bg-zinc-900 dark:ring-white/10"
      >
        <h2 id="gs-newch" className="text-lg font-semibold">
          {t("guild.shell.newChannel")}
        </h2>
        <label className="mt-4 block text-sm font-medium">
          {t("guild.shell.channelName")}
          <input
            autoFocus
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("guild.shell.channelPlaceholder")}
            className={field}
          />
        </label>
        <label className="mt-3 block text-sm font-medium">
          {t("guild.shell.channelCategory")}
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={field}>
            <option value="">{t("guild.shell.noCategory")}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="mt-3 flex min-h-11 items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={isPrivate}
            onChange={(e) => setPrivate(e.target.checked)}
            className="mt-1 size-5"
          />
          <span>
            <span className="font-medium">{t("guild.shell.private")}</span>
            <span className="block text-xs text-zinc-500 dark:text-zinc-400">{t("guild.shell.privateHint")}</span>
          </span>
        </label>
        <label className="mt-3 flex min-h-11 items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={isVoice}
            onChange={(e) => setVoice(e.target.checked)}
            className="mt-1 size-5"
          />
          <span>
            <span className="font-medium">{t("guild.voice.newVoice")}</span>
            <span className="block text-xs text-zinc-500 dark:text-zinc-400">{t("guild.voice.newVoiceHint")}</span>
          </span>
        </label>
        {error && (
          <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 rounded-xl px-4 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            {t("guild.shell.cancel")}
          </button>
          <button
            type="submit"
            disabled={!clean || busy}
            className="flex min-h-11 items-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-accent-ink disabled:opacity-50"
          >
            {busy && <Spinner className="size-4" />}
            {t("guild.shell.createChannel")}
          </button>
        </div>
      </form>
    </div>
  );
}
