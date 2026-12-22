/**
 * Automod configuration (Phase 8f), shared by the Guild Durable Object (which validates and stores it), the Worker
 * routes and the client (which evaluates the advisory rules). Two layers, labelled honestly everywhere:
 *
 * - Server-enforced, metadata only: send rate and mention count. The server never reads message text.
 * - Client-evaluated, advisory: blocked words, link policy, caps, repeated text. A modified client can skip them.
 *
 * The rules are plaintext config every member's client needs, so they are visible to all members (the UI says so).
 */

export const AUTOMOD_LIMITS = {
  /** Words plus link hosts together. */
  entries: 100,
  wordLen: 32,
  hostLen: 64,
  /** Largest stored JSON (bytes). */
  bytes: 2048,
  rateMin: 5,
  rateMax: 20,
  /** Window of the send-rate rule. */
  rateWindowMs: 10_000,
  mentionMin: 3,
  mentionMax: 20,
  timeoutMinMinutes: 1,
  timeoutMaxMinutes: 60,
  capsMin: 50,
  capsMax: 100,
  /** Fewest cased letters before the caps rule can fire (short shouts like "OK" are fine). */
  capsMinLetters: 10,
  repeatMin: 2,
  repeatMax: 10,
  exemptions: 10,
  /** Text beyond this is not looked at by the client matchers. */
  inputMax: 4096,
  /** Auto-reports from moderators' clients per guild per hour (also enforced by the Guild). */
  autoReportPerHour: 20,
} as const;

export const AUTOMOD_ACTIONS = ["reject", "timeout"] as const;
export type AutomodAction = (typeof AUTOMOD_ACTIONS)[number];
export const LINK_MODES = ["off", "deny", "allow"] as const;
export type LinkMode = (typeof LINK_MODES)[number];
export const CLIENT_ACTIONS = ["block", "hide", "both"] as const;
export type ClientAction = (typeof CLIENT_ACTIONS)[number];

export interface ServerRule {
  on: boolean;
  /** rate: messages per 10 s; mentions: people, roles and @everyone named in one message. */
  max: number;
  action: AutomodAction;
  /** Length of the automatic timeout (action "timeout"). */
  minutes: number;
}

export interface AutomodConfig {
  rate: ServerRule;
  mentions: ServerRule;
  /** Blocked words; `*` matches any run of characters. A word without `*` matches a whole word only. */
  words: string[];
  links: { mode: LinkMode; hosts: string[] };
  caps: { on: boolean; percent: number };
  repeat: { on: boolean; count: number };
  client: ClientAction;
  /** Moderators' clients file a report (reason "automod") when they see a hit. */
  autoReport: boolean;
  exemptRoles: string[];
  exemptChannels: string[];
}

export const DEFAULT_AUTOMOD: AutomodConfig = {
  rate: { on: false, max: 10, action: "reject", minutes: 5 },
  mentions: { on: false, max: 8, action: "reject", minutes: 5 },
  words: [],
  links: { mode: "off", hosts: [] },
  caps: { on: false, percent: 80 },
  repeat: { on: false, count: 3 },
  client: "both",
  autoReport: false,
  exemptRoles: [],
  exemptChannels: [],
};

/** Thrown with a message that is safe to show to the person who edited the rules. */
export class AutomodError extends Error {}

const UUID = /^[0-9a-f-]{36}$/;
// Hosts: letters, digits, dots and hyphens (Unicode letters allowed for IDN), no scheme, no path.
const HOST = /^[\p{L}\p{N}][\p{L}\p{N}.-]*$/u;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

function obj(v: unknown, what: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new AutomodError(`${what} must be an object.`);
  for (const k of Object.keys(v)) if (!keys.includes(k)) throw new AutomodError(`Unknown field "${k}" in ${what}.`);
  return v as Record<string, unknown>;
}
const bool = (v: unknown, what: string): boolean => {
  if (typeof v !== "boolean") throw new AutomodError(`${what} must be true or false.`);
  return v;
};
const int = (v: unknown, what: string, min: number, max: number): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max)
    throw new AutomodError(`${what} must be a whole number from ${min} to ${max}.`);
  return v;
};
function strList(v: unknown, what: string, max: number, len: number, test: (s: string) => boolean): string[] {
  if (!Array.isArray(v) || v.length > max) throw new AutomodError(`${what} must be a list of at most ${max}.`);
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== "string") throw new AutomodError(`${what} must hold text only.`);
    const s = x.trim().normalize("NFC");
    if (!s || [...s].length > len || CONTROL.test(s) || !test(s))
      throw new AutomodError(`"${x.slice(0, 40)}" is not allowed in ${what}.`);
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

