import { settingsStore } from "../settingsStore";
import { translateDynamic } from "../../i18n/core";
import { playMessageSound } from "../sound";
import { globalFrom, scopeFrom } from "./prefs";
import { decide, type Decision, type GlobalPrefs, type Pings, type ScopePrefs } from "./resolver";

/**
 * The account's older toggles (Do Not Disturb, sounds, previews, desktop alerts) still live in `me.settings`; the shell keeps
 * this current so the resolver honours exactly what the Notifications tab shows.
 */
export const legacy: { presence?: string; sounds?: boolean; notificationPreview?: boolean; notifications?: boolean } =
  {};

/** Current preferences for a place, read from the settings store (global from the resolved layers, overrides from the blob maps). */
export function prefsFor(guildId?: string, channelId?: string) {
  const store = settingsStore();
  const r = store.resolved();
  const doc = store.getSnapshot().doc;
  return {
    global: globalFrom((k) => r[k]?.value),
    server: scopeFrom(guildId ? doc.userServer[guildId] : undefined),
    channel: scopeFrom(channelId ? doc.userChannel[channelId] : undefined),
    presence: (legacy.presence === "dnd" || r.presence?.value === "dnd" ? "dnd" : "online") as
      "online" | "dnd" | "invisible",
    sounds: (legacy.sounds ?? r.sounds?.value) !== false,
    preview: (legacy.notificationPreview ?? r.notificationPreview?.value) !== false,
    desktop: (legacy.notifications ?? r.notifications?.value) === true,
  };
}

export function decideFor(guildId: string, channelId: string, pings: Pings, now = Date.now()): Decision {
  const p = prefsFor(guildId, channelId);
  return decide({ now, global: p.global, server: p.server, channel: p.channel, presence: p.presence, pings });
}

/** Message text made safe for a notification body: mention tokens become words, one line, short. Never ciphertext. */
export function previewText(text: string): string {
  return text
    .replace(/<@&[0-9a-f-]{36}>/g, "@role")
    .replace(/<@[0-9a-f-]{36}>/g, "@user")
    .replace(/<#[0-9a-f-]{36}>/g, "#channel")
    .replace(/\|\|[\s\S]*?\|\|/g, "▒▒▒")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

export interface GuildNotice {
  guildId: string;
  channelId: string;
  title: string;
  /** Called only when previews are on and a notification will really be shown; returns decrypted text or null. */
  getText: () => Promise<string | null>;
  pings: Pings;
  /** Is this window visible and focused on this very channel? Then nothing is shown. */
  focusedHere: boolean;
  onClick: () => void;
}

/** Test seams. */
export const out = {
  sound: (volume: number) => playMessageSound(volume),
  show(title: string, body: string, tag: string, onClick: () => void) {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    try {
      const n = new Notification(title, { body, icon: "/icon-192.png", tag });
      n.onclick = () => {
        window.focus();
        onClick();
        n.close();
      };
    } catch {
      navigator.serviceWorker?.ready
        .then((reg) => reg.showNotification(title, { body, icon: "/icon-192.png", tag }))
        .catch(() => {});
    }
  },
};

/** The one path from a server message to a sound and a notification. Returns what it decided. */
export async function notifyGuildMessage(n: GuildNotice, now = Date.now()): Promise<Decision> {
  const p = prefsFor(n.guildId, n.channelId);
  const d = decide({
    now,
    global: p.global,
    server: p.server,
    channel: p.channel,
    presence: p.presence,
    pings: n.pings,
  });
  if (!d.notify || n.focusedHere) return { ...d, notify: false, sound: false };
  if (p.sounds && d.sound) out.sound(d.volume);
  if (!p.desktop) return d;
  // Previews: decrypted text is requested only when the user allows it; otherwise a generic string, never message data.
  const generic = translateDynamic("social.notify.generic");
  let body = generic === "social.notify.generic" ? "New message" : generic;
  if (p.preview) {
    try {
      const text = await n.getText();
      if (text) body = previewText(text) || body;
    } catch {
      /* keep the generic text */
    }
  }
  out.show(n.title, body, `relay:guild:${n.channelId}`, n.onClick);
  return d;
}
export type { GlobalPrefs, ScopePrefs };
