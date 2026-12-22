import { useCallback, useEffect, useRef, useState } from "react";
import { P } from "../../../../shared/permissions";
import { useDynamicT } from "../../../i18n/core";
import { guildApi, type WebhookRow } from "../../../lib/guilds/guildApi";
import { refreshStructure, useGuilds } from "../../../lib/guilds/guildStore";
import { Sheet } from "../../Dialogs";
import { Spinner } from "../../ui";
import { ConfirmDialog } from "../dialogs";
import { Alert, btnPlain, btnPrimary, field, useRun } from "./shared";
import { SecretShown } from "./SecretShown";

/**
 * Webhook manager (Phase 8h): create, re-key and delete incoming webhooks, and choose the channels that accept
 * unencrypted bot posts. The link is shown once; the server keeps only a hash of it.
 */
export function WebhookManager({ onClose }: { onClose: () => void }) {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const perms = useGuilds((s) => s.structure?.me.perms ?? 0);
  const channels = useGuilds((s) => s.structure?.channels ?? []);
  const canChannels = (perms & P.manageChannels) === P.manageChannels;
  const textChannels = channels.filter((c) => c.type === "text");
  const [hooks, setHooks] = useState<WebhookRow[] | null>(null);
  const [name, setName] = useState("");
  const [channelId, setChannelId] = useState("");
  const [link, setLink] = useState<{ url: string; name: string } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** The row with the focused button is gone: keep focus (and Escape) inside the dialog, on the list. */
  const focusList = () => window.setTimeout(() => listRef.current?.focus(), 0);
  const [rotating, setRotating] = useState<WebhookRow | null>(null);
  const [deleting, setDeleting] = useState<WebhookRow | null>(null);
  const list = useRun();
  const make = useRun();
  const flip = useRun();

  const load = useCallback(async () => {
    if (!guildId) return;
    await list.run(async () => setHooks(await guildApi.webhooks(guildId)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guildId]);
  useEffect(() => void load(), [load]);
  const target = channelId || textChannels[0]?.id || "";

  const create = async () => {
    if (!guildId || !target) return;
    // A failed create leaves a link that has not been copied yet where it is.
    await make.run(async () => {
      const r = await guildApi.createWebhook(guildId, { channelId: target, name: name.trim() });
      setLink({ url: location.origin + r.path.replace(/^(?!\/)/, "/"), name: name.trim() });
      setName("");
      await load();
    });
  };
  const channelName = (id: string) => channels.find((c) => c.id === id)?.name ?? "";

  return (
    <Sheet title={t("guild.mod.hooks.title")} onClose={onClose} wide>
      <p className="mb-4 text-sm text-zinc-600 dark:text-zinc-300">{t("guild.mod.hooks.intro")}</p>
      {link && (
        <SecretShown
          title={t("guild.mod.hooks.linkTitleName", { name: link.name })}
          note={t("guild.mod.hooks.linkOnce")}
          value={link.url}
          copyLabel={t("guild.mod.hooks.copy")}
          copiedLabel={t("guild.mod.hooks.copied")}
          doneLabel={t("guild.mod.secret.done")}
          onDone={() => setLink(null)}
        />
      )}
      <form
        className="mb-4 grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <div>
          <label htmlFor="hook-name" className="mb-1.5 block text-sm font-medium">
            {t("guild.mod.hooks.name")}
          </label>
          <input
            id="hook-name"
            className={field}
            value={name}
            maxLength={32}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="hook-channel" className="mb-1.5 block text-sm font-medium">
            {t("guild.mod.hooks.channel")}
          </label>
          <select id="hook-channel" className={field} value={target} onChange={(e) => setChannelId(e.target.value)}>
            {textChannels.map((c) => (
              <option key={c.id} value={c.id}>
                # {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <button type="submit" className={btnPrimary} disabled={make.busy || !name.trim() || !target}>
            {make.busy && <Spinner className="size-4" />}
            {t("guild.mod.hooks.add")}
          </button>
          <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-300">{t("guild.mod.hooks.limit")}</p>
        </div>
      </form>
      <Alert message={make.error ?? list.error ?? flip.error} />

      <div ref={listRef} tabIndex={-1} className="outline-none">
        {hooks === null ? (
          <Spinner className="size-5" />
        ) : hooks.length === 0 ? (
          <p className="text-sm text-zinc-600 dark:text-zinc-300">{t("guild.mod.hooks.empty")}</p>
        ) : (
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {hooks.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-2 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium [overflow-wrap:anywhere]">{h.name}</p>
                  <p className="truncate text-xs text-zinc-600 dark:text-zinc-300">
                    {t("guild.mod.hooks.posts", { channel: "#" + channelName(h.channelId) })}
                  </p>
                </div>
                <button
                  type="button"
                  className={btnPlain}
                  aria-label={t("guild.mod.hooks.rotateName", { name: h.name })}
                  onClick={() => setRotating(h)}
                >
                  {t("guild.mod.hooks.rotate")}
                </button>
                <button
                  type="button"
                  className={btnPlain}
                  aria-label={t("guild.mod.hooks.deleteName", { name: h.name })}
                  onClick={() => setDeleting(h)}
                >
                  {t("guild.mod.hooks.delete")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {canChannels && (
        <section className="mt-6" aria-labelledby="plain-title">
          <h3 id="plain-title" className="text-sm font-semibold">
            {t("guild.mod.hooks.channelsTitle")}
          </h3>
          <p className="mb-2 mt-1 text-sm text-amber-900 dark:text-amber-200">{t("guild.mod.hooks.channelsHelp")}</p>
          <ul>
            {textChannels.map((c) => (
              <li key={c.id}>
                <label className="flex min-h-11 items-center gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="size-5"
                    checked={!!c.allowPlain}
                    disabled={flip.busy}
                    onChange={(e) =>
                      guildId &&
                      void flip.run(async () => {
                        await guildApi.editChannel(guildId, c.id, { allowPlain: e.target.checked });
                        await refreshStructure();
                      })
                    }
                  />
                  {t("guild.mod.hooks.allowChannel", { name: "#" + c.name })}
                </label>
              </li>
            ))}
          </ul>
        </section>
      )}

      {rotating && guildId && (
        <ConfirmDialog
          title={t("guild.mod.hooks.rotate")}
          body={t("guild.mod.hooks.confirmRotate", { name: rotating.name })}
          confirm={t("guild.mod.hooks.rotate")}
          onClose={() => setRotating(null)}
          onConfirm={async () => {
            const r = await guildApi.rotateWebhook(guildId, rotating.id);
            setLink({ url: location.origin + r.path.replace(/^(?!\/)/, "/"), name: rotating.name });
          }}
        />
      )}
      {deleting && guildId && (
        <ConfirmDialog
          title={t("guild.mod.hooks.delete")}
          body={t("guild.mod.hooks.confirmDelete", { name: deleting.name })}
          confirm={t("guild.mod.hooks.delete")}
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await guildApi.deleteWebhook(guildId, deleting.id);
            await load();
            focusList();
          }}
        />
      )}
    </Sheet>
  );
}
