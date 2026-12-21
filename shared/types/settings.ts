import { type AccentColor, type BubbleStyle } from "./colors";

export type Theme = "system" | "light" | "dark";

/** Styles for each mode. "System" uses your light style by day and dark style by night. */
export const LIGHT_THEMES = {
  classic: "Classic",
  cream: "Cream",
  cool: "Cool",
  rose: "Rose",
  mint: "Mint",
  lilac: "Lilac",
  sky: "Sky",
  sand: "Sand",
  peach: "Peach",
  fog: "Fog",
} as const;

export const DARK_THEMES = {
  classic: "Classic",
  dim: "Dim",
  amoled: "AMOLED black",
  midnight: "Midnight",
  forest: "Forest",
  wine: "Wine",
  ocean: "Ocean",
  mocha: "Mocha",
  grape: "Grape",
  nordic: "Nordic",
  slate: "Slate",
  plum: "Plum",
} as const;

export type LightTheme = keyof typeof LIGHT_THEMES;

export type DarkTheme = keyof typeof DARK_THEMES;

export const WALLPAPERS = {
  plain: "Plain",
  dots: "Dots",
  grid: "Grid",
  hearts: "Hearts",
  stars: "Stars",
  waves: "Waves",
  confetti: "Confetti",
  aurora: "Aurora",
  sunset: "Sunset",
  ocean: "Ocean",
  forest: "Forest",
  lavender: "Lavender",
  rose: "Rose",
  peach: "Peach",
  mint: "Mint",
  galaxy: "Galaxy",
  sky: "Sky",
  cherry: "Cherry",
  sand: "Sand",
  bubbles: "Bubbles",
} as const;

export type Wallpaper = keyof typeof WALLPAPERS;

export type NoiseSuppression = "ai" | "standard" | "off";

/** Font choices use fonts already on the device (nothing is downloaded). */
export const FONTS = {
  system: { label: "System", stack: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
  rounded: {
    label: "Rounded",
    stack: 'ui-rounded, "SF Pro Rounded", Nunito, "Varela Round", "Arial Rounded MT Bold", system-ui, sans-serif',
  },
  serif: { label: "Serif", stack: 'ui-serif, "New York", Georgia, Cambria, "Times New Roman", serif' },
  mono: { label: "Mono", stack: 'ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, monospace' },
  humanist: { label: "Humanist", stack: '"Segoe UI", "Gill Sans", "Trebuchet MS", Candara, Optima, sans-serif' },
  playful: { label: "Playful", stack: '"Comic Neue", "Comic Sans MS", "Chalkboard SE", "Marker Felt", cursive' },
} as const;

export type FontName = keyof typeof FONTS;

export type Density = "compact" | "comfortable" | "spacious";

export type ChatWidth = "narrow" | "normal" | "wide";

export type AvatarShape = "circle" | "rounded" | "square";

export type TimeFormat = "auto" | "12h" | "24h";

/** Who can see when you were last online ("contacts" = people you have an accepted chat with). */
export type LastSeenVisibility = "contacts" | "nobody";

/** Discord-style: online, Do Not Disturb (no alerts or sounds), or invisible (appear offline). */
export type PresenceMode = "online" | "dnd" | "invisible";

export interface Settings {
  theme: Theme;
  lightTheme: LightTheme;
  darkTheme: DarkTheme;
  /** App color: buttons, links, badges, highlights. */
  accentColor: AccentColor;
  /** Your own message bubbles — also shown to the people you chat with. */
  bubbleColor: BubbleStyle;
  /** Show other people's chosen bubble colors on their messages (Instagram/TikTok-style). */
  showOthersBubbles: boolean;
  /** Background behind the messages. */
  wallpaper: Wallpaper;
  sounds: boolean;
  notifications: boolean;
  // Voice processing for calls and voice messages (Discord-style)
  noiseSuppression: NoiseSuppression;
  echoCancellation: boolean;
  autoGainControl: boolean;
  /** Silences the background between words. */
  noiseGate: boolean;
  /** Also run AI noise suppression on the other person's voice, on your side. */
  cleanIncoming: boolean;

  // ---- Text & layout ----
  /** Whole-app size, in percent (85–125). */
  uiScale: number;
  /** Message text size in px (12–22). */
  messageSize: number;
  font: FontName;
  /** Bubble corner roundness in px (4–24). */
  bubbleRadius: number;
  density: Density;
  chatWidth: ChatWidth;
  avatarShape: AvatarShape;
  timeFormat: TimeFormat;
  /** Messages made of only 1–3 emoji are shown large. */
  bigEmoji: boolean;
  animations: boolean;
  /** Chat list: show the last message under each chat. */
  listPreviews: boolean;
  /** Chat list: the "Online now" row. */
  showOnlineRow: boolean;

  // ---- Chats ----
  /** Desktop: Enter sends (Shift+Enter = new line). Off: Ctrl/Cmd+Enter sends. */
  enterToSend: boolean;
  linkPreviews: boolean;
  /** Let others see when you're typing. */
  sendTyping: boolean;
  /** Notifications show the message text (off: just who it's from). */
  notificationPreview: boolean;

  // ---- Privacy ----
  lastSeen: LastSeenVisibility;
  presence: PresenceMode;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  lightTheme: "classic",
  darkTheme: "classic",
  accentColor: "indigo",
  bubbleColor: "indigo",
  showOthersBubbles: true,
  wallpaper: "plain",
  sounds: true,
  notifications: false,
  noiseSuppression: "ai",
  echoCancellation: true,
  autoGainControl: true,
  noiseGate: false,
  cleanIncoming: false,
  uiScale: 100,
  messageSize: 15,
  font: "system",
  bubbleRadius: 18,
  density: "comfortable",
  chatWidth: "normal",
  avatarShape: "circle",
  timeFormat: "auto",
  bigEmoji: true,
  animations: true,
  listPreviews: true,
  showOnlineRow: true,
  enterToSend: true,
  linkPreviews: true,
  sendTyping: true,
  notificationPreview: true,
  lastSeen: "contacts",
  presence: "online",
};

export function isWallpaper(v: unknown): v is Wallpaper {
  return typeof v === "string" && Object.hasOwn(WALLPAPERS, v);
}

export function isLightTheme(v: unknown): v is LightTheme {
  return typeof v === "string" && Object.hasOwn(LIGHT_THEMES, v);
}

export function isDarkTheme(v: unknown): v is DarkTheme {
  return typeof v === "string" && Object.hasOwn(DARK_THEMES, v);
}
