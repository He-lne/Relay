import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  PRESETS,
  importValues,
  labelKey,
  sectionKey,
  type Scope,
  type SectionId,
  type SettingDef,
  type SettingValue,
} from "../../../../shared/settings";
import { bubbleLook, type BubbleStyle, type Me } from "../../../../shared/types";
import { formatList, useDynamicT, useLocale } from "../../../i18n";
import { settingsStore } from "../../../lib/settingsStore";
import { ConfirmDialog } from "../../Dialogs";
import { SearchIcon } from "../../ui";
import {
  applyImport,
  applyPresetOwn,
  downloadText,
  exportLayer,
  loadApp,
  resetEverythingOwn,
  resetSectionOwn,
  resetValue,
  writeValue,
} from "./actions";
import {
  countDefs,
  effectiveScope,
  isSensitive,
  layerOf,
  modifiedInSection,
  modifiedSet,
  rankOf,
  visibleGroups,
  type PlaceContext,
} from "./logic";
import { SettingRow } from "./SettingRow";
import { AppearanceTools } from "../AppearanceTools";

const NO_PLACE: PlaceContext = {};
const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const btn = `min-h-11 rounded-xl px-4 text-sm font-semibold ring-1 ring-zinc-200 transition hover:bg-zinc-50 disabled:opacity-40 dark:ring-zinc-700 dark:hover:bg-zinc-800 ${focusRing}`;
const selectCls = `min-h-11 rounded-xl border border-zinc-200 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-800 ${focusRing}`;

type Confirm =
  | { kind: "change"; def: SettingDef; scope: Scope; value: SettingValue }
  | { kind: "resetSection"; id: SectionId }
  | { kind: "resetAll" }
  | { kind: "import"; scope: Scope; values: Record<string, SettingValue>; names: string[] };
type Say = { error: boolean; text: string } | null;

