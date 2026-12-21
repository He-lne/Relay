// Bundle report: prints the main JS chunk size (raw + gzip) and fails above the budget.
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const dir = "dist/client/assets";
const budget = JSON.parse(readFileSync(new URL("./size-budget.json", import.meta.url), "utf8"));
const files = readdirSync(dir).filter((f) => /^index-.*\.js$/.test(f));
if (files.length !== 1) {
  console.error(`size: expected one dist/client/assets/index-*.js, found ${files.length}. Run npm run build first.`);
  process.exit(1);
}
const buf = readFileSync(`${dir}/${files[0]}`);
const raw = buf.length;
const gzip = gzipSync(buf).length;
const kb = (n) => `${(n / 1000).toFixed(1)} kB`;
console.log(
  `main JS ${files[0]}: ${kb(raw)} raw (budget ${kb(budget.mainJsBytes)}), ${kb(gzip)} gzip (budget ${kb(budget.mainJsGzipBytes)}, target ${kb(budget.targetGzipBytes)})`,
);
if (raw > budget.mainJsBytes || gzip > budget.mainJsGzipBytes) {
  console.error("size: over budget.");
  process.exit(1);
}
