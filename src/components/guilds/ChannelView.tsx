import { settingsStore } from "../../lib/settingsStore";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { isHexColor } from "../../../shared/types";
import { chatTimeFormat, dayNumber, getTimeZone } from "../../lib/format";
import { experimentalOn } from "../../lib/experimental";
import { can, P } from "../../../shared/permissions";
import { hasClientRules } from "../../../shared/automod";
import { intlLocale, useDynamicT } from "../../i18n/core";
import {
  deleteMessage,
  deleteQueued,
  editMessage,
  loadOlder,
  refreshStructure,
  retryQueued,
  runCommand,
  sendMessage,
  sendTyping,
  setPinned,
  toggleReaction,
  togglePin,
  useGuilds,
  type ShownMessage,
} from "../../lib/guilds/guildStore";
import { createDraftSaver, loadGuildDraft } from "../../lib/guilds/guildDraftsStore";
import { extractMentions } from "../../lib/guilds/markdown";
import { decodeRich, encodeRich, richPreview, type Rich } from "../../lib/guilds/rich";
import { shownName } from "../../lib/guilds/names";
import { StyledName } from "../look/StyledName";
import { openProfileCard } from "../../lib/guilds/profileCard";
import { isTimedOut } from "../../lib/guilds/modActions";
import { Avatar, PinIcon, ReplyIcon, SearchIcon, TrashIcon, XIcon } from "../ui";
import { OfflineBanner, PendingStatus } from "./OfflineBanner";
import { MentionPicker, type MentionOption } from "./MentionPicker";
import { MessageActions } from "./MessageActions";
import { MessageContent } from "./MessageContent";
import { PinsPanel } from "./PinsPanel";
import { useSlash } from "./useSlash";
import { isIntegrationAuthor } from "../../../shared/bots";

const RichMessage = lazy(() => import("./rich/RichMessage").then((m) => ({ default: m.RichMessage })));
const AttachSheet = lazy(() => import("./rich/AttachSheet").then((m) => ({ default: m.AttachSheet })));
const ModDeleteDialog = lazy(() => import("./mod/ModDeleteDialog").then((m) => ({ default: m.ModDeleteDialog })));
const BulkDeleteDialog = lazy(() => import("./mod/BulkDeleteDialog").then((m) => ({ default: m.BulkDeleteDialog })));
const ReportDialog = lazy(() => import("./mod/ReportDialog").then((m) => ({ default: m.ReportDialog })));
const TimeoutBanner = lazy(() => import("./mod/TimeoutBanner").then((m) => ({ default: m.TimeoutBanner })));
const RemovedNotices = lazy(() => import("./mod/RemovedNotices").then((m) => ({ default: m.RemovedNotices })));
const AutomodGate = lazy(() => import("./mod/AutomodGate").then((m) => ({ default: m.AutomodGate })));
const SlashPicker = lazy(() => import("./mod/SlashPicker").then((m) => ({ default: m.SlashPicker })));
const BotReplies = lazy(() => import("./mod/BotReplies").then((m) => ({ default: m.BotReplies })));

