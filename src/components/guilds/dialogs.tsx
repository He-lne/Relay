import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { P, type PermissionName } from "../../../shared/permissions";
import type { InvitePreviewInfo, InviteRow } from "../../../shared/types/guilds";
import { useDynamicT } from "../../i18n/core";
import { ApiError } from "../../lib/api";
import { guildApi } from "../../lib/guilds/guildApi";
import {
  joinWithCode,
  leaveGuild,
  createGuild,
  refreshStructure,
  rotateKeys,
  rotatePending,
  useGuilds,
} from "../../lib/guilds/guildStore";
import {
  CHANNEL_PERMISSION_GROUPS,
  PERMISSION_GROUPS,
  EXPIRY_HOURS,
  MAX_USES,
  canEditThisRole,
  canJoin,
  displayName,
  hasPerm,
  inviteLink,
  isEmptyOverride,
  isHexColor,
  mustAcceptRules,
  parseInviteCode,
  togglePerm,
  triOf,
  viewChanged,
  viewerContext,
  withTri,
  type StructRole,
  type Tri,
} from "../../lib/guilds/manageActions";
import { Sheet } from "../Dialogs";
import { CheckIcon, CopyIcon, Spinner, TrashIcon } from "../ui";

export const errorText = (e: unknown, fallback: string): string =>
  e instanceof ApiError || e instanceof Error ? e.message || fallback : fallback;

const field =
  "min-h-11 w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent/15 dark:border-zinc-700 dark:bg-zinc-800";
const btnPrimary =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-accent-ink transition hover:opacity-90 disabled:opacity-50";
const btnPlain =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-zinc-100 px-4 text-sm font-medium text-zinc-800 transition hover:bg-zinc-200 disabled:opacity-50 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700";
const btnDanger =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-red-600 px-4 text-sm font-semibold text-white transition hover:bg-red-500 disabled:opacity-50";

export function ErrorLine({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
      {message}
    </p>
  );
}

/** Runs an async action with busy and error state. */
function useAction() {
  const t = useDynamicT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (fn: () => Promise<unknown>): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        await fn();
        return true;
      } catch (e) {
        setError(errorText(e, t("guild.manage.error")));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [t],
  );
  return { busy, error, run, setError };
}

/** Asks before a destructive action. Shows the action's own error inline and stays open when it fails. */
export function ConfirmDialog({
  title,
  body,
  confirm,
  danger = true,
  onConfirm,
  onClose,
}: {
  title: string;
  body: ReactNode;
  confirm: string;
  danger?: boolean;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}) {
  const t = useDynamicT();
  const { busy, error, run } = useAction();
  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <button
            className={danger ? btnDanger : btnPrimary}
            disabled={busy}
            onClick={async () => (await run(onConfirm)) && onClose()}
          >
            {busy && <Spinner />}
            {confirm}
          </button>
          <button className={btnPlain} onClick={onClose} disabled={busy}>
            {t("guild.manage.cancel")}
          </button>
        </div>
      }
    >
      <div className="text-sm text-zinc-600 dark:text-zinc-300">{body}</div>
      <ErrorLine message={error} />
    </Sheet>
  );
}

function Label({ id, children }: { id: string; children: ReactNode }) {
  return (
    <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
      {children}
    </label>
  );
}

// ---------------------------------------------------------------- create

