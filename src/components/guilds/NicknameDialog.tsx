import { useState, type FormEvent } from "react";
import { PROFILE_LIMITS } from "../../../shared/profile";
import { useDynamicT } from "../../i18n/core";
import { ApiError } from "../../lib/api";
import { setNickname, useGuilds } from "../../lib/guilds/guildStore";
import { shownName } from "../../lib/guilds/names";
import { Spinner } from "../ui";
import { useDialog } from "../useDialog";

/** Pure: which message a failed nickname change deserves. */
export function nicknameErrorKey(e: unknown): "social.nick.taken" | "social.nick.rate" | null {
  if (e instanceof ApiError && e.code === "nickname_taken") return "social.nick.taken";
  if (e instanceof ApiError && e.status === 429) return "social.nick.rate";
  return null;
}

/** Set or clear a nickname in this server: your own, or (with manage-roles rights) someone else's. */
export function NicknameDialog({ userId, self, onClose }: { userId: string; self: boolean; onClose: () => void }) {
  const t = useDynamicT();
  const dialog = useDialog<HTMLFormElement>(onClose);
  const user = useGuilds((s) => s.users[userId]);
  const current = user?.nickname ?? "";
  const [value, setValue] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = shownName(user, t("social.card.unknown"));

  async function submit(next: string | null) {
    setBusy(true);
    setError(null);
    try {
      await setNickname(userId, next);
      onClose();
    } catch (e) {
      const key = nicknameErrorKey(e);
      setError(key ? t(key) : e instanceof Error && e.message ? e.message : t("social.nick.failed"));
      setBusy(false);
    }
  }
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const v = value.trim();
    if (!busy) void submit(v === "" ? null : v);
  };

  return (
    <div
      className="fade-in fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/50 p-3 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        {...dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="nick-title"
        onSubmit={onSubmit}
        onClick={(e) => e.stopPropagation()}
        className="pop-in w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl ring-1 ring-zinc-900/10 dark:bg-zinc-900 dark:ring-white/10"
      >
        <h2 id="nick-title" className="text-lg font-semibold">
          {self ? t("social.nick.titleSelf") : t("social.nick.titleOther", { name })}
        </h2>
        <label className="mt-4 block text-sm font-medium">
          {t("social.nick.label")}
          <input
            autoFocus
            value={value}
            maxLength={PROFILE_LIMITS.nicknameMax}
            onChange={(e) => setValue(e.target.value)}
            aria-describedby="nick-help"
            className="mt-1 min-h-11 w-full rounded-xl border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-800"
          />
        </label>
        <p id="nick-help" className="mt-1 flex justify-between text-xs text-zinc-600 dark:text-zinc-300">
          <span>{t("social.nick.help")}</span>
          <span className="tabular-nums">
            {[...value].length}/{PROFILE_LIMITS.nicknameMax}
          </span>
        </p>
        {error && (
          <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">
            {error}
          </p>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {current && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void submit(null)}
              className="min-h-11 rounded-xl px-4 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-800"
            >
              {t("social.nick.clear")}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 rounded-xl px-4 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            {t("social.cancel")}
          </button>
          <button
            type="submit"
            disabled={busy || value.trim() === current}
            className="flex min-h-11 items-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-accent-ink disabled:opacity-50"
          >
            {busy && <Spinner className="size-4" />}
            {t("social.nick.save")}
          </button>
        </div>
      </form>
    </div>
  );
}
