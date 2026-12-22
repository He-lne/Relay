import type { CSSProperties, ReactNode } from "react";
import { cleanLook, parseLook, type Look } from "../../../shared/profileLook";

/** CSS for a name's colour (only validated hex values ever reach here). */
export function nameStyle(look: Look): { className: string; style: CSSProperties } {
  const cls = [`lk-font-${look.font}`];
  const style: Record<string, string> = {};
  const c = look.color;
  if (c.kind === "solid") {
    style.color = c.color;
    style["--lk-fx"] = c.color;
  } else if (c.kind === "gradient") {
    cls.push("lk-name-grad");
    style.backgroundImage = `linear-gradient(90deg, ${c.colors.join(", ")})`;
    style["--lk-fx"] = c.colors[0]!;
  }
  if (look.fx !== "none") cls.push(`lk-fx-${look.fx}`);
  return {
    className: look.font === "sans" && !cls.slice(1).length ? "" : cls.join(" "),
    style: style as CSSProperties,
  };
}

/** A person's name drawn in their chosen style. `look` is the stored string or an already-parsed look. */
export function StyledName({
  look,
  children,
  className = "",
}: {
  look: string | Look | null | undefined;
  children: ReactNode;
  className?: string;
}) {
  const l = typeof look === "string" || look == null ? parseLook(look) : cleanLook(look);
  const s = nameStyle(l);
  return (
    <bdi className={`${s.className} ${className}`.trim()} style={s.style}>
      {children}
    </bdi>
  );
}
