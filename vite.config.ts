import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";

const version = (JSON.parse(readFileSync("./package.json", "utf8")) as { version: string }).version;

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare()],
  // Shown by "Copy diagnostics" (Settings > Appearance). Replaced at build time.
  define: { __APP_VERSION__: JSON.stringify(version) },
});
