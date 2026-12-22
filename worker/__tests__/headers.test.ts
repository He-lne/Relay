import headersFile from "../../public/_headers?raw";
import { describe, expect, it } from "vitest";
import { API_HEADERS, CACHE_RULES, PAGE_CSP, PAGE_HEADERS, renderHeadersFile } from "../../shared/securityHeaders";

describe("security headers", () => {
  it("public/_headers matches the shared definition (run `npm run headers` to regenerate)", () => {
    expect(headersFile).toBe(renderHeadersFile(PAGE_HEADERS));
  });

  it("page CSP has no unsafe-inline for scripts or style elements and forbids framing", () => {
    expect(PAGE_CSP).toMatch(/script-src 'self' 'wasm-unsafe-eval'(;|$)/);
    expect(PAGE_CSP).toMatch(/style-src 'self'(;|$)/);
    expect(PAGE_CSP).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(PAGE_CSP).toContain("frame-ancestors 'none'");
    expect(PAGE_CSP).toContain("require-trusted-types-for 'script'");
  });

  it("the service worker, version file and manifest revalidate; hashed assets are immutable", () => {
    const rules = new Map<string, string>();
    let path = "";
    for (const line of CACHE_RULES.split("\n")) {
      if (line.startsWith("/")) path = line.trim();
      else if (line.trim()) rules.set(path, line.trim());
    }
    expect(rules.get("/sw.js")).toBe("Cache-Control: no-cache");
    expect(rules.get("/version.json")).toBe("Cache-Control: no-cache");
    expect(rules.get("/manifest.webmanifest")).toBe("Cache-Control: no-cache");
    expect(rules.get("/assets/*")).toBe("Cache-Control: public, max-age=31536000, immutable");
  });

  it("permissions policy allows capture only for our own origin", () => {
    const pp = PAGE_HEADERS["Permissions-Policy"];
    for (const f of ["camera", "microphone", "display-capture"]) expect(pp).toContain(`${f}=(self)`);
    expect(pp).toContain("geolocation=()");
  });

  it("API responses are sandboxed with no default sources", () => {
    expect(API_HEADERS["Content-Security-Policy"]).toContain("default-src 'none'");
    expect(API_HEADERS["Content-Security-Policy"]).toContain("sandbox");
  });
});
