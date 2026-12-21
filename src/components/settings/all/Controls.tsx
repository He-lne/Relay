import {
  GRADIENTS,
  PALETTE,
  bubbleLook,
  colorInfo,
  isHexColor,
  type AccentColor,
  type BubbleStyle,
} from "../../../../shared/types";
import { optionKey, type SettingDef, type SettingValue } from "../../../../shared/settings";
import { formatNumber, useDynamicT } from "../../../i18n";
import { inputClass } from "../settingsShared";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const field = `${inputClass} min-h-11 ${focusRing}`;

export interface ControlProps {
  def: SettingDef;
  value: SettingValue;
  disabled: boolean;
  labelId: string;
  helpId: string;
  onChange: (v: SettingValue) => void;
}

/** The one control for a setting, picked by its type. All are labelled by the row's title and described by its help. */
export function Control(p: ControlProps) {
  const { def } = p;
  switch (def.type) {
    case "bool":
      return <Switch {...p} />;
    case "enum":
      return <EnumSelect {...p} options={def.options} />;
    case "number":
      return <NumberSlider {...p} />;
    case "string":
      return <TextField {...p} max={def.maxLength} />;
    case "color":
      return <ColorSelect {...p} />;
    case "list":
      return <ListField {...p} />;
  }
}

function Switch({ value, disabled, labelId, helpId, onChange }: ControlProps) {
  const on = value === true;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={labelId}
      aria-describedby={helpId}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`group flex h-11 w-14 shrink-0 items-center justify-center rounded-full disabled:opacity-40 ${focusRing}`}
    >
      <span
        className={`relative h-6 w-11 rounded-full transition-colors ${on ? "bg-accent" : "bg-zinc-300 dark:bg-zinc-700"}`}
      >
        <span
          className={`absolute start-0.5 top-0.5 size-5 rounded-full bg-white shadow transition-transform ${on ? "ltr:translate-x-5 rtl:-translate-x-5" : ""}`}
        />
      </span>
    </button>
  );
}

function EnumSelect({
  def,
  value,
  disabled,
  labelId,
  helpId,
  onChange,
  options,
}: ControlProps & { options: readonly string[] }) {
  const t = useDynamicT();
  return (
    <select
      aria-labelledby={labelId}
      aria-describedby={helpId}
      disabled={disabled}
      value={String(value)}
      onChange={(e) => onChange(e.target.value)}
      className={`${field} sm:w-56`}
    >
      {options.map((o) => (
        <option key={o} value={o}>
          {t(optionKey(def.key, o))}
        </option>
      ))}
    </select>
  );
}

function NumberSlider({ def, value, disabled, labelId, helpId, onChange }: ControlProps) {
  if (def.type !== "number") return null;
  const n = Number(value);
  const shown =
    def.unit === "percent"
      ? `${formatNumber(n)}%`
      : def.unit === "px"
        ? `${formatNumber(n)}px`
        : def.unit === "minutes"
          ? formatNumber(n, { style: "unit", unit: "minute" })
          : formatNumber(n);
  return (
    <div className="flex min-h-11 items-center gap-3 sm:w-64">
      <input
        type="range"
        min={def.min}
        max={def.max}
        step={def.step}
        value={n}
        disabled={disabled}
        aria-labelledby={labelId}
        aria-describedby={helpId}
        aria-valuetext={shown}
        onChange={(e) => onChange(Number(e.target.value))}
        className={`h-11 min-w-0 flex-1 accent-(--accent) ${focusRing}`}
      />
      <span className="w-14 shrink-0 text-end text-sm tabular-nums text-accent-fg" aria-hidden="true">
        {shown}
      </span>
    </div>
  );
}

function TextField({ value, disabled, labelId, helpId, onChange, max }: ControlProps & { max: number }) {
  return (
    <input
      type="text"
      maxLength={max}
      value={String(value)}
      disabled={disabled}
      aria-labelledby={labelId}
      aria-describedby={helpId}
      onChange={(e) => onChange(e.target.value)}
      className={`${field} sm:w-64`}
    />
  );
}

function ListField({ value, disabled, labelId, helpId, onChange }: ControlProps) {
  const items = Array.isArray(value) ? value : [];
  return (
    <input
      type="text"
      value={items.join(", ")}
      disabled={disabled}
      aria-labelledby={labelId}
      aria-describedby={helpId}
      onChange={(e) =>
        onChange(
          e.target.value
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
        )
      }
      className={`${field} sm:w-64`}
    />
  );
}

function swatch(def: SettingDef, v: string): string {
  if (def.type !== "color") return "transparent";
  return def.palette === "bubble" ? bubbleLook(v as BubbleStyle).background : colorInfo(v as AccentColor).hex;
}

function ColorSelect({ def, value, disabled, labelId, helpId, onChange }: ControlProps) {
  const t = useDynamicT();
  if (def.type !== "color") return null;
  const v = String(value);
  const names = [...Object.keys(PALETTE), ...(def.palette === "bubble" ? Object.keys(GRADIENTS) : [])];
  const custom = isHexColor(v) && !names.includes(v);
  return (
    <div className="flex items-center gap-3 sm:w-56">
      <span
        aria-hidden="true"
        className="size-6 shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/20"
        style={{ background: swatch(def, v) }}
      />
      <select
        aria-labelledby={labelId}
        aria-describedby={helpId}
        disabled={disabled}
        value={v}
        onChange={(e) => onChange(e.target.value)}
        className={`${field} min-w-0 flex-1`}
      >
        {custom && <option value={v}>{v}</option>}
        {names.map((n) => (
          <option key={n} value={n}>
            {t(`settings.color.${n}`)}
          </option>
        ))}
      </select>
    </div>
  );
}
