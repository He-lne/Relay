import { useEffect, useState } from "react";
import { LIMITS, type SiteSettings } from "../../../shared/types";
import { api } from "../../lib/api";
import { ShieldIcon, Spinner } from "../ui";
import { Switch } from "../Switch";
import { errorMessage, card, inputClass, CenteredSpinner, ErrorBox } from "./adminShared";
import { SecondaryButton } from "./UserDialog";

export function SiteControls({ onToast }: { onToast: (msg: string) => void }) {
  const [site, setSite] = useState<SiteSettings | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.admin
      .site()
      .then((r) => {
        setSite(r.site);
        setText(r.site.announcement?.text ?? "");
      })
      .catch((e) => setError(errorMessage(e)));
  }, []);

  async function update(label: string, data: Parameters<typeof api.admin.updateSite>[0], message: string) {
    setBusy(label);
    setError(null);
    try {
      const r = await api.admin.updateSite(data);
      setSite(r.site);
      onToast(message);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  if (!site) return error ? <ErrorBox message={error} /> : <CenteredSpinner />;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <section className={`${card} p-5`}>
        <h2 className="font-semibold">Announcement</h2>
        <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">
          A banner at the top of everyone's chat list. People can dismiss it; a new one shows again.
        </p>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={LIMITS.announcementMax}
          rows={3}
          placeholder="e.g. Relay will be down for 5 minutes tonight at 22:00 for an update."
          className={`${inputClass} mt-3 resize-none`}
        />
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-zinc-400 tabular-nums">
            {text.length}/{LIMITS.announcementMax}
          </span>
          <div className="flex gap-2">
            {site.announcement && (
              <SecondaryButton
                onClick={() => update("clear", { announcement: "" }, "Announcement removed").then(() => setText(""))}
                busy={busy === "clear"}
                disabled={busy !== null}
              >
                Remove
              </SecondaryButton>
            )}
            <button
              onClick={() => update("announce", { announcement: text }, "Announcement published")}
              disabled={busy !== null || !text.trim() || text.trim() === site.announcement?.text}
              className="flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-accent-ink transition hover:opacity-90 disabled:opacity-50"
            >
              {busy === "announce" && <Spinner />}
              Publish
            </button>
          </div>
        </div>
      </section>

      <section className={`${card} divide-y divide-zinc-100 dark:divide-zinc-800`}>
        <SiteToggle
          title="Open sign-ups"
          description={
            site.registrationOpen
              ? "Anyone with the link can create an account."
              : "Closed: only admins can create accounts (Users → New user)."
          }
          checked={site.registrationOpen}
          busy={busy === "reg"}
          onChange={() =>
            update(
              "reg",
              { registrationOpen: !site.registrationOpen },
              site.registrationOpen ? "Sign-ups closed" : "Sign-ups opened",
            )
          }
        />
        <SiteToggle
          title="Maintenance mode"
          description={
            site.maintenance
              ? 'ON: everyone except admins sees a "Back soon" screen and can\'t use the app.'
              : "Temporarily lock the app for everyone except admins (e.g. while you deploy)."
          }
          checked={site.maintenance}
          danger
          busy={busy === "maint"}
          onChange={() =>
            update(
              "maint",
              { maintenance: !site.maintenance },
              site.maintenance ? "Maintenance mode off" : "Maintenance mode on",
            )
          }
        />
        <SiteToggle
          title="Webhooks and bots"
          description={
            site.bots
              ? "On: servers can run incoming webhooks and per-server bots (plaintext posts, off per channel by default)."
              : "OFF: every webhook post, bot connection and slash command is refused, in every server."
          }
          checked={site.bots}
          busy={busy === "bots"}
          onChange={() =>
            update(
              "bots",
              { bots: !site.bots },
              site.bots ? "Webhooks and bots turned off" : "Webhooks and bots turned on",
            )
          }
        />
      </section>

      <section className={`${card} p-5 text-sm`}>
        <h2 className="flex items-center gap-2 font-semibold">
          <ShieldIcon className="size-4 text-amber-600" /> What the owner can do
        </h2>
        <ul className="mt-2 list-disc space-y-1 ps-5 text-zinc-600 dark:text-zinc-300">
          <li>
            Everything admins can: create, edit, suspend, sign out and delete accounts, reset passwords, see stats and
            the audit log.
          </li>
          <li>
            Manage admins too: promote, demote, suspend or delete them. Regular admins can't touch other admins or you.
          </li>
          <li>Review any conversation or group, delete single messages or whole chats, export conversations.</li>
          <li>Control the site: announcement, sign-ups, maintenance mode.</li>
          <li>
            <strong>Secret chats are the one exception:</strong> they're end-to-end encrypted, so they show as locked
            here. You can still see who and when, and delete them.
          </li>
        </ul>
        <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">Every action here is recorded in the audit log.</p>
      </section>
      {error && <ErrorBox message={error} />}
    </div>
  );
}

function SiteToggle({
  title,
  description,
  checked,
  busy,
  danger,
  onChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  busy: boolean;
  danger?: boolean;
  onChange: () => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 p-5">
      <div>
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">{description}</p>
      </div>
      <Switch
        checked={checked}
        onChange={() => onChange()}
        disabled={busy}
        label={title}
        onClass={danger ? "bg-red-600" : "bg-accent"}
      />
    </div>
  );
}
