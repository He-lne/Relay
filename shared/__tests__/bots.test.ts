import { describe, expect, it } from "vitest";
import {
  BOT_LIMITS,
  BotError,
  cleanContent,
  defangMentions,
  parseCommands,
  parseInteractFrame,
  parseOptionValues,
  type BotCommand,
} from "../bots";

const cmd = (over: Partial<BotCommand> = {}): BotCommand => ({
  name: "roll",
  description: "Roll dice",
  options: [],
  ...over,
});

describe("command schema", () => {
  it("accepts a normal list and fills defaults", () => {
    const out = parseCommands([
      { name: "roll", description: "Roll", options: [{ name: "sides", description: "n", type: "int" }] },
    ]);
    expect(out[0].options[0]).toEqual({ name: "sides", description: "n", type: "int", required: false });
  });
  it("rejects bad names, long descriptions, unknown fields and types", () => {
    expect(() => parseCommands([cmd({ name: "Roll" })])).toThrow(BotError);
    expect(() => parseCommands([cmd({ name: "a b" })])).toThrow(BotError);
    expect(() => parseCommands([cmd({ name: "x".repeat(33) })])).toThrow(BotError);
    expect(() => parseCommands([cmd({ description: "d".repeat(101) })])).toThrow(BotError);
    expect(() => parseCommands([{ ...cmd(), extra: 1 }])).toThrow(BotError);
    expect(() => parseCommands([cmd({ options: [{ name: "a", description: "", type: "user" as never }] })])).toThrow(
      BotError,
    );
  });
  it("caps commands at 25, options at 5, and refuses duplicates", () => {
    const many = Array.from({ length: BOT_LIMITS.commandsPerBot + 1 }, (_, i) => cmd({ name: "c" + i }));
    expect(() => parseCommands(many)).toThrow(BotError);
    expect(parseCommands(many.slice(0, 25))).toHaveLength(25);
    const six = Array.from({ length: 6 }, (_, i) => ({ name: "o" + i, description: "", type: "string" as const }));
    expect(() => parseCommands([cmd({ options: six })])).toThrow(BotError);
    expect(() => parseCommands([cmd(), cmd()])).toThrow(BotError);
    const dupe = [
      { name: "a", description: "", type: "string" as const },
      { name: "a", description: "", type: "int" as const },
    ];
    expect(() => parseCommands([cmd({ options: dupe })])).toThrow(BotError);
  });
});

describe("option values", () => {
  const c = cmd({
    options: [
      { name: "n", description: "", type: "int", required: true },
      { name: "flag", description: "", type: "bool" },
      { name: "text", description: "", type: "string" },
    ],
  });
  it("checks types and required options", () => {
    expect(parseOptionValues(c, { n: 3, flag: true, text: "hi" })).toEqual({ n: 3, flag: true, text: "hi" });
    expect(() => parseOptionValues(c, {})).toThrow(BotError);
    expect(() => parseOptionValues(c, { n: "3" })).toThrow(BotError);
    expect(() => parseOptionValues(c, { n: 1.5 })).toThrow(BotError);
    expect(() => parseOptionValues(c, { n: 1, flag: "yes" })).toThrow(BotError);
    expect(() => parseOptionValues(c, { n: 1, nope: 1 })).toThrow(BotError);
    expect(() => parseOptionValues(c, { n: 1, text: "x".repeat(BOT_LIMITS.optionString + 1) })).toThrow(BotError);
  });
});

describe("interact frame", () => {
  const ok = {
    type: "interact",
    botId: crypto.randomUUID(),
    channelId: crypto.randomUUID(),
    command: "roll",
    options: {},
  };
  it("accepts the documented shape only", () => {
    expect(parseInteractFrame(ok)).toMatchObject({ command: "roll" });
    expect(parseInteractFrame({ ...ok, extra: 1 })).toBeNull();
    expect(parseInteractFrame({ ...ok, command: "Bad Name" })).toBeNull();
    expect(parseInteractFrame({ ...ok, botId: "x" })).toBeNull();
    expect(parseInteractFrame({ ...ok, options: [] })).toBeNull();
  });
});

describe("plain content", () => {
  it("breaks every mention form but leaves normal text alone", () => {
    const s = defangMentions("hi @everyone <@abc> <@&role> <#chan> ok");
    expect(s).not.toContain("@everyone");
    expect(s).not.toMatch(/<@/);
    expect(s).not.toMatch(/<#/);
    expect(s.replace(/\u200B/g, "")).toBe("hi @everyone <@abc> <@&role> <#chan> ok");
  });
  it("trims, strips control characters and enforces 1..2000", () => {
    expect(cleanContent("  hi\u0000 there \n")).toBe("hi there");
    expect(() => cleanContent("   ")).toThrow(BotError);
    expect(() => cleanContent("x".repeat(2001))).toThrow(BotError);
    expect(cleanContent("x".repeat(2000))).toHaveLength(2000);
  });
});
