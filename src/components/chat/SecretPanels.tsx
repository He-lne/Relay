import type { SecretState } from "../../lib/e2e";
import { LockIcon, Spinner } from "../ui";

/** Empty secret chat: explains what's special about it. */
export function SecretIntro({ state, name }: { state: SecretState; name: string }) {
  return (
    <div className="mt-4 max-w-xs rounded-2xl bg-emerald-50 p-4 text-start text-sm text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
      <p className="flex items-center gap-2 font-semibold">
        <LockIcon className="size-4" /> Secret chat
      </p>
      <ul className="mt-2 list-disc space-y-1 ps-5 text-xs leading-relaxed">
        <li>End-to-end encrypted: only you and {name} can read it. Not the server, not the admins.</li>
        <li>Lives only on the two devices that set it up.</li>
        <li>Text only. Can't be forwarded. Supports disappearing messages.</li>
      </ul>
      {state.kind === "ready" && (
        <p
          className="mx-auto mt-3 grid w-fit grid-cols-4 gap-x-3 text-center text-lg"
          title="Encryption key: compare it with theirs"
        >
          {state.fingerprint.map((e, i) => (
            <span key={i}>{e}</span>
          ))}
        </p>
      )}
    </div>
  );
}

/** Shown instead of the message box while a secret chat isn't usable on this device. */
export function SecretPanel({
  state,
  name,
  busy,
  onAccept,
  onDecline,
  onEnd,
}: {
  state: SecretState;
  name: string;
  busy: "accept" | "decline" | null;
  onAccept: () => void;
  onDecline: () => void;
  onEnd: () => void;
}) {
  const shell = (children: React.ReactNode) => (
    <div
      className="border-t border-zinc-200 bg-white px-4 py-4 dark:border-zinc-800 dark:bg-zinc-900"
      style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
    >
      <div className="mx-auto max-w-md text-center">{children}</div>
    </div>
  );
  switch (state.kind) {
    case "loading":
      return shell(
        <div className="flex justify-center text-zinc-400">
          <Spinner />
        </div>,
      );
    case "invite":
      return shell(
        <>
          <p className="flex items-center justify-center gap-2 font-semibold text-emerald-700 dark:text-emerald-400">
            <LockIcon className="size-4" /> {name} invited you to a secret chat
          </p>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Accepting creates encryption keys on <strong>this device</strong>. The chat will only be readable here.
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
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
            >
              {busy === "accept" && <Spinner />}
              Accept here
            </button>
          </div>
        </>,
      );
    case "waiting":
      return shell(
        <>
          <p className="font-semibold">Waiting for {name}</p>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            They need to open Relay and accept. You'll be able to write as soon as they do.
          </p>
          <button
            onClick={onDecline}
            disabled={busy !== null}
            className="mt-3 inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          >
            {busy === "decline" && <Spinner />}
            Cancel invitation
          </button>
        </>,
      );
    case "unsupported":
      return shell(
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          This browser can't do secret chats. Try an up-to-date Chrome, Edge, Firefox or Safari.
        </p>,
      );
    default:
      return shell(
        <>
          <p className="font-semibold">This secret chat lives on another device</p>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Secret chats can only be read on the device where they were set up (signing out also removes them). Open it
            there, or end it and start a new one here.
          </p>
          <button
            onClick={onEnd}
            className="mt-3 inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-semibold text-red-600 ring-1 ring-red-600/25 transition hover:bg-red-50 dark:text-red-400 dark:ring-red-400/25 dark:hover:bg-red-950/40"
          >
            End secret chat
          </button>
        </>,
      );
  }
}
