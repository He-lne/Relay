/**
 * A wallpaper only for this device: one of your own pictures (stays in IndexedDB, never uploaded) or a live
 * gradient. It sits behind chats and servers; a surface-coloured scrim keeps text readable, and the person
 * chooses how strong it is (never below 25%).
 */
import { BANNER_PRESETS } from "../../shared/banner";

export interface LocalWall {
  mode: "off" | "live" | "image";
  live: string;
  /** Blur in px (images only). */
  blur: number;
  /** Scrim strength, percent. */
  dim: number;
}
export const DEFAULT_WALL: LocalWall = { mode: "off", live: "aurora", blur: 0, dim: 55 };
export const DIM_MIN = 25;
export const DIM_MAX = 90;
export const BLUR_MAX = 24;
const KEY = "relay.wallpaper.local";
const DB = "relay-wallpaper";
let url: string | null = null;

const clamp = (n: unknown, lo: number, hi: number, d: number) =>
  typeof n === "number" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;

export function readWall(): LocalWall {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<LocalWall> | null;
    if (!v || typeof v !== "object") return DEFAULT_WALL;
    return {
      mode: v.mode === "live" || v.mode === "image" ? v.mode : "off",
      live: typeof v.live === "string" && Object.hasOwn(BANNER_PRESETS, v.live) ? v.live : DEFAULT_WALL.live,
      blur: clamp(v.blur, 0, BLUR_MAX, 0),
      dim: clamp(v.dim, DIM_MIN, DIM_MAX, DEFAULT_WALL.dim),
    };
  } catch {
    return DEFAULT_WALL;
  }
}

const open = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("img");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

async function idb<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const q = f(db.transaction("img", mode).objectStore("img"));
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
  } finally {
    db.close();
  }
}

export async function saveWallImage(file: Blob): Promise<void> {
  if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)) throw new Error("type");
  if (file.size > 12 * 1024 * 1024) throw new Error("size");
  await idb("readwrite", (s) => s.put(file, "wall"));
}
export const hasWallImage = () =>
  idb("readonly", (s) => s.count("wall")).then(
    (n) => n > 0,
    () => false,
  );
export const clearWallImage = () => idb("readwrite", (s) => s.delete("wall")).then(() => undefined);

export function saveWall(w: LocalWall): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(w));
  } catch {
    /* blocked storage: the wallpaper just stays as it was */
  }
}

/** Puts the saved wallpaper on the page (or removes it). Safe to call any number of times. */
export async function applyWall(w: LocalWall = readWall()): Promise<void> {
  const root = document.documentElement;
  if (url) {
    URL.revokeObjectURL(url);
    url = null;
  }
  let bg: string | null = null;
  if (w.mode === "live") {
    const c = BANNER_PRESETS[w.live] ?? BANNER_PRESETS.aurora!;
    bg = `linear-gradient(120deg, ${[...c, c[0]].join(", ")})`;
  } else if (w.mode === "image") {
    const blob = await idb("readonly", (s) => s.get("wall") as IDBRequest<Blob | undefined>).catch(() => undefined);
    if (blob) {
      url = URL.createObjectURL(blob);
      bg = `url("${url}")`;
    }
  }
  if (!bg) {
    root.removeAttribute("data-wall");
    root.style.removeProperty("--wall-bg");
    return;
  }
  root.dataset.wall = w.mode;
  root.style.setProperty("--wall-bg", bg);
  root.style.setProperty("--wall-blur", w.mode === "image" ? `${w.blur}px` : "0px");
  root.style.setProperty("--wall-dim", `${w.dim}%`);
}

/** Called once at start: costs nothing unless a wallpaper was ever chosen. */
export function applySavedWall(): void {
  try {
    if (localStorage.getItem(KEY)) void applyWall();
  } catch {
    /* no storage */
  }
}
