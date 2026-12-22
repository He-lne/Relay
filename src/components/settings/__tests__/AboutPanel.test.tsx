// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ check: vi.fn(async () => {}), snapshot: { status: "idle" } }));
vi.mock("../../../lib/swUpdate", () => ({
  checkNow: h.check,
  lastCheckedAt: () => null,
  runningBuild: () => "202612221530",
  updateSnapshot: () => h.snapshot,
}));
vi.mock("../../../lib/diagnostics", () => ({ appVersion: () => "9.9.9" }));
vi.mock("../../../lib/pwaInstall", () => ({
  canInstall: () => false,
  install: vi.fn(),
  iosHint: () => false,
  isInstalled: () => false,
  onInstallChange: () => () => {},
}));
vi.mock("../../../lib/pwaPush", () => ({ pushStatus: async () => "off" }));
vi.mock("../../../lib/offline/store", () => ({
  offlineStore: () => ({ stats: async () => ({ rows: 12, bytes: 4096 }) }),
}));
vi.mock("../../../lib/offline/outbox", () => ({ outboxFor: () => ({ list: async () => [1, 2] }) }));
vi.mock("../../../lib/offline/clear", () => ({ clearOfflineCache: vi.fn(async () => {}) }));

import { AboutPanel } from "../AboutPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => (document.body.innerHTML = ""));

describe("About panel", () => {
  it("shows the version and build, the offline cache, and the Check button runs a real update check", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(AboutPanel, { me: { id: "u1" } as never })));
    await vi.waitFor(() => expect(host.textContent).toContain("Check for updates"));
    expect(host.querySelector("[data-testid=about-version]")?.textContent).toBe("9.9.9");
    expect(host.textContent).toContain("202612221530");
    expect(host.querySelector("[data-testid=about-cache]")?.textContent).toMatch(/12/);
    const btn = [...host.querySelectorAll("button")].find((b) => /Check for updates/.test(b.textContent ?? ""));
    expect(btn).toBeTruthy();
    await act(async () => btn!.click());
    expect(h.check).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
  });
});
