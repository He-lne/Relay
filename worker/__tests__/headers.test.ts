import headersFile from "../../public/_headers?raw";
import { describe, expect, it } from "vitest";
import { API_HEADERS, PAGE_CSP, PAGE_HEADERS, renderHeadersFile } from "../../shared/securityHeaders";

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
