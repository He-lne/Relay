import { useCallback, useEffect, useRef, useState } from "react";
import type { ReportAction, ReportStatus } from "../../../../shared/moderation";
import type { Report } from "../../../../shared/types/moderation";
import { useDynamicT } from "../../../i18n/core";
import { guildApi } from "../../../lib/guilds/guildApi";
import { openReportText, setReportsOpen, useGuilds } from "../../../lib/guilds/guildStore";
import { shownName } from "../../../lib/guilds/names";
import { Sheet } from "../../Dialogs";
import { Spinner } from "../../ui";
import { relativeTime } from "./AuditLog";
import { KickBanDialog } from "./KickBanDialog";
import { ModDeleteDialog } from "./ModDeleteDialog";
import { TimeoutDialog } from "./TimeoutDialog";
import { Alert, btnDanger, btnPlain, field, useRun } from "./shared";

type Filter = Exclude<ReportStatus, never>;
type Sub = { kind: "timeout" | "ban" | "delete"; report: Report };

/** One report: its reason, who filed it, and the message as this moderator's device can read it. */
function Row({
  r,
  text,
  busy,
  onHandle,
  onSub,
}: {
  r: Report;
  /** undefined while decrypting, null when this device holds no key for that epoch. */
  text: string | null | undefined;
  busy: boolean;
  onHandle: (r: Report, status: "resolved" | "dismissed", action?: ReportAction) => void;
  onSub: (s: Sub) => void;
}) {
  const t = useDynamicT();
  const users = useGuilds((s) => s.users);
  const name = (id: string) => shownName(users[id], t("guild.mod.audit.unknown"));
  const open = r.status === "open";
  const act = (verb: string) => t("guild.mod.queue.act", { action: verb, author: name(r.author), n: r.id });
  return (
    <li className="py-3 text-sm">
      <p className="font-medium [overflow-wrap:anywhere]">
        {t(`guild.mod.report.reason.${r.reason}`)}
        <span className="ms-2 text-xs font-normal text-zinc-600 dark:text-zinc-300">
          {t("guild.mod.queue.by", { reporter: name(r.reporter), author: name(r.author) })}
        </span>
      </p>
      <p className="text-xs text-zinc-600 dark:text-zinc-300">{relativeTime(r.at, Date.now())}</p>
      {r.note && (
        <p className="mt-1 min-w-0 [overflow-wrap:anywhere]">
          <span className="font-medium">{t("guild.mod.queue.note")}:</span> {r.note}
        </p>
      )}
      <blockquote
        className="mt-2 rounded-lg bg-zinc-100 px-3 py-2 dark:bg-zinc-800"
        aria-label={t("guild.mod.queue.snapshot")}
      >
        {text === undefined ? (
          <span className="text-zinc-600 dark:text-zinc-300">{t("guild.mod.loading")}</span>
        ) : text === null ? (
          <span className="italic text-zinc-600 dark:text-zinc-300">{t("guild.mod.queue.cantDecrypt")}</span>
        ) : (
          <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</span>
        )}
      </blockquote>
      {open ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            className={btnDanger}
            disabled={busy}
            aria-label={act(t("guild.mod.queue.deleteMsg"))}
            onClick={() => onSub({ kind: "delete", report: r })}
          >
            {t("guild.mod.queue.deleteMsg")}
          </button>
          <button
            type="button"
            className={btnPlain}
            disabled={busy}
            aria-label={act(t("guild.mod.queue.timeout"))}
            onClick={() => onSub({ kind: "timeout", report: r })}
          >
            {t("guild.mod.queue.timeout")}
          </button>
          <button
            type="button"
            className={btnPlain}
            disabled={busy}
            aria-label={act(t("guild.mod.queue.ban"))}
            onClick={() => onSub({ kind: "ban", report: r })}
          >
            {t("guild.mod.queue.ban")}
          </button>
          <button
            type="button"
            className={btnPlain}
            disabled={busy}
            aria-label={act(t("guild.mod.queue.resolve"))}
            onClick={() => onHandle(r, "resolved", "none")}
          >
            {t("guild.mod.queue.resolve")}
          </button>
          <button
            type="button"
            className={btnPlain}
            disabled={busy}
            aria-label={act(t("guild.mod.queue.dismiss"))}
            onClick={() => onHandle(r, "dismissed")}
          >
            {t("guild.mod.queue.dismiss")}
          </button>
        </div>
      ) : (
        <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-300">{t(`guild.mod.queue.status.${r.status}`)}</p>
      )}
    </li>
  );
}

