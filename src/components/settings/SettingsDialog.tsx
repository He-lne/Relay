import { useEffect, useState, type ReactNode } from "react";
import { type Me } from "../../../shared/types";
import { hasAnySecretKeys } from "../../lib/e2e";
import { ConfirmDialog } from "../Dialogs";
import {
  Avatar,
  BackIcon,
  BellIcon,
  ChatIcon,
  ChevronRightIcon,
  DatabaseIcon,
  LockIcon,
  LogoutIcon,
  MicIcon,
  PaletteIcon,
  UserIcon,
  XIcon,
} from "../ui";
import { ProfileTab } from "./ProfileTab";
import { AppearanceTab } from "./AppearanceTab";
import { ChatsTab } from "./ChatsTab";
import { VoiceTab } from "./VoiceTab";
import { NotificationsTab } from "./NotificationsTab";
import { PrivacyTab, StatusSection } from "./PrivacyTab";
import { DataTab } from "./DataTab";

type Section = "profile" | "appearance" | "chats" | "notifications" | "privacy" | "voice" | "data";

const SECTIONS: { id: Section; label: string; hint: string; icon: ReactNode; color: string }[] = [
  { id: "profile", label: "Profile", hint: "Photo, name and bio", icon: <UserIcon />, color: "bg-sky-500" },
  {
    id: "appearance",
    label: "Appearance",
    hint: "Theme, colors, bubbles, wallpaper",
    icon: <PaletteIcon />,
    color: "bg-fuchsia-500",
  },
  {
    id: "chats",
    label: "Chats & text",
    hint: "Text size, font, layout, keys",
    icon: <ChatIcon />,
    color: "bg-emerald-500",
  },
  {
    id: "notifications",
    label: "Notifications",
    hint: "Alerts, sounds, install app",
    icon: <BellIcon />,
    color: "bg-rose-500",
  },
  {
    id: "privacy",
    label: "Privacy & security",
    hint: "2-step, devices, passcode, blocked",
    icon: <LockIcon />,
    color: "bg-amber-500",
  },
  {
    id: "voice",
    label: "Voice & video",
    hint: "Noise suppression, mic test",
    icon: <MicIcon />,
    color: "bg-violet-500",
  },
  {
    id: "data",
    label: "Your data",
    hint: "Export or delete your account",
    icon: <DatabaseIcon />,
    color: "bg-zinc-500",
  },
];

