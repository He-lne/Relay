import { useEffect, useRef, useState } from "react";
import { CheckIcon, CopyIcon } from "../../ui";
import { btnPlain } from "./shared";

/** A secret shown once, with a copy button. Selectable so it can also be copied by hand. */
export function SecretShown({
  title,
  note,
  value,
  copyLabel,
  copiedLabel,
  doneLabel,
  onDone,
}: {
  title: string;
  note: string;
  value: string;
  copyLabel: string;
  copiedLabel: string;
  doneLabel: string;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // It appears after a button press: move focus to it so a keyboard or screen reader user finds it.
  useEffect(() => heading.current?.focus(), [value]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      /* the text is selectable below */
    }
  };
  return (
    <section
      role="status"
      className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold outline-none [overflow-wrap:anywhere]">
        {title}
      </h3>
      <p className="mt-1 text-sm">{note}</p>
      <code dir="ltr" className="mt-2 block select-all break-all rounded-lg bg-white/70 p-2 text-xs dark:bg-black/30">
        {value}
      </code>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={copy} className={btnPlain}>
          {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
          {copied ? copiedLabel : copyLabel}
        </button>
        <button type="button" onClick={onDone} className={btnPlain}>
          {doneLabel}
        </button>
      </div>
    </section>
  );
}
