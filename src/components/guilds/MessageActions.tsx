import { useEffect, useRef, useState } from "react";
import { useDynamicT } from "../../i18n/core";
import { MoreIcon, ReplyIcon, SmileIcon } from "../ui";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500";
const BTN = `inline-flex size-11 items-center justify-center rounded-lg text-base hover:bg-zinc-200 dark:hover:bg-zinc-700 ${FOCUS}`;
export const EMOJI = [
  "👍",
  "👎",
  "❤️",
  "😂",
  "😮",
  "😢",
  "🙏",
  "🎉",
  "🔥",
  "👀",
  "✅",
  "❌",
  "😀",
  "😍",
  "🤔",
  "😭",
  "😡",
  "👏",
  "💯",
  "🚀",
  "⭐",
  "💀",
  "🙌",
  "🤝",
];

export interface ActionHandlers {
  canEdit: boolean;
  canDelete: boolean;
  canPin: boolean;
  /** Someone else's message: offer "Report". */
  canReport?: boolean;
  pinned: boolean;
  hasText: boolean;
  onReply: () => void;
  onReact: (emoji: string) => void;
  onEdit: () => void;
  onDelete: () => void;
  onPin: () => void;
  onCopy: () => void;
  onReport?: () => void;
}

/** Toolbar for one message. Always in the tab order; shown on hover or focus; tapping a message focuses it, so touch screens get it too. */
export function MessageActions(p: ActionHandlers) {
  const t = useDynamicT();
  const [panel, setPanel] = useState<null | "emoji" | "more">(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!panel) return;
    const away = (e: Event) => {
      if (root.current && !root.current.contains(e.target as Node)) setPanel(null);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [panel]);

  const open = (which: "emoji" | "more") => (e: React.MouseEvent<HTMLButtonElement>) => {
    trigger.current = e.currentTarget;
    setPanel(panel === which ? null : which);
  };
  const pick = (fn: () => void) => () => {
    setPanel(null);
    fn();
  };

  return (
    <div
      ref={root}
      role="toolbar"
      aria-label={t("guild.chan.messageActions")}
      onKeyDown={(e) => {
        if (e.key === "Escape" && panel) {
          e.stopPropagation();
          setPanel(null);
          trigger.current?.focus();
        }
      }}
      className="absolute -top-5 end-3 z-10 flex rounded-lg border border-zinc-200 bg-white shadow-sm pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 dark:border-zinc-700 dark:bg-zinc-800"
    >
      <button
        type="button"
        className={BTN}
        aria-label={t("guild.chan.react")}
        aria-expanded={panel === "emoji"}
        onClick={open("emoji")}
      >
        <SmileIcon className="size-5" />
      </button>
      <button type="button" className={BTN} aria-label={t("guild.chan.reply")} onClick={p.onReply}>
        <ReplyIcon className="size-5" />
      </button>
      <button
        type="button"
        className={BTN}
        aria-label={t("guild.chan.more")}
        aria-expanded={panel === "more"}
        onClick={open("more")}
      >
        <MoreIcon className="size-5 rotate-90" />
      </button>
      {panel === "emoji" && (
        <div
          role="group"
          aria-label={t("guild.chan.react")}
          className="absolute end-0 top-full z-20 mt-1 grid w-max grid-cols-6 gap-0.5 rounded-lg border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-800"
        >
          {EMOJI.map((em) => (
            <button key={em} type="button" className={BTN} aria-label={em} onClick={pick(() => p.onReact(em))}>
              {em}
            </button>
          ))}
        </div>
      )}
      {panel === "more" && (
        <ul className="absolute end-0 top-full z-20 mt-1 min-w-44 rounded-lg border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-800">
          {p.hasText && <Item onClick={pick(p.onCopy)}>{t("guild.chan.copy")}</Item>}
          {p.canEdit && <Item onClick={pick(p.onEdit)}>{t("guild.chan.edit")}</Item>}
          {p.canPin && <Item onClick={pick(p.onPin)}>{p.pinned ? t("guild.chan.unpin") : t("guild.chan.pin")}</Item>}
          {p.canReport && p.onReport && <Item onClick={pick(p.onReport)}>{t("guild.mod.report.menu")}</Item>}
          {p.canDelete && (
            <Item danger onClick={pick(p.onDelete)}>
              {t("guild.chan.delete")}
            </Item>
          )}
        </ul>
      )}
    </div>
  );
}

function Item({ children, onClick, danger }: { children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className={`flex min-h-11 w-full items-center rounded-md px-3 text-start text-sm hover:bg-zinc-100 dark:hover:bg-zinc-700 ${
          danger ? "text-red-700 dark:text-red-400" : ""
        } ${FOCUS}`}
      >
        {children}
      </button>
    </li>
  );
}
