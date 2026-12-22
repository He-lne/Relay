/** True when a key press belongs to a text box, so push-to-talk must ignore it. */
export function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (el as HTMLInputElement).type;
    // A range slider or checkbox is not a text box, but Space on it already means something: leave it alone too.
    return type !== "button";
  }
  return false;
}

/**
 * In-tab push-to-talk: the key is held while Relay is the focused tab. Ignored while typing in a field.
 * Releases on keyup, on blur and when the tab is hidden, so the microphone cannot stay open by accident.
 * `onChange` only toggles the local track (see setPttHeld); nothing here talks to the server.
 */
export function attachPushToTalk(win: Window, getKey: () => string, onChange: (held: boolean) => void): () => void {
  let held = false;
  const set = (v: boolean) => {
    if (held === v) return;
    held = v;
    onChange(v);
  };
  const down = (e: KeyboardEvent) => {
    if (e.code !== getKey() || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTypingTarget(e.target)) return;
    // Space would also click a focused button.
    if (e.code === "Space") e.preventDefault();
    set(true);
  };
  const up = (e: KeyboardEvent) => {
    if (e.code === getKey()) set(false);
  };
  const release = () => set(false);
  win.addEventListener("keydown", down);
  win.addEventListener("keyup", up);
  win.addEventListener("blur", release);
  const vis = () => {
    if (win.document.visibilityState === "hidden") release();
  };
  win.document.addEventListener("visibilitychange", vis);
  return () => {
    release();
    win.removeEventListener("keydown", down);
    win.removeEventListener("keyup", up);
    win.removeEventListener("blur", release);
    win.document.removeEventListener("visibilitychange", vis);
  };
}
