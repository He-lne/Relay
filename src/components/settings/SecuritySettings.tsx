import qrcode from "qrcode-generator";
import { lazy, Suspense, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { SESSION_IDLE_OPTIONS, type Me, type SecurityOverview, type SessionInfo } from "../../../shared/types";
import { api } from "../../lib/api";
import { authKeyFor } from "../../lib/authV2";
const PasskeysSection = lazy(() => import("./PasskeysSection").then((m) => ({ default: m.PasskeysSection })));
import { useDynamicT } from "../../i18n";
import { errText } from "./settingsShared";
import { formatRelative } from "../../lib/format";
import {
  AUTO_LOCK_OPTIONS,
  clearPasscode,
  LOCK_EVENT,
  passcodeFor,
  setAutoLock,
  setPasscode,
} from "../../lib/passcode";
import { ConfirmDialog, Sheet } from "../Dialogs";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  KeyIcon,
  LaptopIcon,
  LockIcon,
  ShieldIcon,
  SmartphoneIcon,
  Spinner,
} from "../ui";

const input =
  "w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm outline-none transition placeholder:text-zinc-500 focus:border-accent dark:placeholder:text-zinc-400 focus:ring-4 focus:ring-accent/15 dark:border-zinc-700 dark:bg-zinc-800";
const primary =
  "flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink shadow-sm transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";
const secondary =
  "rounded-xl px-3.5 py-2 text-sm font-medium ring-1 ring-zinc-200 transition hover:bg-zinc-50 disabled:opacity-50 dark:ring-zinc-700 dark:hover:bg-zinc-800";

function Title({ title, hint, icon }: { title: string; hint?: string; icon?: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      {icon && (
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300 [&>svg]:size-4.5">
          {icon}
        </span>
      )}
      <div className="min-w-0">
        <h3 className="text-sm font-semibold">{title}</h3>
        {hint && <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{hint}</p>}
      </div>
    </div>
  );
}

function ErrorLine({ text }: { text: string | null }) {
  return text ? (
    <p
      role="alert"
      className="rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300"
    >
      {text}
    </p>
  ) : null;
}

/** Everything about keeping the account safe: 2-step, devices, auto sign-out, passcode. */
export function SecuritySettings({ me, onMeUpdated }: { me: Me; onMeUpdated: (me: Me) => void }) {
  const [security, setSecurity] = useState<SecurityOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    api.account.security().then(
      (r) => setSecurity(r.security),
      (e) => setError(errText(e)),
    );
  useEffect(() => {
    void load();
  }, []);

  return (
    <>
      <TwoFactorSection me={me} security={security} onChanged={(user) => (onMeUpdated(user), load())} />
      <Suspense fallback={null}>
        <PasskeysSection username={me.username} />
      </Suspense>
      <DevicesSection security={security} setSecurity={setSecurity} error={error} />
      <PasscodeSection me={me} />
    </>
  );
}

// ---------- Two-step verification ----------

