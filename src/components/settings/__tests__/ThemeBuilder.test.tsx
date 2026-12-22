// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerStrings } from "../../../i18n/core";
import { parseThemeJson } from "../../../../shared/theme/schema";
import { settingsStore } from "../../../lib/settingsStore";
import ThemeBuilder from "../ThemeBuilder";
import { ResetThemeButton } from "../ResetThemeButton";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => {});
const buttonByText = (re: RegExp) => [...host.querySelectorAll("button")].find((b) => re.test(b.textContent ?? ""))!;
const setInput = async (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const hexInput = (label: string) =>
  [...host.querySelectorAll("label")]
    .find((l) => l.textContent?.startsWith(label))!
    .querySelector<HTMLInputElement>("input")!;

beforeAll(async () => {
  await registerStrings({
    en: () => import("../../../i18n/appearance/en"),
    ar: () => import("../../../i18n/appearance/ar"),
    fr: () => import("../../../i18n/appearance/fr"),
  });
});
beforeEach(async () => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    settingsStore().replace("user", {});
    settingsStore().replace("device", {});
    root.render(<ThemeBuilder />);
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("ThemeBuilder", () => {
  it("applies a readable theme to the synced settings", async () => {
    await act(async () => buttonByText(/Use this theme/).click());
    const stored = settingsStore().resolved().customTheme.value as string;
    expect(parseThemeJson(stored)?.name).toBe("My theme");
    expect(host.querySelector('[data-testid="say"]')!.textContent).toContain("applied");
  });

  it("refuses to save text that is too hard to read (below 3:1) and says which pair", async () => {
    await setInput(hexInput("Text"), "#eeeeee");
    expect(host.querySelector('[data-testid="contrast"]')!.textContent).toMatch(/Too low, cannot save/);
    expect(host.querySelector('[data-testid="contrast"]')!.textContent).toContain("Text on Background");
    const apply = buttonByText(/Use this theme/) as HTMLButtonElement;
    const save = buttonByText(/Save as preset/) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(save.disabled).toBe(true);
    expect(settingsStore().resolved().customTheme.value).toBe("");
  });

  it("only warns between 3:1 and 4.5:1 and still allows saving", async () => {
    await setInput(hexInput("Muted text"), "#8a8a93");
    expect(host.querySelector('[data-testid="contrast"]')!.textContent).toMatch(/Hard to read/);
    expect((buttonByText(/Use this theme/) as HTMLButtonElement).disabled).toBe(false);
  });

  it("saves presets (max 10), lists them as plain text, and removes them", async () => {
    for (let i = 0; i < 10; i++) {
      await setInput(host.querySelector<HTMLInputElement>('input[maxlength="40"]')!, `Theme ${i}`);
      await act(async () => buttonByText(/Save as preset/).click());
    }
    expect((settingsStore().resolved().themePresets.value as string[]).length).toBe(10);
    await setInput(host.querySelector<HTMLInputElement>('input[maxlength="40"]')!, "One too many");
    await act(async () => buttonByText(/Save as preset/).click());
    expect(host.querySelector('[data-testid="say"]')!.textContent).toContain("at most 10");
    expect((settingsStore().resolved().themePresets.value as string[]).length).toBe(10);
    await act(async () => (host.querySelector('button[aria-label="Remove Theme 3"]') as HTMLButtonElement).click());
    expect((settingsStore().resolved().themePresets.value as string[]).length).toBe(9);
  });

  it("renders a hostile preset name as text, never as markup", async () => {
    await setInput(host.querySelector<HTMLInputElement>('input[maxlength="40"]')!, "<img src=x onerror=alert(1)>");
    await act(async () => buttonByText(/Save as preset/).click());
    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("rejects hostile imports and writes nothing", async () => {
    const box = host.querySelector<HTMLTextAreaElement>('[data-testid="import-box"]')!;
    const theme = {
      name: "Evil",
      base: "dark",
      radius: 4,
      colors: Object.fromEntries(
        ["accent", "accent2", "bg", "surface", "text", "muted", "link", "danger", "mention"].map((k) => [k, "#123456"]),
      ),
    };
    for (const text of [
      "not json",
      JSON.stringify({ ...theme, colors: { ...theme.colors, link: "url(https://evil.example)" } }),
      "x".repeat(9000),
    ]) {
      await setInput(box, text);
      await act(async () => buttonByText(/Import pasted text/).click());
      expect(host.querySelector('[data-testid="say"]')!.getAttribute("role")).toBe("alert");
    }
    expect(settingsStore().resolved().themePresets.value).toEqual([]);
  });

  it("imports a valid theme file into the presets", async () => {
    const theme = {
      name: "Imported",
      base: "dark",
      radius: 4,
      colors: {
        accent: "#ff0066",
        accent2: "#00ccff",
        bg: "#101014",
        surface: "#1c1c22",
        text: "#f2f2f2",
        muted: "#b0b0b8",
        link: "#7fb2ff",
        danger: "#ff7a7a",
        mention: "#665500",
      },
    };
    await setInput(host.querySelector<HTMLTextAreaElement>('[data-testid="import-box"]')!, JSON.stringify(theme));
    await act(async () => buttonByText(/Import pasted text/).click());
    expect((settingsStore().resolved().themePresets.value as string[]).map((x) => parseThemeJson(x)!.name)).toEqual([
      "Imported",
    ]);
  });

  it("shows a clear message when the settings are full (blob_too_large) and does not pretend it saved", async () => {
    vi.spyOn(settingsStore(), "set").mockReturnValue({ ok: false, reason: "blob_too_large" });
    await act(async () => buttonByText(/Use this theme/).click());
    const say = host.querySelector('[data-testid="say"]')!;
    expect(say.getAttribute("role")).toBe("alert");
    expect(say.textContent).toContain("settings are full");
  });

  it("announces contrast and results in live regions", () => {
    expect(host.querySelector('[data-testid="contrast"]')!.getAttribute("aria-live")).toBe("polite");
    expect(host.querySelector('[data-testid="say"]')!.getAttribute("aria-live")).toBe("polite");
  });

  it("every control is a labelled 44 px target", () => {
    for (const el of host.querySelectorAll("input, button, textarea")) {
      if ((el as HTMLInputElement).type === "file") continue;
      const named = el.getAttribute("aria-label") || el.closest("label")?.textContent || el.textContent;
      expect(named?.trim(), el.outerHTML.slice(0, 80)).toBeTruthy();
    }
    expect(host.innerHTML).toContain("min-h-11");
  });
});

describe("Reset to default theme", () => {
  it("is always there and clears a bad active theme in every layer", async () => {
    const theme = JSON.stringify({
      name: "x",
      base: "dark",
      radius: 4,
      colors: Object.fromEntries(
        ["accent", "accent2", "bg", "surface", "text", "muted", "link", "danger", "mention"].map((k) => [k, "#123456"]),
      ),
    });
    const h2 = document.createElement("div");
    document.body.append(h2);
    const r2 = createRoot(h2);
    await act(async () => r2.render(<ResetThemeButton />));
    await act(async () => {
      settingsStore().set("user", "customTheme", theme);
      settingsStore().set("device", "customTheme", theme);
    });
    const b = h2.querySelector<HTMLButtonElement>("button")!;
    expect(b.textContent).toBe("Reset to default theme");
    expect(b.style.color).toBe("#111111"); // fixed colours while a custom theme is active
    await act(async () => b.click());
    expect(settingsStore().resolved().customTheme.value).toBe("");
    await flush();
    expect(h2.querySelector<HTMLButtonElement>("button")!.style.color).toBe("");
    act(() => r2.unmount());
    h2.remove();
  });
});
