import type { Values } from "../../../shared/settings";
import type { BadgeStyle, GlobalPrefs, ScopePrefs } from "./resolver";

const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);

/** The global level, suppress switches, quiet hours, volume and badge style from resolved registry values (user + device layers). */
export function globalFrom(get: (key: string) => unknown): GlobalPrefs {
  const days = str(get("notifyQuietDays"), "0123456")
    .split("")
    .map(Number)
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  const badge = get("notifyBadge");
  return {
    level: get("notifyLevel") as GlobalPrefs["level"],
    suppressEveryone: get("notifySuppressEveryone") as GlobalPrefs["suppressEveryone"],
    suppressRoles: get("notifySuppressRoles") as GlobalPrefs["suppressRoles"],
    quiet: {
      enabled: get("notifyQuiet") === true,
      start: num(get("notifyQuietStart"), 1320),
      end: num(get("notifyQuietEnd"), 420),
      days,
      tz: str(get("notifyQuietTz"), "auto"),
    },
    volume: num(get("notifyVolume"), 100),
    badge: badge === "dot" || badge === "none" ? (badge as BadgeStyle) : "count",
  };
}

/** One server's or channel's overrides (the userServer / userChannel maps of the settings blob). */
export function scopeFrom(v: Values | undefined): ScopePrefs | undefined {
  if (!v) return undefined;
  const out: ScopePrefs = {};
  if (typeof v.notifyLevel === "string") out.level = v.notifyLevel as ScopePrefs["level"];
  if (typeof v.notifySuppressEveryone === "string")
    out.suppressEveryone = v.notifySuppressEveryone as ScopePrefs["suppressEveryone"];
  if (typeof v.notifySuppressRoles === "string")
    out.suppressRoles = v.notifySuppressRoles as ScopePrefs["suppressRoles"];
  if (typeof v.notifyMuteUntil === "number") out.muteUntil = v.notifyMuteUntil;
  return out;
}
