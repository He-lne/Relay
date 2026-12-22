import { useMemo, useState } from "react";
import { AUDIT_LIMITS, MOD_LIMITS } from "../../../../shared/moderation";
import { useDynamicT } from "../../../i18n/core";
import { bulkDeleteMessages, useGuilds } from "../../../lib/guilds/guildStore";
import { snippet } from "../../../lib/guilds/modActions";
import { shownName } from "../../../lib/guilds/names";
import { Sheet } from "../../Dialogs";
import { Spinner } from "../../ui";
import { Alert, ReasonField, btnDanger, btnPlain, useRun } from "./shared";
import { confirmsModActions } from "./KickBanDialog";

/** Pick up to 25 of the newest messages in this channel and delete them in one audited call. */
export function BulkDeleteDialog({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const t = useDynamicT();
  const messages = useGuilds((s) => s.messages[channelId]);
  const users = useGuilds((s) => s.users);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [reason, setReason] = useState("");
  const [review, setReview] = useState(false);
  const { busy, error, run } = useRun();
  const shown = useMemo(() => [...(messages ?? [])].reverse().slice(0, MOD_LIMITS.bulkDeleteMax), [messages]);
  const ask = confirmsModActions();
  const count = picked.size;

  const toggle = (id: number) =>
    setPicked((p) => {
      const n = new Set(p);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const go = async () => {
    if (await run(() => bulkDeleteMessages(channelId, [...picked], reason.trim() || undefined))) onClose();
  };

  return (
    <Sheet
      title={t("guild.mod.bulk.title")}
      onClose={onClose}
      wide
      dirty={reason.trim() !== "" || picked.size > 0}
      footer={
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <button
            type="button"
            className={btnDanger}
            disabled={busy || count === 0}
            onClick={() => (ask && !review ? setReview(true) : void go())}
          >
            {busy && <Spinner />}
            {ask && review ? t("guild.mod.bulk.confirm", { n: count }) : t("guild.mod.bulk.delete", { n: count })}
          </button>
          <button
            type="button"
            className={btnPlain}
            disabled={busy}
            onClick={() => (review ? setReview(false) : onClose())}
          >
            {review ? t("guild.mod.back") : t("guild.mod.cancel")}
          </button>
        </div>
      }
    >
      <p className="text-sm text-zinc-600 dark:text-zinc-300">
        {t("guild.mod.bulk.body", { max: MOD_LIMITS.bulkDeleteMax })}
      </p>
      {shown.length === 0 ? (
        <p className="py-4 text-sm text-zinc-600 dark:text-zinc-300">{t("guild.mod.bulk.empty")}</p>
      ) : (
        <fieldset className="mt-3">
          <legend className="sr-only">{t("guild.mod.bulk.legend")}</legend>
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {shown.map((m) => {
              const who = shownName(users[m.authorId], t("guild.chan.unknownUser"));
              const text = m.text === null ? t("guild.chan.cantDecryptShort") : snippet(m.text);
              return (
                <li key={m.id}>
                  <label className="flex min-h-11 items-center gap-3 py-1 text-sm">
                    <input
                      type="checkbox"
                      className="size-5 shrink-0"
                      checked={picked.has(m.id)}
                      disabled={busy}
                      onChange={() => {
                        setReview(false);
                        toggle(m.id);
                      }}
                    />
                    <span className="min-w-0">
                      <span className="font-medium">{who}</span>:{" "}
                      <span className="[overflow-wrap:anywhere]">{text}</span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}
      <ReasonField
        id="mod-bulk-reason"
        label={t("guild.mod.reason")}
        help={t("guild.mod.deleteReasonHelp")}
        value={reason}
        onChange={setReason}
        max={AUDIT_LIMITS.reason}
      />
      {review && (
        <p role="status" className="mt-3 text-sm font-medium">
          {t("guild.mod.bulk.sure", { n: count })}
        </p>
      )}
      <Alert message={error} />
    </Sheet>
  );
}
