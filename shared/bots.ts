import { cleanLine } from "./profile";
/**
 * Webhooks and per-server bots (Phase 8h/8i): limits, the slash-command schema and the plaintext rules, shared by the
 * Guild Durable Object, the Worker routes and the client. Everything a webhook or bot posts is plaintext-marked
 * (epoch 0) and says so in the UI; bots never receive messages, only the slash commands people choose to send them.
 */

export const BOT_LIMITS = {
  webhooksPerGuild: 10,
  botsPerGuild: 3,
  commandsPerBot: 25,
  optionsPerCommand: 5,
  name: 32,
  description: 100,
  content: 2000,
  /** Largest webhook / bot REST body, characters. */
  bodyChars: 4096,
  /** Posts per minute per webhook or bot (in memory), per day per webhook or bot, per guild, and for the whole app. */
  perMinute: 30,
  perDay: 500,
  perDayGuild: 1000,
  perDayApp: 3000,
  /** Slash commands: per person per window, and per guild per day. */
  interactPerUser: 5,
  interactWindowMs: 10_000,
  interactPerDayGuild: 500,
  interactionTtlMs: 60_000,
  /** One command-list rewrite per bot per window (the list is rewritten and every member refetches the structure). */
  commandsCooldownMs: 60_000,
  optionString: 200,
  /** Largest `interact` socket frame, characters. */
  interactFrame: 1500,
} as const;

export const COMMAND_NAME_RE = /^[a-z0-9_-]{1,32}$/;
export const OPTION_TYPES = ["string", "int", "bool"] as const;
type OptionType = (typeof OPTION_TYPES)[number];
export const BOT_SCOPES = ["commands", "post"] as const;
export type BotScope = (typeof BOT_SCOPES)[number];

interface CommandOption {
  name: string;
  description: string;
  type: OptionType;
  required?: boolean;
}
export interface BotCommand {
  name: string;
  description: string;
  options: CommandOption[];
}
export type OptionValue = string | number | boolean;

/** What members' clients see of a bot (structure payload): never a token or hash. */
export interface BotSummary {
  id: string;
  name: string;
  avatarColor: string | null;
  commands: BotCommand[];
}

/** A message-less plain-text error with an HTTP-ish meaning; callers turn it into a 400. */
export class BotError extends Error {}

const bad = (why: string): never => {
  throw new BotError(why);
};

const exact = (v: unknown, keys: readonly string[], what: string): Record<string, unknown> => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return bad(`${what} must be an object.`);
  for (const k of Object.keys(v)) if (!keys.includes(k)) return bad(`Unknown field "${k}" in ${what}.`);
  return v as Record<string, unknown>;
};

const text = (v: unknown, max: number, what: string): string => {
  if (typeof v !== "string") return bad(`${what} must be text.`);
  if (v.length > max) return bad(`${what} is longer than ${max} characters.`);
  return v;
};

/** The command list a bot registers. Replaces its whole list; validated field by field, nothing unknown passes. */
export function parseCommands(v: unknown): BotCommand[] {
  if (!Array.isArray(v)) return bad("commands must be a list.");
  if (v.length > BOT_LIMITS.commandsPerBot) return bad(`At most ${BOT_LIMITS.commandsPerBot} commands per bot.`);
  const seen = new Set<string>();
  return v.map((raw) => {
    const c = exact(raw, ["name", "description", "options"], "a command");
    const name = text(c.name, BOT_LIMITS.name, "Command name");
    if (!COMMAND_NAME_RE.test(name)) return bad("Command names use a-z, 0-9, _ and - (1 to 32).");
    if (seen.has(name)) return bad(`Command "${name}" is listed twice.`);
    seen.add(name);
    const description = text(c.description ?? "", BOT_LIMITS.description, "Description");
    const optsRaw = c.options ?? [];
    if (!Array.isArray(optsRaw)) return bad("options must be a list.");
    if (optsRaw.length > BOT_LIMITS.optionsPerCommand) return bad(`At most ${BOT_LIMITS.optionsPerCommand} options.`);
    const names = new Set<string>();
    const options = optsRaw.map((o): CommandOption => {
      const x = exact(o, ["name", "description", "type", "required"], "an option");
      const on = text(x.name, BOT_LIMITS.name, "Option name");
      if (!COMMAND_NAME_RE.test(on)) return bad("Option names use a-z, 0-9, _ and - (1 to 32).");
      if (names.has(on)) return bad(`Option "${on}" is listed twice.`);
      names.add(on);
      if (typeof x.type !== "string" || !(OPTION_TYPES as readonly string[]).includes(x.type))
        return bad("Option type is string, int or bool.");
      if (x.required !== undefined && typeof x.required !== "boolean") return bad("required must be true or false.");
      return {
        name: on,
        description: text(x.description ?? "", BOT_LIMITS.description, "Option description"),
        type: x.type as OptionType,
        required: x.required === true,
      };
    });
    return { name, description, options };
  });
}