export function CreateGuildDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const t = useDynamicT();
  const [name, setName] = useState("");
  const { busy, error, run } = useAction();
  const ok = name.trim().length > 0;
  const submit = async () => {
    if (!ok || busy) return;
    let id = "";
    if (await run(async () => void (id = await createGuild(name.trim())))) {
      onCreated(id);
      onClose();
    }
  };
  return (
    <Sheet
      title={t("guild.manage.create.title")}
      onClose={onClose}
      footer={
        <button className={`${btnPrimary} w-full`} disabled={!ok || busy} onClick={submit}>
          {busy && <Spinner />}
          {t("guild.manage.create.submit")}
        </button>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Label id="gm-create-name">{t("guild.manage.create.name")}</Label>
        <input
          id="gm-create-name"
          className={field}
          value={name}
          maxLength={64}
          autoFocus
          autoComplete="off"
          placeholder={t("guild.manage.create.placeholder")}
          onChange={(e) => setName(e.target.value)}
        />
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">{t("guild.manage.create.hint")}</p>
        <ErrorLine message={error} />
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------- join

export function JoinGuildDialog({
  code: initial,
  onClose,
  onJoined,
}: {
  code?: string;
  onClose: () => void;
  onJoined: (id: string) => void;
}) {
  const t = useDynamicT();
  const [input, setInput] = useState(initial ?? "");
  const [code, setCode] = useState(initial ? parseInviteCode(initial) : "");
  const [preview, setPreview] = useState<InvitePreviewInfo | null>(null);
  const [loading, setLoading] = useState(!!code);
  const [accepted, setAccepted] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const join = useAction();

  useEffect(() => {
    if (!code) return;
    let live = true;
    setLoading(true);
    setLookupError(null);
    setPreview(null);
    setAccepted(false);
    guildApi
      .preview(code)
      .then((p) => live && setPreview(p))
      .catch((e) => live && setLookupError(errorText(e, t("guild.manage.join.invalid"))))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [code, t]);

  const look = () => {
    const c = parseInviteCode(input);
    if (!c) return setLookupError(t("guild.manage.join.invalid"));
    setLookupError(null);
    setCode(c);
  };
  const needsRules = preview ? mustAcceptRules(preview.rules) : false;
  const allowed = !!preview && canJoin(preview.rules, accepted);
  const submit = async () => {
    if (!allowed || join.busy) return;
    let id = "";
    if (await join.run(async () => void (id = await joinWithCode(code)))) {
      onJoined(id);
      onClose();
    }
  };

  return (
    <Sheet
      title={t("guild.manage.join.title")}
      onClose={onClose}
      footer={
        preview ? (
          <button className={`${btnPrimary} w-full`} disabled={!allowed || join.busy} onClick={submit}>
            {join.busy && <Spinner />}
            {t("guild.manage.join.submit", { name: preview.name })}
          </button>
        ) : undefined
      }
    >
      {!code && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            look();
          }}
        >
          <Label id="gm-join-code">{t("guild.manage.join.codeLabel")}</Label>
          <input
            id="gm-join-code"
            className={field}
            value={input}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            dir="ltr"
            onChange={(e) => setInput(e.target.value)}
          />
          <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">{t("guild.manage.join.codeHelp")}</p>
          <button className={`${btnPlain} mt-3`} type="submit" disabled={!input.trim()}>
            {t("guild.manage.join.lookup")}
          </button>
        </form>
      )}
      {loading && (
        <p className="flex items-center gap-2 py-6 text-sm text-zinc-500" role="status">
          <Spinner /> {t("guild.manage.loading")}
        </p>
      )}
      {lookupError && (
        <>
          <ErrorLine message={lookupError} />
          {code && (
            <button
              className={`${btnPlain} mt-3`}
              onClick={() => {
                setCode("");
                setLookupError(null);
              }}
            >
              {t("guild.manage.join.another")}
            </button>
          )}
        </>
      )}
      {preview && (
        <div>
          <h3 className="text-xl font-semibold break-words">{preview.name}</h3>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {t("guild.manage.join.members", { count: preview.memberCount })}
          </p>
          <h4 className="mt-4 mb-1 text-sm font-medium">{t("guild.manage.join.rules")}</h4>
          {needsRules ? (
            <p
              tabIndex={0}
              className="max-h-56 overflow-y-auto rounded-xl bg-zinc-100 p-3 text-sm break-words whitespace-pre-wrap dark:bg-zinc-800"
            >
              {preview.rules}
            </p>
          ) : (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">{t("guild.manage.join.noRules")}</p>
          )}
          {needsRules && (
            <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-3 text-sm">
              <input
                type="checkbox"
                className="size-5 accent-[var(--color-accent,#4f46e5)]"
                checked={accepted}
                onChange={(e) => setAccepted(e.target.checked)}
              />
              {t("guild.manage.join.accept")}
            </label>
          )}
          <ErrorLine message={join.error} />
        </div>
      )}
    </Sheet>
  );
}

// ---------------------------------------------------------------- invite

