import { memo, useId } from "react";
import {
  helpKey,
  labelKey,
  type Rank,
  type Scope,
  type SettingDef,
  type SettingValue,
} from "../../../../shared/settings";
import { useDynamicT } from "../../../i18n";
import { Control } from "./Controls";
import { effectiveScope, scopeStates, type PlaceContext } from "./logic";

export interface RowProps {
  def: SettingDef;
  rank: Rank;
  place: PlaceContext;
  /** Chosen scope, or undefined for the first usable one. */
  scope: Scope | undefined;
  onScope: (scope: Scope) => void;
  /** Value shown: the layer's own, else what the setting resolves to. */
  value: SettingValue;
  /** Where `value` comes from; "default" when nobody changed it. */
  source: Scope | "default";
  /** True when the chosen scope itself holds a non-default value. */
  modified: boolean;
  onChange: (def: SettingDef, scope: Scope, value: SettingValue) => void;
  onReset: (def: SettingDef, scope: Scope) => void;
}

const BADGE = "rounded-full px-2 py-0.5 text-xs font-medium";

export const SettingRow = memo(function SettingRow(p: RowProps) {
  const { def } = p;
  const t = useDynamicT();
  const id = useId();
  const labelId = `${id}-l`;
  const helpId = `${id}-h`;
  const states = scopeStates(def, p.rank, p.place);
  const scope = effectiveScope(def, p.rank, p.place, p.scope);
  const locked = scope === null;
  const blockedReason = locked ? states.find((s) => s.reason)?.reason : undefined;
  const name = t(labelKey(def.key));

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      data-setting={def.key}
      className="flex flex-col gap-2 border-b border-zinc-100 py-3 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6 dark:border-zinc-800"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span id={labelId} className="text-sm font-medium">
            {name}
          </span>
          {def.dangerous && (
            <span className={`${BADGE} bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200`}>
              {t("settings.ui.dangerous")}
            </span>
          )}
          {p.modified && (
            <span className={`${BADGE} bg-accent/10 text-accent-fg dark:bg-accent/20`}>
              {t("settings.ui.modified")}
            </span>
          )}
        </div>
        <p id={helpId} className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
          {t(helpKey(def.key))}
        </p>
        {!p.modified && !locked && (
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400" data-testid="source">
            {p.source === "default"
              ? t("settings.ui.default")
              : t("settings.ui.inherited", { scope: t(`settings.scope.${p.source}`) })}
          </p>
        )}
        {locked && blockedReason && (
          <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300">{t(`settings.scope.${blockedReason}`)}</p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        {def.scopes.length > 1 && (
          <select
            aria-label={`${t("settings.ui.scope")}: ${name}`}
            value={scope ?? ""}
            onChange={(e) => p.onScope(e.target.value as Scope)}
            className="min-h-11 rounded-xl border border-zinc-200 bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:border-zinc-700 dark:bg-zinc-800"
          >
            {states.map((s) => (
              <option key={s.scope} value={s.scope} disabled={!s.enabled}>
                {t(`settings.scope.${s.scope}`)}
                {s.reason ? ` (${t(`settings.scope.${s.reason}`)})` : ""}
              </option>
            ))}
          </select>
        )}
        <Control
          def={def}
          value={p.value}
          disabled={locked}
          labelId={labelId}
          helpId={helpId}
          onChange={(v) => scope && p.onChange(def, scope, v)}
        />
        <button
          type="button"
          disabled={locked || !p.modified}
          onClick={() => scope && p.onReset(def, scope)}
          aria-label={t("settings.ui.resetOne", { name })}
          className="min-h-11 min-w-11 rounded-xl px-3 text-sm font-medium text-zinc-600 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:invisible dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          {t("settings.ui.reset")}
        </button>
      </div>
    </div>
  );
});