function serverRule(v: unknown, what: string, min: number, max: number): ServerRule {
  const o = obj(v, what, ["on", "max", "action", "minutes"]);
  const action = o.action;
  if (!AUTOMOD_ACTIONS.includes(action as AutomodAction)) throw new AutomodError(`${what} action is not valid.`);
  return {
    on: bool(o.on, `${what} switch`),
    max: int(o.max, `${what} limit`, min, max),
    action: action as AutomodAction,
    minutes: int(o.minutes, `${what} timeout`, AUTOMOD_LIMITS.timeoutMinMinutes, AUTOMOD_LIMITS.timeoutMaxMinutes),
  };
}

/** Normalises a host list entry: lower case, no leading `www.` is NOT stripped (a subdomain rule covers it). */
export const cleanHost = (h: string): string => h.toLowerCase().replace(/^\.+|\.+$/g, "");

/**
 * Validates untrusted input into a full config (every field required, unknown fields rejected, caps enforced).
 * Throws `AutomodError`. The result is what the Guild stores and every client evaluates.
 */
export function parseAutomod(raw: unknown): AutomodConfig {
  const o = obj(raw, "Automod rules", [
    "rate",
    "mentions",
    "words",
    "links",
    "caps",
    "repeat",
    "client",
    "autoReport",
    "exemptRoles",
    "exemptChannels",
  ]);
  const links = obj(o.links, "Links", ["mode", "hosts"]);
  if (!LINK_MODES.includes(links.mode as LinkMode)) throw new AutomodError("The link mode is not valid.");
  const hosts = strList(links.hosts, "link hosts", AUTOMOD_LIMITS.entries, AUTOMOD_LIMITS.hostLen, (s) =>
    HOST.test(cleanHost(s)),
  ).map(cleanHost);
  const words = strList(
    o.words,
    "blocked words",
    AUTOMOD_LIMITS.entries,
    AUTOMOD_LIMITS.wordLen,
    (s) => !/\s/.test(s) && /[\p{L}\p{N}]/u.test(s),
  );
  if (words.length + hosts.length > AUTOMOD_LIMITS.entries)
    throw new AutomodError(`Words and link hosts together can be at most ${AUTOMOD_LIMITS.entries}.`);
  const caps = obj(o.caps, "Caps", ["on", "percent"]);
  const repeat = obj(o.repeat, "Repeat", ["on", "count"]);
  if (!CLIENT_ACTIONS.includes(o.client as ClientAction)) throw new AutomodError("The client action is not valid.");
  const cfg: AutomodConfig = {
    rate: serverRule(o.rate, "Send rate", AUTOMOD_LIMITS.rateMin, AUTOMOD_LIMITS.rateMax),
    mentions: serverRule(o.mentions, "Mention limit", AUTOMOD_LIMITS.mentionMin, AUTOMOD_LIMITS.mentionMax),
    words,
    links: { mode: links.mode as LinkMode, hosts },
    caps: {
      on: bool(caps.on, "Caps switch"),
      percent: int(caps.percent, "Caps percent", AUTOMOD_LIMITS.capsMin, AUTOMOD_LIMITS.capsMax),
    },
    repeat: {
      on: bool(repeat.on, "Repeat switch"),
      count: int(repeat.count, "Repeat count", AUTOMOD_LIMITS.repeatMin, AUTOMOD_LIMITS.repeatMax),
    },
    client: o.client as ClientAction,
    autoReport: bool(o.autoReport, "Auto report switch"),
    exemptRoles: strList(
      o.exemptRoles,
      "exempt roles",
      AUTOMOD_LIMITS.exemptions,
      36,
      (s) => UUID.test(s) || s === "everyone",
    ),
    exemptChannels: strList(o.exemptChannels, "exempt channels", AUTOMOD_LIMITS.exemptions, 36, (s) => UUID.test(s)),
  };
  if (new TextEncoder().encode(JSON.stringify(cfg)).length > AUTOMOD_LIMITS.bytes)
    throw new AutomodError(`The rules are too large (at most ${AUTOMOD_LIMITS.bytes} bytes).`);
  return cfg;
}

/** Stored text -> config, falling back to the defaults for anything missing or damaged (never throws). */
export function loadAutomod(text: string | undefined | null): AutomodConfig {
  if (!text) return DEFAULT_AUTOMOD;
  try {
    return parseAutomod(JSON.parse(text));
  } catch {
    return DEFAULT_AUTOMOD;
  }
}

/** Does the config contain any client-evaluated rule? (Lets the client skip loading the evaluator.) */
export const hasClientRules = (c: AutomodConfig | null | undefined): boolean =>
  !!c && (c.words.length > 0 || c.links.mode !== "off" || c.caps.on || c.repeat.on);

/** Slow-mode presets in seconds (one tap per channel). 0 = off. */
export const SLOWMODE_PRESETS = [0, 5, 15, 60] as const;
