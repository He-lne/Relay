import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8"));

describe("web app manifest", () => {
  it("has the fields an installable app needs", () => {
    for (const k of ["name", "short_name", "id", "start_url", "scope", "display", "background_color", "theme_color"])
      expect(manifest[k], k).toBeTruthy();
    expect(manifest.display).toBe("standalone");
    expect(manifest.lang).toBe("en");
    expect(manifest.dir).toBe("auto");
    expect(manifest.launch_handler).toEqual({ client_mode: "focus-existing" });
  });
  it("does not use window-controls-overlay (no titlebar CSS exists)", () => {
    expect(manifest.display_override).not.toContain("window-controls-overlay");
  });
  it("lists icons that exist, including a maskable one at 512", () => {
    for (const i of manifest.icons) expect(existsSync(`public${i.src}`), i.src).toBe(true);
    expect(
      manifest.icons.some((i: { purpose: string; sizes: string }) => i.purpose === "maskable" && i.sizes === "512x512"),
    ).toBe(true);
    expect(manifest.icons.some((i: { sizes: string }) => i.sizes === "192x192")).toBe(true);
  });
  it("shortcuts point inside the scope and have existing icons", () => {
    expect(manifest.shortcuts.length).toBeGreaterThan(0);
    for (const s of manifest.shortcuts) {
      expect(s.url.startsWith("/")).toBe(true);
      expect(s.name).toBeTruthy();
      for (const i of s.icons) expect(existsSync(`public${i.src}`)).toBe(true);
    }
  });
  it("share_target posts multipart to /share-target, which the service worker answers", () => {
    const st = manifest.share_target;
    expect(st.action).toBe("/share-target");
    expect(st.method).toBe("POST");
    expect(st.enctype).toBe("multipart/form-data");
    expect(st.params).toMatchObject({ title: "title", text: "text", url: "url" });
    expect(st.params.files[0].name).toBe("files");
    expect(st.params.files[0].accept.length).toBeGreaterThan(0);
    expect(readFileSync("public/sw.js", "utf8")).toContain('"/share-target"');
    expect(manifest.screenshots).toBeUndefined(); // still no real images to point at
  });
});
