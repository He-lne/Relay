import { useState } from "react";
import {
  decodeShareCode,
  EMPTY_LOOK,
  encodeShareCode,
  FRAMES,
  LAYOUTS,
  LINK_LABEL_MAX,
  LINKS_MAX,
  cleanLinkUrl,
  NAME_FONTS,
  NAME_FX,
  SHAPES,
  isDefaultLook,
  type Look,
} from "../../../shared/profileLook";
import { useDynamicT } from "../../i18n";
import { inputClass } from "./settingsShared";

/** Hand-made one-tap looks. Each is a complete Look (links are never part of a preset). */
const PRESETS: { id: string; look: Partial<Look> }[] = [
  { id: "classic", look: {} },
  {
    id: "neon",
    look: {
      font: "round",
      color: { kind: "gradient", colors: ["#22d3ee", "#d946ef"] },
      fx: "glow",
      frame: "neon",
      shape: "squircle",
      card: "#0b1020",
    },
  },
  {
    id: "gold",
    look: {
      font: "serif",
      color: { kind: "gradient", colors: ["#fde047", "#d97706"] },
      fx: "shimmer",
      frame: "gold",
      layout: "centered",
      card: "#1c1917",
    },
  },
  {
    id: "pastel",
    look: {
      font: "round",
      color: { kind: "gradient", colors: ["#f9a8d4", "#a5b4fc"] },
      frame: "ring",
      shape: "rounded",
      card: "#fdf4ff",
    },
  },
  {
    id: "terminal",
    look: {
      font: "mono",
      color: { kind: "solid", color: "#4ade80" },
      fx: "glow",
      frame: "dashed",
      shape: "hex",
      layout: "compact",
      card: "#04120a",
    },
  },
  {
    id: "royal",
    look: {
      font: "serif",
      color: { kind: "gradient", colors: ["#c4b5fd", "#6366f1"] },
      frame: "double",
      layout: "wide",
      card: "#14102b",
    },
  },
];

