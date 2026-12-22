import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { LIMITS, type AdminUser, type Me, type Role } from "../../../shared/types";
import { api } from "../../lib/api";
import { makeCredentials } from "../../lib/authV2";
import { formatDateTime, formatRelative } from "../../lib/format";
import { AlertIcon, Avatar, LockIcon, Spinner, XIcon } from "../ui";
import { errorMessage, inputClass } from "./adminShared";

export function UserDialog({
  me,
  user,
  onClose,
  onSaved,
}: {
  me: Me;
  user: AdminUser | null;
  onClose: () => void;
  onSaved: (user: AdminUser | null, message: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const isNew = user === null;
  const isSelf = user?.id === me.id;
  // Admins manage regular accounts; only the owner (Grimm) can manage admins and promote people.
  const locked = !isNew && !isSelf && !me.superAdmin && (user.role === "admin" || user.superAdmin);
  const canSetRole = me.superAdmin && !isSelf;

  const [username, setUsername] = useState(user?.username ?? "");
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [role, setRole] = useState<Role>(user?.role ?? "user");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState("");

  useEffect(() => {
    dialogRef.current?.showModal();
  }, []);

  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(errorMessage(e));
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (isNew) {
      let recoveryKey = "";
      const res = await run("save", async () => {
        const { recoveryKey: rk, ...creds } = await makeCredentials(password);
        recoveryKey = rk;
        return api.admin.createUser({ username, displayName, role, ...creds });
      });
      if (res) onSaved(res.user, `Created @${res.user.username}. Recovery key (give it to them once): ${recoveryKey}`);
    } else {
      let recoveryKey = "";
      const res = await run("save", async () => {
        const reset = password ? await makeCredentials(password) : null;
        recoveryKey = reset?.recoveryKey ?? "";
        return api.admin.updateUser(user.id, {
          username,
          displayName,
          role: canSetRole ? role : undefined,
          ...(reset ? { authKey: reset.authKey, salt: reset.salt, keys: reset.keys } : {}),
        });
      });
      if (res)
        onSaved(
          res.user,
          recoveryKey ? `Password reset. New recovery key (give it to them once): ${recoveryKey}` : "Changes saved",
        );
    }
  }

  async function toggleSuspend() {
    if (!user) return;
    const res = await run("suspend", () => api.admin.updateUser(user.id, { suspended: !user.suspendedAt }));
    if (res) onSaved(res.user, res.user.suspendedAt ? `Suspended @${user.username}` : `Restored @${user.username}`);
  }

  async function signOutAll() {
    if (!user) return;
    const res = await run("signout", () => api.admin.signOutEverywhere(user.id));
    if (res) onSaved(res.user, `Signed @${user.username} out everywhere`);
  }

  async function resetTwoFactor() {
    if (!user) return;
    const res = await run("2fa", () => api.admin.updateUser(user.id, { resetTwoFactor: true }));
    if (res) onSaved(res.user, `Turned off two-step verification for @${user.username}`);
  }

  async function remove() {
    if (!user) return;
    const res = await run("delete", () => api.admin.deleteUser(user.id));
    if (res) onSaved(null, `Deleted @${user.username}`);
  }

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      onClick={(e) => e.target === dialogRef.current && dialogRef.current?.close()}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl bg-white p-0 text-zinc-900 shadow-xl backdrop:bg-zinc-950/50 backdrop:backdrop-blur-sm dark:bg-zinc-900 dark:text-zinc-100"
    >
      <form onSubmit={save} className="max-h-[85dvh] overflow-y-auto p-5 md:p-6">
        <div className="mb-5 flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            {user && <Avatar name={user.displayName} seed={user.id} user={user} />}
            <div>
              <h2 className="text-lg font-semibold">{isNew ? "New user" : "Edit user"}</h2>
              {user && (
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Joined {formatDateTime(user.createdAt)} · {user.messageCount} messages
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
            aria-label="Close"
          >
            <XIcon className="size-5" />
          </button>
        </div>

        {locked && (
          <div className="mb-4 flex items-start gap-2 rounded-xl bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
            <LockIcon className="mt-0.5 size-4 shrink-0" />
            {user?.superAdmin
              ? "This is the owner account. Only the owner can change it."
              : "Only the owner can manage other admins."}
          </div>
        )}
        <fieldset className="space-y-4" disabled={locked}>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium">Username</span>
            <input
              className={inputClass}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              maxLength={LIMITS.usernameMax}
              autoCapitalize="none"
              spellCheck={false}
              required
              autoFocus
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium">Display name</span>
            <input
              className={inputClass}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={LIMITS.displayNameMax}
              placeholder="Defaults to username"
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium">Role</span>
            <select
              className={inputClass}
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
              disabled={!canSetRole}
            >
              <option value="user">User</option>
              <option value="admin">Admin</option>
            </select>
            {isSelf ? (
              <span className="mt-1.5 block text-xs text-zinc-500">You can't change your own role.</span>
            ) : (
              !me.superAdmin && (
                <span className="mt-1.5 block text-xs text-zinc-500">Only the owner can make or remove admins.</span>
              )
            )}
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium">{isNew ? "Password" : "Reset password"}</span>
            <input
              type="password"
              className={inputClass}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              maxLength={LIMITS.passwordMax}
              placeholder={isNew ? `At least ${LIMITS.passwordMin} characters` : "Leave empty to keep current"}
              autoComplete="new-password"
              required={isNew}
            />
            {!isNew && !isSelf && password && (
              <span className="mt-1.5 block text-xs text-zinc-500">They'll be signed out of all devices.</span>
            )}
          </label>
        </fieldset>

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300"
          >
            <AlertIcon className="mt-0.5 size-4 shrink-0" />
            {error}
          </div>
        )}

        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            className="rounded-xl px-4 py-2.5 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={locked || busy !== null || !username || (isNew && !password)}
            className="flex items-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink shadow-sm transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy === "save" && <Spinner />}
            {isNew ? "Create user" : "Save changes"}
          </button>
        </div>

        {user && !isSelf && !locked && (
          <div className="mt-6 space-y-3 border-t border-zinc-200 pt-5 dark:border-zinc-800">
            <h3 className="text-sm font-semibold">Account actions</h3>
            <ActionRow
              title="Sign out everywhere"
              description={`Ends all ${user.activeSessions} active session${user.activeSessions === 1 ? "" : "s"}.`}
            >
              <SecondaryButton onClick={signOutAll} busy={busy === "signout"} disabled={busy !== null}>
                Sign out
              </SecondaryButton>
            </ActionRow>
            <ActionRow
              title="Reset two-step verification"
              description="Only if they lost their phone and recovery codes. Verify it's really them first."
            >
              <SecondaryButton onClick={resetTwoFactor} busy={busy === "2fa"} disabled={busy !== null}>
                Reset
              </SecondaryButton>
            </ActionRow>
            <ActionRow
              title={user.suspendedAt ? "Restore account" : "Suspend account"}
              description={
                user.suspendedAt
                  ? `Suspended ${formatRelative(user.suspendedAt)}. Restoring lets them sign in again.`
                  : "Blocks sign-in and disconnects them immediately."
              }
            >
              <SecondaryButton
                onClick={toggleSuspend}
                busy={busy === "suspend"}
                disabled={busy !== null}
                danger={!user.suspendedAt}
              >
                {user.suspendedAt ? "Restore" : "Suspend"}
              </SecondaryButton>
            </ActionRow>

            <div className="rounded-xl bg-red-50 p-4 ring-1 ring-red-600/10 dark:bg-red-950/30 dark:ring-red-400/10">
              <p className="text-sm font-medium text-red-800 dark:text-red-300">Delete account</p>
              <p className="mt-0.5 text-xs text-red-700/80 dark:text-red-300/70">
                Permanently deletes <bdi>@{user.username}</bdi>, their direct-message conversations and all their
                messages. This can't be undone.
              </p>
              <input
                className={`${inputClass} mt-3`}
                value={confirmDelete}
                onChange={(e) => setConfirmDelete(e.target.value)}
                placeholder={`Type ${user.username} to confirm`}
                aria-label={`Type ${user.username} to confirm deletion`}
                autoCapitalize="none"
                spellCheck={false}
              />
              <button
                type="button"
                onClick={remove}
                disabled={confirmDelete !== user.username || busy !== null}
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy === "delete" && <Spinner />}
                Delete permanently
              </button>
            </div>
          </div>
        )}
      </form>
    </dialog>
  );
}

function ActionRow({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">{description}</p>
      </div>
      {children}
    </div>
  );
}

export function SecondaryButton({
  onClick,
  busy,
  disabled,
  danger,
  children,
}: {
  onClick: () => void;
  busy: boolean;
  disabled: boolean;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`flex shrink-0 items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-medium ring-1 transition disabled:cursor-not-allowed disabled:opacity-50 ${
        danger
          ? "text-red-700 ring-red-600/30 hover:bg-red-50 dark:text-red-400 dark:ring-red-400/30 dark:hover:bg-red-950/40"
          : "text-zinc-700 ring-zinc-300 hover:bg-zinc-50 dark:text-zinc-200 dark:ring-zinc-700 dark:hover:bg-zinc-800"
      }`}
    >
      {busy && <Spinner className="size-3.5" />}
      {children}
    </button>
  );
}

// ---------- Audit log ----------
