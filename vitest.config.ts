import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    test: {
      projects: [
        {
          // Client and shared code: fast runner with a DOM.
          test: {
            name: "client",
            environment: "happy-dom",
            include: ["src/**/*.test.{ts,tsx}", "shared/**/*.test.ts"],
          },
        },
        {
          // Worker code: runs inside the real workerd runtime with D1 and Durable Objects.
          plugins: [
            cloudflareTest({
              wrangler: { configPath: "./wrangler.jsonc" },
              miniflare: {
                bindings: {
                  TEST_MIGRATIONS: migrations,
                  // Voice tests talk to a mocked SFU (see worker/__tests__/voice-helpers.ts).
                  REALTIME_APP_ID: "test-app",
                  REALTIME_APP_SECRET: "test-secret",
                  MODE: "test",
                  REALTIME_BASE: "https://sfu.test/v1/apps/test-app",
                },
              },
            }),
          ],
          test: {
            name: "worker",
            include: ["worker/**/*.test.ts"],
            setupFiles: ["./worker/__tests__/setup.ts"],
          },
        },
      ],
    },
  };
});