const hexOr = (v: string, fb: string) => (/^#[0-9a-f]{6}$/i.test(v) ? v : fb);

function Chips<T extends string>({
  label,
  value,
  options,
  onChange,
  tx,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
  tx: (v: T) => string;
}) {
  return (
    <div role="group" aria-label={label}>
      <span className="mb-1.5 block text-sm font-medium">{label}</span>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <button
            key={o}
            type="button"
            aria-pressed={value === o}
            onClick={() => onChange(o)}
            className={`min-h-11 min-w-11 rounded-xl px-3 text-sm font-medium ring-1 transition active:scale-95 ${
              value === o
                ? "bg-accent/15 text-accent-fg ring-2 ring-accent"
                : "ring-zinc-200 hover:bg-zinc-100 dark:ring-zinc-700 dark:hover:bg-zinc-800"
            }`}
          >
            {tx(o)}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * The profile look controls: quick presets up front, everything else behind "More options".
 * Pure controlled component; the parent holds the draft and the live preview.
 */
export default function LookEditor({
  look,
  onChange,
  banner,
  accent,
  onImport,
}: {
  look: Look;
  onChange: (l: Look) => void;
  banner: string | null;
  accent: string | null;
  onImport: (v: { banner: string | null; accent: string | null; look: Look }) => void;
}) {
  const t = useDynamicT();
  const [more, setMore] = useState(false);
  const [code, setCode] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (p: Partial<Look>) => onChange({ ...look, ...p });
  const c = look.color;
  const c1 = c.kind === "solid" ? c.color : c.kind === "gradient" ? c.colors[0]! : "#6366f1";
  const c2 = c.kind === "gradient" ? c.colors[1]! : "#d946ef";

  async function copy() {
    const text = encodeShareCode({ banner, accent, look });
    try {
      await navigator.clipboard.writeText(text);
      setNote({ ok: true, text: t("look.share.copied") });
    } catch {
      setCode(text);
      setNote(null);
    }
  }
  function apply() {
    const r = decodeShareCode(code);
    if (!r) return setNote({ ok: false, text: t("look.share.bad") });
    onImport({ ...r, look: { ...r.look, links: look.links } });
    setCode("");
    setNote({ ok: true, text: t("look.share.applied") });
  }

  return (
    <fieldset className="space-y-4 rounded-2xl bg-zinc-50 p-4 dark:bg-zinc-800/60">
      <legend className="px-1 text-sm font-semibold">{t("look.title")}</legend>
      <p className="text-xs text-muted">{t("look.hint")}</p>

      <div role="group" aria-label={t("look.presets")}>
        <span className="mb-1.5 block text-sm font-medium">{t("look.presets")}</span>
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onChange({ ...EMPTY_LOOK, ...p.look, links: look.links })}
              className="min-h-11 min-w-11 rounded-xl bg-white px-3 text-sm font-medium ring-1 ring-zinc-200 transition hover:ring-accent active:scale-95 dark:bg-zinc-900 dark:ring-zinc-700"
            >
              {t(`look.preset.${p.id}`)}
            </button>
          ))}
        </div>
      </div>

      <Chips
        label={t("look.frame")}
        value={look.frame}
        options={FRAMES}
        onChange={(frame) => set({ frame })}
        tx={(v) => t(`look.frame.${v}`)}
      />
      <Chips
        label={t("look.shape")}
        value={look.shape}
        options={SHAPES}
        onChange={(shape) => set({ shape })}
        tx={(v) => t(`look.shape.${v}`)}
      />

      <button
        type="button"
        aria-expanded={more}
        onClick={() => setMore(!more)}
        className="min-h-11 rounded-xl px-3 text-sm font-medium text-accent-fg ring-1 ring-accent/30 hover:bg-accent/10"
      >
        {more ? t("look.less") : t("look.more")}
      </button>

      {more && (
        <div className="space-y-4">
          <Chips
            label={t("look.font")}
            value={look.font}
            options={NAME_FONTS}
            onChange={(font) => set({ font })}
            tx={(v) => t(`look.font.${v}`)}
          />
          <Chips
            label={t("look.color")}
            value={c.kind}
            options={["none", "solid", "gradient"] as const}
            tx={(v) => t(`look.color.${v}`)}
            onChange={(k) =>
              set({
                color:
                  k === "none"
                    ? { kind: "none" }
                    : k === "solid"
                      ? { kind: "solid", color: hexOr(c1, "#6366f1") }
                      : { kind: "gradient", colors: [hexOr(c1, "#6366f1"), hexOr(c2, "#d946ef")] },
              })
            }
          />
          {c.kind !== "none" && (
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="color"
                  aria-label={t("look.color.a")}
                  value={hexOr(c1, "#6366f1")}
                  onChange={(e) =>
                    set({
                      color:
                        c.kind === "solid"
                          ? { kind: "solid", color: e.target.value }
                          : { kind: "gradient", colors: [e.target.value, hexOr(c2, "#d946ef")] },
                    })
                  }
                  className="size-11 cursor-pointer rounded-xl border border-zinc-200 bg-transparent p-1 dark:border-zinc-700"
                />
                {t("look.color.a")}
              </label>
              {c.kind === "gradient" && (
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="color"
                    aria-label={t("look.color.b")}
                    value={hexOr(c2, "#d946ef")}
                    onChange={(e) =>
                      set({ color: { kind: "gradient", colors: [hexOr(c1, "#6366f1"), e.target.value] } })
                    }
                    className="size-11 cursor-pointer rounded-xl border border-zinc-200 bg-transparent p-1 dark:border-zinc-700"
                  />
                  {t("look.color.b")}
                </label>
              )}
            </div>
          )}
          <Chips
            label={t("look.fx")}
            value={look.fx}
            options={NAME_FX}
            onChange={(fx) => set({ fx })}
            tx={(v) => t(`look.fx.${v}`)}
          />
          <Chips
            label={t("look.layout")}
            value={look.layout}
            options={LAYOUTS}
            onChange={(layout) => set({ layout })}
            tx={(v) => t(`look.layout.${v}`)}
          />

          <div>
            <span className="mb-1.5 block text-sm font-medium">{t("look.card")}</span>
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label={t("look.card")}
                value={hexOr(look.card ?? "", "#18181b")}
                onChange={(e) => set({ card: e.target.value })}
                className="size-11 cursor-pointer rounded-xl border border-zinc-200 bg-transparent p-1 dark:border-zinc-700"
              />
              {look.card && (
                <button
                  type="button"
                  onClick={() => set({ card: null })}
                  className="min-h-11 rounded-xl px-3 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  {t("look.card.auto")}
                </button>
              )}
            </div>
          </div>

          <div>
            <span className="mb-1 block text-sm font-medium">{t("look.links")}</span>
            <p className="mb-2 text-xs text-muted">{t("look.links.hint")}</p>
            <ul className="space-y-2">
              {look.links.map((l, i) => (
                <li key={i} className="flex gap-2">
                  <input
                    className={`${inputClass} w-1/3`}
                    aria-label={t("look.link.label")}
                    value={l.label}
                    maxLength={LINK_LABEL_MAX}
                    onChange={(e) =>
                      set({ links: look.links.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })
                    }
                  />
                  <input
                    className={inputClass}
                    dir="ltr"
                    aria-label={t("look.link.url")}
                    aria-invalid={l.url !== "" && !cleanLinkUrl(l.url) ? true : undefined}
                    value={l.url}
                    onChange={(e) =>
                      set({ links: look.links.map((x, j) => (j === i ? { ...x, url: e.target.value.trim() } : x)) })
                    }
                    placeholder={t("look.link.url")}
                  />
                  <button
                    type="button"
                    aria-label={t("look.link.remove")}
                    onClick={() => set({ links: look.links.filter((_, j) => j !== i) })}
                    className="min-h-11 min-w-11 rounded-xl hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
            {look.links.length < LINKS_MAX && (
              <button
                type="button"
                onClick={() => set({ links: [...look.links, { label: "", url: "" }] })}
                className="mt-2 min-h-11 rounded-xl px-3 text-sm font-medium text-accent-fg ring-1 ring-accent/30 hover:bg-accent/10"
              >
                {t("look.link.add")}
              </button>
            )}
          </div>

          <div className="space-y-2">
            <span className="block text-sm font-medium">{t("look.share")}</span>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={copy}
                className="min-h-11 rounded-xl px-3 text-sm font-medium ring-1 ring-zinc-300 hover:bg-zinc-100 dark:ring-zinc-600 dark:hover:bg-zinc-800"
              >
                {t("look.share.export")}
              </button>
            </div>
            <div className="flex gap-2">
              <input
                className={inputClass}
                dir="ltr"
                spellCheck={false}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                aria-label={t("look.share.paste")}
                placeholder={t("look.share.paste")}
              />
              <button
                type="button"
                onClick={apply}
                disabled={!code.trim()}
                className="min-h-11 rounded-xl px-3 text-sm font-medium ring-1 ring-accent/40 hover:bg-accent/10 disabled:opacity-50"
              >
                {t("look.share.apply")}
              </button>
            </div>
            {note && (
              <p role="status" className={`text-xs ${note.ok ? "text-muted" : "text-red-700 dark:text-red-300"}`}>
                {note.text}
              </p>
            )}
          </div>
        </div>
      )}

      {!isDefaultLook(look) && (
        <button
          type="button"
          onClick={() => onChange(EMPTY_LOOK)}
          className="min-h-11 rounded-xl px-3 text-sm font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          {t("look.reset")}
        </button>
      )}
    </fieldset>
  );
}
