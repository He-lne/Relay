import { useEffect, useRef, useState } from "react";
import { AUDIT_LIMITS } from "../../../../shared/moderation";
import { useDynamicT } from "../../../i18n/core";
import { banMember, kickMember, useGuilds } from "../../../lib/guilds/guildStore";
import { shownName } from "../../../lib/guilds/names";
import { REASON_TEMPLATES } from "../../../lib/guilds/modActions";
import { settingsStore } from "../../../lib/settingsStore";
import { Sheet } from "../../Dialogs";
import { Spinner } from "../../ui";
import { Alert, FOCUS, ReasonField, btnDanger, btnPlain, useRun } from "./shared";

type Purge = 0 | 1 | 24;

/** Whether a second confirmation step is shown (the confirmModActions setting, on by default). */
export const confirmsModActions = () => settingsStore().resolved().confirmModActions?.value !== false;

/** Kick or ban with an optional reason, and for a ban the choice of removing the person's recent messages. */
export function KickBanDialog({
  kind,
  userId,
  onClose,
  onDone,
}: {
  kind: "kick" | "ban";
  userId: string;
  onClose: () => void;
  onDone?: () => void;
}) {
  const t = useDynamicT();
  const user = useGuilds((s) => s.users[userId]);
  const name = shownName(user, userId);
  const [reason, setReason] = useState("");
  const [purge, setPurge] = useState<Purge>(0);
  const [review, setReview] = useState(false);
  const [more, setMore] = useState<{ purged: number; morePurge: boolean } | null>(null);
  const { busy, error, run } = useRun();
  const ask = confirmsModActions();
  const doneRef = useRef<HTMLParagraphElement>(null);
  // The confirm button is gone once the result is shown: keep focus (and Escape) inside this dialog.
  useEffect(() => {
    if (more) doneRef.current?.focus();
  }, [more]);
  const verb = t(kind === "kick" ? "guild.mod.kick.verb" : "guild.mod.ban.verb");

  const go = async () => {
    const r = reason.trim() || undefined;
    let result: { purged: number; morePurge: boolean } | null = null;
    const ok = await run(async () => {
      if (kind === "kick") await kickMember(userId, r);
      else result = await banMember(userId, { reason: r, purgeHours: purge });
    });
    if (!ok) return;
    onDone?.();
    const res = result as { purged: number; morePurge: boolean } | null;
    if (res && (res.purged > 0 || res.morePurge)) setMore(res);
    else onClose();
  };

  if (more) {
    return (
      <Sheet
        title={t("guild.mod.ban.doneTitle", { name })}
        onClose={onClose}
        footer={
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            {more.morePurge && (
              <button
                type="button"
                className={btnDanger}
                disabled={busy}
                onClick={async () => {
                  let again: { purged: number; morePurge: boolean } | null = null;
                  const ok = await run(async () => {
                    again = await banMember(userId, { reason: reason.trim() || undefined, purgeHours: purge });
                  });
                  if (ok && again) setMore(again);
                }}
              >
                {busy && <Spinner />}
                {t("guild.mod.ban.purgeMore")}
              </button>
            )}
            <button type="button" className={btnPlain} onClick={onClose}>
              {t("guild.mod.close")}
            </button>
          </div>
        }
      >
        <p ref={doneRef} tabIndex={-1} role="status" className="text-sm outline-none">
          {t("guild.mod.ban.purged", { n: more.purged })}
        </p>
        {more.morePurge && (
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">{t("guild.mod.ban.purgeCap")}</p>
        )}
        <Alert message={error} />
      </Sheet>
    );
  }

  const confirming = ask && review;
  return (
    <Sheet
      title={t(kind === "kick" ? "guild.mod.kick.title" : "guild.mod.ban.title", { name })}
      onClose={onClose}
      dirty={reason.trim() !== ""}
      footer={
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <button
            type="button"
            className={btnDanger}
            disabled={busy}
            onClick={() => (ask && !review ? setReview(true) : void go())}
          >
            {busy && <Spinner />}
            {confirming ? t("guild.mod.confirmVerb", { verb, name }) : ask ? t("guild.mod.review") : verb}
          </button>
          <button
            type="button"
            className={btnPlain}
            disabled={busy}
            onClick={() => (confirming ? setReview(false) : onClose())}
          >
            {confirming ? t("guild.mod.back") : t("guild.mod.cancel")}
          </button>
        </div>
      }
    >
      {confirming ? (
        <div className="text-sm">
          <p>{t(kind === "kick" ? "guild.mod.kick.confirm" : "guild.mod.ban.confirm", { name })}</p>
          {reason.trim() && (
            <p className="mt-2">
              <span className="font-medium">{t("guild.mod.reason")}:</span>{" "}
              <span className="[overflow-wrap:anywhere]">{reason.trim()}</span>
            </p>
          )}
          {kind === "ban" && purge > 0 && (
            <p className="mt-2">{t(purge === 1 ? "guild.mod.ban.purge1" : "guild.mod.ban.purge24")}</p>
          )}
        </div>
      ) : (
        <>
          <p className="text-sm text-zinc-600 dark:text-zinc-300">
            {t(kind === "kick" ? "guild.mod.kick.body" : "guild.mod.ban.body", { name })}
          </p>
          <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-300">{t("guild.mod.rotationNote")}</p>
          <ReasonField
            id="mod-kb-reason"
            label={t("guild.mod.reason")}
            help={t("guild.mod.reasonHelp")}
            value={reason}
            onChange={setReason}
            max={AUDIT_LIMITS.reason}
          />
          <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label={t("guild.mod.templates")}>
            {REASON_TEMPLATES.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setReason(t(`guild.mod.template.${k}`))}
                className={`min-h-11 rounded-full border border-zinc-300 px-3 text-sm hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800 ${FOCUS}`}
              >
                {t(`guild.mod.template.${k}`)}
              </button>
            ))}
          </div>
          {kind === "ban" && (
            <fieldset className="mt-4">
              <legend className="mb-1.5 text-sm font-medium">{t("guild.mod.ban.purgeLegend")}</legend>
              {([0, 1, 24] as const).map((h) => (
                <label key={h} className="flex min-h-11 items-center gap-3 text-sm">
                  <input
                    type="radio"
                    name="mod-purge"
                    checked={purge === h}
                    onChange={() => setPurge(h)}
                    className="size-5"
                  />
                  {t(h === 0 ? "guild.mod.ban.purge0" : h === 1 ? "guild.mod.ban.purge1" : "guild.mod.ban.purge24")}
                </label>
              ))}
            </fieldset>
          )}
          <Alert message={error} />
        </>
      )}
      {confirming && <Alert message={error} />}
    </Sheet>
  );
}
