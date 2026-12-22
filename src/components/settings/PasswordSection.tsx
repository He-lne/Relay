import { useState, type FormEvent } from "react";
import { LIMITS } from "../../../shared/types";
import { changePassword } from "../../lib/authV2";
import { PasswordStrength } from "../PasswordStrength";
import { passwordProblem } from "../../../shared/password";
import { translate, useDynamicT } from "../../i18n";
import { Spinner } from "../ui";
import { inputClass, primaryButton, type Status, errText, SectionTitle, StatusLine } from "./settingsShared";

export function PasswordSection({ username }: { username: string }) {
  const t = useDynamicT();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  const tooShort = next.length > 0 && !!passwordProblem(next, username);
  const mismatch = confirm.length > 0 && next !== confirm;
  const canSubmit = current && !passwordProblem(next, username) && next === confirm && !busy;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setStatus(null);
    try {
      await changePassword(username, current, next).catch((err) => {
        // A wrong current password fails to open the stored keys here, before anything is sent.
        throw err instanceof DOMException ? new Error(translate("auth.currentWrong")) : err;
      });
      setCurrent("");
      setNext("");
      setConfirm("");
      setStatus({ kind: "success", text: t("tab.password.changed") });
    } catch (err) {
      setStatus({ kind: "error", text: errText(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <SectionTitle title={t("tab.password.change")} />
      <input type="text" autoComplete="username" className="hidden" readOnly tabIndex={-1} aria-hidden="true" />
      <label className="block">
        <span className="mb-1.5 block text-sm font-medium">{t("tab.password.current")}</span>
        <input
          type="password"
          className={inputClass}
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          autoComplete="current-password"
          maxLength={LIMITS.passwordMax}
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">{t("tab.password.new")}</span>
          <input
            type="password"
            className={inputClass}
            value={next}
            onChange={(e) => setNext(e.target.value)}
            autoComplete="new-password"
            maxLength={LIMITS.passwordMax}
            aria-invalid={tooShort}
          />
          <PasswordStrength password={next} username={username} />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">{t("tab.password.confirm")}</span>
          <input
            type="password"
            className={inputClass}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
            maxLength={LIMITS.passwordMax}
            aria-invalid={mismatch}
          />
          {mismatch && (
            <span className="mt-1.5 block text-xs text-red-600 dark:text-red-400">{t("tab.password.mismatch")}</span>
          )}
        </label>
      </div>
      <StatusLine status={status} />
      <div className="flex justify-end pt-1">
        <button type="submit" disabled={!canSubmit} className={primaryButton}>
          {busy && <Spinner />}
          {t("tab.password.change")}
        </button>
      </div>
    </form>
  );
}

// ---------- Your data ----------
