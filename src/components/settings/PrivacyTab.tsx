import { useEffect, useState } from "react";
import { LIMITS, type BlockedUser, type Me, type Settings } from "../../../shared/types";
import { api, ApiError } from "../../lib/api";
import { SecuritySettings } from "./SecuritySettings";
import { profileLink } from "../InviteDialog";
import { translate, useDynamicT } from "../../i18n";
import { Avatar, LockIcon, Spinner } from "../ui";
import {
  inputClass,
  primaryButton,
  errText,
  useSettingSaver,
  SectionTitle,
  Segmented,
  ToggleRow,
  StatusLine,
} from "./settingsShared";
import { PasswordSection } from "./PasswordSection";

export function PrivacyTab({ me, onMeUpdated }: { me: Me; onMeUpdated: (me: Me) => void }) {
  const t = useDynamicT();
  const { save, error } = useSettingSaver(me, onMeUpdated);
  const s = me.settings;
  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <section className="space-y-4">
        <SectionTitle title={t("tab.privacy.title")} />
        <Segmented
          label={t("tab.privacy.lastSeenLabel")}
          value={s.lastSeen}
          options={[
            ["contacts", t("tab.privacy.friends")],
            ["nobody", t("settings.lastSeen.option.nobody")],
          ]}
          onPick={(v) => save({ lastSeen: v })}
        />
        <p className="-mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          {s.lastSeen === "nobody" ? t("tab.privacy.nobodyHelp") : t("tab.privacy.friendsHelp")}
        </p>
        <ToggleRow
          title={t("tab.privacy.typing")}
          description={t("tab.privacy.typingHelp")}
          checked={s.sendTyping}
          onChange={() => save({ sendTyping: !s.sendTyping })}
        />
        {error && <StatusLine status={{ kind: "error", text: error }} />}
      </section>

      <section className="rounded-2xl bg-emerald-50 p-4 text-sm text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
        <p className="flex items-center gap-2 font-semibold">
          <LockIcon className="size-4" /> {t("tab.privacy.secretTitle")}
        </p>
        <p className="mt-1 text-xs leading-relaxed">{t("tab.privacy.secretBody")}</p>
      </section>

      <SecuritySettings me={me} onMeUpdated={onMeUpdated} />
      <BlockedSection />
      <PasswordSection username={me.username} />
    </div>
  );
}

// ---------- Profile link ----------

function ProfileLinkRow({ username }: { username: string }) {
  const t = useDynamicT();
  const [copied, setCopied] = useState(false);
  const link = profileLink(username);
  return (
    <div className="space-y-2 pb-3">
      <SectionTitle title={t("tab.privacy.linkTitle")} hint={t("tab.privacy.linkHint")} />
      <div className="flex gap-2">
        <p
          className="min-w-0 flex-1 truncate rounded-xl bg-zinc-100 px-3.5 py-2.5 font-mono text-xs leading-5 dark:bg-zinc-800"
          title={link}
        >
          {link}
        </p>
        <button
          type="button"
          onClick={() => {
            const share = (navigator as Navigator & { share?: (d: ShareData) => Promise<void> }).share;
            if (share && matchMedia("(pointer: coarse)").matches)
              share.call(navigator, { title: t("tab.privacy.shareTitle"), url: link }).catch(() => {});
            else
              navigator.clipboard
                ?.writeText(link)
                .then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)));
          }}
          className={`${primaryButton} shrink-0`}
        >
          {copied ? t("tab.privacy.copied") : t("tab.privacy.share")}
        </button>
      </div>
    </div>
  );
}

// ---------- Status (Discord-style) ----------

const STATUS_IDEAS: [string, string][] = [
  ["💬", "available"],
  ["📚", "studying"],
  ["💼", "work"],
  ["🎮", "gaming"],
  ["🏖️", "holiday"],
  ["🤒", "sick"],
  ["😴", "sleeping"],
];

