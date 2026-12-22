import type { CSSProperties } from "react";
import type { Sticker } from "../../../lib/guilds/stickers";

/** A built-in sticker. Label is the accessible name; the emoji itself is decoration. */
export function StickerView({ sticker, size = 96 }: { sticker: Sticker; size?: number }) {
  const style: CSSProperties = {
    width: size,
    height: size,
    backgroundImage: `linear-gradient(135deg, ${sticker.from}, ${sticker.to})`,
  };
  return (
    <span
      role="img"
      aria-label={sticker.label}
      style={style}
      className="inline-flex shrink-0 flex-col items-center justify-center rounded-3xl text-center shadow-sm"
    >
      <span aria-hidden="true" className={`relay-st-${sticker.motion} leading-none`} style={{ fontSize: size * 0.5 }}>
        {sticker.emoji}
      </span>
      {sticker.text && (
        <span
          aria-hidden="true"
          className="font-black tracking-wide text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.5)]"
          style={{ fontSize: size * 0.17 }}
        >
          {sticker.text}
        </span>
      )}
    </span>
  );
}
