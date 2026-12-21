import {
  applyPreset,
  exportValues,
  getDef,
  type Scope,
  type SectionId,
  type SettingValue,
  type Values,
} from "../../../../shared/settings";
import { settingsStore } from "../../../lib/settingsStore";
import { layerOf, needsPlaceId, type PlaceContext } from "./logic";

export type Outcome = { ok: true } | { ok: false; reason: string };

const defaultOf = (key: string) => getDef(key)!.default;
const idFor = (scope: Scope, place: PlaceContext) =>
  scope === "userServer" ? place.serverId : scope === "userChannel" ? place.channelId : undefined;

export async function putApp(set: Values): Promise<Outcome> {
  try {
    const res = await fetch("/api/settings/app", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ set }),
    });
    if (!res.ok) return { ok: false, reason: "network" };
    settingsStore().setApp({
      ...settingsStore().getSnapshot().app,
      ...((await res.json()) as { values: Values }).values,
    });
    return { ok: true };
  } catch {
    return { ok: false, reason: "network" };
  }
}

export async function loadApp(): Promise<void> {
  try {
    const res = await fetch("/api/settings/app");
    if (res.ok) settingsStore().setApp(((await res.json()) as { values: Values }).values);
  } catch {
    /* offline: defaults show */
  }
}

/** Writes one value at one scope. The store checks scope, permission and range again. */
export async function writeValue(key: string, scope: Scope, value: unknown, place: PlaceContext): Promise<Outcome> {
  if (scope === "app") return putApp({ [key]: value as SettingValue });
  const r = settingsStore().set(scope, key, value, idFor(scope, place));
  return r;
}

export const resetValue = (key: string, scope: Scope, place: PlaceContext) =>
  writeValue(key, scope, defaultOf(key), place);

/** Clears the keys `pick` accepts from every layer you own (account, device, each server/chat layer). App scope is never touched. */
function clearOwn(pick: (key: string) => boolean) {
  const store = settingsStore();
  const snap = store.getSnapshot();
  const keep = (v: Values): Values => Object.fromEntries(Object.entries(v).filter(([k]) => !pick(k)));
  store.replace("user", keep(snap.doc.user));
  store.replace("device", keep(snap.device));
  for (const scope of ["userServer", "userChannel"] as const)
    for (const [id, layer] of Object.entries(snap.doc[scope]))
      for (const k of Object.keys(layer)) if (pick(k)) store.set(scope, k, defaultOf(k), id);
}

export const resetSectionOwn = (section: SectionId) => clearOwn((k) => getDef(k)?.section === section);
export const resetEverythingOwn = () => clearOwn(() => true);

export function applyPresetOwn(presetId: string): boolean {
  const snap = settingsStore().getSnapshot();
  const next = applyPreset(snap.doc.user, presetId);
  if (!next) return false;
  if (presetId === "default") {
    resetEverythingOwn();
    return true;
  }
  const store = settingsStore();
  for (const [k, v] of Object.entries(next)) {
    const def = getDef(k);
    if (!def || snap.doc.user[k] === v) continue;
    const scope: Scope = def.scopes.includes("user") ? "user" : "device";
    store.set(scope, k, v);
  }
  return true;
}

/** Merges a validated import over one layer. */
export async function applyImport(scope: Scope, values: Values, place: PlaceContext): Promise<Outcome> {
  if (scope === "app") return putApp(values);
  if (needsPlaceId(scope) && !idFor(scope, place)) return { ok: false, reason: "id" };
  for (const [k, v] of Object.entries(values)) {
    const out = await writeValue(k, scope, v, place);
    if (!out.ok) return out;
  }
  return { ok: true };
}

export function exportLayer(scope: Scope, place: PlaceContext): { text: string; count: number } {
  const layer = layerOf(settingsStore().getSnapshot(), scope, place);
  const text = exportValues(layer, scope);
  return { text, count: Object.keys((JSON.parse(text) as { values: Values }).values).length };
}

export function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
