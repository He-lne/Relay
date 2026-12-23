import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { type Me } from "../../../shared/types";
import { hasAnySecretKeys } from "../../lib/e2e";
import { LanguagePicker } from "../../i18n/LanguagePicker";
import { useT, type BaseKey } from "../../i18n";
import { loadSettingsStrings } from "../../i18n/settingsStrings";
import { ConfirmDialog } from "../Dialogs";
import { useDialog } from "../useDialog";
import {
  Avatar,
  BackIcon,
  BellIcon,
  ChatIcon,
  ChevronRightIcon,
  DatabaseIcon,
  DownloadIcon,
  GlobeIcon,
  LockIcon,
  LogoutIcon,
  MicIcon,
  PaletteIcon,
  SettingsIcon,
  Spinner,
  UserIcon,
  XIcon,
} from "../ui";
import { ResetThemeButton } from "./ResetThemeButton";
import { loadAppearanceStrings } from "../../i18n/appearanceStrings";
import { ProfileTab } from "./ProfileTab";
import { AppearanceTab } from "./AppearanceTab";
import { ChatsTab } from "./ChatsTab";
import { VoiceTab } from "./VoiceTab";
import { NotificationsTab } from "./NotificationsTab";
import { PrivacyTab, StatusSection } from "./PrivacyTab";
import { DataTab } from "./DataTab";

/** The generated page and its strings are two separate chunks, fetched only when this entry opens. */
const AboutPanel = lazy(() => import("./AboutPanel").then((m) => ({ default: m.AboutPanel })));
const AllSettingsPage = lazy(async () => {
  const [page] = await Promise.all([import("./all/AllSettingsPage"), loadSettingsStrings()]);
  return page;
});

type Section =
  "profile" | "appearance" | "chats" | "notifications" | "privacy" | "voice" | "language" | "data" | "about" | "all";

