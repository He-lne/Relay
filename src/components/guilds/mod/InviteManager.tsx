import { useCallback, useEffect, useRef, useState } from "react";
import { P } from "../../../../shared/permissions";
import type { InviteRow } from "../../../../shared/types/guilds";
import { formatDate, useDynamicT } from "../../../i18n/core";
import { guildApi } from "../../../lib/guilds/guildApi";
import { useGuilds } from "../../../lib/guilds/guildStore";
import { EXPIRY_HOURS, inviteLink, MAX_USES } from "../../../lib/guilds/manageActions";
import { Sheet } from "../../Dialogs";
import { CheckIcon, CopyIcon, Spinner, TrashIcon } from "../../ui";
import { ConfirmDialog } from "../dialogs";
import { Alert, btnPlain, btnPrimary, field, useRun } from "./shared";

/**
 * Invite manager (Phase 8g): create invites, copy and revoke them (your own, or anyone's with Manage invites), revoke
 * everything at once and pause all invites. The server decides every action; buttons only follow what it allows.
 */
export function InviteManager({ onClose }: { onClose: () => void }) {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const perms = useGuilds((s) => s.structure?.me.perms ?? 0);
  const meId = useGuilds((s) => s.meId);
  const canInvite = (perms & P.invite) === P.invite || (perms & P.manageInvites) === P.manageInvites;
  const [invites, setInvites] = useState<InviteRow[] | null>(null);
  const [paused, setPaused] = useState(false);
  const [manager, setManager] = useState(false);
  const [maxUses, setMaxUses] = useState<number>(25);
  const [hours, setHours] = useState<number>(168);
  const [copied, setCopied] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<InviteRow | null>(null);
  const [revokeAll, setRevokeAll] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  /** The row with the focused button is gone: keep focus (and Escape) inside the dialog, on the list. */
  const focusList = () => window.setTimeout(() => listRef.current?.focus(), 0);
  const make = useRun();
  const list = useRun();
  const pause = useRun();

  const load = useCallback(async () => {
    if (!guildId) return;
    await list.run(async () => {
      const r = await guildApi.inviteState(guildId);
      setInvites(r.invites);
      setPaused(r.paused);
      setManager(r.canManage);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guildId]);
  useEffect(() => void load(), [load]);

  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(inviteLink(location.origin, code));
      setCopied(code);
      window.setTimeout(() => setCopied((c) => (c === code ? null : c)), 2000);
    } catch {
      void make.run(async () => {
        throw new Error(t("guild.manage.invite.copyFailed"));
      });
    }
  };

  const create = async () => {
    if (!guildId) return;
    let code = "";
    if (
      await make.run(async () => {
        code = (await guildApi.createInvite(guildId, { maxUses, expiresInHours: hours })).code;
        await load();
      })
    )
      void copy(code);
  };

  const togglePause = async (next: boolean) => {
    if (!guildId) return;
    if (await pause.run(() => guildApi.pauseInvites(guildId, next))) setPaused(next);
  };

  const mine = (i: InviteRow) => i.createdBy === meId;

  return (
    <Sheet title={t("guild.manage.invite.title")} onClose={onClose} wide>
      {!canInvite ? (
        <p className="text-sm text-zinc-600 dark:text-zinc-300">{t("guild.manage.noAccess")}</p>
      ) : (
        <>
          {paused && (
            <p
              role="status"
              className="mb-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/40 dark:text-amber-100"
            >
              {t("guild.mod.invites.pausedBanner")}
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="inv-uses" className="mb-1.5 block text-sm font-medium">
                {t("guild.manage.invite.maxUses")}
              </label>
              <select id="inv-uses" className={field} value={maxUses} onChange={(e) => setMaxUses(+e.target.value)}>
                {MAX_USES.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="inv-exp" className="mb-1.5 block text-sm font-medium">
                {t("guild.manage.invite.expiry")}
              </label>
              <select id="inv-exp" className={field} value={hours} onChange={(e) => setHours(+e.target.value)}>
                {EXPIRY_HOURS.map((h) => (
                  <option key={h} value={h}>
                    {t(`guild.manage.invite.expiry.h${h}`)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <button className={`${btnPrimary} mt-3 w-full`} onClick={create} disabled={make.busy || !guildId || paused}>
            {make.busy && <Spinner />}
            {t("guild.manage.invite.create")}
          </button>
          <Alert message={make.error} />
          <p role="status" className="sr-only">
            {copied ? t("guild.mod.invites.copiedLive", { name: copied }) : ""}
          </p>

          <h3 className="mt-5 mb-2 text-sm font-semibold">{t("guild.manage.invite.existing")}</h3>
          {!manager && invites && (
            <p className="mb-2 text-xs text-zinc-600 dark:text-zinc-300">{t("guild.mod.invites.ownOnly")}</p>
          )}
          {!invites && list.busy && (
            <p role="status">
              <Spinner className="size-5" />
            </p>
          )}
          <Alert message={list.error} />
          {invites?.length === 0 && (
            <p className="text-sm text-zinc-600 dark:text-zinc-300">{t("guild.manage.invite.none")}</p>
          )}
          <ul ref={listRef} tabIndex={-1} className="flex flex-col gap-2 outline-none">
            {invites?.map((i) => (
              <li key={i.code} className="rounded-xl bg-zinc-100 p-3 dark:bg-zinc-800">
                <p dir="ltr" className="text-sm font-mono break-all">
                  {inviteLink(location.origin, i.code)}
                </p>
                <ul
                  className="mt-2 flex min-w-0 flex-wrap gap-1.5 text-xs"
                  aria-label={t("guild.mod.invites.details", { name: i.code })}
                >
                  <li className="rounded-full bg-white px-2 py-0.5 dark:bg-zinc-900">
                    {t("guild.manage.invite.usage", { uses: i.uses, max: i.maxUses })}
                  </li>
                  <li className="rounded-full bg-white px-2 py-0.5 dark:bg-zinc-900">
                    {t("guild.manage.invite.expires", { date: formatDate(i.expiresAt) })}
                  </li>
                  <li className="max-w-full rounded-full bg-white px-2 py-0.5 [overflow-wrap:anywhere] dark:bg-zinc-900">
                    {mine(i) ? t("guild.mod.invites.yours") : t("guild.mod.invites.by", { name: i.creator ?? "?" })}
                  </li>
                </ul>
                <div className="mt-2 flex gap-2">
                  <button
                    className={btnPlain}
                    aria-label={t("guild.mod.invites.copyName", { name: i.code })}
                    onClick={() => void copy(i.code)}
                  >
                    {copied === i.code ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
                    {copied === i.code ? t("guild.manage.copied") : t("guild.manage.copy")}
                  </button>
                  {(mine(i) || manager) && (
                    <button
                      className={btnPlain}
                      aria-label={t("guild.mod.invites.revokeName", { name: i.code })}
                      onClick={() => setRevoking(i)}
                    >
                      <TrashIcon className="size-4" />
                      {t("guild.manage.invite.revoke")}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {manager && (
            <section className="mt-6 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 size-5 shrink-0 accent-[var(--color-accent,#4f46e5)]"
                  checked={paused}
                  disabled={pause.busy}
                  onChange={(e) => void togglePause(e.target.checked)}
                />
                <span>
                  <span className="block font-medium">{t("guild.mod.invites.pause")}</span>
                  <span className="block text-xs text-zinc-600 dark:text-zinc-300">
                    {t("guild.mod.invites.pauseHelp")}
                  </span>
                </span>
              </label>
              <Alert message={pause.error} />
              <button className={`${btnPlain} mt-3`} onClick={() => setRevokeAll(true)}>
                <TrashIcon className="size-4" />
                {t("guild.mod.invites.revokeAll")}
              </button>
              <p role="status" className="mt-2 text-sm text-emerald-700 dark:text-emerald-400">
                {notice}
              </p>
            </section>
          )}
        </>
      )}
      {revoking && guildId && (
        <ConfirmDialog
          title={t("guild.manage.invite.revoke")}
          body={t("guild.manage.invite.revokeConfirm")}
          confirm={t("guild.manage.invite.revoke")}
          onClose={() => setRevoking(null)}
          onConfirm={async () => {
            await guildApi.revokeInvite(guildId, revoking.code);
            await load();
            focusList();
          }}
        />
      )}
      {revokeAll && guildId && (
        <ConfirmDialog
          title={t("guild.mod.invites.revokeAll")}
          body={t("guild.mod.invites.revokeAllBody")}
          confirm={t("guild.mod.invites.revokeAll")}
          onClose={() => setRevokeAll(false)}
          onConfirm={async () => {
            const r = await guildApi.revokeAllInvites(guildId);
            setNotice(t("guild.mod.invites.revoked", { n: r.revoked }));
            await load();
            focusList();
          }}
        />
      )}
    </Sheet>
  );
}
