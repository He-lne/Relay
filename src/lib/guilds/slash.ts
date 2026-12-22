import { BOT_LIMITS, COMMAND_NAME_RE, type BotCommand, type BotSummary, type OptionValue } from "../../../shared/bots";

/** Slash-command helpers for the composer (Phase 8i). Pure: no network, no store. */

export interface SlashMatch {
  bot: BotSummary;
  command: BotCommand;
}

const MAX_SHOWN = 8;
const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "bot";

/** The partial command name while the whole text is "/" plus a name (no space yet), else null. */
export function slashQuery(text: string): string | null {
  const m = /^\/([a-zA-Z0-9_-]*)$/.exec(text);
  return m ? m[1].toLowerCase() : null;
}

/** Commands whose name contains the query, names that start with it first, at most 8. */
export function filterCommands(bots: readonly BotSummary[], query: string): SlashMatch[] {
  const all = bots.flatMap((bot) => bot.commands.map((command) => ({ bot, command })));
  const hit = all.filter((m) => m.command.name.includes(query));
  const rank = (m: SlashMatch) => (m.command.name.startsWith(query) ? 0 : 1);
  return hit.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_SHOWN);
}

/** What picking an entry types: `/name `, or `/bot:name ` when another bot has a command with the same name. */
export function completion(bots: readonly BotSummary[], m: SlashMatch): string {
  const clash = bots.some((b) => b.id !== m.bot.id && b.commands.some((c) => c.name === m.command.name));
  return clash ? `/${slug(m.bot.name)}:${m.command.name} ` : `/${m.command.name} `;
}

export type Invocation =
  | { ok: true; botId: string; command: string; options: Record<string, OptionValue> }
  | { ok: false; reason: "unknown" | "missing" | "type" | "toomany"; option?: string };

function tokens(rest: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (let m = re.exec(rest); m; m = re.exec(rest)) out.push(m[1] ?? m[2]);
  return out;
}

/** Turns `/name arg arg` into a typed invocation, or says what is wrong. The last text option takes the rest of the line. */
export function parseInvocation(bots: readonly BotSummary[], text: string): Invocation {
  const head = /^\/([a-zA-Z0-9_:-]{1,70})(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!head) return { ok: false, reason: "unknown" };
  const [, word, rest = ""] = head;
  const [first, second] = word.toLowerCase().split(":");
  const wanted = second === undefined ? first : second;
  if (!COMMAND_NAME_RE.test(wanted)) return { ok: false, reason: "unknown" };
  const pool = second === undefined ? bots : bots.filter((b) => slug(b.name) === first);
  const bot = pool.find((b) => b.commands.some((c) => c.name === wanted));
  const command = bot?.commands.find((c) => c.name === wanted);
  if (!bot || !command) return { ok: false, reason: "unknown" };

  const options: Record<string, OptionValue> = {};
  let remaining = rest.trim();
  const defs = command.options;
  for (let i = 0; i < defs.length; i++) {
    const def = defs[i];
    if (!remaining) {
      if (def.required) return { ok: false, reason: "missing", option: def.name };
      continue;
    }
    let raw: string;
    if (def.type === "string" && i === defs.length - 1) {
      raw =
        remaining.startsWith('"') &&
        remaining.endsWith('"') &&
        remaining.length > 1 &&
        !remaining.slice(1, -1).includes('"')
          ? remaining.slice(1, -1)
          : remaining;
      remaining = "";
    } else {
      const t = tokens(remaining)[0] ?? "";
      const used = remaining.startsWith('"') ? t.length + 2 : t.length;
      raw = t;
      remaining = remaining.slice(used).trim();
    }
    if (def.type === "int") {
      if (!/^-?\d{1,15}$/.test(raw)) return { ok: false, reason: "type", option: def.name };
      options[def.name] = Number(raw);
    } else if (def.type === "bool") {
      const v = raw.toLowerCase();
      if (["true", "yes", "on", "1"].includes(v)) options[def.name] = true;
      else if (["false", "no", "off", "0"].includes(v)) options[def.name] = false;
      else return { ok: false, reason: "type", option: def.name };
    } else {
      if (raw.length > BOT_LIMITS.optionString) return { ok: false, reason: "type", option: def.name };
      options[def.name] = raw;
    }
  }
  if (remaining) return { ok: false, reason: "toomany" };
  return { ok: true, botId: bot.id, command: command.name, options };
}
