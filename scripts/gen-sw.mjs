// Post-build step: stamps dist/client/sw.js with the build id and the hashed precache list, writes the content id into
// dist/client/version.json, and appends cache rules to dist/client/_headers (public/_headers stays the security-header
// source of truth; shared/securityHeaders.ts is not touched). Run by `npm run build`.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SKIP = new Set(["sw.js", "version.json", "_headers", "index.html", ".assetsignore"]);

/** URLs the service worker precaches: the shell root, hashed assets, icons, manifest. Never sw.js, version.json, maps or /api. */
export function precacheList(relPaths) {
  const out = new Set(["/"]);
  for (const p of relPaths) {
    const rel = p.split(sep).join("/");
    if (SKIP.has(rel) || rel.endsWith(".map") || rel.startsWith("api/")) continue;
    out.add(`/${rel}`);
  }
  return [...out].sort();
}

/** Short hash of every precached file's name and bytes: identical content gives an identical id. */
export function contentId(fileMap) {
  const h = createHash("sha256");
  for (const name of [...fileMap.keys()].sort()) h.update(name).update("\0").update(fileMap.get(name)).update("\0");
  return h.digest("hex").slice(0, 12);
}

export function renderSw(template, { build, cacheId, precache }) {
  const out = template
    .replace(/"__BUILD_ID__"/, JSON.stringify(build))
    .replace(/"__CACHE_ID__"/, JSON.stringify(cacheId))
    .replace(/\[\/\*PRECACHE\*\/\]/, JSON.stringify(precache));
  if (out === template || out.includes("__BUILD_ID__") || out.includes("/*PRECACHE*/"))
    throw new Error("gen-sw: sw.js is missing its build markers");
  return out;
}

const walk = (dir, base = dir) =>
  readdirSync(dir).flatMap((n) => {
    const full = join(dir, n);
    return statSync(full).isDirectory() ? walk(full, base) : [relative(base, full)];
  });

const CACHE_RULES = `
/sw.js
  Cache-Control: no-cache
/version.json
  Cache-Control: no-cache
/manifest.webmanifest
  Cache-Control: no-cache
/assets/*
  Cache-Control: public, max-age=31536000, immutable
`;

export function stampDist(dir) {
  const rels = walk(dir);
  const precache = precacheList(rels);
  const bytes = new Map(precache.filter((u) => u !== "/").map((u) => [u, readFileSync(join(dir, u.slice(1)))]));
  bytes.set("/", readFileSync(join(dir, "index.html")));
  const cacheId = contentId(bytes);
  const versionPath = join(dir, "version.json");
  const v = existsSync(versionPath) ? JSON.parse(readFileSync(versionPath, "utf8")) : {};
  const build = v.build ?? new Date().toISOString().replace(/\D/g, "").slice(0, 12);
  writeFileSync(versionPath, JSON.stringify({ ...v, build, id: cacheId }));
  const swPath = join(dir, "sw.js");
  writeFileSync(swPath, renderSw(readFileSync(swPath, "utf8"), { build, cacheId, precache }));
  const hp = join(dir, "_headers");
  const base = existsSync(hp) ? readFileSync(hp, "utf8").replace(/\n+$/, "\n") : "";
  if (!base.includes("/sw.js\n")) writeFileSync(hp, base + CACHE_RULES);
  return { build, cacheId, precache };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const r = stampDist(process.argv[2] ?? "dist/client");
  console.log(`gen-sw: build ${r.build}, id ${r.cacheId}, ${r.precache.length} precached files`);
}