function TwoFactorSection({
  me,
  security,
  onChanged,
}: {
  me: Me;
  security: SecurityOverview | null;
  onChanged: (me: Me) => void;
}) {
  const t = useDynamicT();
  const [step, setStep] = useState<"password" | "scan" | "codes" | null>(null);
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<"disable" | "regenerate" | null>(null);

  function reset() {
    setStep(null);
    setPassword("");
    setSetup(null);
    setCode("");
    setError(null);
    setBusy(false);
  }

  async function begin(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setSetup(await api.account.setup2fa(await authKeyFor(me.username, password)));
      setPassword("");
      setStep("scan");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.account.enable2fa(code);
      setCodes(r.recoveryCodes);
      setStep("codes");
      onChanged(r.user);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  async function passwordAction(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (action === "disable") {
        onChanged((await api.account.disable2fa(await authKeyFor(me.username, password))).user);
        setAction(null);
      } else {
        setCodes((await api.account.newRecoveryCodes(await authKeyFor(me.username, password))).recoveryCodes);
        setAction(null);
        setStep("codes");
      }
      setPassword("");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  const on = me.twoFactor;
  return (
    <section
      className={`rounded-2xl p-4 ring-1 ${on ? "bg-emerald-50/60 ring-emerald-600/20 dark:bg-emerald-950/30 dark:ring-emerald-400/20" : "ring-zinc-200 dark:ring-zinc-800"}`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <Title
          icon={<ShieldIcon />}
          title={on ? t("tab.sec.2faOn") : t("auth.2fa.title")}
          hint={
            on
              ? `${t("tab.sec.2faOnHint")} ${security ? t("tab.sec.codesLeft", { count: security.recoveryCodesLeft }) : ""}`
              : t("tab.sec.2faOffHint")
          }
        />
        {on ? (
          <div className="flex shrink-0 flex-wrap gap-2">
            <button className={secondary} onClick={() => setAction("regenerate")}>
              {t("tab.sec.newCodes")}
            </button>
            <button className={`${secondary} text-red-600 dark:text-red-400`} onClick={() => setAction("disable")}>
              {t("tab.sec.turnOff")}
            </button>
          </div>
        ) : (
          <button className={`${primary} shrink-0`} onClick={() => setStep("password")}>
            {t("tab.sec.turnOn")}
          </button>
        )}
      </div>

      {step === "password" && (
        <Sheet title={t("tab.sec.turnOn2fa")} onClose={reset}>
          <form onSubmit={begin} className="space-y-4 pt-1">
            <p className="text-sm text-zinc-600 dark:text-zinc-300">{t("tab.sec.confirmYou")}</p>
            <input type="text" autoComplete="username" className="hidden" readOnly tabIndex={-1} aria-hidden="true" />
            <input
              type="password"
              className={input}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t("tab.sec.yourPassword")}
              autoComplete="current-password"
              autoFocus
            />
            <ErrorLine text={error} />
            <button className={`${primary} w-full`} disabled={!password || busy}>
              {busy && <Spinner />} {t("tab.sec.continue")}
            </button>
          </form>
        </Sheet>
      )}

      {step === "scan" && setup && (
        <Sheet title={t("tab.sec.scanTitle")} onClose={reset}>
          <form onSubmit={confirm} className="space-y-4 pt-1">
            <ol className="list-decimal space-y-1 ps-5 text-sm text-zinc-600 dark:text-zinc-300">
              <li>{t("tab.sec.step1")}</li>
              <li>{t("tab.sec.step2")}</li>
              <li>{t("tab.sec.step3")}</li>
            </ol>
            <div className="flex flex-col items-center gap-3">
              <QrCode text={setup.uri} />
              <a href={setup.uri} className="text-sm font-medium text-accent-fg hover:underline sm:hidden">
                {t("tab.sec.openApp")}
              </a>
              <details className="w-full text-center">
                <summary className="cursor-pointer text-xs text-zinc-500 dark:text-zinc-400">
                  {t("tab.sec.cantScan")}
                </summary>
                <p className="mt-2 rounded-lg bg-zinc-100 px-3 py-2 font-mono text-sm tracking-wider break-all select-all dark:bg-zinc-800">
                  {setup.secret.match(/.{1,4}/g)?.join(" ")}
                </p>
              </details>
            </div>
            <input
              className={`${input} text-center font-mono text-xl tracking-[0.4em]`}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="000000"
              aria-label={t("auth.2fa.codeLabel")}
            />
            <ErrorLine text={error} />
            <button className={`${primary} w-full`} disabled={code.length !== 6 || busy}>
              {busy && <Spinner />} {t("tab.sec.turnOn")}
            </button>
          </form>
        </Sheet>
      )}

      {step === "codes" && codes && (
        <RecoveryCodes
          codes={codes}
          username={me.username}
          onDone={() => {
            setCodes(null);
            reset();
          }}
        />
      )}

      {action && (
        <Sheet
          title={action === "disable" ? t("tab.sec.turnOffQ") : t("tab.sec.makeNewTitle")}
          onClose={() => (setAction(null), setPassword(""), setError(null))}
        >
          <form onSubmit={passwordAction} className="space-y-4 pt-1">
            <p className="text-sm text-zinc-600 dark:text-zinc-300">
              {action === "disable" ? t("tab.sec.disableWarn") : t("tab.sec.regenWarn")} {t("tab.sec.enterPassword")}
            </p>
            <input type="text" autoComplete="username" className="hidden" readOnly tabIndex={-1} aria-hidden="true" />
            <input
              type="password"
              className={input}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t("tab.sec.yourPassword")}
              autoComplete="current-password"
              autoFocus
            />
            <ErrorLine text={error} />
            <button
              className={`${action === "disable" ? "flex items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-50" : primary} w-full`}
              disabled={!password || busy}
            >
              {busy && <Spinner />} {action === "disable" ? t("tab.sec.turnOff") : t("tab.sec.makeNew")}
            </button>
          </form>
        </Sheet>
      )}
    </section>
  );
}

function RecoveryCodes({ codes, username, onDone }: { codes: string[]; username: string; onDone: () => void }) {
  const t = useDynamicT();
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = `${t("tab.sec.codesFile", { username })}\n\n${codes.join("\n")}\n`;
  const download = useMemo(() => URL.createObjectURL(new Blob([text], { type: "text/plain" })), [text]);
  useEffect(() => () => URL.revokeObjectURL(download), [download]);
  return (
    <Sheet
      title={t("tab.sec.saveCodes")}
      onClose={() => saved && onDone()}
      footer={
        <button className={`${primary} w-full`} disabled={!saved} onClick={onDone}>
          {t("tab.sec.done")}
        </button>
      }
    >
      <div className="space-y-4 pt-1">
        <p className="text-sm text-zinc-600 dark:text-zinc-300">
          {t("tab.sec.codesIntro")} <strong>{t("tab.sec.codesOnce")}</strong> {t("tab.sec.codesStore")}
        </p>
        <ul className="grid grid-cols-2 gap-2 rounded-2xl bg-zinc-100 p-4 font-mono text-sm select-all dark:bg-zinc-800">
          {codes.map((c) => (
            <li key={c} className="text-center tracking-wider">
              {c}
            </li>
          ))}
        </ul>
        <div className="flex gap-2">
          <button
            className={`${secondary} flex flex-1 items-center justify-center gap-2`}
            onClick={() =>
              navigator.clipboard?.writeText(text).then(() => {
                setCopied(true);
                setSaved(true);
              })
            }
          >
            {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}{" "}
            {copied ? t("tab.sec.copied") : t("tab.sec.copy")}
          </button>
          <a
            href={download}
            download={`relay-recovery-codes-${username}.txt`}
            onClick={() => setSaved(true)}
            className={`${secondary} flex flex-1 items-center justify-center gap-2`}
          >
            <DownloadIcon className="size-4" /> {t("tab.sec.download")}
          </a>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={saved}
            onChange={(e) => setSaved(e.target.checked)}
            className="size-4 accent-[var(--accent)]"
          />
          {t("tab.sec.saved")}
        </label>
      </div>
    </Sheet>
  );
}

/** A QR code drawn as SVG squares (no HTML injection, works offline). */
function QrCode({ text }: { text: string }) {
  const t = useDynamicT();
  const cells = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const out: string[] = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) out.push(`M${c} ${r}h1v1h-1z`);
    return { n, d: out.join("") };
  }, [text]);
  return (
    <svg
      viewBox={`-3 -3 ${cells.n + 6} ${cells.n + 6}`}
      className="size-48 rounded-2xl bg-white shadow-sm ring-1 ring-zinc-200"
      role="img"
      aria-label={t("tab.sec.qrLabel")}
      shapeRendering="crispEdges"
    >
      <path d={cells.d} fill="#000" />
    </svg>
  );
}

