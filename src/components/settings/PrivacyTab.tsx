import { useEffect, useState } from "react";
import { LIMITS, type BlockedUser, type Me, type Settings } from "../../../shared/types";
import { api, ApiError } from "../../lib/api";
import { SecuritySettings } from "./SecuritySettings";
import { profileLink } from "../InviteDialog";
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
  const { save, error } = useSettingSaver(me, onMeUpdated);
  const s = me.settings;
  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <section className="space-y-4">
        <SectionTitle title="Privacy" />
        <Segmented
          label="Who can see my last seen & online status"
          value={s.lastSeen}
          options={[
            ["contacts", "My friends"],
            ["nobody", "Nobody"],
          ]}
          onPick={(v) => save({ lastSeen: v })}
        />
        <p className="-mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          {s.lastSeen === "nobody"
            ? "Nobody sees when you're online. Like Telegram, it works both ways: you won't see anyone else's either."
            : "Only people you've accepted a friend request with. Strangers never see it."}
        </p>
        <ToggleRow
          title="Typing indicator"
          description={`Let others see "typing…" while you write.`}
          checked={s.sendTyping}
          onChange={() => save({ sendTyping: !s.sendTyping })}
        />
        {error && <StatusLine status={{ kind: "error", text: error }} />}
      </section>

      <section className="rounded-2xl bg-emerald-50 p-4 text-sm text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
        <p className="flex items-center gap-2 font-semibold">
          <LockIcon className="size-4" /> Secret chats
        </p>
        <p className="mt-1 text-xs leading-relaxed">
          Open any 1:1 chat, tap the name, then <strong>Secret chat</strong>. Messages are end-to-end encrypted on your
          device: no one else can read them, not even the server or the admins. They only live on the two devices that
          set them up, and signing out removes them from this device.
        </p>
      </section>

      <SecuritySettings me={me} onMeUpdated={onMeUpdated} />
      <BlockedSection />
      <PasswordSection username={me.username} />
    </div>
  );
}

// ---------- Profile link ----------

function ProfileLinkRow({ username }: { username: string }) {
  const [copied, setCopied] = useState(false);
  const link = profileLink(username);
  return (
    <div className="space-y-2 pb-3">
      <SectionTitle title="Your profile link" hint="Share it so friends can find you in one tap." />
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
              share.call(navigator, { title: "Chat with me on Relay", url: link }).catch(() => {});
            else
              navigator.clipboard
                ?.writeText(link)
                .then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)));
          }}
          className={`${primaryButton} shrink-0`}
        >
          {copied ? "Copied ✓" : "Share"}
        </button>
      </div>
    </div>
  );
}

// ---------- Status (Discord-style) ----------

const STATUS_IDEAS = [
  "💬 Available",
  "📚 Studying",
  "💼 At work",
  "🎮 Gaming",
  "🏖️ On holiday",
  "🤒 Off sick",
  "😴 Sleeping",
];

export function StatusSection({ me, onMeUpdated }: { me: Me; onMeUpdated: (me: Me) => void }) {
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
    ["online", "Online", "bg-emerald-500", "Friends see when you're online."],
    [
      "dnd",
      "Do not disturb",
      "bg-red-500",
      "No notifications or sounds (security alerts still come through). Friends see you're busy.",
    ],
    [
      "invisible",
      "Invisible",
      "bg-zinc-400",
      "You appear offline to everyone, and (like Telegram) you won't see others online either.",
    ],
  ];
  return (
    <div className="mx-auto mt-10 max-w-xl space-y-5 border-t border-zinc-200 pt-8 dark:border-zinc-800">
      <ProfileLinkRow username={me.username} />
      <SectionTitle title="Status" hint="Shown on your profile and at the top of your chats." />
      <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Online status">
        {modes.map(([value, label, dot]) => (
          <button
            key={value}
            role="radio"
            aria-checked={me.settings.presence === value}
            onClick={() => save({ presence: value })}
            className={`flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-start text-sm font-medium ring-1 transition ${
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
        <span className="block text-sm font-medium">Custom status</span>
        <div className="flex gap-2">
          <input
            className={inputClass}
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={LIMITS.statusMax}
            placeholder="What's happening?"
            aria-label="Custom status"
          />
          <button
            type="submit"
            disabled={busy || text.trim() === me.statusText}
            className={`${primaryButton} shrink-0`}
          >
            {busy ? <Spinner /> : "Set"}
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {STATUS_IDEAS.map((idea) => (
            <button
              key={idea}
              type="button"
              onClick={() => saveText(idea)}
              className="min-h-9 rounded-full px-3 py-1.5 text-xs ring-1 ring-zinc-200 transition hover:bg-zinc-50 dark:ring-zinc-700 dark:hover:bg-zinc-800"
            >
              {idea}
            </button>
          ))}
          {me.statusText && (
            <button
              type="button"
              onClick={() => saveText("")}
              className="min-h-9 rounded-full px-3 py-1.5 text-xs font-medium text-red-600 ring-1 ring-red-600/25 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
            >
              Clear
            </button>
          )}
        </div>
        {statusError && <StatusLine status={{ kind: "error", text: statusError }} />}
      </form>
    </div>
  );
}

function BlockedSection() {
  const [blocked, setBlocked] = useState<BlockedUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    api
      .blocked()
      .then((r) => setBlocked(r.blocked))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't load blocked people."));
  }, []);

  async function unblock(u: BlockedUser) {
    setBusy(u.id);
    try {
      await api.unblockUser(u.id);
      setBlocked((prev) => (prev ?? []).filter((b) => b.id !== u.id));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't unblock. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="space-y-3">
      <SectionTitle
        title="Blocked people"
        hint="Blocked people can't message or call you, and you won't see each other's online status."
      />
      {error && <StatusLine status={{ kind: "error", text: error }} />}
      {!blocked ? (
        <div className="flex justify-center py-6 text-zinc-400">
          <Spinner className="size-5" />
        </div>
      ) : blocked.length === 0 ? (
        <p className="rounded-xl bg-zinc-50 px-4 py-6 text-center text-sm text-zinc-500 dark:bg-zinc-800/60 dark:text-zinc-400">
          You haven't blocked anyone.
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
                Unblock
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
