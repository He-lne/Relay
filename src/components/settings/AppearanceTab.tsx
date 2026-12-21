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
import { CheckIcon, MonitorIcon, MoonIcon, SendIcon, SunIcon } from "../ui";
import { useSettingSaver, SectionTitle, Segmented, ToggleRow, StatusLine } from "./settingsShared";

export function AppearanceTab({ me, onMeUpdated }: { me: Me; onMeUpdated: (me: Me) => void }) {
  const { save, error } = useSettingSaver(me, onMeUpdated);
  const s = me.settings;
  const themes: [Theme, string, ReactNode][] = [
    ["system", "System", <MonitorIcon key="s" className="size-5" />],
    ["light", "Light", <SunIcon key="l" className="size-5" />],
    ["dark", "Dark", <MoonIcon key="d" className="size-5" />],
  ];

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <AppearancePreview me={me} />

      <section>
        <SectionTitle title="Theme" />
        <div className="mt-3 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Theme">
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
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <StylePicker
            label="Light style"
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
            label="Dark style"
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
        <SectionTitle
          title="App color"
          hint="Buttons, links, badges and highlights. Pick any color: text on it always stays readable."
        />
        <Swatches label="App color" value={s.accentColor} onPick={(c) => save({ accentColor: c })} />
        <CustomColor value={s.accentColor} onPick={(c) => save({ accentColor: c })} />
      </section>

      <section>
        <div className="flex items-end justify-between gap-3">
          <SectionTitle title="Your bubble" hint="Your messages. Your friends see this color too." />
          {s.bubbleColor !== s.accentColor && (
            <button
              onClick={() => save({ bubbleColor: s.accentColor })}
              className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-accent-fg hover:bg-accent/10"
            >
              Match app color
            </button>
          )}
        </div>
        <p className="mt-3 text-xs font-medium tracking-wide text-zinc-400 uppercase">Colors</p>
        <Swatches label="Bubble color" value={s.bubbleColor} onPick={(c) => save({ bubbleColor: c })} />
        <CustomColor value={s.bubbleColor} onPick={(c) => save({ bubbleColor: c })} />
        <p className="mt-4 text-xs font-medium tracking-wide text-zinc-400 uppercase">Gradients</p>
        <div className="mt-2 flex flex-wrap gap-2.5" role="radiogroup" aria-label="Bubble gradient">
          {(Object.keys(GRADIENTS) as GradientName[]).map((name) => {
            const look = bubbleLook(name);
            const selected = s.bubbleColor === name;
            return (
              <button
                key={name}
                role="radio"
                aria-checked={selected}
                aria-label={GRADIENTS[name].label}
                title={GRADIENTS[name].label}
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
            title="Show friends' bubble colors"
            description="See each friend's chosen color on their messages. Turn off to keep everyone's bubbles neutral."
            checked={s.showOthersBubbles}
            onChange={() => save({ showOthersBubbles: !s.showOthersBubbles })}
          />
        </div>
      </section>

      <section>
        <SectionTitle title="Chat wallpaper" />
        <div
          className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-5"
          role="radiogroup"
          aria-label="Chat wallpaper"
        >
          {(Object.entries(WALLPAPERS) as [Wallpaper, string][]).map(([name, label]) => (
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
              <span
                className={`text-xs ${s.wallpaper === name ? "font-semibold text-accent-fg" : "text-zinc-500 dark:text-zinc-400"}`}
              >
                {label}
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="space-y-4">
        <SectionTitle title="Shapes & motion" />
        <Segmented
          label="Profile pictures"
          value={s.avatarShape}
          options={[
            ["circle", "Circle"],
            ["rounded", "Rounded"],
            ["square", "Square"],
          ]}
          onPick={(v) => save({ avatarShape: v })}
        />
        <ToggleRow
          title="Animations"
          description="Message pop-ins, transitions and effects. Turn off for a calmer, faster feel."
          checked={s.animations}
          onChange={() => save({ animations: !s.animations })}
        />
      </section>

      {error && <StatusLine status={{ kind: "error", text: error }} />}
      <p className="text-xs text-zinc-500 dark:text-zinc-400">Your appearance syncs across all your devices.</p>
    </div>
  );
}

// ---------- Chats & text ----------

function StylePicker({
  label,
  options,
  value,
  swatches,
  onPick,
}: {
  label: string;
  options: Record<string, string>;
  value: string;
  swatches: Record<string, [string, string]>;
  onPick: (v: string) => void;
}) {
  return (
    <div>
      <p className="text-xs font-medium tracking-wide text-zinc-400 uppercase">{label}</p>
      <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
        {Object.entries(options).map(([id, name]) => (
          <button
            key={id}
            role="radio"
            aria-checked={value === id}
            onClick={() => onPick(id)}
            className={`flex items-center gap-2 rounded-full py-1 pe-3 ps-1 text-xs font-medium ring-1 transition ${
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
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}

function Swatches({ label, value, onPick }: { label: string; value: string; onPick: (c: ColorName) => void }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2.5" role="radiogroup" aria-label={label}>
      {(Object.entries(PALETTE) as [ColorName, (typeof PALETTE)[ColorName]][]).map(([name, c]) => (
        <button
          key={name}
          role="radio"
          aria-checked={value === name}
          aria-label={c.label}
          title={c.label}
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
        title="Pick a custom color"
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
          aria-label="Custom color"
        />
        {custom && <CheckIcon className="absolute inset-0 m-auto size-4" style={{ color: info.ink }} />}
      </label>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">Custom color</span>
        <span className="block font-mono text-xs text-zinc-500 uppercase dark:text-zinc-400">{draft}</span>
      </span>
      {!custom && (
        <button
          onClick={() => onPick(draft as AccentColor)}
          className="rounded-lg px-3 py-2 text-xs font-semibold text-accent-fg ring-1 ring-accent/30 hover:bg-accent/10"
        >
          Use
        </button>
      )}
    </div>
  );
}

/** A tiny chat showing exactly what the theme, colors, text and wallpaper look like, including a friend's bubble. */
export function AppearancePreview({ me }: { me: Me }) {
  const friend = bubbleLook("g-berry");
  const showFriend = me.settings.showOthersBubbles;
  return (
    <div
      className="overflow-hidden rounded-2xl ring-1 ring-zinc-200 dark:ring-zinc-800"
      aria-label="Preview"
      role="img"
    >
      <div className="flex items-center gap-2.5 border-b border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
        <span className="avatar-shape flex size-8 items-center justify-center bg-rose-500 text-xs font-semibold text-white">
          MA
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">Marinas</span>
          <span className="block text-xs text-accent-fg">Online</span>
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
            I picked the Berry gradient 💜
          </span>
        </div>
        <div className="group-gap flex flex-col items-end">
          <span className="msg-text bubble-fill bubble-shape join-br bubble-pad transition-colors">
            Love it! Mine's this one <span className="underline underline-offset-2">relay.app</span>
          </span>
          <span className="mt-0.5 me-1 flex items-center gap-1 text-[11px] text-zinc-400">
            9:41 <span className="text-accent-fg">✓✓</span>
          </span>
        </div>
      </div>
      <div className="flex items-center gap-2 border-t border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
        <span className="h-8 flex-1 rounded-full bg-zinc-100 px-3 text-xs leading-8 text-zinc-400 dark:bg-zinc-800">
          Message
        </span>
        <span className="flex size-8 items-center justify-center rounded-full bg-accent text-accent-ink">
          <SendIcon className="size-4" />
        </span>
      </div>
    </div>
  );
}

// ---------- Voice & video ----------