/** Every registry option on one page: search, filters, per-scope editing, reset, presets, export and import. */
export default function AllSettingsPage({ me, place = NO_PLACE }: { me: Me; place?: PlaceContext }) {
  const t = useDynamicT();
  const { locale } = useLocale();
  const store = settingsStore();
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const rank = rankOf(me);
  const [query, setQuery] = useState("");
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const [scopes, setScopes] = useState<Record<string, Scope>>({});
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [say, setSay] = useState<Say>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [preset, setPreset] = useState("");
  const [xferScope, setXferScope] = useState<Scope>("user");
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void loadApp();
    void settingsStore()
      .refresh()
      .catch(() => {});
  }, []);

  const resolved = useMemo(() => store.resolved(place), [store, snap, place]); // eslint-disable-line react-hooks/exhaustive-deps
  const modified = useMemo(() => modifiedSet(snap), [snap]);
  const groups = useMemo(
    () => visibleGroups(query, modifiedOnly, modified, t),
    [query, modifiedOnly, modified, t, locale],
  ); // eslint-disable-line react-hooks/exhaustive-deps
  const total = countDefs(groups);

  const fail = (reason: string) =>
    setSay({
      error: true,
      text: t("settings.ui.saveFailed", {
        reason: t(`settings.err.${reason}`) === `settings.err.${reason}` ? reason : t(`settings.err.${reason}`),
      }),
    });

  const commit = useCallback(
    async (def: SettingDef, scope: Scope, value: SettingValue) => {
      const r = await writeValue(def.key, scope, value, place);
      setSay(r.ok ? { error: false, text: t("settings.ui.saved") } : null);
      if (!r.ok) fail(r.reason);
    },
    [place, t], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const onChange = useCallback(
    (def: SettingDef, scope: Scope, value: SettingValue) => {
      if (isSensitive(def)) setConfirm({ kind: "change", def, scope, value });
      else void commit(def, scope, value);
    },
    [commit],
  );

  const onReset = useCallback(
    async (def: SettingDef, scope: Scope) => {
      if (isSensitive(def)) return setConfirm({ kind: "change", def, scope, value: def.default });
      const r = await resetValue(def.key, scope, place);
      setSay(r.ok ? { error: false, text: t("settings.ui.saved") } : null);
      if (!r.ok) fail(r.reason);
    },
    [place, t], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const onScope = useCallback((key: string) => (scope: Scope) => setScopes((s) => ({ ...s, [key]: scope })), []);

  function doExport() {
    const { text, count } = exportLayer(xferScope, place);
    downloadText(`relay-settings-${xferScope}.json`, text);
    setSay({ error: false, text: t("settings.ui.exportDone", { count }) });
  }

  async function doImport(file: File | undefined) {
    if (!file) return;
    setProblems([]);
    const res = importValues(await file.text(), xferScope, rank);
    if (fileRef.current) fileRef.current.value = "";
    if (!res.ok) {
      setProblems(res.errors.slice(0, 5).map((e) => (e.key ? `${e.key}: ${e.reason}` : e.reason)));
      setSay({ error: true, text: t("settings.ui.importFailed") });
      return;
    }
    if (res.dangerous.length) {
      const names = res.dangerous.map((k) => t(labelKey(k)));
      setConfirm({ kind: "import", scope: xferScope, values: res.values, names });
    } else await finishImport(xferScope, res.values);
  }

  async function finishImport(scope: Scope, values: Record<string, SettingValue>) {
    const r = await applyImport(scope, values, place);
    if (r.ok) setSay({ error: false, text: t("settings.ui.importDone", { count: Object.keys(values).length }) });
    else fail(r.reason);
  }

  function jump(id: string) {
    const el = document.getElementById(`all-${id}`);
    el?.scrollIntoView({ block: "start" });
    el?.focus();
  }

  function renderConfirm() {
    if (!confirm) return null;
    const close = () => setConfirm(null);
    if (confirm.kind === "change") {
      const { def, scope, value } = confirm;
      return (
        <ConfirmDialog
          title={t("settings.ui.dangerTitle")}
          message={t("settings.ui.dangerBody", { name: t(labelKey(def.key)) })}
          confirmLabel={t("settings.ui.dangerConfirm")}
          danger
          onConfirm={() => commit(def, scope, value)}
          onClose={close}
        />
      );
    }
    if (confirm.kind === "resetSection")
      return (
        <ConfirmDialog
          title={t("settings.ui.resetSectionName", { name: t(sectionKey(confirm.id)) })}
          message={t("settings.ui.resetAllBody")}
          confirmLabel={t("settings.ui.resetSection")}
          danger
          onConfirm={() => {
            resetSectionOwn(confirm.id);
            setSay({ error: false, text: t("settings.ui.sectionReset") });
          }}
          onClose={close}
        />
      );
    if (confirm.kind === "resetAll")
      return (
        <ConfirmDialog
          title={t("settings.ui.resetAllTitle")}
          message={t("settings.ui.resetAllBody")}
          confirmLabel={t("settings.ui.resetAll")}
          danger
          onConfirm={() => {
            resetEverythingOwn();
            setSay({ error: false, text: t("settings.ui.resetAllDone") });
          }}
          onClose={close}
        />
      );
    return (
      <ConfirmDialog
        title={t("settings.ui.importTitle")}
        message={t("settings.ui.importBody", { names: formatList(confirm.names) })}
        confirmLabel={t("settings.ui.importConfirm")}
        danger
        onConfirm={() => finishImport(confirm.scope, confirm.values)}
        onClose={close}
      />
    );
  }

  const transferScopes: Scope[] = rank === "owner" ? ["user", "device", "app"] : ["user", "device"];

  return (
    <div className="space-y-5" data-testid="all-settings">
      <Preview resolved={resolved} />

      <div className="sticky top-0 z-10 -mx-4 space-y-3 bg-white/95 px-4 pt-1 pb-3 backdrop-blur md:-mx-8 md:px-8 dark:bg-zinc-900/95">
        <div className="relative">
          <label htmlFor="all-search" className="sr-only">
            {t("settings.ui.search")}
          </label>
          <SearchIcon className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-zinc-400" />
          <input
            id="all-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("settings.ui.searchPlaceholder")}
            autoComplete="off"
            className={`min-h-11 w-full rounded-xl border border-zinc-200 bg-white ps-9 pe-3 text-sm dark:border-zinc-700 dark:bg-zinc-800 ${focusRing}`}
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={modifiedOnly}
              onChange={(e) => setModifiedOnly(e.target.checked)}
              className={`size-5 accent-(--accent) ${focusRing}`}
            />
            {t("settings.ui.modifiedOnly")}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <span className="sr-only">{t("settings.ui.jump")}</span>
            <select
              value=""
              onChange={(e) => e.target.value && jump(e.target.value)}
              className={selectCls}
              aria-label={t("settings.ui.jump")}
            >
              <option value="">{t("settings.ui.jumpPlaceholder")}</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {t(sectionKey(g.id))}
                </option>
              ))}
            </select>
          </label>
          <p role="status" aria-live="polite" className="text-xs text-zinc-500 dark:text-zinc-400" data-testid="count">
            {t("settings.ui.results", { count: total })}
          </p>
        </div>
      </div>

      <details className="rounded-2xl border border-zinc-200 p-3 dark:border-zinc-800">
        <summary className={`flex min-h-11 cursor-pointer items-center text-sm font-semibold ${focusRing}`}>
          {t("settings.ui.transfer")} · {t("settings.ui.presets")}
        </summary>
        <div className="mt-3 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="all-preset">
              {t("settings.ui.presetPick")}
            </label>
            <select id="all-preset" value={preset} onChange={(e) => setPreset(e.target.value)} className={selectCls}>
              <option value="">{t("settings.ui.presetPick")}</option>
              {PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {t(p.labelKey)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={btn}
              onClick={() => {
                if (!preset) return setSay({ error: true, text: t("settings.ui.presetNone") });
                applyPresetOwn(preset);
                setSay({ error: false, text: t("settings.ui.presetApplied") });
              }}
            >
              {t("settings.ui.presetApply")}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="all-xfer">
              {t("settings.ui.exportScope")}
            </label>
            <select
              id="all-xfer"
              value={xferScope}
              onChange={(e) => setXferScope(e.target.value as Scope)}
              className={selectCls}
            >
              {transferScopes.map((s) => (
                <option key={s} value={s}>
                  {t(`settings.scope.${s}`)}
                </option>
              ))}
            </select>
            <button type="button" className={btn} onClick={doExport}>
              {t("settings.ui.export")}
            </button>
            <button type="button" className={btn} onClick={() => fileRef.current?.click()}>
              {t("settings.ui.import")}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              tabIndex={-1}
              aria-label={t("settings.ui.import")}
              data-testid="import-file"
              onChange={(e) => void doImport(e.target.files?.[0])}
            />
          </div>
          <div>
            <button
              type="button"
              className={`${btn} text-red-600 dark:text-red-400`}
              onClick={() => setConfirm({ kind: "resetAll" })}
            >
              {t("settings.ui.resetAll")}
            </button>
          </div>
        </div>
      </details>

      <div role="status" aria-live="polite" className="min-h-5 text-sm" data-testid="say">
        {say && (
          <span className={say.error ? "text-red-600 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400"}>
            {say.text}
          </span>
        )}
      </div>
      {problems.length > 0 && (
        <ul role="alert" className="list-disc ps-5 text-sm text-red-600 dark:text-red-400">
          {problems.map((p) => (
            <li key={p}>
              <bdi>{p}</bdi>
            </li>
          ))}
        </ul>
      )}

      {total === 0 && (
        <p className="py-10 text-center text-sm text-zinc-500 dark:text-zinc-400">
          {modifiedOnly && !query ? t("settings.ui.noModified") : t("settings.ui.noResults")}
        </p>
      )}

      {groups.map((g) => (
        <section key={g.id} aria-labelledby={`all-${g.id}`}>
          <div className="flex items-center justify-between gap-3">
            <h4 id={`all-${g.id}`} tabIndex={-1} className={`text-base font-semibold ${focusRing}`}>
              {t(sectionKey(g.id))}
            </h4>
            {g.id !== "app" && (
              <button
                type="button"
                disabled={modifiedInSection(g.id, modified) === 0}
                onClick={() => setConfirm({ kind: "resetSection", id: g.id })}
                aria-label={t("settings.ui.resetSectionName", { name: t(sectionKey(g.id)) })}
                className={`min-h-11 rounded-xl px-3 text-sm font-medium text-zinc-600 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-300 dark:hover:bg-zinc-800 ${focusRing}`}
              >
                {t("settings.ui.resetSection")}
              </button>
            )}
          </div>
          <div className="mt-1">
            {g.defs.map((def) => {
              const chosen = scopes[def.key];
              const scope = effectiveScope(def, rank, place, chosen);
              const own = scope ? layerOf(snap, scope, place)[def.key] : undefined;
              const r = resolved[def.key];
              const value = (own ?? r.value) as SettingValue;
              return (
                <SettingRow
                  key={def.key}
                  def={def}
                  rank={rank}
                  place={place}
                  scope={chosen}
                  onScope={onScope(def.key)}
                  value={value}
                  source={own !== undefined ? (scope as Scope) : r.source}
                  modified={own !== undefined && JSON.stringify(own) !== JSON.stringify(def.default)}
                  onChange={onChange}
                  onReset={onReset}
                />
              );
            })}
          </div>
        </section>
      ))}
      <AppearanceTools />
      {renderConfirm()}
    </div>
  );
}

