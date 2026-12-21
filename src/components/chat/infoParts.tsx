import { type ReactNode } from "react";
import { type Me, type Message, type Room, type User } from "../../../shared/types";
import type { SecretState } from "../../lib/e2e";
import type { Presence } from "../ChatLayout";
import { KeyIcon, LockIcon } from "../ui";

export interface Props {
  room: Room;
  me: Me;
  presence?: Presence;
  onClose: () => void;
  onJump: (messageId: string) => void;
  onOpenImage: (src: string, caption?: string) => void;
  onCall: (video: boolean) => void;
  onBlock: (user: User) => Promise<void>;
  onUnblock: (user: User) => Promise<void>;
  rooms: Room[];
  secretState: SecretState;
  pinned: Message[];
  onPrefs: (room: Room, patch: { pinned?: boolean; archived?: boolean; mutedUntil?: number | null }) => void;
  onDelete: (room: Room) => void;
  onRoomUpdated: (room: Room) => void;
  onRoomsChanged: () => void;
  onStartSecret: (dm: Room) => Promise<void>;
  onOpenRoom: (id: string) => void;
  readable: <M extends Message>(m: M) => M & { locked?: boolean };
}

export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mx-4 mb-4">
      <div className="mb-1.5 flex items-center justify-between px-1">
        <h4 className="text-xs font-semibold tracking-wide text-zinc-400 uppercase">{title}</h4>
        {action}
      </div>
      {children}
    </section>
  );
}

export function InfoAction({
  icon,
  label,
  onClick,
  tone,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  tone?: "emerald";
}) {
  return (
    <button
      onClick={onClick}
      className={`flex max-w-28 min-w-0 flex-1 flex-col items-center gap-1 rounded-2xl px-1 py-2.5 text-xs font-medium ring-1 ring-zinc-200 transition dark:ring-zinc-700 ${
        tone === "emerald"
          ? "text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
          : "text-accent-fg hover:bg-accent/10"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

export function ToggleItem({
  icon,
  label,
  checked,
  onChange,
}: {
  icon: ReactNode;
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <button
      onClick={onChange}
      role="switch"
      aria-checked={checked}
      className="flex w-full items-center gap-3 px-4 py-3 text-start text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
    >
      <span className="text-zinc-500 dark:text-zinc-400">{icon}</span>
      <span className="flex-1">{label}</span>
      <span
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${checked ? "bg-accent" : "bg-zinc-300 dark:bg-zinc-700"}`}
      >
        <span
          className={`absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-4" : ""}`}
        />
      </span>
    </button>
  );
}

export function DangerButton({
  tone,
  onClick,
  children,
}: {
  tone: "red" | "accent";
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex w-full min-w-0 items-center justify-center gap-2 truncate rounded-xl px-4 py-2.5 text-sm font-semibold ring-1 transition ${
        tone === "accent"
          ? "text-accent-fg ring-accent/30 hover:bg-accent/10"
          : "text-red-600 ring-red-600/25 hover:bg-red-50 dark:text-red-400 dark:ring-red-400/25 dark:hover:bg-red-950/40"
      }`}
    >
      {children}
    </button>
  );
}

/** The encryption key, as emoji both people can compare. */
export function SecretKeyCard({ state, name }: { state: SecretState; name: string }) {
  if (state.kind !== "ready") {
    return (
      <div className="mt-4 w-full rounded-2xl bg-emerald-50 p-4 text-start text-sm text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
        <p className="flex items-center gap-2 font-semibold">
          <LockIcon className="size-4" /> End-to-end encrypted
        </p>
        <p className="mt-1 text-xs">
          {state.kind === "waiting"
            ? `Waiting for ${name} to accept on one of their devices.`
            : state.kind === "invite"
              ? "Accept the invitation to create your keys on this device."
              : state.kind === "loading"
                ? "Checking keys…"
                : "This chat's keys are on another device."}
        </p>
      </div>
    );
  }
  return (
    <div className="mt-4 w-full rounded-2xl bg-emerald-50 p-4 text-start text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <KeyIcon className="size-4" /> Encryption key
      </p>
      <p
        className="mx-auto mt-3 grid w-fit grid-cols-4 gap-x-4 gap-y-1 text-center text-2xl"
        aria-label="Key fingerprint"
      >
        {state.fingerprint.map((e, i) => (
          <span key={i}>{e}</span>
        ))}
      </p>
      <p className="mt-3 text-xs leading-relaxed">
        Messages here are encrypted on your device and can only be decrypted on {name}'s. Not even the server or the
        admins can read them. If {name} sees the same emoji, nobody is listening in.
      </p>
    </div>
  );
}
