import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { StyledAvatar } from "../look/StyledAvatar";
import { StyledName } from "../look/StyledName";
import { P } from "../../../shared/permissions";
import { isTimedOut } from "../../lib/guilds/modActions";
import type { MemberEntry } from "../../../shared/types/guilds";
import { useDynamicT } from "../../i18n/core";
import { loadIdentity } from "../../lib/identity";
import { guildApi } from "../../lib/guilds/guildApi";
import { liftTimeout, openChannel, refreshStructure, useGuilds } from "../../lib/guilds/guildStore";
import {
  canActOnMember,
  canAssignRole,
  displayName,
  groupMembers,
  viewerContext,
} from "../../lib/guilds/manageActions";
import { acceptChange } from "../../lib/guilds/pins";
import { openProfileCard } from "../../lib/guilds/profileCard";
import { liveStatus, useStatusClock } from "../../lib/profileStatus";
import { PopMenu, type MenuItem } from "../Dialogs";
import { AlertIcon, Avatar, MoreIcon, SearchIcon, XIcon } from "../ui";
import { ErrorLine, errorText } from "./dialogs";

const NicknameDialog = lazy(() => import("./NicknameDialog").then((m) => ({ default: m.NicknameDialog })));
const TimeoutDialog = lazy(() => import("./mod/TimeoutDialog").then((m) => ({ default: m.TimeoutDialog })));
const KickBanDialog = lazy(() => import("./mod/KickBanDialog").then((m) => ({ default: m.KickBanDialog })));
const WebhookManager = lazy(() => import("./mod/WebhookManager").then((m) => ({ default: m.WebhookManager })));
const BotManager = lazy(() => import("./mod/BotManager").then((m) => ({ default: m.BotManager })));
const BanList = lazy(() => import("./mod/BanList").then((m) => ({ default: m.BanList })));
const AuditLog = lazy(() => import("./mod/AuditLog").then((m) => ({ default: m.AuditLog })));
const ReportQueue = lazy(() => import("./mod/ReportQueue").then((m) => ({ default: m.ReportQueue })));
const SafetyNumberDialog = lazy(() => import("../SafetyNumberDialog").then((m) => ({ default: m.SafetyNumberDialog })));

const modBtn =
  "inline-flex min-h-11 items-center rounded-xl bg-zinc-100 px-3 text-sm font-medium hover:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:bg-zinc-800 dark:hover:bg-zinc-700";

const hasBit = (perms: number, bit: number) => (perms & bit) === bit;

