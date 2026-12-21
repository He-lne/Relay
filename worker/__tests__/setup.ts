import { applyD1Migrations, env } from "cloudflare:test";

type TestEnv = { DB: D1Database; TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
const testEnv = env as unknown as TestEnv;

// Every test file starts from the real schema (migrations/0001..).
await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