const MAX_BYTES = 16000;
const TYPING_TTL = 5000;
const TYPING_THROTTLE = 3000;
const GROUP_GAP = 7 * 60 * 1000;
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500";

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MENTION_TRIGGER = /(^|\s)([@#])([^\s@#]{0,32})$/;

/** One value per calendar day in the chosen time zone (the timeZone setting). */
const dayKey = (t: number) => dayNumber(t);

export type MessageLayout = "cozy" | "compact" | "bubbles";

/** The new messageLayout setting wins when it is not "cozy"; otherwise the older messageGrouping setting applies. */
export function layoutOf(values: Record<string, { value: unknown } | undefined>): MessageLayout {
  const l = values.messageLayout?.value;
  if (l === "compact" || l === "bubbles") return l;
  return values.messageGrouping?.value === "compact" ? "compact" : "cozy";
}

/** A name colour from the author id alone (usernameColorSource = "own"); lightness comes from CSS so it works in both modes. */
export function ownNameColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
  return `hsl(${h} 55% var(--name-l, 36%))`;
}

const SNIPPET = 90;

interface RowProps {
  m: ShownMessage;
  name: string;
  grouped: boolean;
  layout: MessageLayout;
  /** Inline colour for the author name (role colour or own colour); undefined = normal text colour. */
  nameColor: string | undefined;
  /** The author's stored profile look (name style). */
  look: string | null | undefined;
  timeFmt: Intl.DateTimeFormat;
  cantDecrypt: string;
  edited: string;
  meId: string | null;
  reply: { name: string; snippet: string } | null | undefined;
  pinned: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canPin: boolean;
  canReport: boolean;
  canReact: boolean;
  editing: boolean;
  confirmingDelete: boolean;
  actions: RowActions;
}
interface RowActions {
  reply(m: ShownMessage): void;
  react(m: ShownMessage, emoji: string): void;
  startEdit(m: ShownMessage): void;
  saveEdit(m: ShownMessage, text: string): Promise<void>;
  cancelEdit(): void;
  askDelete(m: ShownMessage): void;
  confirmDelete(m: ShownMessage): void;
  cancelDelete(): void;
  pin(m: ShownMessage): void;
  report(m: ShownMessage): void;
  copy(m: ShownMessage): void;
  jump(id: number): void;
}

function EditBox({
  m,
  onSave,
  onCancel,
}: {
  m: ShownMessage;
  onSave: (t: string) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useDynamicT();
  const [v, setV] = useState(m.text ?? "");
  const [err, setErr] = useState<string | null>(null);
  const busy = useRef(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.setSelectionRange(v.length, v.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const save = async () => {
    const next = v.trim();
    if (busy.current || !next) return;
    if (next === m.text) return onCancel();
    busy.current = true;
    try {
      await onSave(next);
    } catch (e) {
      const reason = e instanceof Error ? e.message : "";
      setErr(reason ? t("guild.chan.editFailed", { reason }) : t("guild.chan.editFailedGeneric"));
    } finally {
      busy.current = false;
    }
  };
  return (
    <div>
      <textarea
        ref={ref}
        value={v}
        rows={2}
        aria-label={t("guild.chan.editLabel")}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save();
          }
        }}
        className={
          "max-h-40 min-h-11 w-full resize-none rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-800 " +
          FOCUS
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void save()}
          className={"min-h-11 rounded-lg bg-sky-700 px-4 text-sm text-white hover:bg-sky-800 " + FOCUS}
        >
          {t("guild.chan.save")}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className={"min-h-11 rounded-lg px-4 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 " + FOCUS}
        >
          {t("guild.chan.cancel")}
        </button>
        <span className="text-xs text-muted">{t("guild.chan.editHint")}</span>
      </div>
      {err && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {err}
        </p>
      )}
    </div>
  );
}

