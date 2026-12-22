export interface MentionOption {
  key: string;
  /** What gets inserted after the @ or #. */
  label: string;
  kind: "user" | "role" | "everyone" | "channel";
  /** What the option means, said to screen readers and shown in muted text. */
  hint: string;
}

/** Listbox of suggestions for the composer. The textarea owns focus (aria-activedescendant), so this is presentational. */
export function MentionPicker({
  id,
  options,
  active,
  label,
  onPick,
}: {
  id: string;
  options: MentionOption[];
  active: number;
  label: string;
  onPick: (o: MentionOption) => void;
}) {
  return (
    <ul
      id={id}
      role="listbox"
      aria-label={label}
      className="absolute inset-x-3 bottom-full z-10 mb-1 max-h-56 overflow-y-auto rounded-lg border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-800"
    >
      {options.map((o, i) => (
        <li
          key={o.key}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === active}
          // mousedown, so the textarea keeps focus
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(o);
          }}
          className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-3 text-sm ${
            i === active ? "bg-sky-100 dark:bg-sky-500/25" : "hover:bg-zinc-100 dark:hover:bg-zinc-700"
          }`}
        >
          <span className="truncate font-medium">
            {o.kind === "channel" ? "#" : "@"}
            {o.label}
          </span>
          <span className="ms-auto shrink-0 text-xs text-zinc-500 dark:text-zinc-400">{o.hint}</span>
        </li>
      ))}
    </ul>
  );
}
