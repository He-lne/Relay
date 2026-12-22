import { useRef, useState, type ReactNode } from "react";
import {
  bubbleLook,
  colorInfo,
  DARK_THEMES,
  GRADIENTS,
  isHexColor,
  LIGHT_THEMES,
  PALETTE,
  WALLPAPERS,
  type AccentColor,
  type ColorName,
  type DarkTheme,
  type GradientName,
  type LightTheme,
  type Me,
  type Theme,
  type Wallpaper,
} from "../../../shared/types";
import { useDynamicT } from "../../i18n";
import { CheckIcon, MonitorIcon, MoonIcon, SendIcon, SunIcon } from "../ui";
import { AppearanceTools } from "./AppearanceTools";
import { LocalWallpaper } from "./LocalWallpaper";
import { useSettingSaver, SectionTitle, Segmented, ToggleRow, StatusLine } from "./settingsShared";

export function AppearanceTab({ me, onMeUpdated }: { me: Me; onMeUpdated: (me: Me) => void }) {
  const t = useDynamicT();
  const { save, error } = useSettingSaver(me, onMeUpdated);
  const s = me.settings;
  const themes: [Theme, string, ReactNode][] = [
    ["system", t("settings.theme.option.system"), <MonitorIcon key="s" className="size-5" />],
    ["light", t("settings.theme.option.light"), <SunIcon key="l" className="size-5" />],
    ["dark", t("settings.theme.option.dark"), <MoonIcon key="d" className="size-5" />],
  ];

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <AppearancePreview me={me} />

      <section>
        <SectionTitle title={t("settings.theme.label")} />
        <div className="mt-3 grid grid-cols-3 gap-2" role="radiogroup" aria-label={t("settings.theme.label")}>
          {themes.map(([value, label, icon]) => (
            <button
              key={value}
              role="radio"
              aria-checked={s.theme === value}
              onClick={() => save({ theme: value })}
              className={`flex flex-col items-center gap-1.5 rounded-xl px-3 py-3 text-sm font-medium ring-1 transition ${
                s.theme === value
                  ? "bg-accent/10 text-accent-fg ring-2 ring-accent"
                  : "ring-zinc-200 hover:bg-zinc-50 dark:ring-zinc-700 dark:hover:bg-zinc-800"
              }`}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
      </section>

      <section>
        <SectionTitle title={t("tab.app.color")} hint={t("tab.app.colorHint")} />
        <Swatches
          label={t("tab.app.color")}
          value={s.accentColor}
          onPick={(c) => save({ accentColor: c, bubbleColor: c })}
        />
        <CustomColor value={s.accentColor} onPick={(c) => save({ accentColor: c, bubbleColor: c })} />
      </section>

      <section>
        <SectionTitle title={t("settings.wallpaper.label")} />
        <div
          className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-5"
          role="radiogroup"
          aria-label={t("settings.wallpaper.label")}
        >
          {(Object.keys(WALLPAPERS) as Wallpaper[]).map((name) => (
            <button
              key={name}
              role="radio"
              aria-checked={s.wallpaper === name}
              onClick={() => save({ wallpaper: name })}
              className="group flex flex-col items-center gap-1.5"
            >
              <span
                className={`chat-wall wall-${name} relative flex h-16 w-full items-end justify-end overflow-hidden rounded-xl p-1.5 ring-1 transition group-hover:scale-[1.03] ${
                  s.wallpaper === name ? "ring-2 ring-accent" : "ring-zinc-200 dark:ring-zinc-700"
                }`}
              >
                <span className="bubble-fill h-2.5 w-7 rounded-full" />
                {s.wallpaper === name && (
                  <span className="absolute top-1.5 start-1.5 flex size-4 items-center justify-center rounded-full bg-accent text-accent-ink">
                    <CheckIcon className="size-3" />
                  </span>
                )}
              </span>
              <span className={`text-xs ${s.wallpaper === name ? "font-semibold text-accent-fg" : "text-muted"}`}>
                {t(`settings.wallpaper.option.${name}`)}
              </span>
            </button>
          ))}
        </div>
        <LocalWallpaper />
      </section>

      <details className="group rounded-2xl ring-1 ring-zinc-200 dark:ring-zinc-700">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-2xl px-4 py-3 text-sm font-semibold hover:bg-zinc-50 dark:hover:bg-zinc-800/60">
          <span>
            {t("appearance.more")}
            <span className="block text-xs font-normal text-muted">{t("appearance.moreHint")}</span>
          </span>
          <span aria-hidden="true" className="transition group-open:rotate-180">
            ⌄
          </span>
        </summary>
        <div className="space-y-8 px-4 pb-5 pt-2">
          <section>
            <SectionTitle title={t("settings.lightTheme.label")} />
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <StylePicker
                label={t("settings.lightTheme.label")}
                optionPrefix="settings.lightTheme.option"
                options={LIGHT_THEMES}
                value={s.lightTheme}
                swatches={{
                  classic: ["#ffffff", "#f4f4f5"],
                  cream: ["#fffdf8", "#f3ecdd"],
                  cool: ["#fbfdff", "#e7edf4"],
                  rose: ["#fffbfc", "#fbe4ea"],
                  mint: ["#fbfffd", "#dff3ea"],
                  lilac: ["#fdfcff", "#ece6fb"],
                  sky: ["#fbfeff", "#e0f1fc"],
                  sand: ["#fffefa", "#efe7d6"],
                  peach: ["#fffbf7", "#fbe7d6"],
                  fog: ["#fafafa", "#e6e6e6"],
                }}
                onPick={(v) => save({ lightTheme: v as LightTheme, theme: s.theme === "dark" ? "light" : s.theme })}
              />
              <StylePicker
                label={t("settings.darkTheme.label")}
                optionPrefix="settings.darkTheme.option"
                options={DARK_THEMES}
                value={s.darkTheme}
                swatches={{
                  classic: ["#18181b", "#09090b"],
                  dim: ["#1c2938", "#15202b"],
                  amoled: ["#050505", "#000000"],
                  midnight: ["#0d1428", "#070b1a"],
                  forest: ["#0f1d17", "#0a1410"],
                  wine: ["#221016", "#170a0f"],
                  ocean: ["#0b1e29", "#06141c"],
                  mocha: ["#1f1915", "#15110e"],
                  grape: ["#1b1328", "#120c1c"],
                  nordic: ["#2e3440", "#242933"],
                  slate: ["#111827", "#0b1120"],
                  plum: ["#241024", "#1a0b1a"],
                }}
                onPick={(v) => save({ darkTheme: v as DarkTheme, theme: s.theme === "light" ? "dark" : s.theme })}
              />
            </div>
          </section>
          <section>
            <div className="flex items-end justify-between gap-3">
              <SectionTitle title={t("tab.app.bubble")} hint={t("tab.app.bubbleHint")} />
              {s.bubbleColor !== s.accentColor && (
                <button
                  onClick={() => save({ bubbleColor: s.accentColor })}
                  className="min-h-11 shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-accent-fg hover:bg-accent/10"
                >
                  {t("tab.app.matchColor")}
                </button>
              )}
            </div>
            <p className="mt-3 text-xs font-medium tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
              {t("tab.app.colors")}
            </p>
            <Swatches
              label={t("settings.bubbleColor.label")}
              value={s.bubbleColor}
              onPick={(c) => save({ bubbleColor: c })}
            />
            <CustomColor value={s.bubbleColor} onPick={(c) => save({ bubbleColor: c })} />
            <p className="mt-4 text-xs font-medium tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
              {t("tab.app.gradients")}
            </p>
            <div className="mt-2 flex flex-wrap gap-2.5" role="radiogroup" aria-label={t("tab.app.gradientLabel")}>
              {(Object.keys(GRADIENTS) as GradientName[]).map((name) => {
                const look = bubbleLook(name);
                const selected = s.bubbleColor === name;
                return (
                  <button
                    key={name}
                    role="radio"
                    aria-checked={selected}
                    aria-label={t(`settings.color.${name}`)}
                    title={t(`settings.color.${name}`)}
                    onClick={() => save({ bubbleColor: name })}
                    className={`flex size-9 items-center justify-center rounded-full transition hover:scale-110 ${selected ? "ring-2 ring-offset-2 ring-offset-white dark:ring-offset-zinc-900" : ""}`}
                    style={{ background: look.background, ["--tw-ring-color" as string]: look.solid }}
                  >
                    {selected && <CheckIcon className="size-4" style={{ color: look.ink }} />}
                  </button>
                );
              })}
            </div>
            <div className="mt-5">
              <ToggleRow
                title={t("settings.showOthersBubbles.label")}
                description={t("tab.app.showOthersHelp")}
                checked={s.showOthersBubbles}
                onChange={() => save({ showOthersBubbles: !s.showOthersBubbles })}
              />
            </div>
          </section>

          <section className="space-y-4">
            <SectionTitle title={t("tab.app.shapes")} />
            <Segmented
              label={t("settings.avatarShape.label")}
              value={s.avatarShape}
              options={[
                ["circle", t("settings.avatarShape.option.circle")],
                ["rounded", t("settings.avatarShape.option.rounded")],
                ["square", t("settings.avatarShape.option.square")],
              ]}
              onPick={(v) => save({ avatarShape: v })}
            />
            <ToggleRow
              title={t("settings.animations.label")}
              description={t("tab.app.animationsHelp")}
              checked={s.animations}
              onChange={() => save({ animations: !s.animations })}
            />
          </section>
        </div>
      </details>

      <AppearanceTools />

      {error && <StatusLine status={{ kind: "error", text: error }} />}
      <p className="text-xs text-muted">{t("tab.app.sync")}</p>
    </div>
  );
}

// ---------- Chats & text ----------

function StylePicker({
  label,
  optionPrefix,
  options,
  value,
  swatches,
  onPick,
}: {
  label: string;
  optionPrefix: string;
  options: Record<string, string>;
  value: string;
  swatches: Record<string, [string, string]>;
  onPick: (v: string) => void;
}) {
  const t = useDynamicT();
  return (
    <div>
      <p className="text-xs font-medium tracking-wide text-zinc-500 uppercase dark:text-zinc-400">{label}</p>
      <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
        {Object.keys(options).map((id) => (
          <button
            key={id}
            role="radio"
            aria-checked={value === id}
            onClick={() => onPick(id)}
            className={`flex min-h-11 items-center gap-2 rounded-full py-1 pe-3 ps-1 text-xs font-medium ring-1 transition ${
              value === id
                ? "bg-accent/10 text-accent-fg ring-2 ring-accent"
                : "ring-zinc-200 hover:bg-zinc-50 dark:ring-zinc-700 dark:hover:bg-zinc-800"
            }`}
          >
            <span
              className="size-5 rounded-full ring-1 ring-black/10 dark:ring-white/15"
              style={{
                background: `linear-gradient(135deg, ${swatches[id]?.[0] ?? "#fff"} 50%, ${swatches[id]?.[1] ?? "#eee"} 50%)`,
              }}
            />
            {t(`${optionPrefix}.${id}`)}
          </button>
        ))}
      </div>
    </div>
  );
}

function Swatches({ label, value, onPick }: { label: string; value: string; onPick: (c: ColorName) => void }) {
  const t = useDynamicT();
  return (
    <div className="mt-2 flex flex-wrap gap-2.5" role="radiogroup" aria-label={label}>
      {(Object.entries(PALETTE) as [ColorName, (typeof PALETTE)[ColorName]][]).map(([name, c]) => (
        <button
          key={name}
          role="radio"
          aria-checked={value === name}
          aria-label={t(`settings.color.${name}`)}
          title={t(`settings.color.${name}`)}
          onClick={() => onPick(name)}
          className={`flex size-9 items-center justify-center rounded-full transition hover:scale-110 ${value === name ? "ring-2 ring-offset-2 ring-offset-white dark:ring-offset-zinc-900" : ""}`}
          style={{ backgroundColor: c.hex, ["--tw-ring-color" as string]: c.hex }}
        >
          {value === name && <CheckIcon className="size-4" style={{ color: c.ink }} />}
        </button>
      ))}
    </div>
  );
}

/** Any color at all, with a live picker. Readable text colors are worked out automatically. */
function CustomColor({ value, onPick }: { value: string; onPick: (c: AccentColor) => void }) {
  const t = useDynamicT();
  const custom = isHexColor(value);
  const [draft, setDraft] = useState<string>(custom ? value : "#6d28d9");
  const timer = useRef<number | undefined>(undefined);
  const info = colorInfo(draft as AccentColor);
  return (
    <div
      className={`mt-3 flex items-center gap-3 rounded-xl p-2 ring-1 ${custom ? "ring-2 ring-accent" : "ring-zinc-200 dark:ring-zinc-700"}`}
    >
      <label
        className="relative size-9 shrink-0 cursor-pointer overflow-hidden rounded-full ring-1 ring-black/10"
        style={{ background: draft }}
        title={t("tab.app.pickCustom")}
      >
        <input
          type="color"
          value={draft}
          onChange={(e) => {
            const v = e.target.value;
            setDraft(v);
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => onPick(v as AccentColor), 250);
          }}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
          aria-label={t("tab.app.custom")}
        />
        {custom && <CheckIcon className="absolute inset-0 m-auto size-4" style={{ color: info.ink }} />}
      </label>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{t("tab.app.custom")}</span>
        <span className="block font-mono text-xs text-zinc-500 uppercase dark:text-zinc-400">{draft}</span>
      </span>
      {!custom && (
        <button
          onClick={() => onPick(draft as AccentColor)}
          className="min-h-11 rounded-lg px-3 py-2 text-xs font-semibold text-accent-fg ring-1 ring-accent/30 hover:bg-accent/10"
        >
          {t("tab.app.use")}
        </button>
      )}
    </div>
  );
}

/** A tiny chat showing exactly what the theme, colors, text and wallpaper look like, including a friend's bubble. */
export function AppearancePreview({ me }: { me: Me }) {
  const t = useDynamicT();
  const friend = bubbleLook("g-berry");
  const showFriend = me.settings.showOthersBubbles;
  return (
    <div
      className="overflow-hidden rounded-2xl ring-1 ring-zinc-200 dark:ring-zinc-800"
      aria-label={t("tab.app.preview")}
      role="img"
    >
      <div className="flex items-center gap-2.5 border-b border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
        <span className="avatar-shape flex size-8 items-center justify-center bg-rose-500 text-xs font-semibold text-white">
          MA
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">Marinas</span>
          <span className="block text-xs text-accent-fg">{t("settings.presence.option.online")}</span>
        </span>
        <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-[11px] font-semibold text-accent-ink">
          2
        </span>
      </div>
      <div className={`chat-wall wall-${me.settings.wallpaper} px-3 py-3 transition-colors`}>
        <div className="flex">
          <span
            className={`msg-text bubble-shape join-bl bubble-pad ${showFriend ? "shadow-sm" : "bg-white shadow-sm ring-1 ring-zinc-900/5 dark:bg-zinc-800 dark:ring-white/5"}`}
            style={showFriend ? { background: friend.background, color: friend.ink } : undefined}
          >
            {t("tab.app.demoFriend")}
          </span>
        </div>
        <div className="group-gap flex flex-col items-end">
          <span className="msg-text bubble-fill bubble-shape join-br bubble-pad transition-colors">
            {t("tab.app.demoMine")} <span className="underline underline-offset-2">relay.app</span>
          </span>
          <span className="mt-0.5 me-1 flex items-center gap-1 text-[11px] text-muted">
            9:41 <span className="text-accent-fg">✓✓</span>
          </span>
        </div>
      </div>
      <div className="flex items-center gap-2 border-t border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
        <span className="h-8 flex-1 rounded-full bg-zinc-100 px-3 text-xs leading-8 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
          {t("tab.app.message")}
        </span>
        <span className="flex size-8 items-center justify-center rounded-full bg-accent text-accent-ink">
          <SendIcon className="size-4" />
        </span>
      </div>
    </div>
  );
}

// ---------- Voice & video ----------