/** One message. Memoised so a new message or a typing tick does not re-render the whole list. */
const MessageRow = memo(function MessageRow(p: RowProps) {
  const { m, actions } = p;
  const t = useDynamicT();
  const compact = p.layout === "compact";
  const gated = useGuilds((s) => hasClientRules(s.structure?.automod));
  const isRich = !m.plain && m.text !== null && m.text.startsWith("<rx:");
  const isPoll = isRich && decodeRich(m.text!)?.rich.t === "poll";
  const guildId = useGuilds((s) => s.activeGuild);
  // A poll's votes are reactions: the poll shows them as bars, so the number chips would only repeat them.
  const reactions = Object.entries(m.reactions ?? {}).filter(
    ([emoji, ids]) => ids.length > 0 && !(isPoll && /^(\d|🔟)/u.test(emoji)),
  );
  return (
    <article
      id={"msg-" + m.id}
      tabIndex={-1}
      className={
        "group relative flex px-4 hover:bg-zinc-50 focus:bg-sky-50 dark:hover:bg-zinc-800/50 dark:focus:bg-sky-950/30 " +
        (compact ? "gap-2 " : "gap-3 ") +
        (p.grouped ? "py-0.5" : compact ? "pt-1 pb-0" : "pt-2 pb-0.5")
      }
      data-layout={p.layout}
    >
      {!compact && (
        <div className="w-10 shrink-0">{!p.grouped && <Avatar name={p.name} seed={m.authorId} size="md" />}</div>
      )}
      <div className="min-w-0 flex-1">
        {m.replyTo !== null && (
          <button
            type="button"
            onClick={() => actions.jump(m.replyTo!)}
            disabled={!p.reply}
            aria-label={t("guild.chan.jumpToReply")}
            className={
              "mb-0.5 flex min-h-6 max-w-full items-center gap-1 rounded text-start text-xs text-zinc-500 hover:text-zinc-800 disabled:cursor-default dark:text-zinc-400 dark:hover:text-zinc-200 " +
              FOCUS
            }
          >
            <ReplyIcon aria-hidden="true" className="size-3.5 shrink-0 -scale-y-100" />
            {p.reply ? (
              <>
                <span className="shrink-0 font-semibold">{p.reply.name}</span>
                <span className="truncate">{p.reply.snippet}</span>
              </>
            ) : (
              <span className="italic">{t("guild.chan.replyMissing")}</span>
            )}
          </button>
        )}
        {!p.grouped && (
          <header className="flex items-baseline gap-2">
            {m.plain ? (
              <>
                <span className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">{p.name}</span>
                <span
                  data-plain-badge
                  title={t("guild.mod.plain.help")}
                  className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-950 dark:bg-amber-500/25 dark:text-amber-100"
                >
                  {t(m.authorId.startsWith("bot:") ? "guild.mod.plain.badgeBot" : "guild.mod.plain.badgeWebhook")}
                </span>
              </>
            ) : (
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={(e) => openProfileCard(m.authorId, e.currentTarget)}
                className={
                  "-my-2.5 truncate py-2.5 text-start text-sm font-semibold text-zinc-900 hover:underline dark:text-zinc-100 " +
                  FOCUS
                }
                style={p.nameColor ? { color: p.nameColor } : undefined}
                data-name-color={p.nameColor ? "" : undefined}
              >
                <StyledName look={p.look}>{p.name}</StyledName>
              </button>
            )}
            <time dateTime={new Date(m.createdAt).toISOString()} className="text-xs text-muted">
              {p.timeFmt.format(m.createdAt)}
            </time>
            {p.pinned && <span className="text-xs text-muted">{t("guild.chan.pinnedBadge")}</span>}
          </header>
        )}
        {m.text === null ? (
          <p className="text-sm italic text-muted" data-undecryptable>
            {p.cantDecrypt}
          </p>
        ) : p.editing ? (
          <EditBox m={m} onSave={(x) => actions.saveEdit(m, x)} onCancel={actions.cancelEdit} />
        ) : (
          <div
            className={"guild-msg text-zinc-800 dark:text-zinc-200" + (p.layout === "bubbles" ? " guild-bubble" : "")}
          >
            {m.plain ? (
              <MessageContent text={m.text} plainMentions />
            ) : isRich && guildId ? (
              <Suspense fallback={<div className="h-16" aria-hidden="true" />}>
                <RichMessage m={m} guildId={guildId} text={m.text} />
              </Suspense>
            ) : gated ? (
              <Suspense fallback={<MessageContent text={m.text} />}>
                <AutomodGate
                  text={m.text}
                  authorId={m.authorId}
                  channelId={m.channelId}
                  messageId={m.id}
                  createdAt={m.createdAt}
                >
                  <MessageContent text={m.text} />
                </AutomodGate>
              </Suspense>
            ) : (
              <MessageContent text={m.text} />
            )}
            {m.editedAt !== null && p.edited && <span className="ms-1 text-xs text-muted">{p.edited}</span>}
          </div>
        )}
        {reactions.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {reactions.map(([emoji, ids]) => {
              const mine = !!p.meId && ids.includes(p.meId);
              return (
                <button
                  key={emoji}
                  type="button"
                  aria-pressed={mine}
                  disabled={!p.canReact}
                  aria-label={t("guild.chan.reactionLabel", { emoji, count: ids.length })}
                  onClick={() => actions.react(m, emoji)}
                  className={
                    "inline-flex min-h-11 items-center gap-1 rounded-full border px-3 text-sm " +
                    (mine
                      ? "border-sky-600 bg-sky-100 dark:bg-sky-500/25 "
                      : "border-zinc-300 hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800 ") +
                    FOCUS
                  }
                >
                  <span aria-hidden="true">{emoji}</span>
                  <span aria-hidden="true">{ids.length}</span>
                </button>
              );
            })}
          </div>
        )}
        {m.pending && (
          <PendingStatus
            state={m.pending}
            onRetry={() => retryQueued(m.clientId)}
            onDelete={() => deleteQueued(m.clientId)}
          />
        )}
        {p.confirmingDelete && (
          <div
            role="alert"
            className="mt-1 flex flex-wrap items-center gap-2 rounded-lg border border-red-300 bg-red-50 p-2 text-sm text-red-950 dark:border-red-800 dark:bg-red-950/40 dark:text-red-100"
          >
            <span className="flex-1">{t("guild.chan.deleteConfirm")}</span>
            <button
              type="button"
              autoFocus
              onClick={() => actions.confirmDelete(m)}
              className={"min-h-11 rounded-lg bg-red-700 px-4 text-white hover:bg-red-800 " + FOCUS}
            >
              {t("guild.chan.delete")}
            </button>
            <button
              type="button"
              onClick={actions.cancelDelete}
              className={"min-h-11 rounded-lg px-4 hover:bg-red-100 dark:hover:bg-red-900/40 " + FOCUS}
            >
              {t("guild.chan.cancel")}
            </button>
          </div>
        )}
      </div>
      {!p.editing && !m.pending && (
        <MessageActions
          canEdit={p.canEdit && m.text !== null && !isRich}
          canDelete={p.canDelete}
          canPin={p.canPin}
          canReport={p.canReport}
          onReport={() => actions.report(m)}
          pinned={p.pinned}
          hasText={m.text !== null}
          onReply={() => actions.reply(m)}
          onReact={(e) => actions.react(m, e)}
          onEdit={() => actions.startEdit(m)}
          onDelete={() => actions.askDelete(m)}
          onPin={() => actions.pin(m)}
          onCopy={() => actions.copy(m)}
        />
      )}
    </article>
  );
});

