import { Spinner } from "../ui";

/** Shown instead of the message box until a message request is accepted. */
export function RequestPanel({
  incoming,
  name,
  busy,
  onAccept,
  onDecline,
}: {
  incoming: boolean;
  name: string;
  busy: "accept" | "decline" | null;
  onAccept: () => void;
  onDecline: () => void;
}) {
  return (
    <div
      className="border-t border-zinc-200 bg-white px-4 py-4 dark:border-zinc-800 dark:bg-zinc-900"
      style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
    >
      <div className="mx-auto max-w-md text-center">
        {incoming ? (
          <>
            <p className="font-semibold">{name} wants to connect</p>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
              They can't message, call or see when you're online until you accept.
            </p>
            <div className="mt-4 flex gap-2">
              <button
                onClick={onDecline}
                disabled={busy !== null}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-red-600 ring-1 ring-zinc-200 transition hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:ring-zinc-700 dark:hover:bg-red-950/40"
              >
                {busy === "decline" && <Spinner />}
                Decline
              </button>
              <button
                onClick={onAccept}
                disabled={busy !== null}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink transition hover:opacity-90 disabled:opacity-50"
              >
                {busy === "accept" && <Spinner />}
                Accept
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="font-semibold">Request sent</p>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
              You can chat with {name} once they accept your request.
            </p>
            <button
              onClick={onDecline}
              disabled={busy !== null}
              className="mt-3 inline-flex items-center gap-2 rounded-lg px-3 py-1.5 max-md:min-h-11 text-sm font-medium text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
            >
              {busy === "decline" && <Spinner />}
              Cancel request
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** Shown instead of the message box when either person has blocked the other. */
export function BlockPanel({
  blockedByMe,
  name,
  onUnblock,
}: {
  blockedByMe: boolean;
  name: string;
  onUnblock?: () => void;
}) {
  return (
    <div
      className="border-t border-zinc-200 bg-white px-4 py-4 dark:border-zinc-800 dark:bg-zinc-900"
      style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
    >
      <div className="mx-auto max-w-md text-center">
        {blockedByMe ? (
          <>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              You blocked <span className="font-medium text-zinc-700 dark:text-zinc-200">{name}</span>. They can't
              message or call you.
            </p>
            {onUnblock && (
              <button
                onClick={onUnblock}
                className="mt-3 inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink transition hover:opacity-90"
              >
                Unblock
              </button>
            )}
          </>
        ) : (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">You can no longer message {name}.</p>
        )}
      </div>
    </div>
  );
}
