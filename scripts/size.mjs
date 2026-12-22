// Bundle report: the initial JS is the main chunk plus every chunk it imports statically (transitively).
// Measuring only index-*.js let the bundler move shared code between chunks and hide or fake growth.
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const dir = "dist/client/assets";
const budget = JSON.parse(readFileSync(new URL("./size-budget.json", import.meta.url), "utf8"));
const files = readdirSync(dir).filter((f) => /^index-.*\.js$/.test(f));
if (files.length !== 1) {
  console.error(`size: expected one dist/client/assets/index-*.js, found ${files.length}. Run npm run build first.`);
  process.exit(1);
}
const seen = new Set();
const walk = (name) => {
  if (seen.has(name)) return;
  seen.add(name);
  const code = readFileSync(`${dir}/${name}`, "utf8");
  // Static imports only: `from"./x.js"` and bare `import"./x.js"`; dynamic `import("./x.js")` stays lazy.
  for (const m of code.matchAll(/(?:from|import)\s*"\.\/([\w.-]+\.js)"/g)) walk(m[1]);
};
walk(files[0]);
const bufs = [...seen].map((f) => readFileSync(`${dir}/${f}`));
const raw = bufs.reduce((n, b) => n + b.length, 0);
const gzip = bufs.reduce((n, b) => n + gzipSync(b).length, 0);
const kb = (n) => `${(n / 1000).toFixed(1)} kB`;
console.log(
  `initial JS (${seen.size} chunks, main ${files[0]}): ${kb(raw)} raw (budget ${kb(budget.mainJsBytes)}), ${kb(gzip)} gzip (budget ${kb(budget.mainJsGzipBytes)}, target ${kb(budget.targetGzipBytes)})`,
);
if (raw > budget.mainJsBytes || gzip > budget.mainJsGzipBytes) {
  console.error("size: over budget.");
  process.exit(1);
}
