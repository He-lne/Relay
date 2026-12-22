/** Built-in sticker packs. A sticker is drawn from an emoji, a gradient and a motion, so no image files ship. */
export type Motion = "bounce" | "spin" | "pulse" | "wiggle" | "float";
export interface Sticker {
  id: string;
  emoji: string;
  /** English label (also the accessible name); the big word under the emoji when `text` is set. */
  label: string;
  text?: string;
  from: string;
  to: string;
  motion: Motion;
}
export interface Pack {
  id: string;
  icon: string;
  name: string;
  stickers: Sticker[];
}

const s = (
  id: string,
  emoji: string,
  label: string,
  from: string,
  to: string,
  motion: Motion,
  text?: string,
): Sticker => ({
  id,
  emoji,
  label,
  from,
  to,
  motion,
  ...(text ? { text } : {}),
});

export const PACKS: Pack[] = [
  {
    id: "mood",
    icon: "😂",
    name: "Moods",
    stickers: [
      s("lol", "😂", "Laughing", "#fde68a", "#f59e0b", "wiggle", "LOL"),
      s("wow", "😮", "Wow", "#bae6fd", "#0ea5e9", "pulse", "WOW"),
      s("love", "😍", "In love", "#fbcfe8", "#ec4899", "pulse"),
      s("sad", "😢", "Sad", "#c7d2fe", "#6366f1", "float"),
      s("angry", "😠", "Angry", "#fecaca", "#ef4444", "wiggle"),
      s("cool", "😎", "Cool", "#bbf7d0", "#22c55e", "bounce"),
      s("think", "🤔", "Thinking", "#e9d5ff", "#a855f7", "float"),
      s("sleep", "😴", "Sleepy", "#cbd5e1", "#64748b", "float", "ZZZ"),
      s("facepalm", "🤦", "Facepalm", "#fed7aa", "#f97316", "wiggle"),
      s("shrug", "🤷", "Shrug", "#fef08a", "#eab308", "bounce"),
      s("cry-laugh", "🤣", "Rolling on the floor", "#fef3c7", "#f59e0b", "spin"),
      s("mind-blown", "🤯", "Mind blown", "#fecdd3", "#f43f5e", "pulse"),
    ],
  },
  {
    id: "talk",
    icon: "💬",
    name: "Replies",
    stickers: [
      s("gg", "🏆", "Good game", "#fde68a", "#d97706", "bounce", "GG"),
      s("gm", "☀️", "Good morning", "#fef08a", "#f59e0b", "spin", "GM"),
      s("gn", "🌙", "Good night", "#c7d2fe", "#4f46e5", "float", "GN"),
      s("yes", "✅", "Yes", "#bbf7d0", "#16a34a", "pulse", "YES"),
      s("no", "❌", "No", "#fecaca", "#dc2626", "wiggle", "NO"),
      s("ok", "👌", "Okay", "#bae6fd", "#0284c7", "bounce", "OK"),
      s("thanks", "🙏", "Thank you", "#fbcfe8", "#db2777", "float", "THX"),
      s("brb", "⏳", "Be right back", "#e2e8f0", "#475569", "spin", "BRB"),
      s("afk", "🚶", "Away", "#e7e5e4", "#78716c", "float", "AFK"),
      s("help", "🆘", "Help", "#fecaca", "#b91c1c", "pulse", "HELP"),
      s("hi", "👋", "Hello", "#bbf7d0", "#15803d", "wiggle", "HI"),
      s("bye", "🫡", "Goodbye", "#ddd6fe", "#7c3aed", "bounce", "BYE"),
    ],
  },
  {
    id: "party",
    icon: "🎉",
    name: "Party",
    stickers: [
      s("party", "🥳", "Party", "#fbcfe8", "#d946ef", "bounce"),
      s("cake", "🎂", "Cake", "#fed7aa", "#ea580c", "pulse"),
      s("gift", "🎁", "Gift", "#fecaca", "#e11d48", "wiggle"),
      s("clap", "👏", "Clap", "#fde68a", "#ca8a04", "bounce"),
      s("rocket", "🚀", "Rocket", "#bfdbfe", "#2563eb", "float"),
      s("star", "⭐", "Star", "#fef9c3", "#facc15", "spin"),
      s("fire", "🔥", "Fire", "#fed7aa", "#dc2626", "pulse", "HYPE"),
      s("boom", "💥", "Boom", "#fde68a", "#ef4444", "pulse"),
      s("pizza", "🍕", "Pizza", "#fef3c7", "#f97316", "wiggle"),
      s("coffee", "☕", "Coffee", "#e7e5e4", "#92400e", "float"),
      s("music", "🎵", "Music", "#c7d2fe", "#6366f1", "bounce"),
      s("rainbow", "🌈", "Rainbow", "#bae6fd", "#a855f7", "float"),
    ],
  },
  {
    id: "cats",
    icon: "🐱",
    name: "Cats",
    stickers: [
      s("cat-grin", "😸", "Grinning cat", "#fef08a", "#f59e0b", "bounce"),
      s("cat-lol", "😹", "Laughing cat", "#fed7aa", "#f97316", "wiggle"),
      s("cat-love", "😻", "Heart-eyed cat", "#fbcfe8", "#ec4899", "pulse"),
      s("cat-smirk", "😼", "Smirking cat", "#ddd6fe", "#8b5cf6", "float"),
      s("cat-shock", "🙀", "Shocked cat", "#bae6fd", "#0ea5e9", "pulse"),
      s("cat-cry", "😿", "Crying cat", "#c7d2fe", "#6366f1", "float"),
      s("cat-mad", "😾", "Grumpy cat", "#fecaca", "#ef4444", "wiggle"),
      s("cat", "🐱", "Cat", "#fef3c7", "#d97706", "bounce"),
      s("cat-walk", "🐈", "Walking cat", "#e7e5e4", "#78716c", "float"),
      s("paws", "🐾", "Paws", "#bbf7d0", "#16a34a", "bounce"),
      s("fish", "🐟", "Fish", "#bae6fd", "#0369a1", "wiggle"),
      s("yarn", "🧶", "Yarn", "#fecdd3", "#e11d48", "spin"),
    ],
  },
];

const BY_ID = new Map<string, Sticker>(PACKS.flatMap((p) => p.stickers.map((x) => [`${p.id}/${x.id}`, x] as const)));

/** A sticker by its wire id (`pack/name`), or undefined for an id this version does not know. */
export const stickerById = (id: string): Sticker | undefined => BY_ID.get(id);
export const stickerId = (pack: Pack, st: Sticker) => `${pack.id}/${st.id}`;
