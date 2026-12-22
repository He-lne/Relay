import { useState } from "react";
import { CheckIcon, CopyIcon } from "../../ui";
import { btnPlain } from "./shared";

/** A secret shown once, with a copy button. Selectable so it can also be copied by hand. */
export function SecretShown({
  title,
  note,
  value,
  copyLabel,
  copiedLabel,
}: {
  title: string;
  note: string;
  value: string;
  copyLabel: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);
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
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="mt-1 text-sm">{note}</p>
      <code dir="ltr" className="mt-2 block select-all break-all rounded-lg bg-white/70 p-2 text-xs dark:bg-black/30">
        {value}
      </code>
      <button type="button" onClick={copy} className={`${btnPlain} mt-2`}>
        {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
        {copied ? copiedLabel : copyLabel}
      </button>
    </section>
  );
}
