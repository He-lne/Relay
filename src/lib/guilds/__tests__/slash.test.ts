import { describe, expect, it } from "vitest";
import type { BotSummary } from "../../../../shared/bots";
import { completion, filterCommands, parseInvocation, slashQuery } from "../slash";

const bots: BotSummary[] = [
  {
    id: "b1",
    name: "Dicey",
    avatarColor: null,
    commands: [
      {
        name: "roll",
        description: "Roll a die",
        options: [
          { name: "sides", description: "", type: "int", required: true },
          { name: "loud", description: "", type: "bool" },
          { name: "note", description: "", type: "string" },
        ],
      },
      { name: "ping", description: "Pong", options: [] },
    ],
  },
  {
    id: "b2",
    name: "Other Bot",
    avatarColor: null,
    commands: [{ name: "ping", description: "Other pong", options: [] }],
  },
];

describe("slashQuery", () => {
  it("is the partial command while the text is only a slash and a name", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/ro")).toBe("ro");
    expect(slashQuery("/RO")).toBe("ro");
    expect(slashQuery("/roll 3")).toBeNull();
    expect(slashQuery("hello")).toBeNull();
    expect(slashQuery(" /roll")).toBeNull();
    expect(slashQuery("//")).toBeNull();
  });
});

describe("filterCommands", () => {
  it("lists everything for a bare slash, prefix matches first, at most 8", () => {
    expect(filterCommands(bots, "").map((m) => m.command.name)).toEqual(["roll", "ping", "ping"]);
    expect(filterCommands(bots, "ro").map((m) => m.command.name)).toEqual(["roll"]);
    expect(filterCommands(bots, "ing").map((m) => m.command.name)).toEqual(["ping", "ping"]);
    expect(filterCommands(bots, "zzz")).toEqual([]);
    const many: BotSummary[] = [
      {
        id: "x",
        name: "X",
        avatarColor: null,
        commands: Array.from({ length: 25 }, (_, i) => ({ name: "c" + i, description: "", options: [] })),
      },
    ];
    expect(filterCommands(many, "")).toHaveLength(8);
  });
});

describe("completion", () => {
  it("is /name, or /bot:name when two bots share the name", () => {
    expect(completion(bots, { bot: bots[0], command: bots[0].commands[0] })).toBe("/roll ");
    expect(completion(bots, { bot: bots[0], command: bots[0].commands[1] })).toBe("/dicey:ping ");
    expect(completion(bots, { bot: bots[1], command: bots[1].commands[0] })).toBe("/other-bot:ping ");
  });
});

describe("parseInvocation", () => {
  it("maps arguments to options by position and types them", () => {
    expect(parseInvocation(bots, "/roll 20")).toEqual({
      ok: true,
      botId: "b1",
      command: "roll",
      options: { sides: 20 },
    });
    expect(parseInvocation(bots, "/roll 20 true hello big world")).toEqual({
      ok: true,
      botId: "b1",
      command: "roll",
      options: { sides: 20, loud: true, note: "hello big world" },
    });
    expect(parseInvocation(bots, '/roll 6 no "two words"')).toMatchObject({
      options: { sides: 6, loud: false, note: "two words" },
    });
  });
  it("reports what is wrong instead of sending", () => {
    expect(parseInvocation(bots, "/roll")).toEqual({ ok: false, reason: "missing", option: "sides" });
    expect(parseInvocation(bots, "/roll six")).toEqual({ ok: false, reason: "type", option: "sides" });
    expect(parseInvocation(bots, "/roll 1.5")).toEqual({ ok: false, reason: "type", option: "sides" });
    expect(parseInvocation(bots, "/roll 3 maybe")).toEqual({ ok: false, reason: "type", option: "loud" });
    expect(parseInvocation(bots, "/ping extra")).toEqual({ ok: false, reason: "toomany" });
    expect(parseInvocation(bots, "/nope")).toEqual({ ok: false, reason: "unknown" });
    expect(parseInvocation(bots, "hello")).toEqual({ ok: false, reason: "unknown" });
  });
  it("resolves ambiguous names through /bot:name, and the first bot otherwise", () => {
    expect(parseInvocation(bots, "/other-bot:ping")).toMatchObject({ ok: true, botId: "b2" });
    expect(parseInvocation(bots, "/ping")).toMatchObject({ ok: true, botId: "b1" });
  });
  it("caps a string value at 200 characters", () => {
    expect(parseInvocation(bots, "/roll 3 yes " + "x".repeat(201))).toEqual({
      ok: false,
      reason: "type",
      option: "note",
    });
  });
});