/** Full screen on phones (list → page), two columns on bigger screens. */
export function SettingsDialog({
  me,
  onClose,
  onMeUpdated,
  onLogout,
}: {
  me: Me;
  onClose: () => void;
  onMeUpdated: (me: Me) => void;
  onLogout: () => void;
}) {
  const [section, setSection] = useState<Section | null>(() =>
    window.matchMedia("(min-width: 768px)").matches ? "profile" : null,
  );
  const [confirmLogout, setConfirmLogout] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // A sheet opened from Settings (2-step setup, passcode…) closes first, on its own.
      if (document.querySelectorAll('[role="dialog"]').length > 1) return;
      if (section && !window.matchMedia("(min-width: 768px)").matches) setSection(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, section]);

  async function signOut() {
    setConfirmLogout(
      (await hasAnySecretKeys())
        ? "Signing out removes your secret chats' keys from this device, so you won't be able to read them here again (like Telegram). Your normal chats are kept."
        : "You can sign back in any time.",
    );
  }

  const current = SECTIONS.find((s) => s.id === section);

  return (
    <div
      className="fade-in fixed inset-0 z-50 flex items-stretch justify-center bg-zinc-950/50 backdrop-blur-sm md:items-center md:p-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onClick={(e) => e.stopPropagation()}
        className="safe-top flex w-full flex-col overflow-hidden bg-white shadow-2xl md:h-[min(760px,92dvh)] md:max-w-4xl md:flex-row md:rounded-3xl dark:bg-zinc-900"
      >
        {/* Section list */}
        <nav
          className={`flex-col border-zinc-200 md:flex md:w-64 md:shrink-0 md:border-r dark:border-zinc-800 ${section ? "hidden" : "flex"} min-h-0 flex-1 md:flex-none`}
          aria-label="Settings sections"
        >
          <div className="flex items-center justify-between px-4 pt-4 pb-2">
            <h2 className="text-lg font-semibold">Settings</h2>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 md:hidden dark:hover:bg-zinc-800"
              aria-label="Close"
            >
              <XIcon className="size-5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-2">
            <button
              onClick={() => setSection("profile")}
              className="mb-2 flex w-full items-center gap-3 rounded-xl p-2 text-left hover:bg-zinc-100 md:hidden dark:hover:bg-zinc-800"
            >
              <Avatar name={me.displayName} seed={me.id} user={me} size="lg" />
              <span className="min-w-0">
                <span className="block truncate font-semibold">{me.displayName}</span>
                <span className="block truncate text-sm text-zinc-500 dark:text-zinc-400">@{me.username}</span>
              </span>
            </button>
            <ul className="space-y-0.5">
              {SECTIONS.map((s) => (
                <li key={s.id}>
                  <button
                    onClick={() => setSection(s.id)}
                    aria-current={section === s.id ? "page" : undefined}
                    className={`flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition ${
                      section === s.id ? "bg-accent/10 dark:bg-accent/20" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    }`}
                  >
                    <span
                      className={`flex size-8 shrink-0 items-center justify-center rounded-lg text-white ${s.color} [&>svg]:size-4.5`}
                    >
                      {s.icon}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{s.label}</span>
                      <span className="block truncate text-xs text-zinc-500 md:hidden dark:text-zinc-400">
                        {s.hint}
                      </span>
                    </span>
                    <ChevronRightIcon className="size-4 text-zinc-400 md:hidden" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div className="border-t border-zinc-200 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:border-zinc-800">
            <button
              onClick={signOut}
              className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left text-sm font-medium text-red-600 transition hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
            >
              <span className="flex size-8 items-center justify-center rounded-lg bg-red-500 text-white">
                <LogoutIcon className="size-4" />
              </span>
              Sign out
            </button>
          </div>
        </nav>

        {/* Section content */}
        <div className={`min-h-0 min-w-0 flex-1 flex-col ${section ? "flex" : "hidden md:flex"}`}>
          <div className="flex shrink-0 items-center gap-2 border-b border-zinc-200 px-3 py-3 md:px-6 md:py-4 dark:border-zinc-800">
            <button
              onClick={() => setSection(null)}
              className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 md:hidden dark:hover:bg-zinc-800"
              aria-label="Back to settings"
            >
              <BackIcon className="size-5" />
            </button>
            <h3 className="flex-1 truncate text-base font-semibold md:text-lg">{current?.label}</h3>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              aria-label="Close settings"
            >
              <XIcon className="size-5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto overscroll-contain px-4 pt-5 pb-[calc(2.5rem+env(safe-area-inset-bottom))] md:px-8 md:pt-7">
            {section === "profile" && (
              <>
                <ProfileTab me={me} onMeUpdated={onMeUpdated} />
                <StatusSection me={me} onMeUpdated={onMeUpdated} />
              </>
            )}
            {section === "appearance" && <AppearanceTab me={me} onMeUpdated={onMeUpdated} />}
            {section === "chats" && <ChatsTab me={me} onMeUpdated={onMeUpdated} />}
            {section === "notifications" && <NotificationsTab me={me} onMeUpdated={onMeUpdated} />}
            {section === "privacy" && <PrivacyTab me={me} onMeUpdated={onMeUpdated} />}
            {section === "voice" && <VoiceTab me={me} onMeUpdated={onMeUpdated} />}
            {section === "data" && <DataTab me={me} />}
          </div>
        </div>
      </div>
      {confirmLogout && (
        <ConfirmDialog
          title="Sign out?"
          message={confirmLogout}
          confirmLabel="Sign out"
          danger
          onConfirm={onLogout}
          onClose={() => setConfirmLogout(null)}
        />
      )}
    </div>
  );
}

// ---------- Profile ----------
