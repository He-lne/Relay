import {
  REGISTRY,
  SECTIONS,
  isModifiedValue,
  minRank,
  search,
  type Rank,
  type Scope,
  type SectionId,
  type SettingDef,
  type Values,
} from "../../../../shared/settings";
import type { SettingsSnapshot } from "../../../lib/settingsStore";

/** Scopes the page can write today. Shared place scopes (server, channel...) need a selected place and admin tools. */
const OWN_SCOPES: readonly Scope[] = ["user", "device", "userServer", "userChannel"];
const PLACE_SCOPES: readonly Scope[] = ["userServer", "userChannel"];

export interface PlaceContext {
  serverId?: string;
  channelId?: string;
}

export type ScopeBlock = "needsRank" | "needsPlace" | "noPermission";
export interface ScopeState {
  scope: Scope;
  enabled: boolean;
  /** Why it is disabled; the UI shows it as text next to the option. */
  reason?: ScopeBlock;
}

/** Rank of the signed-in person: the site owner, an admin, or a regular user. */
export const rankOf = (me: { superAdmin: boolean; role: string }): Rank =>
  me.superAdmin ? "owner" : me.role === "admin" ? "admin" : "user";

/** Every scope the setting allows, each with whether this person may use it here. */
export function scopeStates(def: SettingDef, rank: Rank, place: PlaceContext): ScopeState[] {
  const order: Rank[] = ["user", "moderator", "admin", "owner"];
  return def.scopes.map((scope) => {
    if (scope === "userServer" && !place.serverId) return { scope, enabled: false, reason: "needsPlace" };
    if (scope === "userChannel" && !place.channelId) return { scope, enabled: false, reason: "needsPlace" };
    if (!OWN_SCOPES.includes(scope)) {
      // Shared scopes: the rank check is real, but this page has no place picker for them yet.
      if (order.indexOf(rank) < order.indexOf(minRank(def, scope)))
        return { scope, enabled: false, reason: scope === "app" ? "noPermission" : "needsRank" };
      if (scope !== "app") return { scope, enabled: false, reason: "needsPlace" };
    }
    return { scope, enabled: true };
  });
}

/** The scope to start on: the first usable one, own account before device. */
export function defaultScope(states: readonly ScopeState[]): Scope | null {
  const pick = (s: Scope) => states.find((x) => x.scope === s && x.enabled)?.scope;
  return pick("user") ?? pick("device") ?? pick("app") ?? states.find((x) => x.enabled)?.scope ?? null;
}

export const needsPlaceId = (scope: Scope) => PLACE_SCOPES.includes(scope);

/** The layer a scope reads from in a snapshot (place scopes need their id). */
export function layerOf(snap: SettingsSnapshot, scope: Scope, place: PlaceContext): Values {
  if (scope === "user") return snap.doc.user;
  if (scope === "device") return snap.device;
  if (scope === "app") return snap.app;
  if (scope === "userServer") return (place.serverId && snap.doc.userServer[place.serverId]) || {};
  if (scope === "userChannel") return (place.channelId && snap.doc.userChannel[place.channelId]) || {};
  return {};
}

/** Every key that differs from its default in any layer the page can see. */
export function modifiedSet(snap: SettingsSnapshot): Set<string> {
  const layers: Values[] = [
    snap.doc.user,
    snap.device,
    snap.app,
    ...Object.values(snap.doc.userServer),
    ...Object.values(snap.doc.userChannel),
  ];
  const out = new Set<string>();
  for (const l of layers)
    for (const [k, v] of Object.entries(l)) {
      const def = REGISTRY.find((d) => d.key === k);
      if (def && isModifiedValue(def, v)) out.add(k);
    }
  return out;
}

export interface Group {
  id: SectionId;
  defs: SettingDef[];
}

/** Search + "modified only" + grouping by section in registry order; empty sections are dropped. */
export function visibleGroups(
  query: string,
  modifiedOnly: boolean,
  modified: ReadonlySet<string>,
  t: (key: string) => string,
): Group[] {
  const found = new Set(search(query, t).map((d) => d.key));
  return SECTIONS.map((id) => ({
    id,
    defs: REGISTRY.filter(
      (d) => !d.pageHidden && d.section === id && found.has(d.key) && (!modifiedOnly || modified.has(d.key)),
    ),
  })).filter((g) => g.defs.length > 0);
}

export const countDefs = (groups: readonly Group[]) => groups.reduce((n, g) => n + g.defs.length, 0);

/** Settings that need a confirmation before they change. */
export const isSensitive = (def: SettingDef) => def.dangerous === true;

/** Keys of a section that are sitting at a non-default value, to say how much a reset will undo. */
export const modifiedInSection = (section: SectionId, modified: ReadonlySet<string>) =>
  REGISTRY.filter((d) => d.section === section && modified.has(d.key)).length;

/** The scope a row writes to: its choice if still usable, else the first usable one (null: read-only here). */
export function effectiveScope(def: SettingDef, rank: Rank, place: PlaceContext, chosen?: Scope): Scope | null {
  const states = scopeStates(def, rank, place);
  return chosen && states.some((s) => s.scope === chosen && s.enabled) ? chosen : defaultScope(states);
}