/** Header, messages, composer and the "waiting for keys" state for the active channel. Reads guildStore. */
export function ChannelView({ onBack, onSearch }: { onBack: () => void; onSearch?: () => void }) {
  const t = useDynamicT();
  const channelId = useGuilds((s) => s.activeChannel);
  const channel = useGuilds((s) => s.structure?.channels.find((c) => c.id === s.activeChannel) ?? null);
  const perms = useGuilds((s) => s.structure?.me.perms ?? null);
  const messages = useGuilds((s) => (s.activeChannel ? s.messages[s.activeChannel] : undefined));
  const waiting = useGuilds((s) => (s.activeChannel ? !!s.waitingForKeys[s.activeChannel] : false));
  const users = useGuilds((s) => s.users);
  const typing = useGuilds((s) => (s.activeChannel ? s.typing[s.activeChannel] : undefined));
  const meId = useGuilds((s) => s.meId);
  const roles = useGuilds((s) => s.structure?.roles);
  const allChannels = useGuilds((s) => s.structure?.channels);
  const pins = useGuilds((s) => (s.activeChannel ? s.pins?.[s.activeChannel] : undefined));

  const guildId = useGuilds((s) => s.activeGuild);
  const saver = useRef<ReturnType<typeof createDraftSaver> | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [replyTo, setReplyTo] = useState<ShownMessage | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [showPins, setShowPins] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [confirmEveryone, setConfirmEveryone] = useState(false);
  const [modDelete, setModDelete] = useState<ShownMessage | null>(null);
  const [reporting, setReporting] = useState<ShownMessage | null>(null);
  const [bulk, setBulk] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const picks = useRef(new Map<string, string>());
  const pendingCaret = useRef<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const lastTyping = useRef(0);
  const stick = useRef(true);
  const prevHeight = useRef<number | null>(null);
  const prevLast = useRef<number | null>(null);

  // Per-channel reset.
  useEffect(() => {
    setText(guildId && channelId ? loadGuildDraft(guildId, channelId) : "");
    const s = guildId && channelId ? createDraftSaver(guildId, channelId) : null;
    saver.current = s;
    setError(null);
    setReplyTo(null);
    setEditingId(null);
    setDeletingId(null);
    setShowPins(false);
    setNotice(null);
    setConfirmEveryone(false);
    setModDelete(null);
    setReporting(null);
    setBulk(false);
    picks.current.clear();
    setExhausted(false);
    stick.current = true;
    prevLast.current = null;
    return () => {
      s?.flush();
      if (saver.current === s) saver.current = null;
    };
  }, [guildId, channelId]);

  /** Sets the composer text and saves it as this channel's draft (debounced, this browser only). */
  const edit = (v: string) => {
    setText(v);
    saver.current?.set(v);
  };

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

  // Appearance/region settings that shape this list; the store re-renders us when one changes.
  useSyncExternalStore(settingsStore().subscribe, settingsStore().getSnapshot);
  const prefs = settingsStore().resolved();
  const layout = layoutOf(prefs);
  const sepMode = String(prefs.dateSeparators?.value ?? "full");
  const nameSource = String(prefs.usernameColorSource?.value ?? "role");
  const seconds = experimentalOn("timestampSeconds");
  const members = useGuilds((s) => s.members);
  const locale = intlLocale();
  const zone = getTimeZone();
  const dayFmt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        dateStyle: sepMode === "short" ? "medium" : "full",
        ...(zone ? { timeZone: zone } : {}),
      }),
    [locale, sepMode, zone],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const timeFmt = useMemo(() => chatTimeFormat(seconds), [locale, zone, seconds, prefs.timeFormat]);
  /** Role colour: the colour of the member's highest-positioned role that has a valid hex colour. */
  const roleColorOf = (id: string): string | undefined => {
    const entry = members?.find((x) => x.userId === id);
    let best: { position: number; color: string } | null = null;
    for (const r of roles ?? [])
      if (entry?.roleIds.includes(r.id) && r.color && isHexColor(r.color) && (!best || r.position > best.position))
        best = { position: r.position, color: r.color };
    return best?.color;
  };
  const nameColorOf = (id: string) => (nameSource === "own" ? ownNameColor(id) : roleColorOf(id));
  const canSend = perms === null || can(perms, P.send);
  const canManage = perms !== null && can(perms, P.manageMessages);
  const canMentionAll = perms !== null && can(perms, P.mentionAll);
  const canReact = perms === null || can(perms, P.react);
  const slow = channel?.slowMode ?? 0;
  const slowHint = slow > 0 && !(perms !== null && (can(perms, P.manageMessages) || can(perms, P.manageChannels)));
  const bytes = useMemo(() => new TextEncoder().encode(text).length, [text]);
  const tooLong = bytes > MAX_BYTES;
  const timeoutUntil = useGuilds((s) => s.structure?.me.timeoutUntil ?? null);
  const timedOut = isTimedOut(timeoutUntil, Date.now());
  const blocked = waiting || !canSend || timedOut;
  const timeoutOver = useCallback(() => void refreshStructure().catch(() => {}), []);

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
    if (isIntegrationAuthor(id))
      return messages?.find((x) => x.authorId === id)?.authorName ?? t("guild.mod.plain.badgeBot");
    return shownName(users[id], t("guild.chan.unknownUser"));
  };

  // Mention suggestions for the word being typed at the caret.
  const trigger = useMemo(() => {
    const m = MENTION_TRIGGER.exec(text.slice(0, caret));
    if (!m) return null;
    const start = caret - m[3].length - 1;
    return start === dismissed ? null : { kind: m[2], query: m[3].toLowerCase(), start };
  }, [text, caret, dismissed]);
  const options = useMemo<MentionOption[]>(() => {
    if (!trigger) return [];
    const all: MentionOption[] = [];
    if (trigger.kind === "@") {
      if (canMentionAll)
        all.push({ key: "everyone", label: "everyone", kind: "everyone", hint: t("guild.chan.mentionEveryone") });
      if (canMentionAll)
        for (const r of roles ?? [])
          if (r.id !== "everyone")
            all.push({ key: "r" + r.id, label: r.name, kind: "role", hint: t("guild.chan.mentionRole") });
      for (const u of Object.values(users))
        all.push({
          key: "u" + u.id,
          label: shownName(u, ""),
          kind: "user",
          hint: u.username ? "@" + u.username : t("guild.chan.mentionMember"),
        });
    } else {
      for (const c of allChannels ?? [])
        if (c.type !== "voice")
          all.push({ key: "c" + c.id, label: c.name, kind: "channel", hint: t("guild.chan.mentionChannel") });
    }
    const q = trigger.query;
    return all
      .filter((o) => o.label && o.label.toLowerCase().includes(q))
      .sort((x, y) => Number(y.label.toLowerCase().startsWith(q)) - Number(x.label.toLowerCase().startsWith(q)))
      .slice(0, 8);
  }, [trigger, canMentionAll, roles, users, allChannels, t]);
  const canCommand = perms !== null && can(perms, P.useCommands);
  const slash = useSlash(text, canCommand);
  const hasBotUi = useGuilds((s) => s.botReplies.length > 0 || s.botNotice !== null);
  const pickerOpen = options.length > 0;
  const activeIdx = Math.min(active, Math.max(0, options.length - 1));

  useLayoutEffect(() => {
    if (pendingCaret.current !== null && area.current) {
      area.current.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  });

  const pickOption = (o: MentionOption) => {
    if (!trigger) return;
    const display = (o.kind === "channel" ? "#" : "@") + o.label;
    if (o.kind === "user") picks.current.set(display, "<@" + o.key.slice(1) + ">");
    else if (o.kind === "role") picks.current.set(display, "<@&" + o.key.slice(1) + ">");
    else if (o.kind === "channel") picks.current.set(display, "<#" + o.key.slice(1) + ">");
    const next = text.slice(0, trigger.start) + display + " " + text.slice(caret);
    pendingCaret.current = trigger.start + display.length + 1;
    edit(next);
    setCaret(pendingCaret.current);
    setActive(0);
  };

  /** Turns the typed display forms (@Ann) into the tokens that go inside the ciphertext. */
  const tokenize = (src: string) => {
    const keys = [...picks.current.keys()].sort((x, y) => y.length - x.length);
    if (!keys.length) return src;
    const re = new RegExp("(^|\\s)(" + keys.map(escapeRe).join("|") + ")(?=$|[\\s.,!?;:)])", "g");
    return src.replace(re, (_all, lead: string, shown: string) => lead + picks.current.get(shown)!);
  };

  const submit = async (confirmed = false) => {
    const typed = text.trim();
    if (!channelId || !typed || blocked || tooLong || sending.current) return;
    // A complete slash command goes to the bot over the socket (not stored, not encrypted). Anything else starting
    // with "/" that is not a known command is an ordinary message.
    const inv = slash.invocation;
    if (inv && (inv.ok || inv.reason !== "unknown")) {
      if (!inv.ok) return setError(t(`guild.mod.slash.err.${inv.reason}`, { option: inv.option ?? "" }));
      if (!runCommand(inv.botId, channelId, inv.command, inv.options))
        return setError(t("guild.mod.slash.err.offline"));
      edit("");
      setError(null);
      return;
    }
    const body = tokenize(typed);
    const mentions = extractMentions(body);
    const askFirst = settingsStore().resolved().confirmEveryoneMention?.value ?? true;
    if (mentions.everyone && askFirst !== false && !confirmed) return setConfirmEveryone(true);
    setConfirmEveryone(false);
    sending.current = true;
    setError(null);
    stick.current = true;
    const reply = replyTo;
    edit("");
    setReplyTo(null);
    try {
      await sendMessage(channelId, body, reply?.id ?? null, mentions);
      picks.current.clear();
    } catch (e) {
      edit(typed);
      setReplyTo(reply);
      const reason = e instanceof Error ? e.message : "";
      setError(reason ? t("guild.chan.sendFailed", { reason }) : t("guild.chan.sendFailedGeneric"));
    } finally {
      sending.current = false;
      area.current?.focus();
    }
  };

  const sendRich = async (rich: Rich, caption: string, opts: { ttl: number }) => {
    if (!channelId) return;
    const once = rich.t === "once" || (rich as { once?: boolean }).once === true;
    // View-once messages also expire on the server after a day, so a copy nobody opened does not stay forever.
    const ttl = opts.ttl || (once ? 86_400 : 0);
    const reply = replyTo;
    stick.current = true;
    await sendMessage(channelId, encodeRich(rich, caption), reply?.id ?? null, undefined, ttl || undefined);
    setReplyTo(null);
  };

  const actions = useMemo<RowActions>(
    () => ({
      reply: (m) => {
        setReplyTo(m);
        area.current?.focus();
      },
      react: (m, emoji) => {
        if (channelId)
          void toggleReaction(channelId, m.id, emoji).catch((e) => setError(e instanceof Error ? e.message : null));
      },
      startEdit: (m) => {
        setDeletingId(null);
        setEditingId(m.id);
      },
      saveEdit: async (m, v) => {
        if (!channelId) return;
        await editMessage(channelId, m.id, v);
        setEditingId(null);
        area.current?.focus();
      },
      cancelEdit: () => {
        setEditingId(null);
        area.current?.focus();
      },
      // Someone else's message: the moderator gets a dialog with an optional reason (the author's own delete stays inline).
      askDelete: (m) => (m.authorId !== meId && canManage ? setModDelete(m) : setDeletingId(m.id)),
      report: (m) => setReporting(m),
      confirmDelete: (m) => {
        setDeletingId(null);
        if (channelId)
          void deleteMessage(channelId, m.id).catch((e) =>
            setError(e instanceof Error && e.message ? e.message : t("guild.chan.deleteFailed")),
          );
        area.current?.focus();
      },
      cancelDelete: () => setDeletingId(null),
      pin: (m) => {
        if (!channelId) return;
        void togglePin(channelId, m.id).catch((e) =>
          setError(e instanceof Error && e.message ? e.message : t("guild.chan.pinFailed")),
        );
      },
      copy: (m) => {
        if (m.text === null) return;
        void navigator.clipboard?.writeText(richPreview(m.text)).then(() => setNotice(t("guild.chan.copied")));
      },
      jump: (id) => {
        const el = document.getElementById("msg-" + id);
        el?.scrollIntoView?.({ block: "center" });
        el?.focus();
      },
    }),
    [channelId, t, meId, canManage],
  );
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 2000);
    return () => clearTimeout(id);
  }, [notice]);

  const onChange = (v: string, pos: number) => {
    setCaret(pos);
    edit(v);
    setError(null);
    setConfirmEveryone(false);
    setDismissed(null);
    setActive(0);
    slash.reset();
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
        <p className="m-auto p-6 text-center text-sm text-muted">{t("guild.chan.noChannel")}</p>
      </section>
    );
  }

  const cantDecrypt = t("guild.chan.cantDecrypt");
  const edited = settingsStore().resolved().showEditedMarker?.value === false ? "" : t("guild.chan.edited");
  const todayKey = dayKey(Date.now());
  const yesterdayKey = todayKey - 1;
  const dayLabel = (ts: number) => {
    const k = dayKey(ts);
    return k === todayKey ? t("guild.chan.today") : k === yesterdayKey ? t("guild.chan.yesterday") : dayFmt.format(ts);
  };

  const list = messages ?? [];
  const byId = new Map(list.map((x) => [x.id, x]));
  const pinnedIds = new Set((pins ?? []).map((x) => x.id));
  const replyInfo = (id: number) => {
    const o = byId.get(id);
    if (!o) return undefined;
    const raw = o.text === null ? t("guild.chan.cantDecryptShort") : richPreview(o.text).replace(/\s+/g, " ");
    return { name: nameOf(o.authorId), snippet: raw.length > SNIPPET ? raw.slice(0, SNIPPET) + "..." : raw };
  };
  const rows: React.ReactNode[] = [];
  let prev: ShownMessage | null = null;
  for (const m of list) {
    const newDay = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt);
    if (newDay && sepMode !== "hidden") {
      rows.push(
        <div key={`d${m.id}`} role="separator" className="my-3 flex items-center gap-3 px-4 text-xs text-muted">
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
        name={m.plain ? (m.authorName ?? nameOf(m.authorId)) : nameOf(m.authorId)}
        grouped={grouped && m.replyTo === null}
        layout={layout}
        nameColor={nameColorOf(m.authorId)}
        look={users[m.authorId]?.profileLook}
        timeFmt={timeFmt}
        cantDecrypt={cantDecrypt}
        edited={edited}
        meId={meId}
        reply={m.replyTo === null ? null : replyInfo(m.replyTo)}
        pinned={pinnedIds.has(m.id)}
        canEdit={!!meId && m.authorId === meId}
        canDelete={(!!meId && m.authorId === meId) || canManage}
        canPin={canManage}
        canReport={!!meId && m.authorId !== meId}
        canReact={canReact}
        editing={editingId === m.id}
        confirmingDelete={deletingId === m.id}
        actions={actions}
      />,
    );
    prev = m;
  }

  const placeholder = waiting
    ? t("guild.chan.placeholderWaiting")
    : timedOut
      ? t("guild.mod.timedOut.placeholder")
      : !canSend
        ? t("guild.chan.placeholderNoSend")
        : t("guild.chan.placeholder", { name: channel.name });

  return (
    <section
      className="server-wall relative flex h-full min-w-0 flex-1 flex-col bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100"
      aria-label={`#${channel.name}`}
    >
      {showPins && channelId && (
        <PinsPanel
          channelId={channelId}
          canUnpin={canManage}
          nameOf={nameOf}
          onUnpin={(id) => void setPinned(channelId, id, false).catch(() => setError(t("guild.chan.pinFailed")))}
          onJump={(id) => {
            setShowPins(false);
            actions.jump(id);
          }}
          onClose={() => setShowPins(false)}
        />
      )}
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
          {channel.topic && <p className="truncate text-xs text-muted">{channel.topic}</p>}
        </div>
        {onSearch && (
          <button
            type="button"
            onClick={onSearch}
            aria-label={t("guild.search.open")}
            title={t("guild.search.open")}
            className={`inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800 ${FOCUS}`}
          >
            <SearchIcon className="size-5" />
          </button>
        )}
        {canManage && (
          <button
            type="button"
            onClick={() => setBulk(true)}
            aria-label={t("guild.mod.bulk.open")}
            title={t("guild.mod.bulk.open")}
            className={`inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800 ${FOCUS}`}
          >
            <TrashIcon className="size-5" />
          </button>
        )}
        <button
          type="button"
          onClick={() => setShowPins((v) => !v)}
          aria-expanded={showPins}
          aria-label={t("guild.chan.pinsTitle")}
          title={t("guild.chan.pinsTitle")}
          className={`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-sm text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800 ${FOCUS}`}
        >
          <PinIcon className="size-5" />
          {pinnedIds.size > 0 && <span aria-hidden="true">{pinnedIds.size}</span>}
        </button>
      </header>

      <OfflineBanner />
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
          <p role="status" className="py-2 text-center text-xs text-muted">
            {t("guild.chan.loadingOlder")}
          </p>
        )}
        {!waiting && exhausted && (
          <p className="px-4 py-4 text-sm text-muted">{t("guild.chan.start", { name: channel.name })}</p>
        )}
        {rows}
      </div>

      <RemovedHost channelId={channelId} />
      {hasBotUi && channelId && (
        <Suspense fallback={null}>
          <BotReplies channelId={channelId} />
        </Suspense>
      )}
      <div className="px-4 pb-1">
        <p aria-live="polite" className="min-h-5 text-xs text-muted">
          {typingLine}
        </p>
      </div>

      <form
        className="relative border-t border-zinc-200 p-3 dark:border-zinc-800"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {timedOut && timeoutUntil !== null && (
          <Suspense fallback={null}>
            <TimeoutBanner until={timeoutUntil} onExpired={timeoutOver} />
          </Suspense>
        )}
        {replyTo && (
          <div className="mb-2 flex items-center gap-2 rounded-lg bg-zinc-100 ps-3 text-sm dark:bg-zinc-800">
            <span className="min-w-0 flex-1 truncate">
              <span className="font-semibold">{t("guild.chan.replyingTo", { name: nameOf(replyTo.authorId) })}</span>{" "}
              <span className="text-zinc-600 dark:text-zinc-300">
                {(replyTo.text ?? t("guild.chan.cantDecryptShort")).replace(/\s+/g, " ").slice(0, SNIPPET)}
              </span>
            </span>
            <button
              type="button"
              onClick={() => setReplyTo(null)}
              aria-label={t("guild.chan.cancelReply")}
              className={`inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-zinc-200 dark:hover:bg-zinc-700 ${FOCUS}`}
            >
              <XIcon className="size-4" />
            </button>
          </div>
        )}
        {confirmEveryone && (
          <div
            role="alert"
            className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100"
          >
            <span className="flex-1">{t("guild.chan.everyoneConfirm", { name: channel.name })}</span>
            <button
              type="button"
              onClick={() => void submit(true)}
              className={`min-h-11 rounded-lg bg-sky-700 px-4 text-white hover:bg-sky-800 ${FOCUS}`}
            >
              {t("guild.chan.sendAnyway")}
            </button>
            <button
              type="button"
              onClick={() => setConfirmEveryone(false)}
              className={`min-h-11 rounded-lg px-4 hover:bg-amber-100 dark:hover:bg-amber-900/40 ${FOCUS}`}
            >
              {t("guild.chan.cancel")}
            </button>
          </div>
        )}
        {notice && (
          <p role="status" className="mb-1 text-xs text-muted">
            {notice}
          </p>
        )}
        {slash.open && (
          <Suspense fallback={<div id="slash-list" />}>
            <SlashPicker
              id="slash-list"
              options={slash.options}
              active={slash.active}
              onPick={(m) => {
                const next = slash.pick(m);
                pendingCaret.current = next.length;
                edit(next);
                setCaret(next.length);
              }}
            />
          </Suspense>
        )}
        {slash.invocation?.ok && !slash.open && (
          <p role="status" className="mb-1 text-xs text-zinc-600 dark:text-zinc-300">
            {t("guild.mod.slash.warn")}
          </p>
        )}
        {pickerOpen && (
          <MentionPicker
            id="mention-list"
            options={options}
            active={activeIdx}
            label={t("guild.chan.suggestions")}
            onPick={pickOption}
          />
        )}
        {(error || tooLong || (!canSend && !waiting && !timedOut)) && (
          <p role="alert" className="mb-2 text-sm text-red-700 dark:text-red-400">
            {error ?? (tooLong ? t("guild.chan.tooLong") : t("guild.chan.noPermission"))}
          </p>
        )}
        <div className="flex items-end gap-2">
          <button
            type="button"
            disabled={blocked || !canSend}
            onClick={() => setAttaching(true)}
            aria-haspopup="dialog"
            aria-label={t("guild.rich.attach")}
            className={`inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-zinc-300 text-xl hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800 ${FOCUS}`}
          >
            <span aria-hidden="true">＋</span>
          </button>
          <textarea
            ref={area}
            data-composer
            value={text}
            rows={1}
            disabled={blocked}
            aria-label={t("guild.chan.composerLabel", { name: channel.name })}
            placeholder={placeholder}
            role="combobox"
            aria-expanded={pickerOpen || slash.open}
            aria-controls={slash.open ? "slash-list" : pickerOpen ? "mention-list" : undefined}
            aria-haspopup="listbox"
            aria-multiline="true"
            aria-autocomplete="list"
            aria-activedescendant={
              slash.open ? `slash-list-${slash.active}` : pickerOpen ? `mention-list-${activeIdx}` : undefined
            }
            onChange={(e) => onChange(e.target.value, e.target.selectionStart)}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (slash.open) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  slash.move(e.key === "ArrowDown" ? 1 : -1);
                  return;
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  const next = slash.pick();
                  pendingCaret.current = next.length;
                  edit(next);
                  setCaret(next.length);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  slash.dismiss();
                  return;
                }
              }
              if (pickerOpen) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const n = options.length;
                  setActive((activeIdx + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
                  return;
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  pickOption(options[activeIdx]);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setDismissed(trigger?.start ?? null);
                  return;
                }
              } else if (e.key === "Escape" && replyTo) {
                e.preventDefault();
                setReplyTo(null);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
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
        {slowHint && <p className="mt-1 text-xs text-muted">{t("guild.chan.slowMode", { seconds: slow })}</p>}
      </form>
      <Suspense fallback={null}>
        {attaching && channelId && (
          <AttachSheet
            channelId={channelId}
            onSend={sendRich}
            onClose={() => {
              setAttaching(false);
              area.current?.focus();
            }}
          />
        )}
        {modDelete && channelId && (
          <ModDeleteDialog
            channelId={channelId}
            messageId={modDelete.id}
            authorName={nameOf(modDelete.authorId)}
            onClose={() => {
              setModDelete(null);
              area.current?.focus();
            }}
          />
        )}
        {reporting && channelId && (
          <ReportDialog
            channelId={channelId}
            messageId={reporting.id}
            authorName={nameOf(reporting.authorId)}
            onClose={() => {
              setReporting(null);
              area.current?.focus();
            }}
          />
        )}
        {bulk && channelId && (
          <BulkDeleteDialog
            channelId={channelId}
            onClose={() => {
              setBulk(false);
              area.current?.focus();
            }}
          />
        )}
      </Suspense>
    </section>
  );
}

/** Loads the "removed by moderator" notices only once one exists for this channel. */
function RemovedHost({ channelId }: { channelId: string | null }) {
  const any = useGuilds((s) => !!channelId && s.removals.some((r) => r.channelId === channelId));
  if (!any || !channelId) return null;
  return (
    <Suspense fallback={null}>
      <RemovedNotices channelId={channelId} />
    </Suspense>
  );
}