/** Checks an invocation's option values against the command definition; returns them in declared order. */
export function parseOptionValues(cmd: BotCommand, raw: unknown): Record<string, OptionValue> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return bad("options must be an object.");
  const given = raw as Record<string, unknown>;
  for (const k of Object.keys(given)) if (!cmd.options.some((o) => o.name === k)) return bad(`Unknown option "${k}".`);
  const out: Record<string, OptionValue> = {};
  for (const o of cmd.options) {
    const v = Object.hasOwn(given, o.name) ? given[o.name] : undefined;
    if (v === undefined) {
      if (o.required) return bad(`Option "${o.name}" is required.`);
      continue;
    }
    if (o.type === "string") {
      if (typeof v !== "string" || v.length > BOT_LIMITS.optionString)
        return bad(`Option "${o.name}" is too long or not text.`);
    } else if (o.type === "int") {
      if (typeof v !== "number" || !Number.isSafeInteger(v)) return bad(`Option "${o.name}" must be a whole number.`);
    } else if (typeof v !== "boolean") return bad(`Option "${o.name}" must be true or false.`);
    out[o.name] = v;
  }
  return out;
}

interface InteractFrame {
  botId: string;
  channelId: string;
  command: string;
  options: Record<string, unknown>;
}
const UUID = /^[0-9a-f-]{36}$/;

/** The one client-to-server frame bots add: `{type:"interact", botId, channelId, command, options}`. Null when malformed. */
export function parseInteractFrame(v: unknown): InteractFrame | null {
  try {
    const f = exact(v, ["type", "botId", "channelId", "command", "options"], "the frame");
    if (f.type !== "interact") return null;
    if (typeof f.botId !== "string" || !UUID.test(f.botId)) return null;
    if (typeof f.channelId !== "string" || !UUID.test(f.channelId)) return null;
    if (typeof f.command !== "string" || !COMMAND_NAME_RE.test(f.command)) return null;
    const options = f.options ?? {};
    if (typeof options !== "object" || options === null || Array.isArray(options)) return null;
    return { botId: f.botId, channelId: f.channelId, command: f.command, options: options as Record<string, unknown> };
  } catch {
    return null;
  }
}

/** Breaks mention tokens so they render as plain text (a zero-width space after the opening character). */
export const defangMentions = (s: string): string =>
  s
    .replace(/<([@#])/g, "<\u200B$1")
    .replace(/@everyone/g, "@\u200Beveryone")
    .replace(/@here/g, "@\u200Bhere");

/** Message text from a webhook or bot: control characters out, trimmed, 1 to 2000 characters. Not yet defanged. */
export function cleanContent(v: string): string {
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]+/g, "").trim();
  if (!t) return bad("content is empty.");
  if (t.length > BOT_LIMITS.content) return bad(`content is longer than ${BOT_LIMITS.content} characters.`);
  return t;
}

/** A webhook or bot display name: 1 to 32 characters, no control, bidi or zero-width characters. */
export function cleanName(v: string): string {
  // Same cleaner as profile names: no bidi or zero-width characters, so a name cannot pose as a member.
  const t = cleanLine(v);
  if (!t || t.length > BOT_LIMITS.name) return bad(`Names are 1 to ${BOT_LIMITS.name} characters.`);
  return t;
}

/** Synthetic author ids of plaintext posts. Never a user id (those are UUIDs). */
export const isIntegrationAuthor = (id: string): boolean => id.startsWith("wh:") || id.startsWith("bot:");
