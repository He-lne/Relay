import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";

const version = (JSON.parse(readFileSync("./package.json", "utf8")) as { version: string }).version;
// Sortable build stamp (YYYYMMDDHHmm): the app compares it with version.json to know it is out of date.
const buildId = process.env.BUILD_ID ?? new Date().toISOString().replace(/\D/g, "").slice(0, 12);

/** Emits dist/client/version.json; scripts/gen-sw.mjs adds the content id and stamps sw.js after the build. */
function versionFile(): Plugin {
  return {
    name: "relay-version-json",
    generateBundle() {
      if (this.environment?.name !== "client") return;
      const body = { version, build: buildId, minBuild: process.env.MIN_BUILD ?? "" };
      this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify(body) });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare(), versionFile()],
  // Shown by "Copy diagnostics" (Settings > Appearance) and used by the update check. Replaced at build time.
  define: { __APP_VERSION__: JSON.stringify(version), __BUILD_ID__: JSON.stringify(buildId) },
});
