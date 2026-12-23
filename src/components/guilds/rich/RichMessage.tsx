import { useEffect, useState } from "react";
import { useDynamicT } from "../../../i18n/core";
import { loadPicture } from "../../../lib/guilds/attachments";
import { toggleReaction, useGuilds, type ShownMessage } from "../../../lib/guilds/guildStore";
import { decodeRich, pollEmoji, tallyPoll, type Rich } from "../../../lib/guilds/rich";
import { castVote } from "../../../lib/guilds/pollVote";
import { stickerById } from "../../../lib/guilds/stickers";
import { markOpened, openedOnce } from "../../../lib/guilds/viewOnce";
import { MessageContent } from "../MessageContent";
import { StickerView } from "./StickerView";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

function Picture({ m, f, large }: { m: ShownMessage; f: Extract<Rich, { t: "file" }>; large: boolean }) {
  const t = useDynamicT();
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    loadPicture(m.channelId, { u: f.u, m: f.m, epoch: f.e }).then(
      (u) => live && setSrc(u),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [m.channelId, f.e, f.u, f.m]);
  const side = f.k === "sticker" ? 160 : 360;
  const box = { aspectRatio: `${f.w} / ${f.h}`, maxWidth: `min(100%, ${side}px)`, width: Math.min(f.w, side) };
  if (failed)
    return (
      <p className="text-sm italic text-muted" data-undecryptable>
        {t("guild.rich.fileFailed")}
      </p>
    );
  if (!src)
    return <div style={box} className="animate-pulse rounded-xl bg-zinc-200 dark:bg-zinc-700" aria-hidden="true" />;
  return (
    <img
      src={src}
      alt={
        f.n || t(f.k === "gif" ? "guild.rich.gif" : f.k === "sticker" ? "guild.rich.stickerAlt" : "guild.rich.photo")
      }
      style={box}
      className={"rounded-xl object-contain " + (large ? "cursor-zoom-in" : "")}
      loading="lazy"
      decoding="async"
    />
  );
}

function Poll({ m, r }: { m: ShownMessage; r: Extract<Rich, { t: "poll" }> }) {
  const t = useDynamicT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // A poll that ends while it is on screen closes on screen (one timer to the end time).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (r.end === null || r.end <= now) return;
    const id = setTimeout(() => setNow(Date.now()), Math.min(r.end - now + 50, 2 ** 31 - 1));
    return () => clearTimeout(id);
  }, [r.end, now]);
  const me = useGuilds((st) => st.meId) ?? "";
  const tally = tallyPoll(m.reactions ?? {}, r.o.length, me);
  const closed = r.end !== null && r.end <= now;
  const vote = async (i: number) => {
    const emoji = pollEmoji(i);
    if (!emoji || busy || closed) return;
    setBusy(true);
    setFailed(false);
    try {
      await castVote((e) => toggleReaction(m.channelId, m.id, e), {
        multi: r.multi,
        mine: tally.mine.map((j) => pollEmoji(j)).filter((e): e is string => !!e),
        pick: emoji,
      });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="my-1 w-full max-w-md rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-900"
      data-poll
    >
      <p className="mb-2 text-sm font-semibold">📊 {r.q}</p>
      <ul className="space-y-1.5">
        {r.o.map((label, i) => {
          const n = tally.counts[i] ?? 0;
          const pct = tally.total ? Math.round((n / tally.total) * 100) : 0;
          const mine = tally.mine.includes(i);
          return (
            <li key={i}>
              <button
                type="button"
                onClick={() => void vote(i)}
                disabled={closed || busy}
                aria-pressed={mine}
                className={
                  "relative flex min-h-11 w-full items-center gap-2 overflow-hidden rounded-lg border px-3 text-start text-sm " +
                  (mine ? "border-accent " : "border-zinc-300 dark:border-zinc-600 ") +
                  FOCUS
                }
              >
                <span
                  aria-hidden="true"
                  className={
                    "absolute inset-y-0 start-0 " + (mine ? "bg-accent/25" : "bg-zinc-100 dark:bg-zinc-700/60")
                  }
                  style={{ width: `${pct}%` }}
                />
                <span className="relative min-w-0 flex-1 break-words">{label}</span>
                <span className="relative shrink-0 tabular-nums text-xs text-muted">
                  {n} · {pct}%
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-xs text-muted">
        {t("guild.rich.pollFooter", { count: tally.total })}
        {r.multi ? ` · ${t("guild.rich.pollMulti")}` : ""}
        {closed ? ` · ${t("guild.rich.pollClosed")}` : ""}
      </p>
      {failed && (
        <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">
          {t("guild.rich.pollFailed")}
        </p>
      )}
    </div>
  );
}

function Body({ m, r, caption }: { m: ShownMessage; r: Rich; caption: string }) {
  if (r.t === "poll") return <Poll m={m} r={r} />;
  if (r.t === "sticker") {
    const st = stickerById(r.id);
    return st ? <StickerView sticker={st} size={144} /> : null;
  }
  if (r.t === "file") return <Picture m={m} f={r} large={r.k !== "sticker"} />;
  return caption ? <MessageContent text={caption} /> : null;
}

/** A poll, sticker, picture or view-once message, with its caption underneath. */
export function RichMessage({ m, guildId, text }: { m: ShownMessage; guildId: string; text: string }) {
  const t = useDynamicT();
  const d = decodeRich(text);
  const once = d !== null && (d.rich.t === "once" || (d.rich as { once?: boolean }).once === true);
  const [opened, setOpened] = useState(() => (once ? openedOnce(guildId).has(String(m.id)) : false));
  const [showing, setShowing] = useState(false);
  if (!d) return <MessageContent text={text} />;
  const { rich, caption } = d;
  if (once && !showing) {
    return (
      <div className="my-1 inline-flex max-w-full flex-col gap-1 rounded-xl border border-dashed border-zinc-400 p-3 dark:border-zinc-500">
        <p className="text-sm font-medium">🔥 {t("guild.rich.once")}</p>
        {opened ? (
          <p className="text-xs text-muted">{t("guild.rich.onceOpened")}</p>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setShowing(true)}
              className={"min-h-11 rounded-lg bg-accent px-4 text-sm text-accent-ink hover:brightness-110 " + FOCUS}
            >
              {t("guild.rich.onceView")}
            </button>
            <p className="text-xs text-muted">{t("guild.rich.onceHelp")}</p>
          </>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <Body m={m} r={rich} caption={rich.t === "once" ? caption : ""} />
      {rich.t !== "once" && caption && <MessageContent text={caption} />}
      {once && (
        <button
          type="button"
          onClick={() => {
            markOpened(guildId, m.id);
            setOpened(true);
            setShowing(false);
          }}
          className={
            "min-h-11 rounded-lg border border-zinc-300 px-4 text-sm hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800 " +
            FOCUS
          }
        >
          {t("guild.rich.onceClose")}
        </button>
      )}
    </div>
  );
}
