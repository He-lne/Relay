import { applyD1Migrations, env } from "cloudflare:test";
import { beforeEach } from "vitest";
import { clearRefusals } from "../guilds-bots";
import { resetPushState } from "../push";
import { resetUsageCache } from "../usage";

// Per-isolate caches (30-day voice sum, remembered webhook refusals) must not leak from one test into the next.
beforeEach(() => {
  resetUsageCache();
  clearRefusals();
  resetPushState();
});

type TestEnv = { DB: D1Database; TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
const testEnv = env as unknown as TestEnv;

// Every test file starts from the real schema (migrations/0001..).
await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
