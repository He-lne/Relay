import { lazy, Suspense, useState, type FormEvent } from "react";
import { passwordProblem } from "../../shared/password";
import { LIMITS, type Me } from "../../shared/types";
import { api, ApiError } from "../lib/api";
import type { KeyBundle } from "../../shared/types/authV2";
import {
  cancelTwoFactor,
  finishTwoFactor,
  signIn,
  signInWithPasskey,
  signUp,
  unlockKeys,
  type Opened,
} from "../lib/authV2";
import { passkeysSupported } from "../lib/passkeys";
import { useT } from "../i18n";
import { PasswordStrength } from "./PasswordStrength";
import { AlertIcon, BackIcon, KeyIcon, Logo, Spinner } from "./ui";

const RecoveryKeyStep = lazy(() => import("./RecoveryKeyStep").then((m) => ({ default: m.RecoveryKeyStep })));

type Mode = "login" | "register";

const inputClass =
  "w-full rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-sm outline-none transition " +
  "placeholder:text-zinc-400 focus:border-accent focus:ring-4 focus:ring-accent/15 " +
  "dark:border-zinc-800 dark:bg-zinc-900";

const secondaryButton =
  "flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-zinc-200 px-4 py-2.5 text-sm font-medium transition hover:bg-zinc-100 focus-visible:ring-4 focus-visible:ring-accent/30 focus-visible:outline-none disabled:opacity-50 dark:border-zinc-800 dark:hover:bg-zinc-800";

const primaryButton =
  "flex w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink shadow-sm transition hover:opacity-90 focus-visible:ring-4 focus-visible:ring-accent/30 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50";

