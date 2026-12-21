import { useRef, useState, type FormEvent } from "react";
import { LIMITS, type Me } from "../../../shared/types";
import { api } from "../../lib/api";
import { prepareAvatar } from "../../lib/media";
import { useDynamicT } from "../../i18n";
import { Avatar, CameraIcon, Spinner } from "../ui";
import { inputClass, primaryButton, type Status, errText, StatusLine } from "./settingsShared";

export function ProfileTab({ me, onMeUpdated }: { me: Me; onMeUpdated: (me: Me) => void }) {
  const t = useDynamicT();
  const [displayName, setDisplayName] = useState(me.displayName);
  const [bio, setBio] = useState(me.bio);
  const [busy, setBusy] = useState<"save" | "avatar" | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const changed = (displayName.trim() !== me.displayName && displayName.trim() !== "") || bio.trim() !== me.bio;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy("save");
    setStatus(null);
    try {
      const { user } = await api.account.update({ displayName, bio });
      onMeUpdated(user);
      setDisplayName(user.displayName);
      setBio(user.bio);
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
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            <bdi>@{me.username}</bdi>
            {me.superAdmin ? ` · ${t("common.owner")}` : me.role === "admin" ? ` · ${t("common.admin")}` : ""}
          </p>
          <div className="flex justify-center gap-2 sm:justify-start">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={busy !== null}
              className="rounded-lg px-2.5 py-1 text-sm font-medium text-accent-fg ring-1 ring-accent/30 transition hover:bg-accent/10 disabled:opacity-50"
            >
              {me.avatarVersion ? t("tab.profile.changePhoto") : t("tab.profile.addPhoto")}
            </button>
            {me.avatarVersion && (
              <button
                type="button"
                onClick={removePicture}
                disabled={busy !== null}
                className="rounded-lg px-2.5 py-1 text-sm font-medium text-zinc-500 transition hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-800"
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
            {bio.length}/{LIMITS.bioMax}
          </span>
        </span>
        <textarea
          className={`${inputClass} resize-none`}
          rows={3}
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          maxLength={LIMITS.bioMax}
          placeholder={t("tab.profile.bioPlaceholder")}
        />
      </label>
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
