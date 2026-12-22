import { useEffect, useRef, useState } from "react";
import { BANNER_PRESETS } from "../../../shared/banner";
import { useDynamicT } from "../../i18n";
import {
  applyWall,
  BLUR_MAX,
  clearWallImage,
  DIM_MAX,
  DIM_MIN,
  hasWallImage,
  readWall,
  saveWall,
  saveWallImage,
  type LocalWall,
} from "../../lib/wallpaperLocal";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500";

/** Live and personal wallpapers for this device. Applies instantly; nothing is uploaded. */
export function LocalWallpaper() {
  const t = useDynamicT();
  const [w, setW] = useState<LocalWall>(readWall);
  const [hasImg, setHasImg] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => void hasWallImage().then(setHasImg), []);

  const set = (next: LocalWall) => {
    setW(next);
    saveWall(next);
    void applyWall(next);
  };

  return (
    <div className="mt-6 space-y-4">
      <div>
        <p className="text-xs font-medium tracking-wide text-muted uppercase">{t("appearance.wall.live")}</p>
        <div className="mt-2 grid grid-cols-5 gap-2" role="radiogroup" aria-label={t("appearance.wall.live")}>
          {Object.entries(BANNER_PRESETS).map(([id, c]) => {
            const sel = w.mode === "live" && w.live === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={sel}
                aria-label={t(`social.profile.banner.${id}`)}
                title={t(`social.profile.banner.${id}`)}
                onClick={() => set({ ...w, mode: "live", live: id })}
                className={`h-11 rounded-lg ${sel ? "ring-2 ring-accent ring-offset-2 ring-offset-white dark:ring-offset-zinc-900" : ""} ${FOCUS}`}
                style={{ background: `linear-gradient(120deg, ${c.join(", ")})` }}
              />
            );
          })}
        </div>
      </div>

      <div>
        <p className="text-xs font-medium tracking-wide text-muted uppercase">{t("appearance.wall.mine")}</p>
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="sr-only"
          aria-label={t("appearance.wall.choose")}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            setErr(null);
            saveWallImage(f).then(
              () => {
                setHasImg(true);
                set({ ...w, mode: "image" });
              },
              (x: Error) => setErr(t(x.message === "size" ? "appearance.wall.tooBig" : "appearance.wall.badType")),
            );
          }}
        />
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => file.current?.click()}
            className={`min-h-11 rounded-xl px-4 text-sm font-medium ring-1 ring-zinc-300 hover:bg-zinc-50 dark:ring-zinc-600 dark:hover:bg-zinc-800 ${FOCUS}`}
          >
            {t("appearance.wall.choose")}
          </button>
          {hasImg && w.mode !== "image" && (
            <button
              type="button"
              onClick={() => set({ ...w, mode: "image" })}
              className={`min-h-11 rounded-xl px-4 text-sm font-medium text-accent-fg ring-1 ring-accent/30 hover:bg-accent/10 ${FOCUS}`}
            >
              {t("appearance.wall.useMine")}
            </button>
          )}
          {hasImg && (
            <button
              type="button"
              onClick={() =>
                void clearWallImage().then(() => {
                  setHasImg(false);
                  set({ ...w, mode: w.mode === "image" ? "off" : w.mode });
                })
              }
              className={`min-h-11 rounded-xl px-4 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 ${FOCUS}`}
            >
              {t("appearance.wall.remove")}
            </button>
          )}
          {w.mode !== "off" && (
            <button
              type="button"
              onClick={() => set({ ...w, mode: "off" })}
              className={`min-h-11 rounded-xl px-4 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 ${FOCUS}`}
            >
              {t("appearance.wall.off")}
            </button>
          )}
        </div>
        {err && (
          <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">
            {err}
          </p>
        )}
      </div>

      {w.mode !== "off" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            {t("appearance.wall.dim", { n: w.dim })}
            <input
              type="range"
              min={DIM_MIN}
              max={DIM_MAX}
              value={w.dim}
              onChange={(e) => set({ ...w, dim: Number(e.target.value) })}
              className="mt-1 h-11 w-full accent-[var(--accent)]"
            />
          </label>
          {w.mode === "image" && (
            <label className="block text-sm">
              {t("appearance.wall.blur", { n: w.blur })}
              <input
                type="range"
                min={0}
                max={BLUR_MAX}
                value={w.blur}
                onChange={(e) => set({ ...w, blur: Number(e.target.value) })}
                className="mt-1 h-11 w-full accent-[var(--accent)]"
              />
            </label>
          )}
        </div>
      )}
      <p className="text-xs text-muted">{t("appearance.wall.note")}</p>
    </div>
  );
}
