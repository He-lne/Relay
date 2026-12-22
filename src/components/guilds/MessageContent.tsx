import { Fragment, useMemo, useState, type ReactNode } from "react";
import { useDynamicT } from "../../i18n/core";
import { useGuilds } from "../../lib/guilds/guildStore";
import { parseMarkdown, safeHref, type Block, type Inline } from "../../lib/guilds/markdown";
import { shownName } from "../../lib/guilds/names";
import { settingsStore } from "../../lib/settingsStore";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500";
const CHIP = "rounded px-1 font-medium";

function Spoiler({ children }: { children: ReactNode }) {
  const t = useDynamicT();
  const [open, setOpen] = useState(false);
  if (open) return <span className="rounded bg-zinc-200 px-0.5 dark:bg-zinc-700">{children}</span>;
  return (
    <span
      role="button"
      tabIndex={0}
      aria-label={t("guild.chan.spoilerReveal")}
      onClick={() => setOpen(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setOpen(true);
        }
      }}
      className={`cursor-pointer rounded bg-zinc-800 px-0.5 text-transparent select-none dark:bg-zinc-300 ${FOCUS}`}
    >
      {/* inert: a link hidden by the spoiler must not be focusable or clickable until it is revealed */}
      <span aria-hidden="true" inert>
        {children}
      </span>
    </span>
  );
}

function CodeBlock({ code }: { code: string }) {
  const t = useDynamicT();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="relative my-1 rounded-lg border border-zinc-200 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800">
      <pre className="overflow-x-auto p-3 pr-24 font-mono text-[0.8125rem] whitespace-pre" dir="ltr">
        <code>{code}</code>
      </pre>
      <button
        type="button"
        onClick={copy}
        className={`absolute right-1 top-1 min-h-11 rounded-md px-3 text-xs hover:bg-zinc-200 dark:hover:bg-zinc-700 ${FOCUS}`}
      >
        {copied ? t("guild.chan.codeCopied") : t("guild.chan.codeCopy")}
      </button>
    </div>
  );
}

/** Breaks mention tokens so they render as plain text (a zero-width space after the opening character). */
const defang = (s: string) => s.replace(/<([@#])/g, "<\u200B$1").replace(/@everyone/g, "@\u200Beveryone");

/** Renders message text as React elements built from the markdown tree. No HTML strings, links are http(s) only. */
export function MessageContent({ text, plainMentions = false }: { text: string; plainMentions?: boolean }) {
  const t = useDynamicT();
  const users = useGuilds((s) => s.users);
  const roles = useGuilds((s) => s.structure?.roles);
  const channels = useGuilds((s) => s.structure?.channels);
  const meId = useGuilds((s) => s.meId);
  const myRoles = useGuilds((s) => s.structure?.me.roleIds);

  const markdown = (settingsStore().resolved().markdownEnabled?.value ?? true) !== false;
  // Parsed once per text, not on every render (store updates such as typing or reactions re-render rows).
  // plainMentions (profile bios): a bio is not a message, so it can never look like a mention of you, a role or @everyone.
  const blocks = useMemo(
    () => (markdown ? parseMarkdown(plainMentions ? defang(text) : text) : []),
    [markdown, text, plainMentions],
  );

  if (!markdown) {
    return <p className="text-sm break-words whitespace-pre-wrap">{text}</p>;
  }

  const unknown = t("guild.chan.unknownUser");
  const renderInline = (list: Inline[]): ReactNode =>
    list.map((x, i) => {
      switch (x.t) {
        case "text":
          return <Fragment key={i}>{x.v}</Fragment>;
        case "bold":
          return <strong key={i}>{renderInline(x.c)}</strong>;
        case "italic":
          return <em key={i}>{renderInline(x.c)}</em>;
        case "strike":
          return <s key={i}>{renderInline(x.c)}</s>;
        case "spoiler":
          return <Spoiler key={i}>{renderInline(x.c)}</Spoiler>;
        case "code":
          return (
            <code key={i} className="rounded bg-zinc-100 px-1 font-mono text-[0.8125rem] dark:bg-zinc-800">
              {x.v}
            </code>
          );
        case "link": {
          const href = safeHref(x.href);
          if (!href) return <Fragment key={i}>{renderInline(x.c)}</Fragment>;
          return (
            <a key={i} href={href} target="_blank" rel="noopener noreferrer" className={`link-text underline ${FOCUS}`}>
              {renderInline(x.c)}
            </a>
          );
        }
        case "user": {
          const u = users[x.id];
          const mine = x.id === meId;
          return (
            <span key={i} data-mention="user" className={`${CHIP} ${mine ? MINE : OTHER}`}>
              @{shownName(u, unknown)}
            </span>
          );
        }
        case "role": {
          const r = roles?.find((y) => y.id === x.id);
          const mine = !!myRoles?.includes(x.id);
          return (
            <span key={i} data-mention="role" className={`${CHIP} ${mine ? MINE : OTHER}`}>
              @{r ? r.name : t("guild.chan.unknownRole")}
            </span>
          );
        }
        case "channel": {
          const c = channels?.find((y) => y.id === x.id);
          return (
            <span key={i} data-mention="channel" className={`${CHIP} ${OTHER}`}>
              #{c ? c.name : t("guild.chan.unknownChannel")}
            </span>
          );
        }
        case "everyone":
          return (
            <span key={i} data-mention="everyone" className={`${CHIP} ${MINE}`}>
              @everyone
            </span>
          );
      }
    });

  const renderBlock = (b: Block, i: number): ReactNode => {
    switch (b.t) {
      case "p":
        return (
          <p key={i} className="text-sm break-words whitespace-pre-wrap">
            {renderInline(b.c)}
          </p>
        );
      case "quote":
        return (
          <blockquote
            key={i}
            className="my-0.5 border-s-4 border-zinc-300 ps-3 text-sm break-words whitespace-pre-wrap text-zinc-600 dark:border-zinc-600 dark:text-zinc-300"
          >
            {renderInline(b.c)}
          </blockquote>
        );
      case "code":
        return <CodeBlock key={i} code={b.v} />;
      case "list": {
        const Tag = b.ordered ? "ol" : "ul";
        return (
          <Tag key={i} className={`ms-5 text-sm break-words ${b.ordered ? "list-decimal" : "list-disc"}`}>
            {b.items.map((it, j) => (
              <li key={j}>{renderInline(it)}</li>
            ))}
          </Tag>
        );
      }
    }
  };

  return <div className="min-w-0">{blocks.map(renderBlock)}</div>;
}

const MINE = "mention-hl text-amber-950 dark:text-amber-100";
const OTHER = "bg-sky-100 text-sky-900 dark:bg-sky-500/20 dark:text-sky-100";
