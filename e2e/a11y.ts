/// <reference lib="dom" />
import type { Locator, Page } from "@playwright/test";

export const fakeIp = () =>
  `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

/**
 * A small in-page audit of one surface (a dialog, a card, a tab). It reports, as plain strings:
 * touch targets under 44 px, controls without an accessible name, text under WCAG AA contrast and sideways overflow.
 * It is a guard against regressions, not a replacement for a screen reader.
 */
export async function auditSurface(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const out: string[] = [];
    const vis = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
    };
    const desc = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 32)}"`;

    // Touch targets and names.
    const ctl = root.querySelectorAll<HTMLElement>(
      "button, [role=button], [role=radio], [role=switch], select, input:not([type=hidden]):not([type=file]), textarea, summary",
    );
    for (const el of ctl) {
      if (!vis(el) || el.closest(".sr-only")) continue;
      let box = { width: el.offsetWidth, height: el.offsetHeight }; // layout size: ignores the open animation's scale
      // A radio/checkbox inside a 44 px label counts as that label's target.
      const lab = el.closest("label");
      if (lab && (el as HTMLInputElement).type && /radio|checkbox/.test((el as HTMLInputElement).type))
        box = { width: lab.offsetWidth, height: lab.offsetHeight };
      if (box.height < 43.5 || box.width < 43.5)
        out.push(`target ${Math.round(box.width)}x${Math.round(box.height)} ${desc(el)}`);
      const name =
        el.getAttribute("aria-label") ||
        el.getAttribute("aria-labelledby") ||
        (el as HTMLInputElement).labels?.length ||
        el.textContent?.trim() ||
        el.getAttribute("title");
      if (!name) out.push(`no name ${desc(el)}`);
    }

    // Contrast of text against the nearest opaque background.
    const cv = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (c: string): [number, number, number, number] => {
      cv.clearRect(0, 0, 1, 1);
      cv.fillStyle = "#000";
      cv.fillStyle = c;
      cv.clearRect(0, 0, 1, 1);
      cv.fillRect(0, 0, 1, 1);
      const d = cv.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
    };
    const blend = (top: number[], bot: number[]) => {
      const a = top[3]!;
      return [0, 1, 2].map((i) => top[i]! * a + bot[i]! * (1 - a)).concat(1);
    };
    const bgOf = (el: Element): number[] | null => {
      const stack: number[][] = [];
      for (let n: Element | null = el; n; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.backgroundImage !== "none") return null; // gradients and images: not judged here
        const c = rgba(s.backgroundColor);
        if (c[3] > 0) stack.push(c);
        if (c[3] >= 0.99) break;
      }
      let base = [255, 255, 255, 1];
      if (document.documentElement.classList.contains("dark")) base = [24, 24, 27, 1];
      for (const c of stack.reverse()) base = blend(c, base);
      return base;
    };
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const seen = new Set<Element>();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || seen.has(el) || !n.textContent?.trim() || !vis(el)) continue;
      seen.add(el);
      if (el.closest("[aria-hidden=true], [disabled], .sr-only, option") || (el as HTMLButtonElement).disabled)
        continue;
      const s = getComputedStyle(el);
      if (Number(s.opacity) < 1 || el.closest("[class*=opacity-]")) continue;
      const bg = bgOf(el);
      if (!bg) continue;
      const fg = blend(rgba(s.color), bg);
      const L1 = lum(fg);
      const L2 = lum(bg);
      const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      const px = parseFloat(s.fontSize);
      const large = px >= 24 || (px >= 18.66 && Number(s.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) out.push(`contrast ${ratio.toFixed(2)} ${desc(el)}`);
    }

    // Overflow inside the surface.
    for (const el of [root, ...root.querySelectorAll("*")]) {
      if (!vis(el) || el.closest(".sr-only")) continue;
      const s = getComputedStyle(el);
      if (/(auto|scroll)/.test(s.overflowX) || s.overflow === "hidden") continue;
      if (
        el.scrollWidth > el.clientWidth + 8 &&
        /* 8px: settings rows bleed their hover state with -mx-2 */ el.clientWidth > 0 &&
        el.tagName !== "svg"
      ) {
        const r = el.getBoundingClientRect();
        const wide = [...el.querySelectorAll("*")]
          .filter((c) => {
            const b = c.getBoundingClientRect();
            return b.right > r.right + 1 || b.left < r.left - 1;
          })
          .slice(0, 2)
          .map(desc);
        out.push(`overflow +${el.scrollWidth - el.clientWidth}px ${desc(el)} <- ${wide.join(", ")}`);
      }
    }
    return [...new Set(out)];
  });
}

/** Tab through a dialog: focus must stay inside it for `steps` presses forward and back. */
export async function focusStaysInside(page: Page, dialog: Locator, steps = 40): Promise<boolean> {
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let i = 0; i < steps; i++) {
      await page.keyboard.press(key);
      const inside = await dialog.evaluate((d) => d.contains(document.activeElement));
      if (!inside) {
        console.log(
          `focus left after ${key} #${i}:`,
          await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 160)),
        );
        return false;
      }
    }
  }
  return true;
}
