import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { parseLook, storableLook, type Look } from "../../../shared/profileLook";
import { cleanBanner } from "../../../shared/banner";
import { BannerPicker } from "./BannerPicker";
import { PROFILE_LIMITS } from "../../../shared/profile";
import { normalizeHex } from "../../../shared/theme/contrast";
import { LIMITS, type Me } from "../../../shared/types";
import { loadSocialStrings } from "../../i18n/socialStrings";
import { liveStatus, presetExpiry, useStatusClock, type ExpiryPreset } from "../../lib/profileStatus";
import { ProfileView } from "../guilds/ProfileView";
import { api } from "../../lib/api";
import { prepareAvatar } from "../../lib/media";
import { useDynamicT } from "../../i18n";
import { Avatar, CameraIcon, Spinner } from "../ui";
import { inputClass, primaryButton, type Status, errText, StatusLine } from "./settingsShared";

const LookEditor = lazy(() => import("./LookEditor"));

/** Small built-in set (a picker for the one emoji of a status; each is a single grapheme). */
const STATUS_EMOJI = [
  "😀",
  "😊",
  "😴",
  "🎮",
  "📚",
  "💻",
  "🎧",
  "🍕",
  "☕",
  "🏖️",
  "🤒",
  "🚗",
  "🎉",
  "💤",
  "🔥",
  "❤️",
  "✈️",
  "🏃",
];
const PRESETS: ExpiryPreset[] = ["30m", "1h", "4h", "today", "never"];

/** Shape of a profile save: only what changed, null clears. Pure so it can be tested. */
export function profilePatch(
  me: Pick<Me, "displayName" | "bio" | "pronouns" | "bannerColor" | "profileAccent"> & { profileLook?: string | null },
  f: {
    displayName: string;
    bio: string;
    pronouns: string;
    banner: string;
    accent: string;
    look?: Look;
    status?: { text: string; emoji: string; preset: ExpiryPreset };
  },
  now: number,
) {
  const patch: Parameters<typeof api.account.update>[0] = {};
  if (f.displayName.trim() && f.displayName.trim() !== me.displayName) patch.displayName = f.displayName;
  if (f.bio.trim() !== me.bio) patch.bio = f.bio;
  if (f.pronouns.trim() !== (me.pronouns ?? "")) patch.pronouns = f.pronouns.trim() || null;
  const banner = normalizeHex(f.banner) ?? cleanBanner(f.banner);
  if (banner !== (me.bannerColor ?? null)) patch.bannerColor = banner;
  const accent = normalizeHex(f.accent);
  if (accent !== (me.profileAccent ?? null)) patch.profileAccent = accent;
  if (f.look) {
    const next = storableLook(f.look);
    // The API takes the look as an object; the server stores its own canonical string.
    if (next !== (storableLook(parseLook(me.profileLook)) ?? null))
      patch.profileLook = next === null ? null : JSON.parse(next);
  }
  if (f.status) {
    const text = f.status.text.trim();
    const has = !!(text || f.status.emoji);
    patch.statusText = text || null;
    patch.statusEmoji = f.status.emoji || null;
    patch.statusExpiresAt = has ? presetExpiry(f.status.preset, now) : null;
  }
  return patch;
}