/** Members grouped by their top role, with per-member actions allowed by the viewer's permissions. */
export function MemberPanel({ onClose }: { onClose?: () => void }) {
  const t = useDynamicT();
  const structure = useGuilds((s) => s.structure);
  const members = useGuilds((s) => s.members);
  const users = useGuilds((s) => s.users);
  const keyChanged = useGuilds((s) => s.keyChanged);
  const activeChannel = useGuilds((s) => s.activeChannel);
  const ownerId = useGuilds((s) => s.guilds.find((g) => g.id === s.activeGuild)?.ownerId);
  const guildId = useGuilds((s) => s.activeGuild);
  const reportsOpen = useGuilds((s) => s.reportsOpen);

  const [q, setQ] = useState("");
  const [meId, setMeId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ member: MemberEntry; at: { x: number; y: number } } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "kick" | "ban" | "timeout"; userId: string } | null>(null);
  const [modDlg, setModDlg] = useState<"audit" | "reports" | "bans" | "webhooks" | "bots" | null>(null);
  const [compare, setCompare] = useState<string | null>(null);
  const [nick, setNick] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  // Our own user id is not in the store; the identity key on this device tells us which row is us.
  useEffect(() => {
    let live = true;
    void loadIdentity().then((f) => {
      if (!live || !f) return;
      const mine = Object.values(users).find((u) => u.x25519 === f.identity.x25519Public);
      if (mine) setMeId(mine.id);
    });
    return () => {
      live = false;
    };
  }, [users]);

  // Statuses disappear on screen when they expire.
  const now = useStatusClock(Object.values(users).map((u) => u.statusExpiresAt));

  const groups = useMemo(() => {
    if (!structure) return [];
    const needle = q.trim().toLocaleLowerCase();
    const shown = needle
      ? members.filter((m) =>
          [
            displayName(users[m.userId], m.userId),
            users[m.userId]?.displayName ?? "",
            users[m.userId]?.username ?? "",
          ].some((n) => n.toLocaleLowerCase().includes(needle)),
        )
      : members;
    return groupMembers(shown, structure.roles, users);
  }, [structure, members, users, q]);

  if (!structure || !guildId) return null;
  const ctx = viewerContext(structure, meId ?? "");
  const perms = structure.me.perms;
  const warn = new Set(keyChanged.filter((id) => !accepted.has(id)));

  const open = (member: MemberEntry, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setMenu({ member, at: { x: document.dir === "rtl" ? r.left : r.right, y: r.bottom } });
  };

  const menuItems = (member: MemberEntry): MenuItem[] => {
    const id = member.userId;
    const items: MenuItem[] = [];
    const isMe = id === meId;
    const above = !isMe && canActOnMember(ctx, structure, member, ownerId);
    if (warn.has(id)) {
      items.push({ label: t("guild.manage.members.compare"), onClick: () => setCompare(id) });
      items.push({ label: t("guild.manage.members.accept"), onClick: () => acceptKey(id) });
    }
    if (isMe || (above && hasBit(perms, P.manageRoles)))
      items.push({
        label: t(isMe ? "social.nick.menuSelf" : "social.nick.menuOther"),
        onClick: () => setNick(id),
      });
    if (above && hasBit(perms, P.manageRoles)) {
      for (const r of [...structure.roles].sort((a, b) => b.position - a.position)) {
        if (!canAssignRole(ctx, r)) continue;
        const has = member.roleIds.includes(r.id);
        items.push({
          label: t(has ? "guild.manage.members.removeRole" : "guild.manage.members.addRole", { role: r.name }),
          onClick: () => void change(() => guildApi.setRole(guildId, id, r.id, !has)),
        });
      }
    }
    if (above && hasBit(perms, P.timeout)) {
      const timed = isTimedOut(member.timeoutUntil, Date.now());
      items.push({
        label: t(timed ? "guild.mod.timeout.menuLift" : "guild.mod.timeout.menu"),
        onClick: () => (timed ? void change(() => liftTimeout(id)) : setConfirm({ kind: "timeout", userId: id })),
      });
    }
    if (above && hasBit(perms, P.kick))
      items.push({
        label: t("guild.manage.members.kick"),
        danger: true,
        onClick: () => setConfirm({ kind: "kick", userId: id }),
      });
    if (above && hasBit(perms, P.ban))
      items.push({
        label: t("guild.manage.members.ban"),
        danger: true,
        onClick: () => setConfirm({ kind: "ban", userId: id }),
      });
    return items;
  };

  async function change(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await refreshStructure();
    } catch (e) {
      setError(errorText(e, t("guild.manage.error")));
    }
  }

  function acceptKey(id: string) {
    const u = users[id];
    if (!u) return;
    acceptChange(u);
    setAccepted((s) => new Set(s).add(id));
    // Opening the channel again lets the keyring share the current key with the person now that their key is trusted.
    if (activeChannel) void openChannel(activeChannel);
  }

  const nameOf = (id: string) => displayName(users[id], id);
  const total = members.length;

  return (
    <aside
      className="flex h-full min-h-0 w-full flex-col bg-white dark:bg-zinc-900"
      aria-label={t("guild.manage.members.title")}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3">
        <h2 className="text-sm font-semibold">
          {t("guild.manage.members.title")} <span className="font-normal text-zinc-500">({total})</span>
        </h2>
        {onClose && (
          <button
            onClick={onClose}
            className="-me-2 flex size-11 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            aria-label={t("guild.manage.close")}
          >
            <XIcon className="size-5" />
          </button>
        )}
      </div>
      <div className="relative shrink-0 px-4 pb-2">
        <SearchIcon className="pointer-events-none absolute start-7 top-1/2 size-4 -translate-y-1/2 text-muted" />
        <input
          type="search"
          aria-label={t("guild.manage.members.search")}
          placeholder={t("guild.manage.members.search")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="min-h-11 w-full rounded-xl bg-zinc-100 pe-3 ps-9 text-sm outline-none focus:ring-2 focus:ring-accent/40 dark:bg-zinc-800"
        />
      </div>
      {(hasBit(perms, P.viewAudit) ||
        hasBit(perms, P.manageMessages) ||
        hasBit(perms, P.ban) ||
        hasBit(perms, P.manageWebhooks)) && (
        <div className="flex shrink-0 flex-wrap gap-2 px-4 pb-2" role="group" aria-label={t("guild.mod.tools")}>
          {hasBit(perms, P.manageMessages) && (
            <button type="button" onClick={() => setModDlg("reports")} className={modBtn}>
              {t("guild.mod.tools.reports")}
              {reportsOpen > 0 && (
                <span className="ms-1.5 rounded-full bg-red-700 px-1.5 text-xs font-semibold text-white">
                  <span aria-hidden="true">{reportsOpen}</span>
                  <span className="sr-only">{t("guild.mod.tools.reportsOpen", { n: reportsOpen })}</span>
                </span>
              )}
            </button>
          )}
          {hasBit(perms, P.viewAudit) && (
            <button type="button" onClick={() => setModDlg("audit")} className={modBtn}>
              {t("guild.mod.tools.audit")}
            </button>
          )}
          {hasBit(perms, P.ban) && (
            <button type="button" onClick={() => setModDlg("bans")} className={modBtn}>
              {t("guild.mod.tools.bans")}
            </button>
          )}
          {hasBit(perms, P.manageWebhooks) && (
            <>
              <button type="button" onClick={() => setModDlg("webhooks")} className={modBtn}>
                {t("guild.mod.tools.webhooks")}
              </button>
              <button type="button" onClick={() => setModDlg("bots")} className={modBtn}>
                {t("guild.mod.tools.bots")}
              </button>
            </>
          )}
        </div>
      )}
      <div className="px-4">
        <ErrorLine message={error} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {groups.length === 0 && (
          <p className="px-2 py-4 text-sm text-zinc-500">
            {t(q ? "guild.manage.members.noResults" : "guild.manage.members.empty")}
          </p>
        )}
        {groups.map((g) => (
          <section key={g.role?.id ?? "none"} aria-label={g.role?.name ?? t("guild.manage.members.noRole")}>
            <h3 className="mt-3 mb-1 flex items-center gap-2 px-2 text-xs font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
              {g.role?.color && (
                <span className="size-2.5 rounded-full" style={{ background: g.role.color }} aria-hidden="true" />
              )}
              <span className="truncate">{g.role?.name ?? t("guild.manage.members.noRole")}</span>
              <span className="font-normal">{g.members.length}</span>
            </h3>
            <ul>
              {g.members.map((m) => {
                const items = menuItems(m);
                const name = nameOf(m.userId);
                const changed = warn.has(m.userId);
                return (
                  <li
                    key={m.userId}
                    className="flex min-h-11 items-center gap-2 rounded-xl px-2 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      onClick={(e) => openProfileCard(m.userId, e.currentTarget)}
                      className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg text-start focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500"
                    >
                      <StyledAvatar look={users[m.userId]?.profileLook}>
                        <Avatar name={name} seed={m.userId} size="sm" />
                      </StyledAvatar>
                      <span className="min-w-0 flex-1 text-sm">
                        <span
                          className="block truncate font-medium"
                          style={g.role?.color ? { color: g.role.color } : undefined}
                        >
                          {liveStatus(users[m.userId], now)?.emoji && (
                            <span className="me-1" aria-hidden="true" data-testid="member-status-emoji">
                              {liveStatus(users[m.userId], now)?.emoji}
                            </span>
                          )}
                          <StyledName look={users[m.userId]?.profileLook}>{name}</StyledName>
                          {m.userId === meId && (
                            <span className="ms-1 text-xs font-normal text-zinc-500">
                              {t("guild.manage.members.you")}
                            </span>
                          )}
                          {m.userId === ownerId && (
                            <span className="ms-1 text-xs font-normal text-zinc-500">
                              {t("guild.manage.members.owner")}
                            </span>
                          )}
                        </span>
                        {isTimedOut(m.timeoutUntil, now) && (
                          <span className="block text-xs text-amber-700 dark:text-amber-400">
                            {t("guild.mod.timedOut.tag")}
                          </span>
                        )}
                        {changed && (
                          <span className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
                            <AlertIcon className="size-3.5 shrink-0" />
                            {t("guild.manage.members.keyChanged")}
                          </span>
                        )}
                      </span>
                    </button>
                    {items.length > 0 && (
                      <button
                        className="flex size-11 shrink-0 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                        aria-label={t("guild.manage.members.menu", { name })}
                        aria-haspopup="menu"
                        onClick={(e) => open(m, e.currentTarget)}
                      >
                        <MoreIcon className="size-5" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      {menu && (
        <PopMenu
          at={menu.at}
          title={nameOf(menu.member.userId)}
          items={menuItems(menu.member).map((i) => ({ ...i, onClick: () => (setMenu(null), i.onClick()) }))}
          onClose={() => setMenu(null)}
        />
      )}
      <Suspense fallback={null}>
        {confirm?.kind === "timeout" && <TimeoutDialog userId={confirm.userId} onClose={() => setConfirm(null)} />}
        {(confirm?.kind === "kick" || confirm?.kind === "ban") && (
          <KickBanDialog kind={confirm.kind} userId={confirm.userId} onClose={() => setConfirm(null)} />
        )}
        {modDlg === "audit" && <AuditLog onClose={() => setModDlg(null)} />}
        {modDlg === "reports" && <ReportQueue onClose={() => setModDlg(null)} />}
        {modDlg === "bans" && <BanList onClose={() => setModDlg(null)} />}
        {modDlg === "webhooks" && <WebhookManager onClose={() => setModDlg(null)} />}
        {modDlg === "bots" && <BotManager onClose={() => setModDlg(null)} />}
      </Suspense>
      {nick && (
        <Suspense fallback={null}>
          <NicknameDialog userId={nick} self={nick === meId} onClose={() => setNick(null)} />
        </Suspense>
      )}
      {compare && users[compare] && (
        <Suspense fallback={null}>
          <SafetyNumberDialog
            username={users[compare].username}
            name={nameOf(compare)}
            onClose={() => setCompare(null)}
          />
        </Suspense>
      )}
    </aside>
  );
}
