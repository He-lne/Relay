import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 5199);

// Every test runs at desktop (1440) and phone (390) width, in light and dark.
const sizes = {
  desktop: { viewport: { width: 1440, height: 900 } },
  phone: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } },
};

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  reporter: [["list"]],
  outputDir: "test-results",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: Object.entries(sizes).flatMap(([size, base]) =>
    (["light", "dark"] as const).map((scheme) => ({
      name: `${size}-${scheme}`,
      use: { ...base, colorScheme: scheme },
    })),
  ),
  webServer: {
    command: `node scripts/dev-vars.mjs && npm run db:migrate:local && npx wrangler d1 execute relay-chat-db --local --command "DELETE FROM rate_limits" && ${process.env.E2E_PREVIEW ? `npx vite build && npx vite preview --port ${PORT} --strictPort` : `npm run dev -- --port ${PORT} --strictPort`}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
