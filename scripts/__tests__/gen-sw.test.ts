import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script
import { contentId, precacheList, renderSw, stampDist } from "../gen-sw.mjs";

const files = (extra: Record<string, string> = {}) => ({
  "index.html": "<html>",
  "sw.js": "sw",
  "version.json": "{}",
  _headers: "/*",
  "manifest.webmanifest": "{}",
  "icon-192.png": "png",
  "assets/index-AAA.js": "a",
  "assets/index-AAA.js.map": "map",
  "assets/style-BBB.css": "b",
  "assets/font-CCC.woff2": "c",
  ...extra,
});

describe("precacheList", () => {
  it("lists hashed assets, icons and the shell root, and skips sw, version, headers, maps and /api", () => {
    const list: string[] = precacheList(Object.keys(files({ "api/x.json": "no" })));
    expect(list).toContain("/");
    expect(list).toContain("/assets/index-AAA.js");
    expect(list).toContain("/assets/style-BBB.css");
    expect(list).toContain("/assets/font-CCC.woff2");
    expect(list).toContain("/icon-192.png");
    for (const bad of ["/sw.js", "/version.json", "/_headers", "/index.html", "/assets/index-AAA.js.map"])
      expect(list).not.toContain(bad);
    expect(list.some((u) => u.startsWith("/api"))).toBe(false);
  });
  it("is deterministic", () => {
    const a = precacheList(Object.keys(files()).reverse());
    expect(a).toEqual(precacheList(Object.keys(files())));
    expect(a).toEqual([...a].sort());
  });
});

describe("contentId", () => {
  it("is stable for the same content and changes when a file changes", () => {
    const m = (o: Record<string, string>) => new Map(Object.entries(o).map(([k, v]) => [k, Buffer.from(v)]));
    const a = contentId(m(files()));
    expect(contentId(m(files()))).toBe(a);
    expect(contentId(m(files({ "assets/index-AAA.js": "changed" })))).not.toBe(a);
  });
});

describe("renderSw / stampDist", () => {
  it("injects the build id and list, and refuses a template without markers", () => {
    const tpl = `const BUILD = "__BUILD_ID__"; const CACHE_ID = "__CACHE_ID__"; const PRECACHE = [/*PRECACHE*/];`;
    const out = renderSw(tpl, { build: "202612221530", cacheId: "abc", precache: ["/", "/assets/a.js"] });
    expect(out).toContain('"202612221530"');
    expect(out).toContain('["/","/assets/a.js"]');
    expect(() => renderSw("nothing", { build: "x", cacheId: "y", precache: [] })).toThrow();
  });
  it("writes version.json and a stamped sw.js into a dist folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "relay-dist-"));
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "index.html"), "<html>");
    writeFileSync(join(dir, "assets/a-1.js"), "x");
    writeFileSync(join(dir, "_headers"), "/*\n  X-A: b\n");
    writeFileSync(
      join(dir, "sw.js"),
      `const BUILD = "__BUILD_ID__"; const CACHE_ID = "__CACHE_ID__"; const PRECACHE = [/*PRECACHE*/];`,
    );
    writeFileSync(join(dir, "version.json"), JSON.stringify({ version: "1.2.3", build: "202612221530", minBuild: "" }));
    const r = stampDist(dir);
    const v = JSON.parse(readFileSync(join(dir, "version.json"), "utf8"));
    expect(v).toMatchObject({ version: "1.2.3", build: "202612221530", id: r.cacheId });
    expect(readFileSync(join(dir, "sw.js"), "utf8")).toContain('"/assets/a-1.js"');
    const headers = readFileSync(join(dir, "_headers"), "utf8");
    expect(headers).toContain("/sw.js\n  Cache-Control: no-cache");
    expect(headers).toContain("/assets/*\n  Cache-Control: public, max-age=31536000, immutable");
    expect(headers).toContain("/version.json");
  });
});
