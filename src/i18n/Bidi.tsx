import type { ElementType, HTMLAttributes } from "react";

/**
 * Wraps user-written text (messages, names) so its own direction is detected from its first strong letter.
 * An Arabic message in an English chat (or the reverse) then lays out correctly, and its punctuation
 * does not leak into the surrounding UI.
 */
export function Bidi({ as: Tag = "span", ...rest }: { as?: ElementType } & HTMLAttributes<HTMLElement>) {
  return <Tag dir="auto" {...rest} />;
}
