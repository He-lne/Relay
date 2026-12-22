import { useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { checkBlobLimits } from "../../../shared/settings";
import { checkContrast, contrastRatio, type ContrastIssue } from "../../../shared/theme/contrast";
import {
  exportThemes,
  MAX_IMPORT_BYTES,
  MAX_NAME,
  MAX_PRESETS,
  parseTheme,
  parseThemeImport,
  parseThemeJson,
  serializeTheme,
  THEME_TOKENS,
  type ThemeDef,
  type ThemeToken,
} from "../../../shared/theme/schema";
import { useDynamicT } from "../../i18n";
import { settingsStore } from "../../lib/settingsStore";
import { resetCustomTheme } from "../../lib/themeReset";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const btn = `min-h-11 rounded-xl px-4 text-sm font-semibold ring-1 ring-zinc-200 transition hover:bg-zinc-50 disabled:opacity-40 dark:ring-zinc-700 dark:hover:bg-zinc-800 ${focusRing}`;
const primary = `min-h-11 rounded-xl bg-accent px-4 text-sm font-semibold text-accent-ink transition hover:opacity-90 disabled:opacity-40 ${focusRing}`;
const field = `min-h-11 rounded-xl border border-zinc-200 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-800 ${focusRing}`;

const START: ThemeDef = {
  name: "My theme",
  base: "light",
  radius: 12,
  colors: {
    accent: "#4f46e5",
    accent2: "#0ea5e9",
    bg: "#f4f4f5",
    surface: "#ffffff",
    text: "#18181b",
    muted: "#52525b",
    link: "#1d4ed8",
    danger: "#b91c1c",
    mention: "#fcd34d",
  },
};

type Say = { error: boolean; text: string } | null;

function savedPresets(): ThemeDef[] {
  const v = settingsStore().resolved().themePresets?.value;
  return (Array.isArray(v) ? v : []).map((x) => parseThemeJson(x)).filter((x): x is ThemeDef => x !== null);
}

/** Theme builder: nine colours, corner radius, live contrast check, saved presets and JSON import/export. */
export default function ThemeBuilder() {
  const t = useDynamicT();
  const store = settingsStore();
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const uid = useId();
  const active = parseThemeJson(store.resolved().customTheme?.value);
  const [draft, setDraft] = useState<ThemeDef>(active ?? START);
  const [say, setSay] = useState<Say>(null);
  const [importText, setImportText] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const presets = useMemo(savedPresets, [snap]); // eslint-disable-line react-hooks/exhaustive-deps

  const tokenName = (k: string) => t(`appearance.token.${k}`);
  const issueText = (i: ContrastIssue) =>
    t("appearance.pair", {
      fg: tokenName(i.fg),
      bg: i.bg === "mention" ? tokenName("mention") : tokenName(i.bg),
      ratio: i.ratio.toFixed(1),
    });

  const setColor = (k: ThemeToken, v: string) => setDraft((d) => ({ ...d, colors: { ...d.colors, [k]: v } }));
  const valid = parseTheme(draft);
  const draftOk = valid !== null;
  /** Preview and contrast use the last parseable colours while a hex is half typed. */
  const shown = valid ?? START;
  const { errors, warnings } = useMemo(() => checkContrast(shown.colors), [shown.colors]);

  /** Writes a value through the store; explains a size refusal instead of failing silently. */
  function write(key: "customTheme" | "themePresets", value: string | string[], ok: string) {
    const r = store.set("user", key, value);
    if (r.ok) setSay({ error: false, text: ok });
    else
      setSay({ error: true, text: r.reason === "blob_too_large" ? t("appearance.full") : t("appearance.saveFailed") });
    return r.ok;
  }

  const blocked = (theme: ThemeDef) => checkContrast(theme.colors).errors.length > 0;

  function apply(theme: ThemeDef) {
    if (blocked(theme)) return setSay({ error: true, text: t("appearance.blocked") });
    write("customTheme", serializeTheme(theme), t("appearance.applied"));
  }

  function savePreset() {
    if (!draftOk) return setSay({ error: true, text: t("appearance.nameBad", { max: MAX_NAME }) });
    if (blocked(valid!)) return setSay({ error: true, text: t("appearance.blocked") });
    if (presets.length >= MAX_PRESETS)
      return setSay({ error: true, text: t("appearance.tooMany", { max: MAX_PRESETS }) });
    const clean = parseTheme(draft)!;
    const next = [...presets.filter((p) => p.name !== clean.name), clean].slice(0, MAX_PRESETS);
    write("themePresets", next.map(serializeTheme), t("appearance.saved", { name: clean.name }));
  }

  function removePreset(name: string) {
    write(
      "themePresets",
      presets.filter((p) => p.name !== name).map(serializeTheme),
      t("appearance.removed", { name }),
    );
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setSay({ error: false, text: t("appearance.copied") });
    } catch {
      setImportText(text); // clipboard blocked: show it in the box so it can be copied by hand
      setSay({ error: true, text: t("appearance.copyFailed") });
    }
  }

  function doImport(text: string) {
    const res = parseThemeImport(text);
    if (!res.ok)
      return setSay({ error: true, text: t(`appearance.import.${res.error}`, { max: MAX_IMPORT_BYTES / 1024 }) });
    const usable = res.themes.filter((th) => !blocked(th));
    if (usable.length !== res.themes.length) return setSay({ error: true, text: t("appearance.import.unreadable") });
    const merged = [...presets.filter((p) => !usable.some((u) => u.name === p.name)), ...usable];
    if (merged.length > MAX_PRESETS)
      return setSay({ error: true, text: t("appearance.tooMany", { max: MAX_PRESETS }) });
    if (!checkBlobLimits(JSON.stringify(merged)).ok) return setSay({ error: true, text: t("appearance.full") });
    if (write("themePresets", merged.map(serializeTheme), t("appearance.imported", { count: usable.length })))
      setImportText("");
  }

  return (
    <div className="space-y-6" data-testid="theme-builder">
      {snap.tooLarge && (
        <p
          role="alert"
          className="rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300"
        >
          {t("appearance.full")}
        </p>
      )}

      {/* Preview: drawn from the draft colours directly, so it is exact whatever the app theme is. */}
      <div
        role="img"
        aria-label={t("appearance.preview")}
        className="overflow-hidden ring-1 ring-black/10"
        style={{ borderRadius: shown.radius, background: shown.colors.bg, color: shown.colors.text }}
      >
        <div className="space-y-2 p-3 text-sm">
          <div style={{ background: shown.colors.surface, borderRadius: shown.radius }} className="p-3">
            <p className="font-semibold">{shown.name}</p>
            <p style={{ color: shown.colors.muted }}>{t("appearance.previewMuted")}</p>
            <p>
              <span style={{ color: shown.colors.link }} className="underline">
                relay.app
              </span>{" "}
              <span style={{ color: shown.colors.danger }}>{t("appearance.previewDanger")}</span>{" "}
              <span
                style={{ background: `color-mix(in oklab, ${shown.colors.mention} 40%, ${shown.colors.bg})` }}
                className="rounded px-1"
              >
                @you
              </span>
            </p>
          </div>
          <span
            className="inline-block px-3 py-1.5 font-semibold"
            style={{
              background: shown.colors.accent,
              color:
                contrastRatio("#ffffff", shown.colors.accent) >= contrastRatio("#000000", shown.colors.accent)
                  ? "#fff"
                  : "#000",
              borderRadius: shown.radius,
              boxShadow: `0 0 0 2px ${shown.colors.accent2}`,
            }}
          >
            {t("appearance.previewButton")}
          </span>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium">
          {t("appearance.name")}
          <input
            type="text"
            value={draft.name}
            maxLength={MAX_NAME}
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
            className={`${field} mt-1 w-full`}
            aria-describedby={`${uid}-name`}
          />
          <span id={`${uid}-name`} className="mt-1 block text-xs font-normal text-zinc-500 dark:text-zinc-400">
            {t("appearance.nameHelp", { max: MAX_NAME })}
          </span>
        </label>
        <fieldset>
          <legend className="text-sm font-medium">{t("appearance.base")}</legend>
          <div className="mt-1 grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("appearance.base")}>
            {(["light", "dark"] as const).map((b) => (
              <button
                key={b}
                type="button"
                role="radio"
                aria-checked={draft.base === b}
                onClick={() => setDraft((d) => ({ ...d, base: b }))}
                className={`min-h-11 rounded-xl px-3 text-sm font-medium ring-1 ${focusRing} ${draft.base === b ? "bg-accent/10 text-accent-fg ring-2 ring-accent" : "ring-zinc-200 dark:ring-zinc-700"}`}
              >
                {t(`appearance.base.${b}`)}
              </button>
            ))}
          </div>
        </fieldset>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {THEME_TOKENS.map((k) => (
          <div key={k} className="flex items-center gap-2">
            <input
              type="color"
              value={draft.colors[k]}
              onChange={(e) => setColor(k, e.target.value)}
              aria-label={tokenName(k)}
              className={`size-11 shrink-0 cursor-pointer rounded-lg border-0 bg-transparent p-0 ${focusRing}`}
            />
            <label className="min-w-0 flex-1 text-sm">
              <span className="block font-medium">{tokenName(k)}</span>
              <input
                type="text"
                value={draft.colors[k]}
                maxLength={7}
                spellCheck={false}
                dir="ltr"
                onChange={(e) => setColor(k, e.target.value.trim())}
                aria-invalid={!/^#[0-9a-f]{6}$/i.test(draft.colors[k])}
                className={`${field} w-full font-mono`}
              />
            </label>
          </div>
        ))}
      </div>

      <label className="block">
        <span className="flex items-baseline justify-between text-sm font-medium">
          {t("appearance.radius")}
          <span className="text-accent-fg tabular-nums">{draft.radius}px</span>
        </span>
        <input
          type="range"
          min={0}
          max={24}
          step={1}
          value={draft.radius}
          onChange={(e) => setDraft((d) => ({ ...d, radius: Number(e.target.value) }))}
          className={`h-11 w-full accent-(--accent) ${focusRing}`}
          aria-valuetext={`${draft.radius}px`}
        />
      </label>

      <div aria-live="polite" role="status" className="space-y-1 text-sm" data-testid="contrast">
        {errors.length === 0 && warnings.length === 0 && (
          <p className="text-emerald-700 dark:text-emerald-300">{t("appearance.contrastOk")}</p>
        )}
        {errors.map((i) => (
          <p key={`e-${i.fg}-${i.bg}`} className="text-red-700 dark:text-red-300">
            {t("appearance.contrastError")} {issueText(i)}
          </p>
        ))}
        {warnings.map((i) => (
          <p key={`w-${i.fg}-${i.bg}`} className="text-amber-700 dark:text-amber-300">
            {t("appearance.contrastWarn")} {issueText(i)}
          </p>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={primary}
          disabled={!draftOk || errors.length > 0}
          onClick={() => valid && apply(valid)}
        >
          {t("appearance.apply")}
        </button>
        <button type="button" className={btn} disabled={!draftOk || errors.length > 0} onClick={savePreset}>
          {t("appearance.savePreset")}
        </button>
        <button type="button" className={btn} onClick={() => void copy(serializeTheme(draft))} disabled={!draftOk}>
          {t("appearance.exportOne")}
        </button>
        <button
          type="button"
          className={btn}
          onClick={() => {
            resetCustomTheme();
            setDraft(START);
            setSay({ error: false, text: t("appearance.resetDone") });
          }}
        >
          {t("appearance.reset")}
        </button>
      </div>

      <section aria-labelledby={`${uid}-presets`}>
        <h4 id={`${uid}-presets`} className="text-sm font-semibold">
          {t("appearance.presets", { count: presets.length, max: MAX_PRESETS })}
        </h4>
        {presets.length === 0 ? (
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">{t("appearance.noPresets")}</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {presets.map((p) => (
              <li
                key={p.name}
                className="flex flex-wrap items-center gap-2 rounded-xl p-2 ring-1 ring-zinc-200 dark:ring-zinc-700"
              >
                <span className="flex shrink-0 gap-0.5" aria-hidden="true">
                  {(["bg", "surface", "accent", "text"] as const).map((k) => (
                    <span
                      key={k}
                      className="size-4 rounded-full ring-1 ring-black/10"
                      style={{ background: p.colors[k] }}
                    />
                  ))}
                </span>
                {/* name is plain text, never HTML */}
                <span className="min-w-0 flex-1 truncate text-sm font-medium" dir="auto">
                  {p.name}
                </span>
                <button type="button" className={btn} onClick={() => (setDraft(p), apply(p))}>
                  {t("appearance.use")}
                </button>
                <button
                  type="button"
                  className={btn}
                  onClick={() => removePreset(p.name)}
                  aria-label={t("appearance.removeNamed", { name: p.name })}
                >
                  {t("appearance.remove")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2" aria-labelledby={`${uid}-xfer`}>
        <h4 id={`${uid}-xfer`} className="text-sm font-semibold">
          {t("appearance.transfer")}
        </h4>
        <label className="block text-sm">
          <span className="sr-only">{t("appearance.importBox")}</span>
          <textarea
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder={t("appearance.importBox")}
            rows={4}
            spellCheck={false}
            dir="ltr"
            className={`${field} w-full py-2 font-mono text-xs`}
            data-testid="import-box"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btn} onClick={() => doImport(importText)} disabled={!importText}>
            {t("appearance.importBtn")}
          </button>
          <button type="button" className={btn} onClick={() => fileRef.current?.click()}>
            {t("appearance.importFile")}
          </button>
          <button
            type="button"
            className={btn}
            disabled={presets.length === 0}
            onClick={() => void copy(exportThemes(presets))}
          >
            {t("appearance.exportAll")}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="sr-only"
            tabIndex={-1}
            aria-label={t("appearance.importFile")}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (fileRef.current) fileRef.current.value = "";
              if (!f) return;
              if (f.size > MAX_IMPORT_BYTES)
                return setSay({
                  error: true,
                  text: t("appearance.import.too_large", { max: MAX_IMPORT_BYTES / 1024 }),
                });
              doImport(await f.text());
            }}
          />
        </div>
      </section>

      <p
        role={say?.error ? "alert" : "status"}
        aria-live="polite"
        className={`min-h-5 text-sm ${say?.error ? "text-red-700 dark:text-red-300" : "text-emerald-700 dark:text-emerald-300"}`}
        data-testid="say"
      >
        {say?.text}
      </p>
    </div>
  );
}