const fmtDate = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function InviteGuildDialog({ onClose }: { onClose: () => void }) {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const canInvite = useGuilds((s) => !!s.structure && hasPermBits(s.structure.me.perms, P.invite));
  const [invites, setInvites] = useState<InviteRow[] | null>(null);
  const [maxUses, setMaxUses] = useState<number>(25);
  const [hours, setHours] = useState<number>(168);
  const [copied, setCopied] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const make = useAction();
  const list = useAction();

  const load = useCallback(() => {
    if (guildId) void list.run(async () => setInvites(await guildApi.invites(guildId)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guildId]);
  useEffect(load, [load]);

  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(inviteLink(location.origin, code));
      setCopied(code);
      window.setTimeout(() => setCopied((c) => (c === code ? null : c)), 2000);
    } catch {
      make.setError(t("guild.manage.invite.copyFailed"));
    }
  };

  const create = async () => {
    if (!guildId) return;
    let code = "";
    if (
      await make.run(async () => {
        code = (await guildApi.createInvite(guildId, { maxUses, expiresInHours: hours })).code;
        setInvites(await guildApi.invites(guildId));
      })
    )
      void copy(code);
  };

  return (
    <Sheet title={t("guild.manage.invite.title")} onClose={onClose}>
      {!canInvite ? (
        <p className="text-sm text-zinc-500">{t("guild.manage.noAccess")}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label id="gm-inv-uses">{t("guild.manage.invite.maxUses")}</Label>
              <select id="gm-inv-uses" className={field} value={maxUses} onChange={(e) => setMaxUses(+e.target.value)}>
                {MAX_USES.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label id="gm-inv-exp">{t("guild.manage.invite.expiry")}</Label>
              <select id="gm-inv-exp" className={field} value={hours} onChange={(e) => setHours(+e.target.value)}>
                {EXPIRY_HOURS.map((h) => (
                  <option key={h} value={h}>
                    {t(`guild.manage.invite.expiry.h${h}`)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <button className={`${btnPrimary} mt-3 w-full`} onClick={create} disabled={make.busy || !guildId}>
            {make.busy && <Spinner />}
            {t("guild.manage.invite.create")}
          </button>
          <ErrorLine message={make.error} />

          <h3 className="mt-5 mb-2 text-sm font-semibold">{t("guild.manage.invite.existing")}</h3>
          {!invites && list.busy && <Spinner className="size-5" />}
          <ErrorLine message={list.error} />
          {invites?.length === 0 && <p className="text-sm text-zinc-500">{t("guild.manage.invite.none")}</p>}
          <ul className="flex flex-col gap-2">
            {invites?.map((i) => (
              <li key={i.code} className="rounded-xl bg-zinc-100 p-3 dark:bg-zinc-800">
                <p dir="ltr" className="text-sm font-mono break-all">
                  {inviteLink(location.origin, i.code)}
                </p>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  {t("guild.manage.invite.usage", { uses: i.uses, max: i.maxUses })} ·{" "}
                  {t("guild.manage.invite.expires", { date: fmtDate(i.expiresAt) })}
                </p>
                <div className="mt-2 flex gap-2">
                  <button className={btnPlain} onClick={() => copy(i.code)}>
                    {copied === i.code ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
                    {copied === i.code ? t("guild.manage.copied") : t("guild.manage.copy")}
                  </button>
                  <button className={btnPlain} onClick={() => setRevoking(i.code)}>
                    <TrashIcon className="size-4" />
                    {t("guild.manage.invite.revoke")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {revoking && guildId && (
        <ConfirmDialog
          title={t("guild.manage.invite.revoke")}
          body={t("guild.manage.invite.revokeConfirm")}
          confirm={t("guild.manage.invite.revoke")}
          onClose={() => setRevoking(null)}
          onConfirm={async () => {
            await guildApi.revokeInvite(guildId, revoking);
            setInvites(await guildApi.invites(guildId));
          }}
        />
      )}
    </Sheet>
  );
}

const hasPermBits = (perms: number, bit: number) => (perms & bit) === bit;

// ---------------------------------------------------------------- permission checkbox lists

function PermissionChecklist({
  value,
  onChange,
  canToggle,
  idPrefix,
}: {
  value: number;
  onChange: (v: number) => void;
  canToggle: (next: number) => boolean;
  idPrefix: string;
}) {
  const t = useDynamicT();
  return (
    <div className="flex flex-col gap-4">
      {PERMISSION_GROUPS.map((g) => (
        <fieldset key={g.id}>
          <legend className="mb-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
            {t(`guild.manage.group.${g.id}`)}
          </legend>
          {g.names.map((n) => {
            const on = hasPerm(value, n);
            const next = togglePerm(value, n, !on);
            const id = `${idPrefix}-${n}`;
            return (
              <label key={n} htmlFor={id} className="flex min-h-11 cursor-pointer items-start gap-3 py-2 text-sm">
                <input
                  id={id}
                  type="checkbox"
                  className="mt-0.5 size-5 shrink-0 accent-[var(--color-accent,#4f46e5)]"
                  checked={on}
                  disabled={!canToggle(next)}
                  onChange={() => onChange(next)}
                />
                <span>
                  <span className="block font-medium">{t(`guild.manage.perm.${n}`)}</span>
                  <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                    {t(`guild.manage.perm.${n}.desc`)}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- settings

type Tab = "overview" | "roles" | "bans" | "danger";

export function GuildSettingsDialog({ onClose }: { onClose: () => void }) {
  const t = useDynamicT();
  const perms = useGuilds((s) => s.structure?.me.perms ?? 0);
  const isOwner = useGuilds((s) => s.structure?.me.isOwner ?? false);
  const tabs = useMemo(() => {
    const list: Tab[] = [];
    if (hasPermBits(perms, P.manageServer)) list.push("overview");
    if (hasPermBits(perms, P.manageRoles)) list.push("roles");
    if (hasPermBits(perms, P.ban)) list.push("bans");
    list.push("danger");
    return list;
  }, [perms]);
  const [tab, setTab] = useState<Tab>(tabs[0]);
  const active = tabs.includes(tab) ? tab : tabs[0];

  return (
    <Sheet title={t("guild.manage.settings.title")} onClose={onClose} wide>
      <div
        role="tablist"
        aria-label={t("guild.manage.settings.title")}
        className="mb-4 flex flex-wrap gap-1"
        onKeyDown={(e) => {
          const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!d) return;
          const rtl = getComputedStyle(e.currentTarget).direction === "rtl" ? -1 : 1;
          const next = tabs[(tabs.indexOf(active) + d * rtl + tabs.length) % tabs.length];
          setTab(next);
          e.preventDefault();
          document.getElementById(`gm-tab-${next}`)?.focus();
        }}
      >
        {tabs.map((id) => (
          <button
            key={id}
            role="tab"
            id={`gm-tab-${id}`}
            aria-selected={active === id}
            tabIndex={active === id ? 0 : -1}
            aria-controls="gm-panel"
            onClick={() => setTab(id)}
            className={`min-h-11 shrink-0 rounded-xl px-4 text-sm font-medium transition ${
              active === id
                ? "bg-accent text-accent-ink"
                : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            }`}
          >
            {t(`guild.manage.tab.${id}`)}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="gm-panel" aria-labelledby={`gm-tab-${active}`}>
        {active === "overview" && <OverviewTab />}
        {active === "roles" && <RolesTab />}
        {active === "bans" && <BansTab />}
        {active === "danger" && <DangerTab isOwner={isOwner} onClose={onClose} />}
      </div>
    </Sheet>
  );
}

function OverviewTab() {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const current = useGuilds((s) => s.guilds.find((g) => g.id === s.activeGuild));
  const [name, setName] = useState(current?.name ?? "");
  const [rules, setRules] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [initialRules, setInitialRules] = useState("");
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();

  // The rules text is only exposed through an invite preview, so prefill from the newest live invite when there is one.
  useEffect(() => {
    if (!guildId) return;
    let live = true;
    guildApi
      .invites(guildId)
      .then((l) => (l[0] ? guildApi.preview(l[0].code) : null))
      .then((p) => {
        if (!live || !p) return;
        setRules(p.rules);
        setInitialRules(p.rules);
      })
      .catch(() => {})
      .finally(() => live && setLoaded(true));
    return () => {
      live = false;
    };
  }, [guildId]);
  const dirtyRules = rules !== initialRules;

  const save = async () => {
    if (!guildId) return;
    setSaved(false);
    const body: { name?: string; rules?: string } = {};
    if (name.trim() && name.trim() !== current?.name) body.name = name.trim();
    if (dirtyRules) body.rules = rules;
    if (await run(async () => void (Object.keys(body).length && (await guildApi.patch(guildId, body))))) {
      setInitialRules(rules);
      await refreshStructure().catch(() => {});
      setSaved(true);
    }
  };
  const clearRules = async () => {
    if (!guildId) return;
    if (await run(() => guildApi.patch(guildId, { rules: "" }))) {
      setRules("");
      setInitialRules("");
      setSaved(true);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Label id="gm-ov-name">{t("guild.manage.overview.name")}</Label>
      <input id="gm-ov-name" className={field} value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
      <div className="mt-4">
        <Label id="gm-ov-rules">{t("guild.manage.overview.rules")}</Label>
        <textarea
          id="gm-ov-rules"
          className={`${field} min-h-32`}
          value={rules}
          maxLength={2000}
          disabled={!loaded}
          placeholder={t("guild.manage.overview.rulesPlaceholder")}
          onChange={(e) => setRules(e.target.value)}
        />
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{t("guild.manage.overview.rulesHelp")}</p>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button className={btnPrimary} type="submit" disabled={busy || !name.trim()}>
          {busy && <Spinner />}
          {t("guild.manage.save")}
        </button>
        <button className={btnPlain} type="button" onClick={clearRules} disabled={busy}>
          {t("guild.manage.overview.clearRules")}
        </button>
        {saved && (
          <span role="status" className="text-sm text-emerald-600 dark:text-emerald-400">
            {t("guild.manage.saved")}
          </span>
        )}
      </div>
      <ErrorLine message={error} />
    </form>
  );
}

function RolesTab() {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const structure = useGuilds((s) => s.structure);
  const [editing, setEditing] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const create = useAction();
  if (!structure || !guildId) return null;
  const ctx = viewerContext(structure);
  const roles = [...structure.roles].sort((a, b) => b.position - a.position);
  const role = roles.find((r) => r.id === editing);

  if (role) return <RoleEditor key={role.id} role={role} onBack={() => setEditing(null)} />;

  return (
    <div>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!newName.trim()) return;
          if (
            await create.run(
              async () => (
                await guildApi.createRole(guildId, { name: newName.trim(), perms: 0 }),
                await refreshStructure()
              ),
            )
          )
            setNewName("");
        }}
      >
        <input
          aria-label={t("guild.manage.roles.newName")}
          className={field}
          value={newName}
          maxLength={32}
          placeholder={t("guild.manage.roles.newName")}
          onChange={(e) => setNewName(e.target.value)}
        />
        <button className={`${btnPrimary} shrink-0`} type="submit" disabled={create.busy || !newName.trim()}>
          {create.busy && <Spinner />}
          {t("guild.manage.roles.create")}
        </button>
      </form>
      <ErrorLine message={create.error} />
      <ul className="mt-4 flex flex-col gap-1">
        {roles.map((r) => {
          const editable = canEditThisRole(ctx, r, r.perms);
          return (
            <li key={r.id}>
              <button
                className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-start text-sm hover:bg-zinc-100 disabled:opacity-60 dark:hover:bg-zinc-800"
                onClick={() => setEditing(r.id)}
                disabled={!editable}
              >
                <span
                  className="size-3.5 shrink-0 rounded-full ring-1 ring-zinc-400/50"
                  style={{ background: r.color ?? "transparent" }}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {r.position === 0 ? t("guild.manage.roles.everyone") : r.name}
                </span>
                {!editable && <span className="text-xs text-zinc-500">{t("guild.manage.roles.locked")}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function RoleEditor({ role, onBack }: { role: StructRole; onBack: () => void }) {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild)!;
  const structure = useGuilds((s) => s.structure)!;
  const ctx = viewerContext(structure);
  const isEveryone = role.position === 0;
  const [name, setName] = useState(role.name);
  const [color, setColor] = useState<string | null>(role.color);
  const [perms, setPerms] = useState(role.perms);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { busy, error, run } = useAction();
  const editable = canEditThisRole(ctx, role, role.perms);

  const save = async () => {
    if (
      await run(async () => {
        const res = await guildApi.editRole(guildId, role.id, {
          ...(isEveryone ? {} : { name: name.trim() }),
          color: color && isHexColor(color) ? color : null,
          perms,
        });
        // Taking away "view" can remove readers from a channel: the server flags it and we issue a fresh key.
        if (res.rotationNeeded) await rotatePending();
        else await refreshStructure();
      })
    )
      onBack();
  };

  return (
    <div>
      <button className={`${btnPlain} mb-3`} onClick={onBack}>
        {t("guild.manage.back")}
      </button>
      {!editable && <p className="mb-3 text-sm text-amber-600 dark:text-amber-400">{t("guild.manage.roles.locked")}</p>}
      {!isEveryone && (
        <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
          <div>
            <Label id="gm-role-name">{t("guild.manage.roles.name")}</Label>
            <input
              id="gm-role-name"
              className={field}
              value={name}
              maxLength={32}
              disabled={!editable}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div>
            <Label id="gm-role-color">{t("guild.manage.roles.color")}</Label>
            <div className="flex items-center gap-2">
              <input
                id="gm-role-color"
                type="color"
                className="h-11 w-14 cursor-pointer rounded-xl border border-zinc-200 bg-transparent p-1 dark:border-zinc-700"
                value={color && isHexColor(color) ? color : "#99aab5"}
                disabled={!editable}
                onChange={(e) => setColor(e.target.value)}
              />
              <button className={btnPlain} type="button" disabled={!editable || !color} onClick={() => setColor(null)}>
                {t("guild.manage.roles.colorNone")}
              </button>
            </div>
          </div>
        </div>
      )}
      <h3 className="mt-5 mb-2 text-sm font-semibold">{t("guild.manage.roles.perms")}</h3>
      <PermissionChecklist
        idPrefix="gm-rp"
        value={perms}
        onChange={setPerms}
        canToggle={(next) => editable && canEditThisRole(ctx, role, next)}
      />
      <ErrorLine message={error} />
      <div className="mt-5 flex flex-wrap gap-2">
        <button className={btnPrimary} onClick={save} disabled={busy || !editable || (!isEveryone && !name.trim())}>
          {busy && <Spinner />}
          {t("guild.manage.save")}
        </button>
        {!isEveryone && (
          <button className={btnDanger} onClick={() => setConfirmDelete(true)} disabled={busy || !editable}>
            <TrashIcon className="size-4" />
            {t("guild.manage.delete")}
          </button>
        )}
      </div>
      {confirmDelete && (
        <ConfirmDialog
          title={t("guild.manage.roles.delete")}
          body={t("guild.manage.roles.deleteConfirm", { name: role.name })}
          confirm={t("guild.manage.delete")}
          onClose={() => setConfirmDelete(false)}
          onConfirm={async () => {
            const res = await guildApi.deleteRole(guildId, role.id);
            if (res.rotationNeeded) await rotatePending();
            else await refreshStructure();
            onBack();
          }}
        />
      )}
    </div>
  );
}

function BansTab() {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild)!;
  const users = useGuilds((s) => s.users);
  const [bans, setBans] = useState<{ userId: string }[] | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => {
    void run(async () => setBans(await guildApi.bans(guildId)));
  }, [guildId, run]);
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">{t("guild.manage.bans.title")}</h3>
      {!bans && busy && <Spinner className="size-5" />}
      <ErrorLine message={error} />
      {bans?.length === 0 && <p className="text-sm text-zinc-500">{t("guild.manage.bans.empty")}</p>}
      <ul className="flex flex-col gap-1">
        {bans?.map((b) => (
          <li
            key={b.userId}
            className="flex min-h-11 items-center justify-between gap-3 rounded-xl bg-zinc-100 px-3 py-1.5 dark:bg-zinc-800"
          >
            <span className="min-w-0 truncate text-sm">
              {displayName(users[b.userId], t("guild.manage.bans.unknown"))}
            </span>
            <button
              className={btnPlain}
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await guildApi.unban(guildId, b.userId);
                  setBans((l) => l?.filter((x) => x.userId !== b.userId) ?? null);
                })
              }
            >
              {t("guild.manage.bans.unban")}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DangerTab({ isOwner, onClose }: { isOwner: boolean; onClose: () => void }) {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild)!;
  const guild = useGuilds((s) => s.guilds.find((g) => g.id === s.activeGuild));
  const members = useGuilds((s) => s.members);
  const users = useGuilds((s) => s.users);
  const [target, setTarget] = useState("");
  const [confirm, setConfirm] = useState<"transfer" | "leave" | null>(null);
  const ownerId = guild?.ownerId;
  const candidates = members.filter((m) => m.userId !== ownerId);

  return (
    <div className="flex flex-col gap-6">
      {isOwner && (
        <section className="rounded-2xl border border-red-300 p-4 dark:border-red-900">
          <h3 className="text-sm font-semibold text-red-700 dark:text-red-400">{t("guild.manage.danger.transfer")}</h3>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-300">{t("guild.manage.danger.transferHelp")}</p>
          <Label id="gm-transfer">{t("guild.manage.danger.transferPick")}</Label>
          <select id="gm-transfer" className={field} value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">{t("guild.manage.danger.choose")}</option>
            {candidates.map((m) => (
              <option key={m.userId} value={m.userId}>
                {displayName(users[m.userId], m.userId)}
              </option>
            ))}
          </select>
          <button className={`${btnDanger} mt-3`} disabled={!target} onClick={() => setConfirm("transfer")}>
            {t("guild.manage.danger.transferButton")}
          </button>
        </section>
      )}
      <section className="rounded-2xl border border-red-300 p-4 dark:border-red-900">
        <h3 className="text-sm font-semibold text-red-700 dark:text-red-400">{t("guild.manage.danger.leave")}</h3>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-300">
          {isOwner ? t("guild.manage.danger.ownerCannotLeave") : t("guild.manage.danger.leaveHelp")}
        </p>
        <button className={`${btnDanger} mt-3`} disabled={isOwner} onClick={() => setConfirm("leave")}>
          {t("guild.manage.danger.leave")}
        </button>
      </section>
      {confirm === "transfer" && (
        <ConfirmDialog
          title={t("guild.manage.danger.transfer")}
          body={t("guild.manage.danger.transferConfirm", { name: displayName(users[target], target) })}
          confirm={t("guild.manage.danger.transferButton")}
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            await guildApi.transfer(guildId, target);
            await refreshStructure();
            onClose();
          }}
        />
      )}
      {confirm === "leave" && (
        <ConfirmDialog
          title={t("guild.manage.danger.leave")}
          body={t("guild.manage.danger.leaveConfirm", { name: guild?.name ?? "" })}
          confirm={t("guild.manage.danger.leave")}
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            await leaveGuild(guildId);
            onClose();
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- channel permissions

type Ov = { allow: number; deny: number };
type Target = { kind: "role" | "user"; id: string };
const key = (k: string, id: string) => `${k}:${id}`;

function TriControl({
  name,
  value,
  onChange,
  disabled,
}: {
  name: PermissionName;
  value: Tri;
  onChange: (v: Tri) => void;
  disabled?: boolean;
}) {
  const t = useDynamicT();
  const opts: Tri[] = ["allow", "inherit", "deny"];
  const color = (o: Tri) =>
    o === "allow"
      ? "bg-emerald-600 text-white"
      : o === "deny"
        ? "bg-red-600 text-white"
        : "bg-zinc-300 text-zinc-900 dark:bg-zinc-600 dark:text-white";
  return (
    <div
      role="radiogroup"
      aria-label={t(`guild.manage.perm.${name}`)}
      className="flex shrink-0 gap-px overflow-hidden rounded-xl bg-zinc-100 dark:bg-zinc-800"
    >
      {opts.map((o) => (
        <button
          key={o}
          type="button"
          role="radio"
          aria-checked={value === o}
          disabled={disabled}
          onClick={() => onChange(o)}
          className={`min-h-11 min-w-11 px-2 text-xs font-semibold transition ${
            value === o ? color(o) : "text-zinc-600 hover:bg-zinc-200 dark:text-zinc-300 dark:hover:bg-zinc-700"
          }`}
        >
          <span aria-hidden="true">{o === "allow" ? "✓" : o === "deny" ? "✕" : "/"}</span>
          <span className="sr-only">{t(`guild.manage.chperm.${o}`)}</span>
        </button>
      ))}
    </div>
  );
}

export function ChannelPermissionsDialog({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const structure = useGuilds((s) => s.structure);
  const members = useGuilds((s) => s.members);
  const users = useGuilds((s) => s.users);
  const channel = structure?.channels.find((c) => c.id === channelId);
  const canManage = !!structure && hasPermBits(structure.me.perms, P.manageChannels);

  const [original, setOriginal] = useState<Record<string, Ov> | null>(null);
  const [draft, setDraft] = useState<Record<string, Ov>>({});
  const [isPrivate, setIsPrivate] = useState(channel?.isPrivate ?? false);
  const [target, setTarget] = useState<Target | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const load = useAction();
  const save = useAction();

  useEffect(() => {
    if (!guildId) return;
    void load.run(async () => {
      const rows = await guildApi.overrides(guildId, channelId);
      const map = Object.fromEntries(rows.map((o) => [key(o.kind, o.target), { allow: o.allow, deny: o.deny }]));
      setOriginal(map);
      setDraft(map);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guildId, channelId]);

  if (!structure || !guildId || !channel) return null;

  const targets: (Target & { label: string })[] = [
    ...[...structure.roles]
      .sort((a, b) => b.position - a.position)
      .map((r) => ({
        kind: "role" as const,
        id: r.id,
        label: r.position === 0 ? t("guild.manage.roles.everyone") : r.name,
      })),
    ...members
      .filter((m) => key("user", m.userId) in draft || false)
      .map((m) => ({ kind: "user" as const, id: m.userId, label: displayName(users[m.userId], m.userId) })),
  ];
  const addable = members.filter((m) => !(key("user", m.userId) in draft));
  const current = target ? draft[key(target.kind, target.id)] : undefined;

  const setTri = (name: PermissionName, tri: Tri) => {
    if (!target) return;
    const k = key(target.kind, target.id);
    setDraft((d) => ({ ...d, [k]: withTri(d[k], name, tri) }));
  };

  const doSave = async () => {
    setNotice(null);
    let rotate = false;
    const ok = await save.run(async () => {
      const keys = new Set([...Object.keys(original ?? {}), ...Object.keys(draft)]);
      for (const k of keys) {
        const before = original?.[k];
        const after = draft[k];
        if (before?.allow === after?.allow && before?.deny === after?.deny) continue;
        const [kind, id] = [k.slice(0, k.indexOf(":")) as "role" | "user", k.slice(k.indexOf(":") + 1)];
        if (isEmptyOverride(after)) await guildApi.setOverride(guildId, channelId, { kind, target: id, clear: true });
        else await guildApi.setOverride(guildId, channelId, { kind, target: id, allow: after.allow, deny: after.deny });
        if (viewChanged(before, after)) rotate = true;
      }
      if (isPrivate !== channel.isPrivate) {
        await guildApi.editChannel(guildId, channelId, { isPrivate });
        rotate = true;
      }
      setOriginal(draft);
      await refreshStructure();
      // Anyone who lost VIEW must not get the next key: a fresh key is issued to the people who still have access.
      if (rotate) await rotateKeys(channelId);
    });
    if (ok) setNotice(rotate ? t("guild.manage.chperm.rotated") : t("guild.manage.saved"));
  };

  const dirty =
    isPrivate !== channel.isPrivate ||
    JSON.stringify(sortObj(original ?? {})) !==
      JSON.stringify(sortObj(Object.fromEntries(Object.entries(draft).filter(([, v]) => !isEmptyOverride(v)))));

  return (
    <Sheet
      title={t("guild.manage.chperm.title", { name: channel.name })}
      onClose={onClose}
      wide
      footer={
        canManage && (
          <div>
            <ErrorLine message={save.error} />
            {notice && (
              <p role="status" className="mb-2 text-sm text-emerald-600 dark:text-emerald-400">
                {notice}
              </p>
            )}
            <button className={`${btnPrimary} w-full`} disabled={save.busy || !dirty} onClick={doSave}>
              {save.busy && <Spinner />}
              {t("guild.manage.save")}
            </button>
          </div>
        )
      }
    >
      {!canManage ? (
        <p className="text-sm text-zinc-500">{t("guild.manage.noAccess")}</p>
      ) : (
        <>
          <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-5 shrink-0 accent-[var(--color-accent,#4f46e5)]"
              checked={isPrivate}
              onChange={(e) => setIsPrivate(e.target.checked)}
            />
            <span>
              <span className="block font-medium">{t("guild.manage.chperm.private")}</span>
              <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                {t("guild.manage.chperm.privateHelp")}
              </span>
            </span>
          </label>
          <p className="mb-3 rounded-xl bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            {t("guild.manage.chperm.rotationNote")}
          </p>
          {load.busy && <Spinner className="size-5" />}
          <ErrorLine message={load.error} />
          <div className="grid gap-4 md:grid-cols-[14rem_1fr]">
            <div>
              <h3 className="mb-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase">
                {t("guild.manage.chperm.targets")}
              </h3>
              <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto">
                {targets.map((x) => {
                  const on = target?.kind === x.kind && target.id === x.id;
                  const has = !isEmptyOverride(draft[key(x.kind, x.id)]);
                  return (
                    <li key={key(x.kind, x.id)}>
                      <button
                        aria-pressed={on}
                        onClick={() => setTarget({ kind: x.kind, id: x.id })}
                        className={`flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-3 text-start text-sm ${
                          on ? "bg-accent text-accent-ink" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        }`}
                      >
                        <span className="truncate">{x.label}</span>
                        {has && (
                          <span
                            className="size-2 shrink-0 rounded-full bg-current"
                            aria-label={t("guild.manage.chperm.hasOverride")}
                          />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <Label id="gm-add-user">{t("guild.manage.chperm.addMember")}</Label>
              <select
                id="gm-add-user"
                className={field}
                value=""
                onChange={(e) => {
                  if (!e.target.value) return;
                  setDraft((d) => ({ ...d, [key("user", e.target.value)]: { allow: 0, deny: 0 } }));
                  setTarget({ kind: "user", id: e.target.value });
                }}
              >
                <option value="">{t("guild.manage.chperm.pickMember")}</option>
                {addable.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {displayName(users[m.userId], m.userId)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              {!target ? (
                <p className="text-sm text-zinc-500">{t("guild.manage.chperm.selectTarget")}</p>
              ) : (
                <div className="flex flex-col gap-4">
                  {CHANNEL_PERMISSION_GROUPS.map((g) => (
                    <fieldset key={g.id}>
                      <legend className="mb-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase">
                        {t(`guild.manage.group.${g.id}`)}
                      </legend>
                      {g.names.map((n) => (
                        <div key={n} className="flex items-center justify-between gap-3 py-1">
                          <span className="min-w-0 text-sm">
                            <span className="block font-medium">{t(`guild.manage.perm.${n}`)}</span>
                            <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                              {t(`guild.manage.perm.${n}.desc`)}
                            </span>
                          </span>
                          <TriControl name={n} value={triOf(current, n)} onChange={(v) => setTri(n, v)} />
                        </div>
                      ))}
                    </fieldset>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </Sheet>
  );
}

const sortObj = (o: Record<string, Ov>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