export function StatusSection({ me, onMeUpdated }: { me: Me; onMeUpdated: (me: Me) => void }) {
  const t = useDynamicT();
  const { save, error } = useSettingSaver(me, onMeUpdated);
  const [text, setText] = useState(me.statusText);
  const [busy, setBusy] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  async function saveText(value: string) {
    setBusy(true);
    setStatusError(null);
    try {
      const { user } = await api.account.update({ statusText: value });
      onMeUpdated(user);
      setText(user.statusText);
    } catch (err) {
      setStatusError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  const modes: [Settings["presence"], string, string, string][] = [
    ["online", t("settings.presence.option.online"), "bg-emerald-500", t("tab.privacy.onlineHelp")],
    ["dnd", t("settings.presence.option.dnd"), "bg-red-500", t("tab.privacy.dndHelp")],
    ["invisible", t("settings.presence.option.invisible"), "bg-zinc-400", t("tab.privacy.invisibleHelp")],
  ];
  return (
    <div className="mx-auto mt-10 max-w-xl space-y-5 border-t border-zinc-200 pt-8 dark:border-zinc-800">
      <ProfileLinkRow username={me.username} />
      <SectionTitle title={t("settings.presence.label")} hint={t("tab.privacy.statusHint")} />
      <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t("settings.presence.label")}>
        {modes.map(([value, label, dot]) => (
          <button
            key={value}
            role="radio"
            aria-checked={me.settings.presence === value}
            onClick={() => save({ presence: value })}
            className={`flex min-h-11 items-center gap-2.5 rounded-xl px-3 py-2.5 text-start text-sm font-medium ring-1 transition ${
              me.settings.presence === value
                ? "bg-accent/10 ring-2 ring-accent"
                : "ring-zinc-200 hover:bg-zinc-50 dark:ring-zinc-700 dark:hover:bg-zinc-800"
            }`}
          >
            <span className={`size-2.5 shrink-0 rounded-full ${dot}`} />
            {label}
          </button>
        ))}
      </div>
      <p className="-mt-2 text-xs text-zinc-500 dark:text-zinc-400">
        {modes.find((m) => m[0] === me.settings.presence)?.[3]}
      </p>
      {error && <StatusLine status={{ kind: "error", text: error }} />}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void saveText(text);
        }}
        className="space-y-2"
      >
        <span className="block text-sm font-medium">{t("tab.privacy.customStatus")}</span>
        <div className="flex gap-2">
          <input
            className={inputClass}
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={LIMITS.statusMax}
            placeholder={t("tab.privacy.statusPlaceholder")}
            aria-label={t("tab.privacy.customStatus")}
          />
          <button
            type="submit"
            disabled={busy || text.trim() === me.statusText}
            className={`${primaryButton} shrink-0`}
          >
            {busy ? <Spinner /> : t("tab.privacy.set")}
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {STATUS_IDEAS.map(([emoji, id]) => {
            const idea = `${emoji} ${t(`tab.privacy.idea.${id}`)}`;
            return (
              <button
                key={id}
                type="button"
                onClick={() => saveText(idea)}
                className="min-h-11 rounded-full px-3 py-1.5 text-xs ring-1 ring-zinc-200 transition hover:bg-zinc-50 dark:ring-zinc-700 dark:hover:bg-zinc-800"
              >
                {idea}
              </button>
            );
          })}
          {me.statusText && (
            <button
              type="button"
              onClick={() => saveText("")}
              className="min-h-11 rounded-full px-3 py-1.5 text-xs font-medium text-red-600 ring-1 ring-red-600/25 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
            >
              {t("tab.privacy.clear")}
            </button>
          )}
        </div>
        {statusError && <StatusLine status={{ kind: "error", text: statusError }} />}
      </form>
    </div>
  );
}

function BlockedSection() {
  const t = useDynamicT();
  const [blocked, setBlocked] = useState<BlockedUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    api
      .blocked()
      .then((r) => setBlocked(r.blocked))
      .catch((e) => setError(e instanceof ApiError ? e.message : translate("common.error")));
  }, []);

  async function unblock(u: BlockedUser) {
    setBusy(u.id);
    try {
      await api.unblockUser(u.id);
      setBlocked((prev) => (prev ?? []).filter((b) => b.id !== u.id));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : translate("common.error"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="space-y-3">
      <SectionTitle title={t("tab.privacy.blocked")} hint={t("tab.privacy.blockedHint")} />
      {error && <StatusLine status={{ kind: "error", text: error }} />}
      {!blocked ? (
        <div className="flex justify-center py-6 text-zinc-500 dark:text-zinc-400">
          <Spinner className="size-5" />
        </div>
      ) : blocked.length === 0 ? (
        <p className="rounded-xl bg-zinc-50 px-4 py-6 text-center text-sm text-zinc-500 dark:bg-zinc-800/60 dark:text-zinc-400">
          {t("tab.privacy.noBlocked")}
        </p>
      ) : (
        <ul className="divide-y divide-zinc-100 overflow-hidden rounded-xl ring-1 ring-zinc-200 dark:divide-zinc-800 dark:ring-zinc-800">
          {blocked.map((u) => (
            <li key={u.id} className="flex items-center gap-3 bg-white px-3 py-2.5 dark:bg-zinc-900">
              <Avatar name={u.displayName} seed={u.id} user={u} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{u.displayName}</p>
                <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                  <bdi>@{u.username}</bdi>
                </p>
              </div>
              <button
                onClick={() => unblock(u)}
                disabled={busy !== null}
                className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-accent-fg ring-1 ring-accent/30 transition hover:bg-accent/10 disabled:opacity-50"
              >
                {busy === u.id && <Spinner className="size-3.5" />}
                {t("tab.privacy.unblock")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
