import { settingsStore } from "../../lib/settingsStore";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { can, P } from "../../../shared/permissions";
import { intlLocale, useDynamicT } from "../../i18n/core";
import { loadOlder, sendMessage, sendTyping, useGuilds, type ShownMessage } from "../../lib/guilds/guildStore";
import { Avatar } from "../ui";

const MAX_BYTES = 16000;
const TYPING_TTL = 5000;
const TYPING_THROTTLE = 3000;
const GROUP_GAP = 7 * 60 * 1000;
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500";

const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

/** One message. Memoised so a new message or a typing tick does not re-render the whole list. */
const MessageRow = memo(function MessageRow({
  m,
  name,
  grouped,
  timeFmt,
  cantDecrypt,
  edited,
}: {
  m: ShownMessage;
  name: string;
  grouped: boolean;
  timeFmt: Intl.DateTimeFormat;
  cantDecrypt: string;
  edited: string;
}) {
  return (
    <article
      className={`flex gap-3 px-4 hover:bg-zinc-50 dark:hover:bg-zinc-800/50 ${grouped ? "py-0.5" : "pt-2 pb-0.5"}`}
    >
      <div className="w-10 shrink-0">{!grouped && <Avatar name={name} seed={m.authorId} size="md" />}</div>
      <div className="min-w-0 flex-1">
        {!grouped && (
          <header className="flex items-baseline gap-2">
            <span className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">{name}</span>
            <time dateTime={new Date(m.createdAt).toISOString()} className="text-xs text-zinc-500 dark:text-zinc-400">
              {timeFmt.format(m.createdAt)}
            </time>
          </header>
        )}
        {m.text === null ? (
          <p className="text-sm italic text-zinc-500 dark:text-zinc-400" data-undecryptable>
            {cantDecrypt}
          </p>
        ) : (
          <p className="text-sm break-words whitespace-pre-wrap text-zinc-800 dark:text-zinc-200">
            {m.text}
            {m.editedAt !== null && edited && (
              <span className="ms-1 text-xs text-zinc-500 dark:text-zinc-400">{edited}</span>
            )}
          </p>
        )}
      </div>
    </article>
  );
});