const SECTIONS: { id: Section; label: BaseKey; hint: BaseKey; icon: ReactNode; color: string }[] = [
  {
    id: "profile",
    label: "settings.section.profile",
    hint: "settings.section.profileHint",
    icon: <UserIcon />,
    color: "bg-sky-500",
  },
  {
    id: "appearance",
    label: "settings.section.appearance",
    hint: "settings.section.appearanceHint",
    icon: <PaletteIcon />,
    color: "bg-fuchsia-500",
  },
  {
    id: "chats",
    label: "settings.section.chats",
    hint: "settings.section.chatsHint",
    icon: <ChatIcon />,
    color: "bg-emerald-500",
  },
  {
    id: "notifications",
    label: "settings.section.notifications",
    hint: "settings.section.notificationsHint",
    icon: <BellIcon />,
    color: "bg-rose-500",
  },
  {
    id: "privacy",
    label: "settings.section.privacy",
    hint: "settings.section.privacyHint",
    icon: <LockIcon />,
    color: "bg-amber-500",
  },
  {
    id: "voice",
    label: "settings.section.voice",
    hint: "settings.section.voiceHint",
    icon: <MicIcon />,
    color: "bg-violet-500",
  },
  {
    id: "language",
    label: "settings.section.language",
    hint: "settings.section.languageHint",
    icon: <GlobeIcon />,
    color: "bg-teal-500",
  },
  {
    id: "data",
    label: "settings.section.data",
    hint: "settings.section.dataHint",
    icon: <DatabaseIcon />,
    color: "bg-zinc-500",
  },
  {
    id: "about",
    label: "settings.section.about",
    hint: "settings.section.aboutHint",
    icon: <DownloadIcon />,
    color: "bg-indigo-500",
  },
  {
    id: "all",
    label: "settings.section.all",
    hint: "settings.section.allHint",
    icon: <SettingsIcon />,
    color: "bg-slate-600",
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
  const t = useT();
  const [section, setSection] = useState<Section | null>(() =>
    window.matchMedia("(min-width: 768px)").matches ? "profile" : null,
  );
  const [confirmLogout, setConfirmLogout] = useState<string | null>(null);
  useEffect(() => void loadAppearanceStrings(), []); // label of "Reset to default theme"

  // Escape: a sheet opened from Settings handles its own first. On phones it steps back to the list.
  const dialog = useDialog(() => {
    if (section && !window.matchMedia("(min-width: 768px)").matches) setSection(null);
    else onClose();
  });

  // Switching screens on a phone hides the control that had focus: keep focus (and so Escape and Tab) inside the dialog.
  useEffect(() => {
    const root = dialog.ref.current;
    const active = document.activeElement;
    const lost = !active || active === document.body || active.getClientRects().length === 0;
    if (root && lost) root.focus({ preventScroll: true });
  }, [section]); // eslint-disable-line react-hooks/exhaustive-deps

  async function signOut() {
    setConfirmLogout((await hasAnySecretKeys()) ? t("settings.signOutKeys") : t("settings.signOutSimple"));
  }

  const current = SECTIONS.find((s) => s.id === section);

  return (
    <div
      className="fade-in fixed inset-0 z-50 flex items-stretch justify-center bg-zinc-950/50 backdrop-blur-sm md:items-center md:p-6"
      onClick={onClose}
    >
      <div
        {...dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("settings.title")}
        onClick={(e) => e.stopPropagation()}
        className="safe-top flex outline-none w-full flex-col overflow-hidden bg-white shadow-2xl md:h-[min(860px,94dvh)] md:max-w-6xl md:flex-row md:rounded-3xl md:ring-1 md:ring-black/5 dark:bg-zinc-900 dark:md:ring-white/10"
      >
        {/* Section list */}
        <nav
          className={`flex-col border-zinc-200 md:flex md:w-80 md:shrink-0 md:border-e md:bg-gradient-to-b md:from-accent/10 md:via-zinc-50 md:to-zinc-50 dark:border-zinc-800 dark:md:from-accent/20 dark:md:via-zinc-900 dark:md:to-zinc-950 ${section ? "hidden" : "flex"} min-h-0 flex-1 md:flex-none`}
          aria-label={t("settings.sections")}
        >
          <div className="flex items-center justify-between px-4 pt-4 pb-2">
            <h2 className="text-lg font-semibold">{t("settings.title")}</h2>
            <button
              onClick={onClose}
              className="flex size-11 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-700 md:hidden dark:text-zinc-400 dark:hover:bg-zinc-800"
              aria-label={t("common.close")}
            >
              <XIcon className="size-5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-2">
            <button
              onClick={() => setSection("profile")}
              className="mb-3 flex min-h-11 w-full items-center gap-3 rounded-2xl p-2.5 text-start hover:bg-zinc-100 md:bg-white md:shadow-sm md:ring-1 md:ring-black/5 md:hover:bg-white dark:hover:bg-zinc-800 dark:md:bg-zinc-800/70 dark:md:ring-white/10"
            >
              <Avatar name={me.displayName} seed={me.id} user={me} size="lg" />
              <span className="min-w-0">
                <span className="block truncate font-semibold">{me.displayName}</span>
                <span className="block truncate text-sm text-muted">
                  <bdi dir="ltr">@{me.username}</bdi>
                </span>
              </span>
            </button>
            <ul className="space-y-0.5">
              {SECTIONS.map((s) => (
                <li key={s.id}>
                  <button
                    onClick={() => setSection(s.id)}
                    aria-current={section === s.id ? "page" : undefined}
                    className={`flex min-h-11 w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-start transition focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent ${
                      section === s.id
                        ? "bg-white shadow-sm ring-1 ring-accent/40 dark:bg-zinc-800"
                        : "hover:bg-white/70 dark:hover:bg-zinc-800/60"
                    }`}
                  >
                    <span
                      className={`flex size-9 shrink-0 items-center justify-center rounded-xl text-white shadow-sm ${s.color} [&>svg]:size-5`}
                    >
                      {s.icon}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{t(s.label)}</span>
                      <span className="block truncate text-xs text-zinc-500 dark:text-zinc-400">{t(s.hint)}</span>
                    </span>
                    <ChevronRightIcon className="size-4 text-zinc-500 md:hidden rtl:-scale-x-100 dark:text-zinc-400" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div className="space-y-1 border-t border-zinc-200 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:border-zinc-800">
            <ResetThemeButton />
            <button
              onClick={signOut}
              className="flex min-h-11 w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-start text-sm font-medium text-red-600 transition focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
            >
              <span className="flex size-8 items-center justify-center rounded-lg bg-red-500 text-white">
                <LogoutIcon className="size-4" />
              </span>
              {t("settings.signOut")}
            </button>
          </div>
        </nav>

        {/* Section content */}
        <div className={`min-h-0 min-w-0 flex-1 flex-col ${section ? "flex" : "hidden md:flex"}`}>
          <div className="flex shrink-0 items-center gap-2 border-b border-zinc-200 px-3 py-3 md:px-8 md:py-5 dark:border-zinc-800">
            <button
              onClick={() => setSection(null)}
              className="flex size-11 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 md:hidden dark:hover:bg-zinc-800"
              aria-label={t("settings.backTo")}
            >
              <BackIcon className="size-5 rtl:-scale-x-100" />
            </button>
            <h3 className="flex flex-1 items-center gap-3 truncate text-base font-semibold md:text-xl">
              {current && (
                <span
                  className={`hidden size-9 items-center justify-center rounded-xl text-white shadow-sm md:flex ${current.color} [&>svg]:size-5`}
                >
                  {current.icon}
                </span>
              )}
              {current && t(current.label)}
            </h3>
            <button
              onClick={onClose}
              className="flex size-11 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              aria-label={t("settings.close")}
            >
              <XIcon className="size-5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto overscroll-contain px-4 pt-5 pb-[calc(2.5rem+env(safe-area-inset-bottom))] md:px-10 md:pt-8">
            <div className="mx-auto w-full max-w-3xl">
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
              {section === "language" && <LanguagePicker />}
              {section === "data" && <DataTab me={me} />}
              {section === "about" && (
                <Suspense fallback={null}>
                  <AboutPanel me={me} />
                </Suspense>
              )}
              {section === "all" && (
                <Suspense
                  fallback={
                    <p role="status" className="flex items-center gap-2 text-sm text-zinc-500">
                      <Spinner /> {t("settings.all.loading")}
                    </p>
                  }
                >
                  <AllSettingsPage me={me} />
                </Suspense>
              )}
            </div>
          </div>
        </div>
      </div>
      {confirmLogout && (
        <ConfirmDialog
          title={t("settings.signOutTitle")}
          message={confirmLogout}
          confirmLabel={t("settings.signOut")}
          danger
          onConfirm={onLogout}
          onClose={() => setConfirmLogout(null)}
        />
      )}
    </div>
  );
}

// ---------- Profile ----------
