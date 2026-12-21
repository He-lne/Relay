import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("worker fetch handler", () => {
  it("answers unknown API routes with a JSON 404 and security headers", async () => {
    const res = await SELF.fetch("https://example.com/api/definitely-not-a-route");
    expect(res.status).toBe(404);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
  });
});
