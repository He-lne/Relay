import { describe, expect, it } from "vitest";
import { array, bool, int, object, oneOf, optional, readBody, string } from "../schema";

const rule = object({
  name: string(10, { min: 1 }),
  n: optional(int(0, 5)),
  on: optional(bool()),
  mode: optional(oneOf(["a", "b"] as const)),
  ids: optional(array(string(36), 2)),
});

const req = (body: string) =>
  new Request("https://x.test/", { method: "POST", headers: { "Content-Type": "application/json" }, body });

describe("schema validator", () => {
  it("accepts a valid body and trims text", async () => {
    expect(await readBody(req('{"name":"  hi ","n":3,"on":true,"mode":"a","ids":["x"]}'), rule)).toEqual({
      name: "hi",
      n: 3,
      on: true,
      mode: "a",
      ids: ["x"],
    });
  });

  it("treats null and missing optionals the same", async () => {
    expect(await readBody(req('{"name":"x","n":null}'), rule)).toEqual({ name: "x" });
  });

  it.each([
    ['{"name":"x","extra":1}', "unknown field"],
    ['{"name":"x","__proto__":{"a":1},"constructor":1}', "unknown field"],
    ['{"name":""}', "at least"],
    ['{"name":"01234567890"}', "at most"],
    ['{"name":5}', "expected text"],
    ['{"name":"x","n":1.5}', "whole number"],
    ['{"name":"x","n":6}', "between"],
    ['{"name":"x","n":"3"}', "whole number"],
    ['{"name":"x","on":"yes"}', "true or false"],
    ['{"name":"x","mode":"z"}', "unknown option"],
    ['{"name":"x","ids":["a","b","c"]}', "at most 2"],
    ['{"name":"x","ids":"a"}', "expected a list"],
    ["[]", "expected an object"],
    ["null", "expected an object"],
    ["{bad", "Invalid JSON"],
  ])("rejects %s with 400", async (body, message) => {
    await expect(readBody(req(body), rule)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining(message),
    });
  });

  it("refuses oversized bodies before parsing", async () => {
    await expect(readBody(req(JSON.stringify({ name: "x".repeat(9000) })), rule)).rejects.toMatchObject({
      status: 413,
    });
  });
});