/** Header, messages, composer and the "waiting for keys" state for the active channel. Reads guildStore. */
export function ChannelView({ onBack }: { onBack: () => void }) {
  const t = useDynamicT();
  const channelId = useGuilds((s) => s.activeChannel);
  const channel = useGuilds((s) => s.structure?.channels.find((c) => c.id === s.activeChannel) ?? null);
  const perms = useGuilds((s) => s.structure?.me.perms ?? null);
  const messages = useGuilds((s) => (s.activeChannel ? s.messages[s.activeChannel] : undefined));
  const waiting = useGuilds((s) => (s.activeChannel ? !!s.waitingForKeys[s.activeChannel] : false));
  const users = useGuilds((s) => s.users);
  const typing = useGuilds((s) => (s.activeChannel ? s.typing[s.activeChannel] : undefined));

  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const scroller = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const lastTyping = useRef(0);
  const stick = useRef(true);
  const prevHeight = useRef<number | null>(null);
  const prevLast = useRef<number | null>(null);

  // Per-channel reset.
  useEffect(() => {
    setText("");
    setError(null);
    setExhausted(false);
    stick.current = true;
    prevLast.current = null;
  }, [channelId]);

  // Expire typing entries without needing a store update.
  const hasTyping = !!typing && Object.keys(typing).length > 0;
  useEffect(() => {
    if (!hasTyping) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasTyping]);

  // Scroll anchoring: keep the bottom pinned for new messages; keep the viewport still when older ones prepend.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (prevHeight.current !== null) {
      el.scrollTop += el.scrollHeight - prevHeight.current;
      prevHeight.current = null;
    } else if (stick.current) {
      el.scrollTop = el.scrollHeight;
    }
    prevLast.current = messages?.[messages.length - 1]?.id ?? null;
  }, [messages, waiting]);

  const locale = intlLocale();
  const dayFmt = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "full" }), [locale]);
  const timeFmt = useMemo(() => new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }), [locale]);
  const canSend = perms === null || can(perms, P.send);
  const bytes = useMemo(() => new TextEncoder().encode(text).length, [text]);
  const tooLong = bytes > MAX_BYTES;
  const blocked = waiting || !canSend;

  const onScroll = async () => {
    const el = scroller.current;
    if (!el || !channelId) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (el.scrollTop > 40 || loadingOlder || exhausted || !messages?.length) return;
    setLoadingOlder(true);
    prevHeight.current = el.scrollHeight;
    try {
      const more = await loadOlder(channelId);
      if (!more) {
        prevHeight.current = null;
        setExhausted(true);
      }
    } catch {
      prevHeight.current = null;
    } finally {
      setLoadingOlder(false);
    }
  };

  const nameOf = (id: string) => {
    const u = users[id];
    return u ? u.displayName || u.username || t("guild.chan.unknownUser") : t("guild.chan.unknownUser");
  };

  const submit = async () => {
    const body = text.trim();
    if (!channelId || !body || blocked || tooLong || sending.current) return;
    sending.current = true;
    setError(null);
    stick.current = true;
    setText("");
    try {
      await sendMessage(channelId, body);
    } catch (e) {
      setText(body);
      const reason = e instanceof Error ? e.message : "";
      setError(reason ? t("guild.chan.sendFailed", { reason }) : t("guild.chan.sendFailedGeneric"));
    } finally {
      sending.current = false;
      area.current?.focus();
    }
  };

  const onChange = (v: string) => {
    setText(v);
    setError(null);
    if (v && channelId && !blocked && Date.now() - lastTyping.current >= TYPING_THROTTLE) {
      lastTyping.current = Date.now();
      sendTyping(channelId);
    }
  };

  const typers = Object.entries(typing ?? {})
    .filter(([, at]) => now - at < TYPING_TTL)
    .map(([id]) => nameOf(id));
  const typingLine =
    typers.length === 0
      ? ""
      : typers.length === 1
        ? t("guild.chan.typingOne", { a: typers[0] })
        : typers.length === 2
          ? t("guild.chan.typingTwo", { a: typers[0], b: typers[1] })
          : t("guild.chan.typingMany");

  if (!channel) {
    return (
      <section className="flex h-full min-w-0 flex-1 flex-col bg-white dark:bg-zinc-900">
        <button
          type="button"
          onClick={onBack}
          className={`m-2 min-h-11 self-start rounded-lg px-3 text-sm md:hidden ${FOCUS}`}
        >
          {t("guild.chan.back")}
        </button>
        <p className="m-auto p-6 text-center text-sm text-zinc-500 dark:text-zinc-400">{t("guild.chan.noChannel")}</p>
      </section>
    );
  }

  const cantDecrypt = t("guild.chan.cantDecrypt");
  const edited = settingsStore().resolved().showEditedMarker?.value === false ? "" : t("guild.chan.edited");
  const todayKey = dayKey(Date.now());
  const yesterdayKey = dayKey(Date.now() - 86400000);
  const dayLabel = (ts: number) => {
    const k = dayKey(ts);
    return k === todayKey ? t("guild.chan.today") : k === yesterdayKey ? t("guild.chan.yesterday") : dayFmt.format(ts);
  };

  const list = messages ?? [];
  const rows: React.ReactNode[] = [];
  let prev: ShownMessage | null = null;
  for (const m of list) {
    const newDay = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt);
    if (newDay) {
      rows.push(
        <div
          key={`d${m.id}`}
          role="separator"
          className="my-3 flex items-center gap-3 px-4 text-xs text-zinc-500 dark:text-zinc-400"
        >
          <span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-700" />
          <span>{dayLabel(m.createdAt)}</span>
          <span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-700" />
        </div>,
      );
    }
    const grouped = !newDay && prev!.authorId === m.authorId && m.createdAt - prev!.createdAt < GROUP_GAP;
    rows.push(
      <MessageRow
        key={m.id}
        m={m}
        name={nameOf(m.authorId)}
        grouped={grouped}
        timeFmt={timeFmt}
        cantDecrypt={cantDecrypt}
        edited={edited}
      />,
    );
    prev = m;
  }

  const placeholder = waiting
    ? t("guild.chan.placeholderWaiting")
    : !canSend
      ? t("guild.chan.placeholderNoSend")
      : t("guild.chan.placeholder", { name: channel.name });

  return (
    <section
      className="flex h-full min-w-0 flex-1 flex-col bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100"
      aria-label={`#${channel.name}`}
    >
      <header className="flex min-h-14 items-center gap-2 border-b border-zinc-200 px-2 dark:border-zinc-800">
        <button
          type="button"
          onClick={onBack}
          aria-label={t("guild.chan.back")}
          className={`inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-zinc-100 md:hidden dark:hover:bg-zinc-800 ${FOCUS}`}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-5 rtl:rotate-180"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <div className="min-w-0 flex-1 px-2 md:px-3">
          <h2 className="truncate text-base font-semibold">
            <span aria-hidden="true" className="me-1 text-zinc-500">
              #
            </span>
            {channel.name}
          </h2>
          {channel.topic && <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">{channel.topic}</p>}
        </div>
      </header>

      {waiting && (
        <div
          role="status"
          className="m-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100"
        >
          <h3 className="text-base font-semibold">{t("guild.chan.waitingTitle")}</h3>
          <p className="mt-1 text-sm">{t("guild.chan.waitingBody")}</p>
        </div>
      )}

      <div
        ref={scroller}
        onScroll={() => void onScroll()}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label={t("guild.chan.messages", { name: channel.name })}
        tabIndex={0}
        className={`min-h-0 flex-1 overflow-y-auto py-2 ${FOCUS}`}
      >
        {loadingOlder && (
          <p role="status" className="py-2 text-center text-xs text-zinc-500 dark:text-zinc-400">
            {t("guild.chan.loadingOlder")}
          </p>
        )}
        {!waiting && exhausted && (
          <p className="px-4 py-4 text-sm text-zinc-500 dark:text-zinc-400">
            {t("guild.chan.start", { name: channel.name })}
          </p>
        )}
        {rows}
      </div>

      <div className="px-4 pb-1">
        <p aria-live="polite" className="min-h-5 text-xs text-zinc-500 dark:text-zinc-400">
          {typingLine}
        </p>
      </div>

      <form
        className="border-t border-zinc-200 p-3 dark:border-zinc-800"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {(error || tooLong || (!canSend && !waiting)) && (
          <p role="alert" className="mb-2 text-sm text-red-700 dark:text-red-400">
            {error ?? (tooLong ? t("guild.chan.tooLong") : t("guild.chan.noPermission"))}
          </p>
        )}
        <div className="flex items-end gap-2">
          <textarea
            ref={area}
            value={text}
            rows={1}
            disabled={blocked}
            aria-label={t("guild.chan.composerLabel", { name: channel.name })}
            placeholder={placeholder}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
            className={`max-h-40 min-h-11 flex-1 resize-none rounded-lg border border-zinc-300 bg-white px-3 py-2.5 text-sm placeholder:text-zinc-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:placeholder:text-zinc-400 ${FOCUS}`}
          />
          <button
            type="submit"
            disabled={blocked || !text.trim() || tooLong}
            aria-label={t("guild.chan.send")}
            className={`inline-flex size-11 shrink-0 items-center justify-center rounded-lg bg-sky-700 text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`}
          >
            <svg viewBox="0 0 24 24" className="size-5 rtl:-scale-x-100" fill="currentColor" aria-hidden="true">
              <path d="M3 20.5v-6.8l9-1.7-9-1.7V3.5L21.5 12 3 20.5z" />
            </svg>
          </button>
        </div>
      </form>
    </section>
  );
}
