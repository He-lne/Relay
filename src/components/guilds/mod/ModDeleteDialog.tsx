import { useState } from "react";
import { AUDIT_LIMITS } from "../../../../shared/moderation";
import { useDynamicT } from "../../../i18n/core";
import { deleteMessage } from "../../../lib/guilds/guildStore";
import { Sheet } from "../../Dialogs";
import { Spinner } from "../../ui";
import { Alert, ReasonField, btnDanger, btnPlain, useRun } from "./shared";

/** A moderator deleting someone else's message: an optional reason, shown to the author and written to the audit log. */
export function ModDeleteDialog({
  channelId,
  messageId,
  authorName,
  onClose,
  onDone,
}: {
  channelId: string;
  messageId: number;
  authorName: string;
  onClose: () => void;
  onDone?: () => void;
}) {
  const t = useDynamicT();
  const [reason, setReason] = useState("");
  const { busy, error, run } = useRun();
  return (
    <Sheet
      title={t("guild.mod.delete.title")}
      onClose={onClose}
      dirty={reason.trim() !== ""}
      footer={
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <button
            type="button"
            className={btnDanger}
            disabled={busy}
            onClick={async () => {
              if (await run(() => deleteMessage(channelId, messageId, reason.trim() || undefined))) {
                onDone?.();
                onClose();
              }
            }}
          >
            {busy && <Spinner />}
            {t("guild.mod.delete.confirm")}
          </button>
          <button type="button" className={btnPlain} onClick={onClose} disabled={busy}>
            {t("guild.mod.cancel")}
          </button>
        </div>
      }
    >
      <p className="text-sm text-zinc-600 dark:text-zinc-300">{t("guild.mod.delete.body", { name: authorName })}</p>
      <ReasonField
        id="mod-del-reason"
        label={t("guild.mod.reason")}
        help={t("guild.mod.deleteReasonHelp")}
        value={reason}
        onChange={setReason}
        max={AUDIT_LIMITS.reason}
      />
      <Alert message={error} />
    </Sheet>
  );
}