// ---------- Devices ----------

function DevicesSection({
  security,
  setSecurity,
  error,
}: {
  security: SecurityOverview | null;
  setSecurity: (s: SecurityOverview) => void;
  error: string | null;
}) {
  const t = useDynamicT();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);

  async function run(id: string, fn: () => Promise<{ security: SecurityOverview }>) {
    setBusy(id);
    setProblem(null);
    try {
      setSecurity((await fn()).security);
    } catch (e) {
      setProblem(errText(e));
    } finally {
      setBusy(null);
    }
  }

  const others = security?.sessions.filter((s) => !s.current) ?? [];
  return (
    <section className="space-y-3">
      <Title title={t("tab.sec.devices")} hint={t("tab.sec.devicesHint")} />
      <ErrorLine text={error ?? problem} />
      {!security ? (
        !error && (
          <div className="flex justify-center py-6 text-zinc-500 dark:text-zinc-400">
            <Spinner className="size-5" />
          </div>
        )
      ) : (
        <>
          <ul className="divide-y divide-zinc-100 overflow-hidden rounded-2xl ring-1 ring-zinc-200 dark:divide-zinc-800 dark:ring-zinc-800">
            {security.sessions.map((s) => (
              <DeviceRow
                key={s.id}
                session={s}
                busy={busy === s.id}
                onRevoke={() => run(s.id, () => api.account.revokeSession(s.id))}
              />
            ))}
          </ul>
          {others.length > 0 && (
            <button
              onClick={() => setConfirmAll(true)}
              disabled={busy !== null}
              className="min-h-11 w-full rounded-xl px-4 py-2.5 text-sm font-semibold text-red-600 ring-1 ring-red-600/25 transition hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:ring-red-400/25 dark:hover:bg-red-950/40"
            >
              {busy === "all" ? <Spinner className="mx-auto" /> : t("tab.sec.signOutOthers", { count: others.length })}
            </button>
          )}
          <label className="flex items-center justify-between gap-3 rounded-2xl px-4 py-3 ring-1 ring-zinc-200 dark:ring-zinc-800">
            <span className="min-w-0">
              <span className="block text-sm font-medium">{t("tab.sec.idleTitle")}</span>
              <span className="block text-xs text-zinc-500 dark:text-zinc-400">{t("tab.sec.idleHint")}</span>
            </span>
            <select
              value={security.sessionIdleDays}
              disabled={busy !== null}
              onChange={(e) => run("idle", () => api.account.setSessionIdle(Number(e.target.value)))}
              className="shrink-0 rounded-lg bg-zinc-100 px-2 py-1.5 text-sm outline-none focus:ring-2 focus:ring-accent/40 dark:bg-zinc-800"
            >
              {SESSION_IDLE_OPTIONS.map((d) => (
                <option key={d} value={d}>
                  {t(`tab.sec.idle.${d}`)}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {confirmAll && (
        <ConfirmDialog
          title={t("tab.sec.signOutOthersQ")}
          message={t("tab.sec.signOutOthersMsg")}
          confirmLabel={t("tab.sec.signOutOthersBtn")}
          danger
          onConfirm={() => run("all", () => api.account.revokeOtherSessions())}
          onClose={() => setConfirmAll(false)}
        />
      )}
    </section>
  );
}

function DeviceRow({ session: s, busy, onRevoke }: { session: SessionInfo; busy: boolean; onRevoke: () => void }) {
  const t = useDynamicT();
  const phone = /iPhone|Android|iPad/.test(s.device);
  return (
    <li className="flex items-center gap-3 bg-white px-4 py-3 dark:bg-zinc-900">
      <span
        className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${s.current ? "bg-accent/15 text-accent-fg" : "bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"}`}
      >
        {phone ? <SmartphoneIcon className="size-5" /> : <LaptopIcon className="size-5" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{s.device}</p>
        <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
          {s.location} ·{" "}
          {s.current ? (
            <span className="font-medium text-accent-fg">{t("tab.sec.thisDevice")}</span>
          ) : (
            t("tab.sec.active", { when: formatRelative(s.lastActiveAt) })
          )}
        </p>
      </div>
      {!s.current && (
        <button
          onClick={onRevoke}
          disabled={busy}
          className="min-h-11 shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-red-600 transition hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950/40"
        >
          {busy ? <Spinner className="size-3.5" /> : t("tab.sec.signOut")}
        </button>
      )}
    </li>
  );
}

// ---------- Passcode lock ----------

function PasscodeSection({ me }: { me: Me }) {
  const t = useDynamicT();
  const [current, setCurrent] = useState(() => passcodeFor(me.id));
  const [editing, setEditing] = useState(false);
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [minutes, setMinutes] = useState<number>(current?.autoLockMinutes ?? 5);
  const [busy, setBusy] = useState(false);

  const mismatch = confirmPin.length >= 4 && pin !== confirmPin;
  async function save(e: FormEvent) {
    e.preventDefault();
    if (pin.length < 4 || pin !== confirmPin) return;
    setBusy(true);
    await setPasscode(me.id, pin, minutes);
    setBusy(false);
    setCurrent(passcodeFor(me.id));
    setEditing(false);
    setPin("");
    setConfirmPin("");
  }

  return (
    <section className="rounded-2xl p-4 ring-1 ring-zinc-200 dark:ring-zinc-800">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <Title icon={<LockIcon />} title={t("tab.sec.passcode")} hint={t("tab.sec.passcodeHint")} />
        {current ? (
          <div className="flex shrink-0 flex-wrap gap-2">
            <button className={secondary} onClick={() => window.dispatchEvent(new Event(LOCK_EVENT))}>
              {t("tab.sec.lockNow")}
            </button>
            <button className={secondary} onClick={() => setEditing(true)}>
              {t("tab.sec.change")}
            </button>
            <button
              className={`${secondary} text-red-600 dark:text-red-400`}
              onClick={() => {
                void clearPasscode();
                setCurrent(null);
              }}
            >
              {t("tab.sec.turnOff")}
            </button>
          </div>
        ) : (
          <button className={`${primary} shrink-0`} onClick={() => setEditing(true)}>
            {t("tab.sec.setPasscode")}
          </button>
        )}
      </div>
      {current && (
        <label className="mt-4 flex items-center justify-between gap-3 text-sm">
          <span>{t("tab.sec.autoLock")}</span>
          <select
            value={current.autoLockMinutes}
            onChange={(e) => {
              setAutoLock(Number(e.target.value));
              setCurrent(passcodeFor(me.id));
            }}
            className="rounded-lg bg-zinc-100 px-2 py-1.5 text-sm outline-none focus:ring-2 focus:ring-accent/40 dark:bg-zinc-800"
          >
            {AUTO_LOCK_OPTIONS.map((o) => (
              <option key={o.minutes} value={o.minutes}>
                {t(`tab.sec.lock.${o.minutes}`)}
              </option>
            ))}
          </select>
        </label>
      )}
      {editing && (
        <Sheet
          title={current ? t("tab.sec.changePasscode") : t("tab.sec.setPasscode")}
          onClose={() => (setEditing(false), setPin(""), setConfirmPin(""))}
        >
          <form onSubmit={save} className="space-y-4 pt-1">
            <div className="flex justify-center">
              <span className="flex size-12 items-center justify-center rounded-2xl bg-accent/10 text-accent-fg">
                <KeyIcon className="size-6" />
              </span>
            </div>
            <input
              className={`${input} text-center font-mono text-xl tracking-[0.4em]`}
              type="password"
              inputMode="numeric"
              autoComplete="off"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
              placeholder={t("tab.sec.newPin")}
              aria-label={t("tab.sec.newPinLabel")}
              autoFocus
            />
            <input
              className={`${input} text-center font-mono text-xl tracking-[0.4em]`}
              type="password"
              inputMode="numeric"
              autoComplete="off"
              value={confirmPin}
              onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
              placeholder={t("tab.sec.repeatPin")}
              aria-label={t("tab.sec.repeatPinLabel")}
              aria-invalid={mismatch}
            />
            <p
              className={`text-center text-xs ${mismatch ? "text-red-600 dark:text-red-400" : "text-zinc-500 dark:text-zinc-400"}`}
            >
              {mismatch ? t("tab.sec.pinMismatch") : t("tab.sec.pinHelp")}
            </p>
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>{t("tab.sec.autoLock")}</span>
              <select
                value={minutes}
                onChange={(e) => setMinutes(Number(e.target.value))}
                className="rounded-lg bg-zinc-100 px-2 py-1.5 text-sm outline-none dark:bg-zinc-800"
              >
                {AUTO_LOCK_OPTIONS.map((o) => (
                  <option key={o.minutes} value={o.minutes}>
                    {t(`tab.sec.lock.${o.minutes}`)}
                  </option>
                ))}
              </select>
            </label>
            <button className={`${primary} w-full`} disabled={pin.length < 4 || pin !== confirmPin || busy}>
              {busy && <Spinner />} {t("tab.sec.savePasscode")}
            </button>
          </form>
        </Sheet>
      )}
    </section>
  );
}