export function AuthScreen({ onAuthed }: { onAuthed: (user: Me) => void }) {
  const t = useT();
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Password was right; waiting for the authenticator code. */
  const [challenge, setChallenge] = useState<string | null>(null);
  /** Account created: the recovery key is shown once before the app opens. */
  /** Signed in with a passkey: the session is open, the sealed keys still need the password. */
  const [locked, setLocked] = useState<{ user: Me; keys: KeyBundle } | null>(null);
  const [created, setCreated] = useState<{ user: Me; recoveryKey: string } | null>(null);

  const weak = mode === "register" && password.length > 0 ? passwordProblem(password, username) : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === "login") {
        const result = await signIn(username.trim(), password);
        if ("twoFactor" in result) {
          setChallenge(result.challenge);
          setBusy(false);
          return;
        }
        onAuthed(result.user);
      } else {
        setCreated(await signUp(username.trim(), displayName.trim(), password));
        setPassword("");
        setBusy(false);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("auth.keysFailed"));
      setBusy(false);
    }
  }

  function opened(r: Opened) {
    if (r.locked) setLocked({ user: r.user, keys: r.locked });
    else onAuthed(r.user);
  }

  async function usePasskey() {
    setError(null);
    setBusy(true);
    try {
      const res = await signInWithPasskey();
      if ("twoFactor" in res) setChallenge(res.challenge);
      else opened(res);
    } catch (err) {
      // Closing the browser's passkey prompt is a choice, not a failure.
      if (!(err instanceof DOMException && err.name === "NotAllowedError"))
        setError(err instanceof ApiError ? err.message : t("auth.passkey.failed"));
    } finally {
      setBusy(false);
    }
  }

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
  }

  if (created)
    return (
      <Suspense fallback={null}>
        <RecoveryKeyStep recoveryKey={created.recoveryKey} onDone={() => onAuthed(created.user)} />
      </Suspense>
    );

  if (locked)
    return (
      <UnlockStep
        user={locked.user}
        keys={locked.keys}
        onUnlocked={() => onAuthed(locked.user)}
        onCancel={() => {
          void api.logout().catch(() => {});
          setLocked(null);
          setPassword("");
        }}
      />
    );

  if (challenge) {
    return (
      <TwoFactorStep
        challenge={challenge}
        onOpened={opened}
        onBack={() => {
          cancelTwoFactor();
          setChallenge(null);
          setPassword("");
        }}
      />
    );
  }

  return (
    <main className="flex min-h-full items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <Logo size={52} />
          <h1 className="mt-5 text-2xl font-semibold tracking-tight">
            {mode === "login" ? t("auth.welcomeBack") : t("auth.createTitle")}
          </h1>
          <p className="mt-1.5 text-sm text-zinc-500 dark:text-zinc-400">
            {mode === "login" ? t("auth.signinSub") : t("auth.createSub")}
          </p>
        </div>

        <div className="mb-6 grid grid-cols-2 rounded-xl bg-zinc-200/60 p-1 text-sm font-medium dark:bg-zinc-900">
          {(["login", "register"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => switchMode(m)}
              className={`rounded-lg py-2 transition ${
                mode === m
                  ? "bg-white shadow-sm dark:bg-zinc-800"
                  : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
              }`}
            >
              {m === "login" ? t("auth.tab.login") : t("auth.tab.register")}
            </button>
          ))}
        </div>

        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field label={t("auth.username")} htmlFor="username">
            <input
              id="username"
              className={inputClass}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={LIMITS.usernameMax}
              placeholder={t("auth.username.placeholder")}
              required
              autoFocus
            />
          </Field>

          {mode === "register" && (
            <Field label={t("auth.displayName")} htmlFor="displayName" hint={t("auth.displayName.hint")}>
              <input
                id="displayName"
                className={inputClass}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                autoComplete="nickname"
                maxLength={LIMITS.displayNameMax}
                placeholder={t("auth.displayName.placeholder")}
              />
            </Field>
          )}

          <Field label={t("auth.password")} htmlFor="password">
            <input
              id="password"
              type="password"
              className={inputClass}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              maxLength={LIMITS.passwordMax}
              required
            />
            {mode === "register" && <PasswordStrength password={password} username={username} />}
          </Field>

          {error && <ErrorBox text={error} />}
          <p role="status" aria-live="polite" className="sr-only">
            {busy ? t("auth.working") : ""}
          </p>

          <button type="submit" disabled={busy || !username || !password || !!weak} className={primaryButton}>
            {busy && <Spinner />}
            {mode === "login" ? t("auth.tab.login") : t("auth.create")}
          </button>
          {mode === "login" && passkeysSupported() && (
            <button type="button" onClick={usePasskey} disabled={busy} className={secondaryButton}>
              <KeyIcon className="size-4" /> {t("auth.passkey.signIn")}
            </button>
          )}
        </form>
      </div>
    </main>
  );
}

