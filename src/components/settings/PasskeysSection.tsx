import { useEffect, useRef, useState, type FormEvent } from "react";
import { LIMITS } from "../../../shared/types";
import { api, type Passkey } from "../../lib/api";
import { authKeyFor } from "../../lib/authV2";
import { formatRelative } from "../../lib/format";
import { createPasskey, passkeysSupported } from "../../lib/passkeys";
import { useDynamicT } from "../../i18n";
import { KeyIcon, Spinner, TrashIcon } from "../ui";
import { errText, inputClass, primaryButton, SectionTitle } from "./settingsShared";

const ghost =
  "flex min-h-11 items-center justify-center rounded-xl px-3.5 text-sm font-medium ring-1 ring-zinc-200 transition hover:bg-zinc-50 focus-visible:ring-4 focus-visible:ring-accent/30 focus-visible:outline-none disabled:opacity-50 dark:ring-zinc-700 dark:hover:bg-zinc-800";

/** Passkeys: a second way to sign in. Adding one asks for the password again; the password still opens your keys. */
export function PasskeysSection({ username }: { username: string }) {
  const t = useDynamicT();
  const [list, setList] = useState<Passkey[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const wasAdding = useRef(false);
  // Closing the form removes the focused control: hand focus back so Escape and the keyboard keep working.
  useEffect(() => {
    if (wasAdding.current && !adding) addButton.current?.focus();
    wasAdding.current = adding;
  }, [adding]);

  const load = () =>
    api.passkeys.list().then(
      (r) => setList(r.passkeys),
      (e) => setError(errText(e)),
    );
  useEffect(() => {
    if (passkeysSupported()) void load();
  }, []);

  if (!passkeysSupported()) return null;

  function closeAdd() {
    setAdding(false);
    setName("");
    setPassword("");
    setError(null);
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await createPasskey(await authKeyFor(username, password), name.trim() || t("tab.passkeys.defaultName"));
      setAdding(false);
      setName("");
      setPassword("");
      await load();
    } catch (err) {
      // The person closing the browser prompt is not an error worth shouting about.
      if (!(err instanceof DOMException && err.name === "NotAllowedError")) setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  function closeRemove() {
    setRemoving(null);
    setPassword("");
    setError(null);
  }

  async function remove(e: FormEvent) {
    e.preventDefault();
    if (!removing) return;
    setBusy(true);
    setError(null);
    try {
      await api.passkeys.remove(removing.id, await authKeyFor(username, password));
      closeRemove();
      await load();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveName(e: FormEvent) {
    e.preventDefault();
    if (!renaming || !renaming.name.trim()) return;
    try {
      await api.passkeys.rename(renaming.id, renaming.name.trim());
      setRenaming(null);
      await load();
    } catch (err) {
      setError(errText(err));
    }
  }

  return (
    <section className="space-y-3">
      <SectionTitle title={t("tab.passkeys.title")} />
      <p className="text-xs text-muted">{t("tab.passkeys.hint")}</p>

      {list === null && !error && <Spinner />}
      {list && list.length === 0 && <p className="text-sm text-zinc-500">{t("tab.passkeys.none")}</p>}
      {list && list.length > 0 && (
        <ul className="divide-y divide-zinc-100 overflow-hidden rounded-2xl ring-1 ring-zinc-200 dark:divide-zinc-800 dark:ring-zinc-800">
          {list.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <KeyIcon className="size-5 shrink-0 text-zinc-500" />
              {renaming?.id === p.id ? (
                <form
                  onSubmit={saveName}
                  onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setRenaming(null))}
                  className="flex min-w-0 flex-1 gap-2"
                >
                  <input
                    className={inputClass}
                    value={renaming.name}
                    onChange={(e) => setRenaming({ id: p.id, name: e.target.value })}
                    maxLength={LIMITS.displayNameMax}
                    aria-label={t("tab.passkeys.name")}
                    autoFocus
                  />
                  <button type="submit" className={ghost}>
                    {t("tab.passkeys.save")}
                  </button>
                  <button type="button" className={ghost} onClick={() => setRenaming(null)}>
                    {t("tab.passkeys.cancel")}
                  </button>
                </form>
              ) : (
                <>
                  <span className="min-w-0 flex-1 text-sm">
                    <bdi className="block truncate font-medium">{p.name}</bdi>
                    <span className="block text-xs text-muted">
                      {p.lastUsedAt
                        ? t("tab.passkeys.lastUsed", { when: formatRelative(p.lastUsedAt) })
                        : t("tab.passkeys.neverUsed")}
                    </span>
                  </span>
                  <button type="button" className={ghost} onClick={() => setRenaming({ id: p.id, name: p.name })}>
                    {t("tab.passkeys.rename")}
                  </button>
                  <button
                    type="button"
                    className={`${ghost} text-red-600 dark:text-red-400`}
                    onClick={() => setRemoving(p)}
                    aria-label={t("tab.passkeys.removeNamed", { name: p.name })}
                  >
                    <TrashIcon className="size-4" />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p
          role="alert"
          className="rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300"
        >
          {error}
        </p>
      )}

      {adding ? (
        <form onSubmit={add} className="space-y-3 rounded-2xl p-4 ring-1 ring-zinc-200 dark:ring-zinc-800">
          <input type="text" autoComplete="username" className="hidden" readOnly tabIndex={-1} aria-hidden="true" />
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium">{t("tab.passkeys.name")}</span>
            <input
              className={inputClass}
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={LIMITS.displayNameMax}
              placeholder={t("tab.passkeys.namePlaceholder")}
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium">{t("tab.sec.yourPassword")}</span>
            <input
              type="password"
              className={inputClass}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              maxLength={LIMITS.passwordMax}
              autoFocus
            />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" className={ghost} onClick={closeAdd}>
              {t("tab.passkeys.cancel")}
            </button>
            <button type="submit" disabled={!password || busy} className={primaryButton}>
              {busy && <Spinner />}
              {t("tab.passkeys.create")}
            </button>
          </div>
        </form>
      ) : (
        <div className="flex">
          <button ref={addButton} type="button" className={ghost} onClick={() => setAdding(true)}>
            {t("tab.passkeys.add")}
          </button>
        </div>
      )}

      {removing && (
        <form onSubmit={remove} className="space-y-3 rounded-2xl p-4 ring-1 ring-zinc-200 dark:ring-zinc-800">
          <input type="text" autoComplete="username" className="hidden" readOnly tabIndex={-1} aria-hidden="true" />
          <p className="text-sm font-medium">{t("tab.passkeys.removeTitle")}</p>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            {t("tab.passkeys.removeMsg", { name: removing.name })}
          </p>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium">{t("tab.sec.yourPassword")}</span>
            <input
              type="password"
              className={inputClass}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              maxLength={LIMITS.passwordMax}
              autoFocus
            />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" className={ghost} onClick={closeRemove}>
              {t("tab.passkeys.cancel")}
            </button>
            <button type="submit" disabled={!password || busy} className={primaryButton}>
              {busy && <Spinner />}
              {t("tab.passkeys.remove")}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