export function ProfileTab({ me, onMeUpdated }: { me: Me; onMeUpdated: (me: Me) => void }) {
  const t = useDynamicT();
  const [displayName, setDisplayName] = useState(me.displayName);
  const [bio, setBio] = useState(me.bio);
  const [pronouns, setPronouns] = useState(me.pronouns ?? "");
  const [banner, setBanner] = useState(me.bannerColor ?? "");
  const [accent, setAccent] = useState(me.profileAccent ?? "");
  const [look, setLook] = useState<Look>(() => parseLook(me.profileLook));
  const [statusText, setStatusText] = useState(me.statusText ?? "");
  const [statusEmoji, setStatusEmoji] = useState(me.statusEmoji ?? "");
  const [preset, setPreset] = useState<ExpiryPreset>("4h");
  const [statusDirty, setStatusDirty] = useState(false);
  useEffect(() => void loadSocialStrings(), []);
  // The status clears on screen when it expires (no polling: one timer to the nearest expiry).
  const now = useStatusClock([me.statusExpiresAt]);
  const current = liveStatus(me, now);
  useEffect(() => {
    if (me.statusExpiresAt && me.statusExpiresAt <= now && (me.statusText || me.statusEmoji)) {
      onMeUpdated({ ...me, statusText: "", statusEmoji: null, statusExpiresAt: null });
      setStatusText("");
      setStatusEmoji("");
    }
  }, [now, me, onMeUpdated]);
  const [busy, setBusy] = useState<"save" | "avatar" | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const badBanner = banner !== "" && !normalizeHex(banner) && !cleanBanner(banner);
  const badAccent = accent !== "" && !normalizeHex(accent);
  const patch = profilePatch(
    me,
    {
      displayName,
      bio,
      pronouns,
      banner,
      accent,
      look,
      status: statusDirty ? { text: statusText, emoji: statusEmoji, preset } : undefined,
    },
    Date.now(),
  );
  const changed = Object.keys(patch).length > 0 && !badBanner && !badAccent;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy("save");
    setStatus(null);
    try {
      const { user } = await api.account.update(
        profilePatch(
          me,
          {
            displayName,
            bio,
            pronouns,
            banner,
            accent,
            look,
            status: statusDirty ? { text: statusText, emoji: statusEmoji, preset } : undefined,
          },
          Date.now(),
        ),
      );
      onMeUpdated(user);
      setDisplayName(user.displayName);
      setBio(user.bio);
      setPronouns(user.pronouns ?? "");
      setLook(parseLook(user.profileLook));
      setStatusDirty(false);
      setStatus({ kind: "success", text: t("tab.profile.saved") });
    } catch (err) {
      setStatus({ kind: "error", text: errText(err) });
    } finally {
      setBusy(null);
    }
  }

  async function changePicture(file: File) {
    setBusy("avatar");
    setStatus(null);
    try {
      const { user } = await api.account.uploadAvatar(await prepareAvatar(file));
      onMeUpdated(user);
      setStatus({ kind: "success", text: t("tab.profile.pictureUpdated") });
    } catch (err) {
      setStatus({ kind: "error", text: errText(err) });
    } finally {
      setBusy(null);
    }
  }

  async function removePicture() {
    setBusy("avatar");
    try {
      const { user } = await api.account.removeAvatar();
      onMeUpdated(user);
    } catch (err) {
      setStatus({ kind: "error", text: errText(err) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <form onSubmit={save} className="mx-auto max-w-xl space-y-5">
      <div className="flex flex-col items-center gap-4 text-center sm:flex-row sm:text-start">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="group avatar-shape relative"
          aria-label={t("tab.profile.changePicture")}
          disabled={busy !== null}
        >
          <Avatar name={me.displayName} seed={me.id} user={me} size="xl" />
          <span className="avatar-shape absolute inset-0 flex items-center justify-center bg-black/40 text-white opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">
            {busy === "avatar" ? <Spinner className="size-6" /> : <CameraIcon className="size-6" />}
          </span>
        </button>
        <div className="space-y-2">
          <p className="font-medium">{me.displayName}</p>
          <p className="text-sm text-muted">
            <bdi dir="ltr">@{me.username}</bdi>
            {me.superAdmin ? ` · ${t("common.owner")}` : me.role === "admin" ? ` · ${t("common.admin")}` : ""}
          </p>
          <div className="flex justify-center gap-2 sm:justify-start">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={busy !== null}
              className="min-h-11 rounded-lg px-3 text-sm font-medium text-accent-fg ring-1 ring-accent/30 transition hover:bg-accent/10 disabled:opacity-50"
            >
              {me.avatarVersion ? t("tab.profile.changePhoto") : t("tab.profile.addPhoto")}
            </button>
            {me.avatarVersion && (
              <button
                type="button"
                onClick={removePicture}
                disabled={busy !== null}
                className="min-h-11 rounded-lg px-3 text-sm font-medium text-zinc-600 transition hover:bg-zinc-100 disabled:opacity-50 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                {t("tab.profile.remove")}
              </button>
            )}
          </div>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) changePicture(file);
            e.target.value = "";
          }}
        />
      </div>

      <label className="block">
        <span className="mb-1.5 block text-sm font-medium">{t("auth.displayName")}</span>
        <input
          className={inputClass}
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          maxLength={LIMITS.displayNameMax}
          autoComplete="nickname"
        />
      </label>
      <label className="block">
        <span className="mb-1.5 flex justify-between text-sm font-medium">
          {t("tab.profile.bio")}
          <span className="font-normal text-zinc-500 tabular-nums dark:text-zinc-400">
            {bio.length}/{PROFILE_LIMITS.bioMax}
          </span>
        </span>
        <textarea
          className={`${inputClass} resize-none`}
          rows={3}
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          maxLength={PROFILE_LIMITS.bioMax}
          placeholder={t("tab.profile.bioPlaceholder")}
          aria-describedby="profile-bio-help"
        />
        <span id="profile-bio-help" className="mt-1 block text-xs text-zinc-600 dark:text-zinc-300">
          {t("social.profile.bioHelp")}
        </span>
      </label>
      <label className="block">
        <span className="mb-1.5 block text-sm font-medium">{t("social.profile.pronouns")}</span>
        <input
          className={inputClass}
          value={pronouns}
          onChange={(e) => setPronouns(e.target.value)}
          maxLength={PROFILE_LIMITS.pronounsMax}
          placeholder={t("social.profile.pronounsPlaceholder")}
        />
      </label>

      <fieldset className="space-y-3 rounded-2xl bg-zinc-50 p-4 dark:bg-zinc-800/60">
        <legend className="px-1 text-sm font-semibold">{t("social.profile.status")}</legend>
        {current && (
          <p role="status" className="text-sm text-zinc-700 dark:text-zinc-200">
            {t("social.profile.statusNow", { status: `${current.emoji} ${current.text}`.trim() })}
            {me.statusExpiresAt
              ? " · " + t("social.profile.statusUntil", { time: new Date(me.statusExpiresAt).toLocaleString() })
              : ""}
          </p>
        )}
        <label className="block">
          <span className="mb-1.5 flex justify-between text-sm font-medium">
            {t("social.profile.statusText")}
            <span className="font-normal text-zinc-600 tabular-nums dark:text-zinc-300">
              {[...statusText].length}/{PROFILE_LIMITS.statusTextMax}
            </span>
          </span>
          <input
            className={inputClass}
            value={statusText}
            maxLength={PROFILE_LIMITS.statusTextMax * 2}
            onChange={(e) => {
              setStatusText([...e.target.value].slice(0, PROFILE_LIMITS.statusTextMax).join(""));
              setStatusDirty(true);
            }}
            placeholder={t("social.profile.statusPlaceholder")}
          />
        </label>
        <div role="group" aria-label={t("social.profile.statusEmoji")}>
          <span className="mb-1 block text-sm font-medium">{t("social.profile.statusEmoji")}</span>
          <div className="flex flex-wrap gap-1">
            {STATUS_EMOJI.map((e) => (
              <button
                key={e}
                type="button"
                aria-pressed={statusEmoji === e}
                aria-label={e}
                onClick={() => {
                  setStatusEmoji(statusEmoji === e ? "" : e);
                  setStatusDirty(true);
                }}
                className={`flex size-11 items-center justify-center rounded-xl text-xl ring-1 transition ${
                  statusEmoji === e
                    ? "bg-accent/15 ring-2 ring-accent"
                    : "ring-zinc-200 hover:bg-zinc-100 dark:ring-zinc-700 dark:hover:bg-zinc-800"
                }`}
              >
                {e}
              </button>
            ))}
          </div>
        </div>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">{t("social.profile.expires")}</span>
          <select
            className={`${inputClass} min-h-11`}
            value={preset}
            onChange={(e) => {
              setPreset(e.target.value as ExpiryPreset);
              setStatusDirty(true);
            }}
          >
            {PRESETS.map((p) => (
              <option key={p} value={p}>
                {t(`social.profile.expires.${p}`)}
              </option>
            ))}
          </select>
        </label>
        {(statusText || statusEmoji || current) && (
          <button
            type="button"
            onClick={() => {
              setStatusText("");
              setStatusEmoji("");
              setStatusDirty(true);
            }}
            className="min-h-11 rounded-xl px-3 text-sm font-medium text-accent-fg ring-1 ring-accent/30 hover:bg-accent/10"
          >
            {t("social.profile.statusClear")}
          </button>
        )}
      </fieldset>

      <fieldset className="space-y-3 rounded-2xl bg-zinc-50 p-4 dark:bg-zinc-800/60">
        <legend className="px-1 text-sm font-semibold">{t("social.profile.colours")}</legend>
        <BannerPicker value={banner} onChange={setBanner} />
        <ColourField
          label={t("social.profile.accent")}
          value={accent}
          onChange={setAccent}
          bad={badAccent}
          fallback="#4f46e5"
        />
        <div>
          <p className="mb-1.5 text-sm font-medium">{t("social.profile.preview")}</p>
          <ProfileView
            bannerColor={normalizeHex(banner) ?? cleanBanner(banner)}
            accent={normalizeHex(accent)}
            avatar={<Avatar name={me.displayName} seed={me.id} user={me} size="lg" />}
            name={displayName.trim() || me.displayName}
            username={me.username}
            look={storableLook(look)}
            pronouns={pronouns.trim() || null}
            status={
              statusDirty
                ? statusText.trim() || statusEmoji
                  ? { text: statusText.trim(), emoji: statusEmoji }
                  : null
                : current
            }
            bio={bio.trim() ? <p className="text-sm break-words whitespace-pre-wrap">{bio.trim()}</p> : null}
            dark={document.documentElement.classList.contains("dark")}
          />
        </div>
      </fieldset>
      <Suspense fallback={<div className="h-24 animate-pulse rounded-2xl bg-zinc-100 dark:bg-zinc-800" />}>
        <LookEditor
          look={look}
          onChange={setLook}
          banner={normalizeHex(banner) ?? cleanBanner(banner)}
          accent={normalizeHex(accent)}
          onImport={(v) => {
            setLook(v.look);
            setBanner(v.banner ?? "");
            setAccent(v.accent ?? "");
          }}
        />
      </Suspense>
      <StatusLine status={status} />
      <div className="flex justify-end">
        <button type="submit" disabled={!changed || busy !== null} className={primaryButton}>
          {busy === "save" && <Spinner />}
          {t("tab.profile.save")}
        </button>
      </div>
    </form>
  );
}

// ---------- Saving settings ----------

/** A colour as a picker plus a hex field (#rgb or #rrggbb); empty means "none". */
function ColourField({
  label,
  value,
  onChange,
  bad,
  fallback,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  bad: boolean;
  fallback: string;
}) {
  const t = useDynamicT();
  return (
    <div>
      <span className="mb-1.5 block text-sm font-medium">{label}</span>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={t("social.profile.pick", { name: label })}
          value={normalizeHex(value) ?? fallback}
          onChange={(e) => onChange(e.target.value)}
          className="size-11 shrink-0 cursor-pointer rounded-xl border border-zinc-200 bg-transparent p-1 dark:border-zinc-700"
        />
        <input
          className={inputClass}
          value={value}
          onChange={(e) => onChange(e.target.value.trim())}
          maxLength={7}
          spellCheck={false}
          dir="ltr"
          aria-label={t("social.profile.hex", { name: label })}
          aria-invalid={bad || undefined}
          placeholder="#rrggbb"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange("")}
            className="min-h-11 min-w-11 shrink-0 rounded-xl px-3 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            {t("social.profile.none")}
          </button>
        )}
      </div>
      {bad && (
        <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">
          {t("social.profile.hexBad")}
        </p>
      )}
    </div>
  );
}
