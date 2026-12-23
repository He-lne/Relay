import { describe, expect, it, vi } from "vitest";
import { castVote } from "../pollVote";

describe("castVote", () => {
  it("single answer: takes back the old vote, then adds the new one", async () => {
    const calls: string[] = [];
    await castVote(async (e) => void calls.push(e), { multi: false, mine: ["A"], pick: "B" });
    expect(calls).toEqual(["A", "B"]);
  });
  it("multi answer: only toggles the picked option", async () => {
    const calls: string[] = [];
    await castVote(async (e) => void calls.push(e), { multi: true, mine: ["A"], pick: "B" });
    expect(calls).toEqual(["B"]);
  });
  it("restores the old vote and reports the error when the new vote fails", async () => {
    const calls: string[] = [];
    const toggle = vi.fn(async (e: string) => {
      calls.push(e);
      if (e === "B") throw new Error("offline");
    });
    await expect(castVote(toggle, { multi: false, mine: ["A"], pick: "B" })).rejects.toThrow("offline");
    expect(calls).toEqual(["A", "B", "A"]);
  });
  it("tapping your own single answer again removes it", async () => {
    const calls: string[] = [];
    await castVote(async (e) => void calls.push(e), { multi: false, mine: ["A"], pick: "A" });
    expect(calls).toEqual(["A"]);
  });
});
