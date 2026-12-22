import { useState } from "react";
import type { ReportReason } from "../../../../shared/moderation";
import { useDynamicT } from "../../../i18n/core";
import { guildApi } from "../../../lib/guilds/guildApi";
import { useGuilds } from "../../../lib/guilds/guildStore";
import { REPORT_CHOICES, reportErrorKey } from "../../../lib/guilds/modActions";
import { Sheet } from "../../Dialogs";
import { Spinner } from "../../ui";
import { Alert, btnPlain, btnPrimary, field, useRun } from "./shared";

/**
 * Report a message to the server's moderators. Only the reason and an optional note are sent: the server copies the
 * message's stored ciphertext itself, and nothing you type here is treated as evidence.
 */
export function ReportDialog({
  channelId,
  messageId,
  authorName,
  onClose,
}: {
  channelId: string;
  messageId: number;
  authorName: string;
  onClose: () => void;
}) {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const [reason, setReason] = useState<ReportReason>("spam");
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useRun(reportErrorKey);

  if (sent)
    return (
      <Sheet
        title={t("guild.mod.report.title")}
        onClose={onClose}
        footer={
          <button type="button" className={`${btnPrimary} w-full`} onClick={onClose}>
            {t("guild.mod.close")}
          </button>
        }
      >
        <p role="status" className="text-sm">
          {t("guild.mod.report.thanks")}
        </p>
      </Sheet>
    );

  return (
    <Sheet
      title={t("guild.mod.report.title")}
      onClose={onClose}
      dirty={note.trim() !== ""}
      footer={
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <button
            type="button"
            className={btnPrimary}
            disabled={busy || !guildId}
            onClick={async () => {
              if (!guildId) return;
              const n = note.trim();
              if (
                await run(() => guildApi.report(guildId, channelId, messageId, { reason, ...(n ? { note: n } : {}) }))
              )
                setSent(true);
            }}
          >
            {busy && <Spinner />}
            {t("guild.mod.report.send")}
          </button>
          <button type="button" className={btnPlain} onClick={onClose} disabled={busy}>
            {t("guild.mod.cancel")}
          </button>
        </div>
      }
    >
      <p className="text-sm text-zinc-600 dark:text-zinc-300">{t("guild.mod.report.body", { name: authorName })}</p>
      <fieldset className="mt-3">
        <legend className="mb-1 text-sm font-medium">{t("guild.mod.report.reason")}</legend>
        {REPORT_CHOICES.map((r) => (
          <label key={r} className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="radio"
              name="report-reason"
              checked={reason === r}
              onChange={() => setReason(r)}
              className="size-5"
            />
            {t(`guild.mod.report.reason.${r}`)}
          </label>
        ))}
      </fieldset>
      <div className="mt-3">
        <label htmlFor="report-note" className="mb-1.5 block text-sm font-medium">
          {t("guild.mod.report.note")}
        </label>
        <textarea
          id="report-note"
          rows={3}
          maxLength={200}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          aria-describedby="report-note-help"
          className={field}
        />
        <p id="report-note-help" className="mt-1 flex justify-between gap-2 text-xs text-zinc-600 dark:text-zinc-300">
          <span>{t("guild.mod.report.noteHelp")}</span>
          <span className="tabular-nums">{[...note].length}/200</span>
        </p>
      </div>
      <Alert message={error} />
    </Sheet>
  );
}
