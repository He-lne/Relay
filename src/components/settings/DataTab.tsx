import { useState } from "react";
import { type Me } from "../../../shared/types";
import { api } from "../../lib/api";
import { authKeyFor } from "../../lib/authV2";
import { useDynamicT } from "../../i18n";
import { ConfirmDialog } from "../Dialogs";
import { DownloadIcon, TrashIcon } from "../ui";
import { inputClass, primaryButton, SectionTitle } from "./settingsShared";

export function DataTab({ me }: { me: Me }) {
  const t = useDynamicT();
  const [password, setPassword] = useState("");
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <section className="rounded-2xl bg-zinc-50 p-4 dark:bg-zinc-800/60">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <SectionTitle title={t("tab.data.export")} hint={t("tab.data.exportHint")} />
          <a href={api.exportUrl} download className={`${primaryButton} shrink-0`}>
            <DownloadIcon className="size-4" /> {t("tab.data.exportBtn")}
          </a>
        </div>
      </section>

      <section className="rounded-2xl p-4 ring-1 ring-red-600/25 dark:ring-red-400/25">
        <SectionTitle
          title={t("tab.data.delete")}
          hint={me.superAdmin ? t("tab.data.ownerNoDelete") : t("tab.data.deleteHint")}
        />
        {!me.superAdmin && (
          <form
            className="mt-3 flex flex-col gap-2 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (password) setConfirming(true);
            }}
          >
            <input type="text" autoComplete="username" className="hidden" readOnly tabIndex={-1} aria-hidden="true" />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t("tab.sec.yourPassword")}
              aria-label={t("tab.sec.yourPassword")}
              autoComplete="current-password"
              className={inputClass}
            />
            <button
              type="submit"
              disabled={!password}
              className="flex shrink-0 items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-red-500 disabled:opacity-50"
            >
              <TrashIcon className="size-4" /> {t("tab.data.deleteBtn")}
            </button>
          </form>
        )}
      </section>
      {confirming && (
        <ConfirmDialog
          title={t("tab.data.confirmTitle")}
          message={t("tab.data.confirmMsg")}
          confirmLabel={t("tab.data.confirmBtn")}
          danger
          onConfirm={async () => {
            await api.deleteAccount(await authKeyFor(me.username, password));
            window.location.reload();
          }}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

// ---------- Shared ----------
