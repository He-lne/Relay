import type { ReactNode } from "react";
import { useDynamicT } from "../../i18n/core";
import { bannerStyle, parseBanner } from "../../../shared/banner";
import { parseLook } from "../../../shared/profileLook";
import { DEFAULT_BANNER, legibleOn, readableOnAll } from "../../lib/profileColors";
import { StyledAvatar } from "../look/StyledAvatar";
import { StyledName } from "../look/StyledName";

export interface ProfileViewProps {
  bannerColor?: string | null;
  accent?: string | null;
  avatar: ReactNode;
  /** The name to lead with (nickname in this server, else display name). */
  name: string;
  /** The display name, when `name` is a nickname. */
  alias?: string | null;
  username: string;
  pronouns?: string | null;
  status?: { text: string; emoji: string } | null;
  bio?: ReactNode;
  roles?: { id: string; name: string; color: string | null }[];
  joined?: string | null;
  /** The stored profile look (name style, avatar frame/shape, layout, card tint, links). */
  look?: string | null;
  /** Dark surface (for the legibility of the accent). */
  dark?: boolean;
}

/**
 * The visual profile: banner colour, avatar, names, pronouns, status, bio, roles. No data fetching, so Settings uses it for the
 * live preview and the popover uses it for real people. Everything user-written is rendered as text.
 */
export function ProfileView(p: ProfileViewProps) {
  const t = useDynamicT();
  const parsed = parseBanner(p.bannerColor) ?? { kind: "solid" as const, color: DEFAULT_BANNER };
  const banner = bannerStyle(parsed);
  const bannerInk = readableOnAll(parsed.kind === "solid" ? [parsed.color] : parsed.colors);
  const look = parseLook(p.look);
  const surface = look.card ?? (p.dark ? "#18181b" : "#ffffff");
  const accent = legibleOn(p.accent, surface, p.dark ? "#a5b4fc" : "#4338ca", 3);
  return (
    <div
      className={
        "overflow-hidden rounded-2xl " + (look.card ? "" : "bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100")
      }
      style={look.card ? { background: look.card, color: readableOnAll([look.card]) } : undefined}
      data-layout={look.layout}
    >
      <div
        className={
          "flex items-start justify-start px-4 pt-2 " +
          (look.layout === "compact" ? "h-10 " : look.layout === "wide" ? "h-28 " : "h-16 ") +
          banner.className
        }
        style={{ background: banner.background, backgroundSize: banner.size }}
        data-testid="profile-banner"
      >
        {p.pronouns && (
          // Text on the banner takes whichever of black and white reads better on that colour (at least 4.5:1).
          <span className="text-xs font-semibold" style={{ color: bannerInk }} data-testid="profile-pronouns">
            {p.pronouns}
          </span>
        )}
      </div>
      <div className="px-4 pb-4">
        <div className={`-mt-8 flex items-end gap-3 ${look.layout === "centered" ? "justify-center" : ""}`}>
          <div
            className={`shrink-0 ${look.shape === "circle" ? "rounded-full" : ""} ${look.card ? "" : "ring-4 ring-white dark:ring-zinc-900"}`}
            style={{ boxShadow: look.frame === "none" ? `0 0 0 6px ${accent}33` : undefined }}
          >
            <StyledAvatar look={look}>{p.avatar}</StyledAvatar>
          </div>
        </div>
        <h3
          className={`mt-2 text-lg leading-tight font-semibold break-words ${look.layout === "centered" ? "text-center" : ""}`}
        >
          <StyledName look={look}>{p.name}</StyledName>
        </h3>
        <p className={`text-sm opacity-80 ${look.layout === "centered" ? "text-center" : ""}`}>
          {p.alias && p.alias !== p.name && (
            <>
              <bdi>{p.alias}</bdi> ·{" "}
            </>
          )}
          <bdi dir="ltr">@{p.username}</bdi>
        </p>
        {p.status && (
          <p className="mt-2 flex items-start gap-2 text-sm" data-testid="profile-status">
            {p.status.emoji && <span aria-hidden="true">{p.status.emoji}</span>}
            <span className="break-words">{p.status.text}</span>
          </p>
        )}
        {p.bio && (
          <section className="mt-3 border-t-2 pt-3" style={{ borderColor: accent }} aria-label={t("social.card.about")}>
            <h4 className="mb-1 text-xs font-semibold tracking-wide text-zinc-600 uppercase dark:text-zinc-300">
              {t("social.card.about")}
            </h4>
            {p.bio}
          </section>
        )}
        {p.roles && p.roles.length > 0 && (
          <section className="mt-3" aria-label={t("social.card.roles")}>
            <h4 className="mb-1 text-xs font-semibold tracking-wide text-zinc-600 uppercase dark:text-zinc-300">
              {t("social.card.roles")}
            </h4>
            <ul className="flex flex-wrap gap-1.5">
              {p.roles.map((r) => (
                <li
                  key={r.id}
                  className="flex items-center gap-1.5 rounded-full bg-zinc-100 px-2.5 py-1 text-xs dark:bg-zinc-800"
                >
                  {r.color && (
                    <span className="size-2.5 rounded-full" style={{ background: r.color }} aria-hidden="true" />
                  )}
                  <span>{r.name}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {look.links.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-1.5" aria-label={t("look.links")}>
            {look.links.map((l) => (
              <li key={l.url}>
                <a
                  href={l.url}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10"
                  style={{ borderColor: accent }}
                >
                  <bdi className="truncate">{l.label}</bdi>
                  <span aria-hidden="true">↗</span>
                </a>
              </li>
            ))}
          </ul>
        )}
        {p.joined && <p className="mt-3 text-xs text-zinc-600 dark:text-zinc-300">{p.joined}</p>}
      </div>
    </div>
  );
}
