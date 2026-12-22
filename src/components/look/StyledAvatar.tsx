import type { ReactNode } from "react";
import { cleanLook, parseLook, type Look } from "../../../shared/profileLook";

/** Wraps any avatar in the person's chosen shape and frame. With the default look it renders the child untouched. */
export function StyledAvatar({ look, children }: { look: string | Look | null | undefined; children: ReactNode }) {
  const l = typeof look === "string" || look == null ? parseLook(look) : cleanLook(look);
  if (l.shape === "circle" && l.frame === "none") return <>{children}</>;
  return (
    <span
      className={`lk-av lk-shape-${l.shape} ${l.frame === "none" ? "" : `lk-frame-${l.frame}`}`}
      data-frame={l.frame}
    >
      {children}
    </span>
  );
}
