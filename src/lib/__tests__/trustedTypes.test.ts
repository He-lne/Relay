import { describe, expect, it } from "vitest";
import { sameOriginScriptUrl, scriptUrl } from "../trustedTypes";

describe("trusted script URLs", () => {
  it("allows same-origin paths", () => {
    expect(sameOriginScriptUrl("/sw.js")).toBe("/sw.js");
    expect(scriptUrl("/assets/worklet.js")).toBe("/assets/worklet.js");
  });

  it("refuses other origins and data URLs", () => {
    expect(() => sameOriginScriptUrl("https://evil.example/x.js")).toThrow();
    expect(() => sameOriginScriptUrl("//evil.example/x.js")).toThrow();
    expect(() => sameOriginScriptUrl("data:text/javascript,alert(1)")).toThrow();
    expect(() => scriptUrl("https://evil.example/x.js")).toThrow();
  });
});
