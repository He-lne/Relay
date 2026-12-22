import { BANNER_MOTIONS, BANNER_PRESETS, bannerStyle, parseBanner, type BannerMotion } from "../../../shared/banner";
import { useDynamicT } from "../../i18n";
import { CheckIcon } from "../ui";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500";

function Strip({ value, className = "h-10" }: { value: string; className?: string }) {
  const b = parseBanner(value);
  const s = b ? bannerStyle(b) : { background: "#52525b", className: "", size: undefined };
  return (
    <span
      className={`block w-full rounded-lg ${className} ${s.className}`}
      style={{ background: s.background, backgroundSize: s.size }}
    />
  );
}

/** Banner for your profile: a plain colour, one of the live gradients, or a live gradient between two colours you pick. */
export function BannerPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = useDynamicT();
  const cur = parseBanner(value);
  const motion: BannerMotion = cur?.kind === "live" ? cur.motion : "flow";
  const two = cur?.kind === "live" && value.toLowerCase().split(":")[1]?.startsWith("#") ? cur.colors : null;
  const withMotion = (m: BannerMotion) => {
    if (cur?.kind !== "live") return;
    const p = value.toLowerCase().split(":");
    onChange(two ? `live:${p[1]}:${p[2]}:${m}` : `live:${p[1]}:${m}`);
  };
  const setTwo = (i: 0 | 1, hex: string) => {
    const c = two ?? [cur?.kind === "solid" ? cur.color : "#6366f1", "#ec4899"];
    const n = [...c];
    n[i] = hex;
    onChange(`live:${n[0]}:${n[1]}:${motion}`);
  };
  return (
    <div>
      <span className="mb-1.5 block text-sm font-medium">{t("social.profile.banner")}</span>
      <Strip value={value || "#52525b"} className="h-14" />
      <p className="mt-3 mb-1.5 text-xs font-medium tracking-wide text-muted uppercase">
        {t("social.profile.bannerLive")}
      </p>
      <div className="grid grid-cols-5 gap-2" role="radiogroup" aria-label={t("social.profile.bannerLive")}>
        {Object.keys(BANNER_PRESETS).map((id) => {
          const sel = cur?.kind === "live" && !two && value.toLowerCase().split(":")[1] === id;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={sel}
              aria-label={t(`social.profile.banner.${id}`)}
              title={t(`social.profile.banner.${id}`)}
              onClick={() => onChange(`live:${id}:${motion}`)}
              className={`relative min-h-11 rounded-lg ${sel ? "ring-2 ring-accent ring-offset-2 ring-offset-white dark:ring-offset-zinc-900" : ""} ${FOCUS}`}
            >
              <Strip value={`live:${id}:${motion}`} className="h-11" />
              {sel && <CheckIcon className="absolute inset-0 m-auto size-4 text-white drop-shadow" />}
            </button>
          );
        })}
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="color"
            aria-label={t("social.profile.bannerSolid")}
            value={cur?.kind === "solid" ? cur.color : "#52525b"}
            onChange={(e) => onChange(e.target.value)}
            className="size-11 shrink-0 cursor-pointer rounded-xl border border-zinc-200 bg-transparent p-1 dark:border-zinc-700"
          />
          {t("social.profile.bannerSolid")}
        </label>
        <div className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="color"
            aria-label={t("social.profile.bannerFrom")}
            value={two?.[0] ?? "#6366f1"}
            onChange={(e) => setTwo(0, e.target.value)}
            className="size-11 shrink-0 cursor-pointer rounded-xl border border-zinc-200 bg-transparent p-1 dark:border-zinc-700"
          />
          <input
            type="color"
            aria-label={t("social.profile.bannerTo")}
            value={two?.[1] ?? "#ec4899"}
            onChange={(e) => setTwo(1, e.target.value)}
            className="size-11 shrink-0 cursor-pointer rounded-xl border border-zinc-200 bg-transparent p-1 dark:border-zinc-700"
          />
          {t("social.profile.bannerTwo")}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          {t("social.profile.bannerMotion")}
          <select
            value={motion}
            disabled={cur?.kind !== "live"}
            onChange={(e) => withMotion(e.target.value as BannerMotion)}
            className="min-h-11 rounded-xl border border-zinc-200 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-800"
          >
            {BANNER_MOTIONS.map((m) => (
              <option key={m} value={m}>
                {t(`social.profile.motion.${m}`)}
              </option>
            ))}
          </select>
        </label>
        {value && (
          <button
            type="button"
            onClick={() => onChange("")}
            className="min-h-11 rounded-xl px-3 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            {t("social.profile.bannerClear")}
          </button>
        )}
      </div>
    </div>
  );
}
