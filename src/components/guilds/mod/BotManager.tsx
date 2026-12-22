import { useCallback, useEffect, useRef, useState } from "react";
import { BOT_SCOPES, type BotScope } from "../../../../shared/bots";
import { useDynamicT } from "../../../i18n/core";
import { guildApi, type BotRow } from "../../../lib/guilds/guildApi";
import { useGuilds } from "../../../lib/guilds/guildStore";
import { Sheet } from "../../Dialogs";
import { Spinner } from "../../ui";
import { ConfirmDialog } from "../dialogs";
import { Alert, btnPlain, btnPrimary, field, useRun } from "./shared";
import { SecretShown } from "./SecretShown";

/** Bot manager (Phase 8i): create bots, see whether they are online, re-key or delete them. The token is shown once. */
export function BotManager({ onClose }: { onClose: () => void }) {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const [bots, setBots] = useState<BotRow[] | null>(null);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<BotScope[]>(["commands"]);
  const [token, setToken] = useState<{ value: string; name: string } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** The row with the focused button is gone: keep focus (and Escape) inside the dialog, on the list. */
  const focusList = () => window.setTimeout(() => listRef.current?.focus(), 0);
  const [rotating, setRotating] = useState<BotRow | null>(null);
  const [deleting, setDeleting] = useState<BotRow | null>(null);
  const list = useRun();
  const make = useRun();

  const load = useCallback(async () => {
    if (!guildId) return;
    await list.run(async () => setBots(await guildApi.bots(guildId)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guildId]);
  useEffect(() => void load(), [load]);

  const create = async () => {
    if (!guildId || scopes.length === 0) return;
    await make.run(async () => {
      const r = await guildApi.createBot(guildId, { name: name.trim(), scopes });
      setToken({ value: r.token, name: r.bot.name });
      setName("");
      await load();
    });
  };

  return (
    <Sheet title={t("guild.mod.bots.title")} onClose={onClose} wide>
      <p className="mb-1 text-sm text-zinc-600 dark:text-zinc-300">{t("guild.mod.bots.intro")}</p>
      <p className="mb-4 text-xs text-zinc-600 dark:text-zinc-300">{t("guild.mod.bots.docs")}</p>
      {token && (
        <SecretShown
          title={t("guild.mod.bots.tokenTitleName", { name: token.name })}
          note={t("guild.mod.bots.tokenOnce")}
          value={token.value}
          copyLabel={t("guild.mod.bots.copy")}
          copiedLabel={t("guild.mod.bots.copied")}
          doneLabel={t("guild.mod.secret.done")}
          onDone={() => setToken(null)}
        />
      )}
      <form
        className="mb-4"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <label htmlFor="bot-name" className="mb-1.5 block text-sm font-medium">
          {t("guild.mod.bots.name")}
        </label>
        <input id="bot-name" className={field} value={name} maxLength={32} onChange={(e) => setName(e.target.value)} />
        <fieldset className="mt-3">
          <legend className="text-sm font-medium">{t("guild.mod.bots.scopes")}</legend>
          {BOT_SCOPES.map((s) => (
            <label key={s} className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                className="size-5"
                checked={scopes.includes(s)}
                onChange={(e) => setScopes((cur) => (e.target.checked ? [...cur, s] : cur.filter((x) => x !== s)))}
              />
              {t(`guild.mod.bots.scope.${s}`)}
            </label>
          ))}
        </fieldset>
        <button
          type="submit"
          className={`${btnPrimary} mt-2`}
          disabled={make.busy || !name.trim() || scopes.length === 0}
        >
          {make.busy && <Spinner className="size-4" />}
          {t("guild.mod.bots.add")}
        </button>
        <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-300">{t("guild.mod.bots.limit")}</p>
      </form>
      <Alert message={make.error ?? list.error} />

      <div ref={listRef} tabIndex={-1} className="outline-none">
        {bots === null ? (
          <Spinner className="size-5" />
        ) : bots.length === 0 ? (
          <p className="text-sm text-zinc-600 dark:text-zinc-300">{t("guild.mod.bots.empty")}</p>
        ) : (
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {bots.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-2 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium [overflow-wrap:anywhere]">{b.name}</p>
                  <p className="text-xs text-zinc-600 dark:text-zinc-300">
                    {b.online ? t("guild.mod.bots.online") : t("guild.mod.bots.offline")} ·{" "}
                    {t("guild.mod.bots.commandCount", { n: b.commandCount })}
                  </p>
                </div>
                <button
                  type="button"
                  className={btnPlain}
                  aria-label={t("guild.mod.bots.rotateName", { name: b.name })}
                  onClick={() => setRotating(b)}
                >
                  {t("guild.mod.bots.rotate")}
                </button>
                <button
                  type="button"
                  className={btnPlain}
                  aria-label={t("guild.mod.bots.deleteName", { name: b.name })}
                  onClick={() => setDeleting(b)}
                >
                  {t("guild.mod.bots.delete")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {rotating && guildId && (
        <ConfirmDialog
          title={t("guild.mod.bots.rotate")}
          body={t("guild.mod.bots.confirmRotate", { name: rotating.name })}
          confirm={t("guild.mod.bots.rotate")}
          onClose={() => setRotating(null)}
          onConfirm={async () => {
            setToken({ value: (await guildApi.rotateBot(guildId, rotating.id)).token, name: rotating.name });
            await load();
          }}
        />
      )}
      {deleting && guildId && (
        <ConfirmDialog
          title={t("guild.mod.bots.delete")}
          body={t("guild.mod.bots.confirmDelete", { name: deleting.name })}
          confirm={t("guild.mod.bots.delete")}
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await guildApi.deleteBot(guildId, deleting.id);
            await load();
            focusList();
          }}
        />
      )}
    </Sheet>
  );
}
