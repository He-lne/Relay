import { describe, expect, it } from "vitest";
import { browserFamily, buildDiagnostics, deviceClass, detectFeatures, localStorageRows, redact } from "../diagnostics";

const UA_CHROME =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const UUID = "123e4567-e89b-42d3-a456-426614174000";

describe("diagnostics redaction", () => {
  it("reports family and major version only, never the full user agent", () => {
    const text = buildDiagnostics({
      appVersion: "0.1.0",
      userAgent: UA_CHROME,
      language: "en-US",
      features: { webRTC: true },
      egress: "warn",
    });
    const doc = JSON.parse(text) as Record<string, unknown>;
    expect(doc).toEqual({
      app: "Relay",
      version: "0.1.0",
      browser: "Chrome 131",
      device: "desktop",
      language: "en",
      features: { webRTC: true },
      voiceEgress: "warn",
    });
    expect(text).not.toContain("Linux");
    expect(text).not.toContain("537.36");
  });

  it("strips ids, emails, usernames, tokens and URLs even if they sneak into any field", () => {
    const secret = "A".repeat(40);
    const text = buildDiagnostics({
      appVersion: `0.1.0 ${UUID}`,
      userAgent: `Mozilla Chrome/120 anas@example.com @anas_2103 ${UUID} ${secret} https://relay.example/invite/abc`,
      language: `en ${UUID}`,
      features: { webRTC: true, [`user_${UUID}`]: true, "bad key!": true },
      egress: `warn ${secret}`,
    });
    for (const leaked of [UUID, "anas", "example.com", secret, "invite", "relay.example", "@"])
      expect(text).not.toContain(leaked);
    const doc = JSON.parse(text) as Record<string, unknown>;
    expect(doc.voiceEgress).toBe("unknown");
    expect(doc.version).toBe("unknown");
    expect(Object.keys(doc.features as object)).toEqual(["webRTC"]);
  });

  it("redact scrubs each class of identifier", () => {
    expect(redact(`id ${UUID}`)).toBe("id [id]");
    expect(redact("mail me@x.org now")).toBe("mail [email] now");
    expect(redact("hi @bob and @alice_1")).toBe("hi [name] and [name]");
    expect(redact("see https://a.b/c?token=1 ok")).toBe("see [url] ok");
    expect(redact("k " + "Zx9_-".repeat(10))).toBe("k [token]");
    expect(redact("plain text 123")).toBe("plain text 123");
  });

  it("only ever contains booleans for features and a closed set of egress words", () => {
    const text = buildDiagnostics({
      appVersion: "1.0.0",
      userAgent: "",
      language: "",
      features: { a: "yes" as unknown as boolean, b: true, c: false },
      egress: "critical",
    });
    const doc = JSON.parse(text) as {
      features: Record<string, boolean>;
      voiceEgress: string;
      language: string;
      browser: string;
    };
    expect(doc.features).toEqual({ a: false, b: true, c: false });
    expect(doc.voiceEgress).toBe("critical");
    expect(doc.language).toBe("und");
    expect(doc.browser).toBe("Other");
  });

  it("detects browser families and device class", () => {
    expect(browserFamily("Mozilla/5.0 Firefox/133.0")).toBe("Firefox 133");
    expect(browserFamily("Mozilla/5.0 Chrome/130 Safari/537 Edg/130.0")).toBe("Edge 130");
    expect(browserFamily("Mozilla/5.0 (iPhone) Version/17.1 Mobile/15E148 Safari/604.1")).toBe("Safari 17");
    expect(deviceClass("Mozilla/5.0 (iPhone; CPU)")).toBe("mobile");
    expect(deviceClass(UA_CHROME)).toBe("desktop");
  });

  it("feature detection returns booleans only", () => {
    const f = detectFeatures();
    for (const v of Object.values(f)) expect(typeof v).toBe("boolean");
  });
});

describe("storage inspector", () => {
  it("lists keys by size, biggest first, with ids masked", () => {
    const data: Record<string, string> = { small: "x", [`relay:thing:${UUID}`]: "y".repeat(100), mid: "z".repeat(10) };
    const keys = Object.keys(data);
    const rows = localStorageRows({
      length: keys.length,
      key: (i) => keys[i] ?? null,
      getItem: (k) => data[k] ?? null,
    });
    expect(rows.map((r) => r.bytes)).toEqual([...rows.map((r) => r.bytes)].sort((a, b) => b - a));
    expect(rows[0].name).toBe("relay:thing:[id]");
    expect(rows[0].bytes).toBe((`relay:thing:${UUID}`.length + 100) * 2);
  });
});
