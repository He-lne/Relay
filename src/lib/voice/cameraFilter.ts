import { useSyncExternalStore } from "react";

/** Brightness and contrast (percent) for MY camera preview only: a CSS filter on the local tile, never sent to anyone. */
let value = { brightness: 100, contrast: 100 };
const listeners = new Set<() => void>();
const clamp = (n: number) => Math.min(150, Math.max(50, Math.round(n)));

export function setCameraFilter(patch: Partial<typeof value>): void {
  value = {
    brightness: clamp(patch.brightness ?? value.brightness),
    contrast: clamp(patch.contrast ?? value.contrast),
  };
  listeners.forEach((l) => l());
}
export const cameraFilterCss = (v = value): string | undefined =>
  v.brightness === 100 && v.contrast === 100 ? undefined : `brightness(${v.brightness}%) contrast(${v.contrast}%)`;

export const useCameraFilter = () =>
  useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => value,
  );
