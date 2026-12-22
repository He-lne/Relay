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
            include: ["src/**/*.test.{ts,tsx}", "shared/**/*.test.ts", "scripts/**/*.test.ts"],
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
                  // Throwaway login pepper: tests always take the production path (secret), whatever .dev.vars holds.
                  PEPPER: "vitest-only-pepper-0123456789abcdefghijklmnop",
                  // Throwaway push keys for tests only (generated with scripts/vapid-keys.mjs, protect nothing).
                  VAPID_PUBLIC_KEY:
                    "BPAGCCC381bQHnhvkk-Vf9ZOSDakN9jnkAEz88Kcmd0PFHJjvojK5GiGI9BDRwv4CTlop1N0zes_BsqCpsm6s6M",
                  VAPID_PRIVATE_KEY: "OyoddHCs7VAaJoJFttTpNO1If5FKiceKIsrohnV_bOk",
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
