import { useEffect, useRef, type KeyboardEvent } from "react";

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';

/** In a radio group only the checked radio (or the first, when none is checked) is reachable with Tab. */
const tabbableRadio = (el: HTMLElement, root: HTMLElement) => {
  if (!(el instanceof HTMLInputElement) || el.type !== "radio" || !el.name) return true;
  const group = [...root.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter(
    (r) => r.name === el.name && r.form === el.form && !r.disabled && r.getClientRects().length > 0,
  );
  return el === (group.find((r) => r.checked) ?? group[0]);
};

const focusables = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.getClientRects().length > 0 && tabbableRadio(el, root),
  );

/**
 * Keyboard behaviour every modal needs: focus moves in on open (unless a field already took it), Tab stays inside,
 * Escape closes, and focus goes back to what opened it. Spread the result on the element with role="dialog".
 * Nested dialogs work: the inner one handles (and stops) the keys while focus is inside it.
 */
export function useDialog<T extends HTMLElement = HTMLDivElement>(onEscape: () => void) {
  const ref = useRef<T>(null);
  const escape = useRef(onEscape);
  escape.current = onEscape;

  useEffect(() => {
    const root = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (root && !root.contains(document.activeElement)) (focusables(root)[0] ?? root).focus({ preventScroll: true });
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent<T>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      escape.current();
      return;
    }
    if (e.key !== "Tab" || !ref.current) return;
    const items = focusables(ref.current);
    e.stopPropagation();
    if (items.length === 0) return e.preventDefault();
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    const atStart = e.shiftKey && (active === first || active === ref.current);
    const atEnd = !e.shiftKey && active === last;
    if (!atStart && !atEnd) return;
    e.preventDefault();
    (atStart ? last : first).focus();
  };

  return { ref, tabIndex: -1, onKeyDown } as const;
}
