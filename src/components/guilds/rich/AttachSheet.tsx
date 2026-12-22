import { useEffect, useMemo, useRef, useState } from "react";
import { useDynamicT } from "../../../i18n/core";
import { prepareImage, ATTACH_MIMES, type Prepared } from "../../../lib/guilds/attachments";
import { uploadPicture } from "../../../lib/guilds/attachments";
import {
  LIBRARY_MAX,
  listLibrary,
  removeFromLibrary,
  saveToLibrary,
  type LibraryItem,
  type LibraryKind,
} from "../../../lib/guilds/library";
import { POLL_MAX_OPTIONS, type Rich } from "../../../lib/guilds/rich";
import { PACKS, stickerId } from "../../../lib/guilds/stickers";
import { Sheet } from "../../Dialogs";
import { Spinner } from "../../ui";
import { FOCUS, btnPlain, btnPrimary, field } from "../mod/shared";
import { StickerView } from "./StickerView";

export interface SendOpts {
  /** Seconds until the server deletes the message (0 = never). */
  ttl: number;
}
type Tab = "photo" | "sticker" | "poll" | "secret";
const TTLS = [0, 60, 3600, 86_400, 604_800] as const;
const POLL_ENDS = [0, 3600, 86_400, 604_800] as const;

function Thumb({ item, onPick, onRemove }: { item: LibraryItem; onPick: () => void; onRemove: () => void }) {
  const t = useDynamicT();
  const url = useMemo(() => URL.createObjectURL(item.blob), [item.blob]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return (
    <li className="group relative">
      <button
        type="button"
        onClick={onPick}
        aria-label={t("guild.rich.sendItem", { name: item.name || t("guild.rich.untitled") })}
        className={
          "flex aspect-square w-full items-center justify-center overflow-hidden rounded-xl bg-zinc-100 dark:bg-zinc-800 " +
          FOCUS
        }
      >
        <img src={url} alt="" className="max-h-full max-w-full object-contain" />
      </button>
      <button
        type="button"
        onClick={onRemove}
        aria-label={t("guild.rich.removeItem")}
        className={
          "absolute end-1 top-1 inline-flex size-8 items-center justify-center rounded-full bg-black/60 text-white " +
          FOCUS
        }
      >
        ×
      </button>
    </li>
  );
}

/** Photos and GIFs, stickers and polls for one channel. Everything is sealed on this device before it is sent. */
export function AttachSheet({
  channelId,
  onSend,
  onClose,
}: {
  channelId: string;
  onSend: (rich: Rich, caption: string, opts: SendOpts) => Promise<void>;
  onClose: () => void;
}) {
  const t = useDynamicT();
  const [tab, setTab] = useState<Tab>("photo");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ttl, setTtl] = useState<number>(0);
  const [once, setOnce] = useState(false);
  const [caption, setCaption] = useState("");
  const [lib, setLib] = useState<LibraryItem[]>([]);
  const [pack, setPack] = useState<string>(PACKS[0]!.id);
  const [picked, setPicked] = useState<{ p: Prepared; url: string; save: boolean } | null>(null);
  const [q, setQ] = useState("");
  const [opts, setOpts] = useState(["", ""]);
  const [multi, setMulti] = useState(false);
  const [endIn, setEndIn] = useState<number>(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const stickerFileRef = useRef<HTMLInputElement>(null);

  const refresh = () => void listLibrary().then(setLib);
  useEffect(() => {
    refresh();
  }, []);
  useEffect(() => () => void (picked && URL.revokeObjectURL(picked.url)), [picked]);

  const fail = (e: unknown) => setError(e instanceof Error && e.message ? e.message : t("guild.rich.failed"));
  const send = async (rich: Rich, cap = "") => {
    setBusy(true);
    setError(null);
    try {
      const flag = once ? { once: true as const } : {};
      await onSend({ ...rich, ...flag } as Rich, cap, { ttl });
      onClose();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const sendPrepared = async (p: Prepared, kind: "gif" | "image" | "sticker", cap = "") => {
    setBusy(true);
    setError(null);
    try {
      const { uploadId, epoch } = await uploadPicture(channelId, p);
      const flag = once ? { once: true as const } : {};
      await onSend({ t: "file", k: kind, u: uploadId, e: epoch, m: p.mime, w: p.w, h: p.h, n: p.name, ...flag }, cap, {
        ttl,
      });
      onClose();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const choose = async (file: File | undefined, side: number) => {
    if (!file) return;
    setError(null);
    try {
      const p = await prepareImage(file, side);
      setPicked({ p, url: URL.createObjectURL(new Blob([p.bytes as BlobPart], { type: p.mime })), save: false });
    } catch (e) {
      fail(e);
    }
  };

  const save = async (p: Prepared, kind: LibraryKind) => {
    try {
      await saveToLibrary({
        kind,
        blob: new Blob([p.bytes as BlobPart], { type: p.mime }),
        mime: p.mime,
        w: p.w,
        h: p.h,
        name: p.name,
      });
      refresh();
    } catch (e) {
      setError(
        e instanceof Error && e.message === "libraryFull"
          ? t("guild.rich.libraryFull", { max: LIBRARY_MAX })
          : t("guild.rich.failed"),
      );
    }
  };

  const sendItem = async (item: LibraryItem) => {
    const bytes = new Uint8Array(await item.blob.arrayBuffer());
    await sendPrepared(
      { bytes, mime: item.mime, w: item.w, h: item.h, name: item.name },
      item.kind === "sticker" ? "sticker" : item.mime === "image/gif" ? "gif" : "image",
    );
  };

  const tabBtn = (id: Tab, label: string) => (
    <button
      key={id}
      type="button"
      role="tab"
      aria-selected={tab === id}
      onClick={() => {
        setTab(id);
        setError(null);
      }}
      className={
        "min-h-11 flex-1 rounded-lg px-3 text-sm font-medium " +
        (tab === id
          ? "bg-accent text-accent-ink"
          : "bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700") +
        " " +
        FOCUS
      }
    >
      {label}
    </button>
  );

  const myGifs = lib.filter((x) => x.kind === "gif");
  const myStickers = lib.filter((x) => x.kind === "sticker");
  const visibleGifs = q ? myGifs.filter((x) => x.name.toLowerCase().includes(q.toLowerCase())) : myGifs;
  const cleanOpts = opts.map((o) => o.trim()).filter(Boolean);
  const pollQuestion = caption.trim();
  const pollOk =
    tab === "poll" && pollQuestion.length > 0 && cleanOpts.length >= 2 && new Set(cleanOpts).size === cleanOpts.length;
  const ttlLabel = (s: number) => t(`guild.rich.ttl.${s}`);

  return (
    <Sheet
      title={t("guild.rich.title")}
      onClose={onClose}
      wide
      dirty={!!picked || caption !== "" || opts.some(Boolean)}
      footer={
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
            <label className="flex min-h-11 items-center gap-2">
              <span>{t("guild.rich.disappear")}</span>
              <select
                value={ttl}
                onChange={(e) => setTtl(Number(e.target.value))}
                className={field + " !w-auto !min-h-11"}
              >
                {TTLS.map((s) => (
                  <option key={s} value={s}>
                    {ttlLabel(s)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={once} onChange={(e) => setOnce(e.target.checked)} className="size-5" />
              {t("guild.rich.viewOnce")}
            </label>
          </div>
          {(ttl > 0 || once) && (
            <p className="text-xs text-muted">{t(once ? "guild.rich.onceNote" : "guild.rich.ttlNote")}</p>
          )}
          <button type="button" className={btnPlain} onClick={onClose}>
            {t("guild.mod.cancel")}
          </button>
        </div>
      }
    >
      <div role="tablist" aria-label={t("guild.rich.title")} className="mb-4 flex gap-2">
        {tabBtn("photo", t("guild.rich.tabPhoto"))}
        {tabBtn("sticker", t("guild.rich.tabSticker"))}
        {tabBtn("poll", t("guild.rich.tabPoll"))}
        {tabBtn("secret", t("guild.rich.tabSecret"))}
      </div>
      {error && (
        <p role="alert" className="mb-3 text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
      {busy && (
        <p role="status" className="mb-3 flex items-center gap-2 text-sm text-muted">
          <Spinner /> {t("guild.rich.sending")}
        </p>
      )}

      {tab === "photo" && (
        <div role="tabpanel" className="space-y-4">
          <input
            ref={fileRef}
            type="file"
            accept={ATTACH_MIMES.join(",")}
            className="sr-only"
            aria-label={t("guild.rich.choose")}
            onChange={(e) => {
              void choose(e.target.files?.[0], 1600);
              e.target.value = "";
            }}
          />
          {picked ? (
            <div className="space-y-3">
              <img
                src={picked.url}
                alt={t("guild.rich.preview")}
                className="mx-auto max-h-64 rounded-xl object-contain"
              />
              <input
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                maxLength={500}
                placeholder={t("guild.rich.captionPh")}
                aria-label={t("guild.rich.caption")}
                className={field}
              />
              {picked.p.mime === "image/gif" && (
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={picked.save}
                    onChange={(e) => setPicked({ ...picked, save: e.target.checked })}
                    className="size-5"
                  />
                  {t("guild.rich.saveGif")}
                </label>
              )}
              <div className="flex flex-col gap-2 sm:flex-row-reverse">
                <button
                  type="button"
                  disabled={busy}
                  className={btnPrimary}
                  onClick={() => {
                    if (picked.save) void save(picked.p, "gif");
                    void sendPrepared(picked.p, picked.p.mime === "image/gif" ? "gif" : "image", caption.trim());
                  }}
                >
                  {t("guild.rich.send")}
                </button>
                <button type="button" className={btnPlain} disabled={busy} onClick={() => setPicked(null)}>
                  {t("guild.mod.back")}
                </button>
              </div>
            </div>
          ) : (
            <>
              <button type="button" className={btnPrimary + " w-full"} onClick={() => fileRef.current?.click()}>
                {t("guild.rich.choose")}
              </button>
              <section aria-labelledby="mygifs">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h3 id="mygifs" className="text-sm font-semibold">
                    {t("guild.rich.myGifs")}
                  </h3>
                  <input
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder={t("guild.rich.search")}
                    aria-label={t("guild.rich.search")}
                    className={field + " !w-40"}
                  />
                </div>
                {visibleGifs.length === 0 ? (
                  <p className="text-sm text-muted">{t("guild.rich.myGifsEmpty")}</p>
                ) : (
                  <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {visibleGifs.map((it) => (
                      <Thumb
                        key={it.id}
                        item={it}
                        onPick={() => void sendItem(it)}
                        onRemove={() => void removeFromLibrary(it.id).then(refresh)}
                      />
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      )}

      {tab === "sticker" && (
        <div role="tabpanel" className="space-y-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label={t("guild.rich.packs")}>
            {[
              ...PACKS.map((p) => ({ id: p.id, icon: p.icon, name: p.name })),
              { id: "mine", icon: "⭐", name: t("guild.rich.mine") },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={pack === p.id}
                onClick={() => setPack(p.id)}
                className={
                  "min-h-11 rounded-full px-4 text-sm " +
                  (pack === p.id ? "bg-accent text-accent-ink" : "bg-zinc-100 dark:bg-zinc-800") +
                  " " +
                  FOCUS
                }
              >
                <span aria-hidden="true">{p.icon}</span> {p.name}
              </button>
            ))}
          </div>
          {pack !== "mine" ? (
            <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4">
              {PACKS.find((p) => p.id === pack)!.stickers.map((st) => (
                <li key={st.id} className="flex justify-center">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void send({
                        t: "sticker",
                        id: stickerId(
                          PACKS.find((p) => p.id === pack)!,
                          st,
                        ),
                      })
                    }
                    className={"rounded-3xl " + FOCUS}
                  >
                    <StickerView sticker={st} size={88} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <>
              <input
                ref={stickerFileRef}
                type="file"
                accept={ATTACH_MIMES.join(",")}
                className="sr-only"
                aria-label={t("guild.rich.addSticker")}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void prepareImage(f, 320).then((p) => save(p, "sticker"), fail);
                }}
              />
              <button type="button" className={btnPlain} onClick={() => stickerFileRef.current?.click()}>
                {t("guild.rich.addSticker")}
              </button>
              {myStickers.length === 0 ? (
                <p className="text-sm text-muted">{t("guild.rich.mineEmpty")}</p>
              ) : (
                <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {myStickers.map((it) => (
                    <Thumb
                      key={it.id}
                      item={it}
                      onPick={() => void sendItem(it)}
                      onRemove={() => void removeFromLibrary(it.id).then(refresh)}
                    />
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}

      {tab === "secret" && (
        <form
          role="tabpanel"
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (caption.trim()) void send({ t: "once" }, caption.trim());
          }}
        >
          <label className="block text-sm font-medium">
            {t("guild.rich.secretText")}
            <textarea
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              maxLength={2000}
              rows={4}
              className={field + " mt-1.5"}
            />
          </label>
          <button type="submit" disabled={!caption.trim() || busy} className={btnPrimary + " w-full"}>
            {t("guild.rich.sendOnce")}
          </button>
          <p className="text-xs text-muted">{t("guild.rich.onceHelp")}</p>
        </form>
      )}

      {tab === "poll" && (
        <form
          role="tabpanel"
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!pollOk) return;
            void send({
              t: "poll",
              q: pollQuestion,
              o: cleanOpts,
              multi,
              end: endIn ? Date.now() + endIn * 1000 : null,
            });
          }}
        >
          <label className="block text-sm font-medium">
            {t("guild.rich.question")}
            <input
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              maxLength={200}
              className={field + " mt-1.5"}
            />
          </label>
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium">{t("guild.rich.options")}</legend>
            {opts.map((o, i) => (
              <div key={i} className="flex gap-2">
                <input
                  value={o}
                  maxLength={80}
                  aria-label={t("guild.rich.optionN", { n: i + 1 })}
                  placeholder={t("guild.rich.optionN", { n: i + 1 })}
                  onChange={(e) => setOpts(opts.map((x, j) => (j === i ? e.target.value : x)))}
                  className={field}
                />
                {opts.length > 2 && (
                  <button
                    type="button"
                    className={btnPlain}
                    aria-label={t("guild.rich.removeOption", { n: i + 1 })}
                    onClick={() => setOpts(opts.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
            {opts.length < POLL_MAX_OPTIONS && (
              <button type="button" className={btnPlain} onClick={() => setOpts([...opts, ""])}>
                + {t("guild.rich.addOption")}
              </button>
            )}
          </fieldset>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} className="size-5" />
            {t("guild.rich.multi")}
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <span>{t("guild.rich.closesIn")}</span>
            <select value={endIn} onChange={(e) => setEndIn(Number(e.target.value))} className={field + " !w-auto"}>
              {POLL_ENDS.map((s) => (
                <option key={s} value={s}>
                  {t(`guild.rich.end.${s}`)}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={!pollOk || busy} className={btnPrimary + " w-full"}>
            {t("guild.rich.createPoll")}
          </button>
          <p className="text-xs text-muted">{t("guild.rich.pollHelp")}</p>
        </form>
      )}
    </Sheet>
  );
}
