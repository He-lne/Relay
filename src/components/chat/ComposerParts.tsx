import { useEffect, useState } from "react";
import { formatBytes, LIMITS } from "../../../shared/types";
import { useT } from "../../i18n";
import { OnceIcon, SendIcon, XIcon } from "../ui";
import type { PreparedImage, PreparedVideo } from "../../lib/media";

export function AttachItem({
  icon,
  color,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  color: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="flex w-full items-center gap-3 px-3 py-2 text-start text-sm font-medium transition hover:bg-zinc-100 dark:hover:bg-zinc-700/60"
    >
      <span className={`flex size-9 items-center justify-center rounded-full text-white ${color}`}>{icon}</span>
      {label}
    </button>
  );
}

export function MediaPreview({
  pending,
  title,
  onCancel,
  onSend,
}: {
  pending: Pending;
  title: string;
  onCancel: () => void;
  onSend: (caption: string, viewOnce: boolean) => void;
}) {
  const t = useT();
  const [caption, setCaption] = useState("");
  const [viewOnce, setViewOnce] = useState(false);
  const isImage = pending.kind === "image";

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div
      className="fade-in fixed inset-0 z-50 flex flex-col bg-zinc-950"
      role="dialog"
      aria-modal="true"
      aria-label={isImage ? t("composer.sendPhoto") : t("composer.sendVideo")}
    >
      <div className="flex items-center justify-between p-3 text-white">
        <button
          onClick={onCancel}
          className="rounded-full bg-white/10 p-2 hover:bg-white/20"
          aria-label={t("common.cancel")}
        >
          <XIcon className="size-5" />
        </button>
        <span className="text-sm text-white/80">
          Send to {title}
          {pending.kind === "video" && ` · ${formatBytes(pending.video.blob.size)}`}
        </span>
        <span className="size-9" />
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        {isImage ? (
          <img
            src={pending.url}
            alt={t("composer.preview")}
            className={`pop-in max-h-full max-w-full rounded-lg object-contain transition ${viewOnce ? "blur-sm" : ""}`}
          />
        ) : (
          <video
            src={pending.url}
            controls
            playsInline
            className={`pop-in max-h-full max-w-full rounded-lg transition ${viewOnce ? "blur-sm" : ""}`}
          />
        )}
      </div>
      <form
        className="mx-auto flex w-full max-w-2xl items-end gap-2 p-3"
        style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
        onSubmit={(e) => {
          e.preventDefault();
          onSend(caption.trim(), viewOnce);
        }}
      >
        <button
          type="button"
          onClick={() => setViewOnce((v) => !v)}
          aria-pressed={viewOnce}
          className={`flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-medium transition ${
            viewOnce ? "bg-accent text-accent-ink" : "bg-white/10 text-white hover:bg-white/20"
          }`}
          title={t("composer.viewOnceTitle")}
        >
          <OnceIcon className="size-5" />
          {viewOnce ? t("composer.viewOnce") : t("composer.keep")}
        </button>
        <input
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
          placeholder={
            viewOnce
              ? t(isImage ? "composer.captionBlockedPhoto" : "composer.captionBlockedVideo")
              : t("composer.captionPlaceholder")
          }
          disabled={viewOnce}
          maxLength={LIMITS.messageMax}
          autoFocus
          className="h-11 min-w-0 flex-1 rounded-full bg-white/10 px-4 text-sm text-white outline-none placeholder:text-white/50 focus:bg-white/15 disabled:opacity-50"
        />
        <button
          type="submit"
          className="flex size-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink shadow-sm transition hover:opacity-90 active:scale-95"
          aria-label={isImage ? t("composer.sendPhoto") : t("composer.sendVideo")}
        >
          <SendIcon className="size-5 -translate-x-px translate-y-px" />
        </button>
      </form>
    </div>
  );
}

export type Pending =
  { kind: "image"; image: PreparedImage; url: string } | { kind: "video"; video: PreparedVideo; url: string };
