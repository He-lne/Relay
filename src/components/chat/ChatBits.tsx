import { type Message } from "../../../shared/types";
import { formatDayDivider } from "../../lib/format";

export function highlight(el: HTMLElement) {
  el.animate([{ backgroundColor: "rgb(250 204 21 / 0.3)" }, { backgroundColor: "transparent" }], {
    duration: 1600,
    easing: "ease-out",
  });
}

export function DayDivider({ ts }: { ts: number }) {
  return (
    <div className="my-4 flex justify-center" role="separator">
      <span className="rounded-full bg-white px-3 py-1 text-xs font-medium text-zinc-500 shadow-sm ring-1 ring-zinc-900/5 dark:bg-zinc-900 dark:text-zinc-400 dark:ring-white/5">
        {formatDayDivider(ts)}
      </span>
    </div>
  );
}

export function TypingBubble() {
  return (
    <div className="fade-in mt-3 flex items-start" aria-label="Someone is typing">
      <div className="flex gap-1 rounded-2xl bg-white px-4 py-3.5 shadow-sm ring-1 ring-zinc-900/5 dark:bg-zinc-800 dark:ring-white/5">
        <span className="typing-dot size-1.5 rounded-full bg-zinc-400" />
        <span className="typing-dot size-1.5 rounded-full bg-zinc-400" />
        <span className="typing-dot size-1.5 rounded-full bg-zinc-400" />
      </div>
    </div>
  );
}

export function pinLabel(m: Message): string {
  switch (m.kind) {
    case "image":
      return "📷 Photo";
    case "video":
      return "🎥 Video";
    case "voice":
      return "🎤 Voice message";
    case "file":
      return `📄 ${m.meta?.name ?? "Document"}`;
    default:
      return "Message";
  }
}