/** Reports for this server. The server stores only a ciphertext copy; this device opens it with the channel key. */
export function ReportQueue({ onClose }: { onClose: () => void }) {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const users = useGuilds((s) => s.users);
  const [status, setStatus] = useState<Filter>("open");
  const [reports, setReports] = useState<Report[] | null>(null);
  const [texts, setTexts] = useState<Record<number, string | null>>({});
  const [next, setNext] = useState<number | null>(null);
  const [sub, setSub] = useState<Sub | null>(null);
  const { busy, error, run } = useRun();
  const body = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  const load = useCallback(
    async (before: number | null, replace: boolean) => {
      if (!guildId) return;
      const mine = ++seq.current;
      if (replace) {
        // A new filter must never show the old filter's rows, or the old filter's answer arriving late.
        setReports(null);
        setNext(null);
      }
      const ok = await run(async () => {
        const res = await guildApi.reports(guildId, status, before);
        if (mine !== seq.current) return;
        setReports((cur) => (replace ? res.reports : [...(cur ?? []), ...res.reports]));
        setNext(res.next);
        if (status === "open") setReportsOpen(res.open);
        for (const r of res.reports) void openReportText(r).then((x) => setTexts((m) => ({ ...m, [r.id]: x })));
      });
      if (!ok && mine === seq.current) setReports((cur) => cur ?? []);
    },
    [guildId, status, run],
  );
  useEffect(() => void load(null, true), [load]);

  const handle = async (r: Report, to: "resolved" | "dismissed", action?: ReportAction) => {
    if (!guildId) return;
    await run(async () => {
      const res = await guildApi.handleReport(guildId, r.id, { status: to, ...(action ? { action } : {}) });
      setReportsOpen(res.open);
      setReports((cur) => (cur ?? []).filter((x) => x.id !== r.id));
      // The button that was pressed is gone with its row: keep focus (and Escape) inside the dialog.
      body.current?.focus();
    });
  };

  return (
    <Sheet title={t("guild.mod.queue.title")} onClose={onClose} wide>
      <div ref={body} tabIndex={-1} className="outline-none">
        <p className="text-xs text-zinc-600 dark:text-zinc-300">{t("guild.mod.queue.note2")}</p>
        <div className="mt-3">
          <label htmlFor="queue-status" className="mb-1.5 block text-sm font-medium">
            {t("guild.mod.queue.filter")}
          </label>
          <select
            id="queue-status"
            value={status}
            onChange={(e) => setStatus(e.target.value as Filter)}
            className={field}
          >
            {(["open", "resolved", "dismissed"] as const).map((s) => (
              <option key={s} value={s}>
                {t(`guild.mod.queue.status.${s}`)}
              </option>
            ))}
          </select>
        </div>
        <Alert message={error} />
        {reports === null ? (
          <p role="status" className="flex items-center gap-2 py-4 text-sm text-zinc-600 dark:text-zinc-300">
            <Spinner /> {t("guild.mod.loading")}
          </p>
        ) : reports.length === 0 ? (
          <p className="py-4 text-sm text-zinc-600 dark:text-zinc-300">{t("guild.mod.queue.empty")}</p>
        ) : (
          <ul aria-label={t("guild.mod.queue.title")} className="mt-2 divide-y divide-zinc-200 dark:divide-zinc-800">
            {reports.map((r) => (
              <Row
                key={r.id}
                r={r}
                text={texts[r.id]}
                busy={busy}
                onHandle={(x, s, a) => void handle(x, s, a)}
                onSub={setSub}
              />
            ))}
          </ul>
        )}
        {next !== null && (
          <button
            type="button"
            className={`${btnPlain} mt-3 w-full`}
            disabled={busy}
            onClick={() => void load(next, false)}
          >
            {t("guild.mod.audit.more")}
          </button>
        )}
      </div>
      {sub?.kind === "delete" && (
        <ModDeleteDialog
          channelId={sub.report.channelId}
          messageId={sub.report.messageId}
          authorName={shownName(users[sub.report.author], t("guild.mod.audit.unknown"))}
          onClose={() => setSub(null)}
          onDone={() => void handle(sub.report, "resolved", "deleted")}
        />
      )}
      {sub?.kind === "timeout" && <TimeoutDialog userId={sub.report.author} onClose={() => setSub(null)} />}
      {sub?.kind === "ban" && (
        <KickBanDialog
          kind="ban"
          userId={sub.report.author}
          onClose={() => setSub(null)}
          onDone={() => void handle(sub.report, "resolved", "ban")}
        />
      )}
    </Sheet>
  );
}
