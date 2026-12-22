import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { openSecret, sealSecret } from "../authv2";
import { api, authKeyFor, db, PASSWORD, register, totp } from "./helpers";
import type { Env } from "../env";

beforeEach(async () => {
  await db.batch([db.prepare("DELETE FROM rate_limits"), db.prepare("DELETE FROM users")]);
});

describe("TOTP secrets are sealed at rest", () => {
  it("round-trips, differs each time, and a legacy plaintext value is still readable", async () => {
    const e = env as unknown as Env;
    const a = await sealSecret(e, "JBSWY3DPEHPK3PXP");
    const b = await sealSecret(e, "JBSWY3DPEHPK3PXP");
    expect(a).not.toBe(b);
    expect(a.startsWith("v1.")).toBe(true);
    expect(a).not.toContain("JBSWY3DPEHPK3PXP");
    expect(await openSecret(e, a)).toBe("JBSWY3DPEHPK3PXP");
    expect(await openSecret(e, "JBSWY3DPEHPK3PXP")).toBe("JBSWY3DPEHPK3PXP");
    await expect(openSecret(e, a.slice(0, -2) + "AA")).rejects.toThrow();
  });

  it("the stored TOTP secret and the pending one are not plaintext, and 2FA still works", async () => {
    const c = await register("alice");
    const setup = await api(c, "POST", "/api/account/2fa/setup", { authKey: await authKeyFor(PASSWORD) });
    const pending = await db.prepare("SELECT totp_pending FROM users").first<{ totp_pending: string }>();
    expect(pending!.totp_pending.startsWith("v1.")).toBe(true);
    expect(pending!.totp_pending).not.toContain(setup.body.secret);
    const en = await api(c, "POST", "/api/account/2fa/enable", { code: await totp(setup.body.secret) });
    expect(en.status).toBe(200);
    const row = await db.prepare("SELECT totp_secret FROM users").first<{ totp_secret: string }>();
    expect(row!.totp_secret.startsWith("v1.")).toBe(true);
    expect(row!.totp_secret).not.toContain(setup.body.secret);
  });
});