/** Second step of signing in: the 6-digit code from the authenticator app, or a recovery code. */
function TwoFactorStep({
  challenge,
  onOpened,
  onBack,
}: {
  challenge: string;
  onOpened: (r: Opened) => void;
  onBack: () => void;
}) {
  const t = useT();
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onOpened(await finishTwoFactor(challenge, code));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.error"));
      setBusy(false);
      // Expired or too many tries: back to the password.
      if (err instanceof ApiError && err.status === 401) setTimeout(onBack, 1800);
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center px-4 py-12">
      <form onSubmit={submit} className="w-full max-w-sm space-y-5">
        <button
          type="button"
          onClick={onBack}
          className="-ms-2 flex min-h-11 items-center gap-1 rounded-lg px-2 py-1 text-sm text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-900"
        >
          <BackIcon className="size-4 rtl:-scale-x-100" /> {t("common.back")}
        </button>
        <div className="flex flex-col items-center text-center">
          <span className="flex size-14 items-center justify-center rounded-2xl bg-accent/10 text-accent-fg">
            <KeyIcon className="size-7" />
          </span>
          <h1 className="mt-4 text-2xl font-semibold tracking-tight">{t("auth.2fa.title")}</h1>
          <p id="2fa-help" className="mt-1.5 text-sm text-zinc-500 dark:text-zinc-400">
            {recovery ? t("auth.2fa.recoveryHelp") : t("auth.2fa.codeHelp")}
          </p>
          {!recovery && (
            <p id="2fa-auto" className="sr-only">
              {t("auth.2fa.autoSubmit")}
            </p>
          )}
        </div>
        {recovery ? (
          <input
            className={`${inputClass} text-center font-mono tracking-widest`}
            value={code}
            onChange={(e) => setCode(e.target.value.slice(0, 16))}
            placeholder="xxxxx-xxxxx"
            autoComplete="one-time-code"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            aria-label={t("auth.2fa.recoveryLabel")}
            aria-describedby="2fa-help"
          />
        ) : (
          <input
            className={`${inputClass} text-center font-mono text-2xl tracking-[0.5em]`}
            value={code}
            onChange={(e) => {
              const digits = e.target.value.replace(/\D/g, "").slice(0, 6);
              setCode(digits);
              if (digits.length === 6 && !busy)
                setTimeout(() => (document.getElementById("verify-2fa") as HTMLButtonElement | null)?.click(), 0);
            }}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="000000"
            autoFocus
            aria-label={t("auth.2fa.codeLabel")}
            aria-describedby="2fa-help 2fa-auto"
          />
        )}
        <p role="status" aria-live="polite" className="sr-only">
          {busy ? t("auth.2fa.verifying") : ""}
        </p>
        {error && <ErrorBox text={error} />}
        <button
          id="verify-2fa"
          type="submit"
          disabled={busy || (recovery ? code.length < 10 : code.length !== 6)}
          className={primaryButton}
        >
          {busy && <Spinner />}
          {t("auth.2fa.verify")}
        </button>
        <button
          type="button"
          onClick={() => {
            setRecovery(!recovery);
            setCode("");
            setError(null);
          }}
          className="min-h-11 w-full rounded-lg py-1.5 text-sm font-medium text-accent-fg hover:underline"
        >
          {recovery ? t("auth.2fa.useApp") : t("auth.2fa.useRecovery")}
        </button>
      </form>
    </main>
  );
}

/** After a passkey sign-in: the password opens the encrypted keys (the server never has it). */
function UnlockStep({
  user,
  keys,
  onUnlocked,
  onCancel,
}: {
  user: Me;
  keys: KeyBundle;
  onUnlocked: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await unlockKeys(user.username, password, keys);
      onUnlocked();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.error"));
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center px-4 py-12">
      <form onSubmit={submit} className="w-full max-w-sm space-y-5">
        <div className="flex flex-col items-center text-center">
          <span className="flex size-14 items-center justify-center rounded-2xl bg-accent/10 text-accent-fg">
            <KeyIcon className="size-7" />
          </span>
          <h1 className="mt-4 text-2xl font-semibold tracking-tight">{t("auth.unlock.title")}</h1>
          <p className="mt-1.5 text-sm text-zinc-500 dark:text-zinc-400">{t("auth.unlock.help")}</p>
        </div>
        <input
          type="text"
          value={user.username}
          autoComplete="username"
          readOnly
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
        />
        <Field label={t("auth.password")} htmlFor="unlock-password">
          <input
            id="unlock-password"
            type="password"
            className={inputClass}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            maxLength={LIMITS.passwordMax}
            autoFocus
          />
        </Field>
        {error && <ErrorBox text={error} />}
        <p role="status" aria-live="polite" className="sr-only">
          {busy ? t("auth.working") : ""}
        </p>
        <button type="submit" disabled={busy || !password} className={primaryButton}>
          {busy && <Spinner />}
          {t("auth.unlock.submit")}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="min-h-11 w-full rounded-lg py-1.5 text-sm font-medium text-accent-fg hover:underline"
        >
          {t("auth.unlock.cancel")}
        </button>
      </form>
    </main>
  );
}

function ErrorBox({ text }: { text: string }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300"
    >
      <AlertIcon className="mt-0.5 size-4 shrink-0" />
      {text}
    </div>
  );
}

function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1.5 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
        {label}
      </label>
      {children}
      {hint && <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">{hint}</p>}
    </div>
  );
}