/** Shows the effective look of two bubbles so size, color and roundness changes are visible while you move a control. */
function Preview({ resolved }: { resolved: ReturnType<ReturnType<typeof settingsStore>["resolved"]> }) {
  const t = useDynamicT();
  const look = bubbleLook(String(resolved.bubbleColor?.value ?? "indigo") as BubbleStyle);
  const size = Number(resolved.messageSize?.value ?? 15);
  const radius = Number(resolved.bubbleRadius?.value ?? 18);
  const base = { fontSize: size, borderRadius: radius } as const;
  return (
    <figure
      className="space-y-2 rounded-2xl bg-zinc-50 p-4 dark:bg-zinc-800/60"
      aria-label={t("settings.ui.preview")}
      data-testid="preview"
    >
      <div
        className="max-w-[80%] bg-white px-3 py-2 text-zinc-900 shadow-sm dark:bg-zinc-700 dark:text-zinc-50"
        style={base}
      >
        {t("settings.ui.previewOther")}
      </div>
      <div
        className="ms-auto max-w-[80%] px-3 py-2 shadow-sm"
        style={{ ...base, background: look.background, color: look.ink }}
      >
        {t("settings.ui.previewMine")}
      </div>
      <figcaption className="text-xs text-zinc-500 dark:text-zinc-400">{t("settings.ui.preview")}</figcaption>
    </figure>
  );
}
