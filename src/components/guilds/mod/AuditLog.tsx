import { useCallback, useEffect, useRef, useState } from "react";
import { AUDIT_ACTIONS, type AuditAction } from "../../../../shared/moderation";
import type { AuditEntry } from "../../../../shared/types/moderation";
import { formatDate, intlLocale, useDynamicT } from "../../../i18n/core";
import { guildApi } from "../../../lib/guilds/guildApi";
import { useGuilds } from "../../../lib/guilds/guildStore";
import { shownName } from "../../../lib/guilds/names";
import { Sheet } from "../../Dialogs";
import { Spinner } from "../../ui";
import { Alert, btnPlain, field, useRun } from "./shared";

/** "3 minutes ago" in the viewer's language; older than a week falls back to the date. */
export function relativeTime(at: number, now: number): string {
  const diff = Math.round((at - now) / 1000);
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(intlLocale(), { numeric: "auto" });
  if (abs < 60) return rtf.format(diff, "second");
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
  if (abs < 7 * 86400) return rtf.format(Math.round(diff / 86400), "day");
  return formatDate(at);
}

/** The moderation log: who did what to whom. Metadata only, plus any reason a moderator typed. Needs the audit permission. */
export function AuditLog({ onClose }: { onClose: () => void }) {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const members = useGuilds((s) => s.members);
  const users = useGuilds((s) => s.users);
  const [actor, setActor] = useState("");
  const [action, setAction] = useState<AuditAction | "">("");
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const { busy, error, run } = useRun();
  const seq = useRef(0);

  const nameOf = useCallback(
    (id: string | null) =>
      id === "automod" ? t("guild.mod.audit.byAutomod") : id ? shownName(users[id], t("guild.mod.audit.unknown")) : "",
    [users, t],
  );

  const load = useCallback(
    async (before: number | null, replace: boolean) => {
      if (!guildId) return;
      const mine = ++seq.current;
      if (replace) {
        // A new filter must never show the old filter's rows, or the old filter's answer arriving late.
        setEntries(null);
        setNext(null);
      }
      const ok = await run(async () => {
        const page = await guildApi.audit(guildId, { before, actor, action });
        if (mine !== seq.current) return;
        setEntries((cur) => (replace ? page.entries : [...(cur ?? []), ...page.entries]));
        setNext(page.next);
      });
      if (!ok && mine === seq.current) setEntries((cur) => cur ?? []);
    },
    [guildId, actor, action, run],
  );
  useEffect(() => void load(null, true), [load]);

  const detail = (e: AuditEntry): string => {
    const m = e.meta;
    const parts: string[] = [];
    if (typeof m.minutes === "number") parts.push(t("guild.mod.audit.minutes", { n: m.minutes }));
    if (typeof m.count === "number") parts.push(t("guild.mod.audit.count", { n: m.count }));
    if (typeof m.purged === "number" && m.purged > 0) parts.push(t("guild.mod.audit.purged", { n: m.purged }));
    if (typeof m.secs === "number") parts.push(t("guild.mod.audit.slow", { n: m.secs }));
    if (typeof m.max === "number" && typeof m.hours === "number")
      parts.push(t("guild.mod.audit.invite", { max: m.max, hours: m.hours }));
    if (e.action === "invites.pause" && typeof m.on === "number")
      parts.push(t(m.on ? "guild.mod.audit.invitesPaused" : "guild.mod.audit.invitesResumed"));
    if (e.action === "channel.plain" && typeof m.on === "number")
      parts.push(t(m.on ? "guild.mod.audit.plainOn" : "guild.mod.audit.plainOff"));
    if (m.key === "defaultNotifyLevel" || m.key === "auditRetentionDays")
      parts.push(
        t("guild.mod.audit.setting", {
          key: t(m.key === "auditRetentionDays" ? "guild.mod.defaults.retention" : "guild.mod.defaults.notify"),
          value: m.key === "defaultNotifyLevel" ? t(`guild.mod.defaults.notify.${m.value}`) : String(m.value ?? ""),
        }),
      );
    else if (typeof m.key === "string") parts.push(t("guild.mod.audit.settingOther"));
    if (typeof m.words === "number") parts.push(t("guild.mod.audit.entries", { n: m.words }));
    if (typeof m.status === "string") parts.push(t(`guild.mod.queue.status.${m.status}`));
    if (typeof m.reason === "string" && m.reason) parts.push(t("guild.mod.audit.reason", { reason: m.reason }));
    return parts.join(" · ");
  };
  const now = Date.now();

  return (
    <Sheet title={t("guild.mod.audit.title")} onClose={onClose} wide>
      <p className="text-xs text-zinc-600 dark:text-zinc-300">{t("guild.mod.audit.note")}</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="audit-actor" className="mb-1.5 block text-sm font-medium">
            {t("guild.mod.audit.filterActor")}
          </label>
          <select id="audit-actor" value={actor} onChange={(e) => setActor(e.target.value)} className={field}>
            <option value="">{t("guild.mod.audit.anyone")}</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {nameOf(m.userId)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="audit-action" className="mb-1.5 block text-sm font-medium">
            {t("guild.mod.audit.filterAction")}
          </label>
          <select
            id="audit-action"
            value={action}
            onChange={(e) => setAction(e.target.value as AuditAction | "")}
            className={field}
          >
            <option value="">{t("guild.mod.audit.anyAction")}</option>
            {AUDIT_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {t(`guild.mod.audit.action.${a}`)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <Alert message={error} />
      {entries === null ? (
        <p role="status" className="flex items-center gap-2 py-4 text-sm text-zinc-600 dark:text-zinc-300">
          <Spinner /> {t("guild.mod.loading")}
        </p>
      ) : entries.length === 0 ? (
        <p className="py-4 text-sm text-zinc-600 dark:text-zinc-300">{t("guild.mod.audit.empty")}</p>
      ) : (
        <ol aria-label={t("guild.mod.audit.title")} className="mt-3 divide-y divide-zinc-200 dark:divide-zinc-800">
          {entries.map((e) => (
            <li key={e.id} className="py-2 text-sm">
              <p className="[overflow-wrap:anywhere]">
                {t(`guild.mod.audit.sentence.${e.action}`, { actor: nameOf(e.actor), target: nameOf(e.target) })}
              </p>
              {detail(e) && (
                <p className="text-xs text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-300">{detail(e)}</p>
              )}
              <time
                dateTime={new Date(e.at).toISOString()}
                title={new Date(e.at).toLocaleString(intlLocale())}
                className="text-xs text-zinc-600 dark:text-zinc-300"
              >
                {relativeTime(e.at, now)}
              </time>
            </li>
          ))}
        </ol>
      )}
      {next !== null && (
        <button
          type="button"
          className={`${btnPlain} mt-3 w-full`}
          disabled={busy}
          onClick={() => void load(next, false)}
        >
          {busy && <Spinner />}
          {t("guild.mod.audit.more")}
        </button>
      )}
    </Sheet>
  );
}
