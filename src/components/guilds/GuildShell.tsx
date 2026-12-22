import { reportMissingDeepLink } from "../../lib/deepLink";
import { settingsStore } from "../../lib/settingsStore";
import { legacy } from "../../lib/notify/dispatch";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useDynamicT } from "../../i18n/core";
import {
  guildSnapshot,
  initGuilds,
  leaveGuild,
  openChannel,
  openGuild,
  resetGuilds,
  useGuilds,
} from "../../lib/guilds/guildStore";
import { ChannelTree } from "./ChannelTree";
import { ChannelView } from "./ChannelView";
import { ChannelPermissionsDialog, CreateGuildDialog, GuildSettingsDialog, JoinGuildDialog } from "./dialogs";
import { GuildQuickSwitcher } from "./GuildQuickSwitcher";
import { GuildRail } from "./GuildRail";
import { MemberPanel } from "./MemberPanel";
import { useDialog } from "../useDialog";
import { PlusIcon, Spinner, UserPlusIcon } from "../ui";
import { SearchIndexer } from "./SearchIndexer";
import { VideoStage } from "./VideoGrid";
import { VoiceBar, VoiceRuntime } from "./VoiceBar";

const SearchPanel = lazy(() => import("./SearchPanel"));
const ProfileCardHost = lazy(() => import("./ProfileCard").then((m) => ({ default: m.ProfileCardHost })));
const NicknameDialog = lazy(() => import("./NicknameDialog").then((m) => ({ default: m.NicknameDialog })));
const InviteManager = lazy(() => import("./mod/InviteManager").then((m) => ({ default: m.InviteManager })));
const NotifyDialog = lazy(() => import("./NotifyDialog").then((m) => ({ default: m.NotifyDialog })));

type Dlg =
  | { k: "create" }
  | { k: "join"; code?: string }
  | { k: "invite" }
  | { k: "settings" }
  | { k: "leave" }
  | { k: "perms"; channelId: string }
  | { k: "switcher" }
  | { k: "search" }
  | { k: "nick" }
  | { k: "notify"; channelId?: string };

/**
 * The whole servers area: rail + channel tree | channel | members. On phones the tree is the first screen and a
 * channel replaces it (ChannelView's back button returns). Loaded lazily; "Direct messages" calls onExit.
 */
export function GuildShell({
  me,
  onExit,
  joinCode,
  target,
}: {
  me: { id: string; settings?: Partial<typeof legacy> };
  onExit: () => void;
  joinCode?: string | null;
  /** A notification tap: open this server and channel. Unknown or forbidden ids leave the normal first server. */
  target?: { guildId: string; channelId: string } | null;
}) {
  const t = useDynamicT();
  const guilds = useGuilds((s) => s.guilds);
  const activeGuild = useGuilds((s) => s.activeGuild);
  const activeChannel = useGuilds((s) => s.activeChannel);
  const structure = useGuilds((s) => s.structure);
  const error = useGuilds((s) => s.error);
  const [ready, setReady] = useState(false);
  const [view, setView] = useState<"tree" | "channel">("tree");
  const [members, setMembers] = useState(false);
  const [dlg, setDlg] = useState<Dlg | null>(joinCode ? { k: "join", code: joinCode } : null);

  // Keep the notification resolver in step with the account toggles (Do Not Disturb, sounds, previews, desktop alerts).
  const prefs = me.settings;
  useEffect(() => {
    Object.assign(legacy, {
      presence: prefs?.presence,
      sounds: prefs?.sounds,
      notificationPreview: prefs?.notificationPreview,
      notifications: prefs?.notifications,
    });
  }, [prefs?.presence, prefs?.sounds, prefs?.notificationPreview, prefs?.notifications]);

  useEffect(() => {
    let live = true;
    void initGuilds(me.id).then(() => live && setReady(true));
    return () => {
      live = false;
      resetGuilds(); // closes the socket and forgets keys and messages when the servers area closes
    };
  }, [me.id]);

  // Open the first server once the list arrives.
  useEffect(() => {
    if (ready && !activeGuild && guilds.length > 0 && !joinCode && !target) void openGuild(guilds[0].id);
  }, [ready, activeGuild, guilds, joinCode, target]);

  // Notification tap: open that server, then that channel if I can see it (otherwise the server's first channel).
  // Each tap makes a new target object, so tapping the same notification twice works (handled once per object).
  const handled = useRef<object | null>(null);
  useEffect(() => {
    if (!ready || !target || handled.current === target) return;
    handled.current = target;
    const known = guilds.some((g) => g.id === target.guildId);
    if (!known) {
      reportMissingDeepLink();
      return onExit(); // not a server of mine: back to the home view, with a notice
    }
    void (async () => {
      await openGuild(target.guildId);
      const s = guildSnapshot();
      if (s.activeGuild !== target.guildId || !s.structure?.channels.some((c) => c.id === target.channelId)) {
        reportMissingDeepLink(); // the server opens, but that channel is gone or hidden from me
        return;
      }
      await openChannel(target.channelId);
      setView("channel");
    })();
  }, [ready, target, guilds, onExit]);

  // Keep this server's push preferences in step with the notification settings (only when push is on).
  const presenceNow = me.settings?.presence;
  useEffect(() => {
    void import("../../lib/pwaPush").then((m) => m.startPrefsMirror(presenceNow));
  }, [presenceNow]);

  // Ctrl/Cmd+K: jump to a channel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === (settingsStore().resolved().quickSwitcherKey?.value ?? "k")
      ) {
        e.preventDefault();
        setDlg((d) => (d?.k === "switcher" ? null : d ? d : structure ? { k: "switcher" } : d));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [structure]);

  // Ctrl/Cmd+Shift+F: search messages this device has seen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setDlg((d) => (d?.k === "search" ? null : d ? d : { k: "search" }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pickChannel = useCallback((id: string) => {
    void openChannel(id);
    setView("channel");
  }, []);
  const pickGuild = useCallback((id: string) => {
    setView("tree");
    void openGuild(id);
  }, []);
  const close = () => setDlg(null);
  const entered = (id: string) => {
    close();
    pickGuild(id);
  };

  const guild = guilds.find((g) => g.id === activeGuild);

  return (
    <div className="flex h-dvh overflow-hidden bg-zinc-100 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <div className={`${view === "channel" ? "hidden md:flex" : "flex"} w-full shrink-0 md:w-auto`}>
        <GuildRail
          guilds={guilds}
          activeId={activeGuild}
          onSelect={pickGuild}
          onAdd={() => setDlg({ k: "create" })}
          onDms={onExit}
        />
        <div className="flex min-w-0 flex-1 md:w-[calc(16rem*var(--sidebar-scale,1))] md:flex-none lg:w-[calc(18rem*var(--sidebar-scale,1))]">
          {guild ? (
            <div className="flex min-w-0 flex-1 flex-col">
              <ChannelTree
                guildName={guild.name}
                structure={structure}
                activeChannel={activeChannel}
                membersOpen={members}
                onSelect={pickChannel}
                onToggleMembers={() => setMembers((m) => !m)}
                onInvite={() => setDlg({ k: "invite" })}
                onSettings={() => setDlg({ k: "settings" })}
                onLeave={() => setDlg({ k: "leave" })}
                onChannelPerms={(channelId) => setDlg({ k: "perms", channelId })}
                onNickname={() => setDlg({ k: "nick" })}
                onNotify={(channelId) => setDlg({ k: "notify", channelId })}
              />
              <VoiceBar />
            </div>
          ) : (
            <Welcome loading={!ready} onCreate={() => setDlg({ k: "create" })} onJoin={() => setDlg({ k: "join" })} />
          )}
        </div>
      </div>

      <main className={`min-w-0 flex-1 flex-col ${view === "channel" ? "flex" : "hidden md:flex"}`}>
        {error && (
          <p role="alert" className="bg-red-50 px-4 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
            {error}
          </p>
        )}
        <VideoStage />
        {activeChannel ? (
          <div className="flex min-h-0 flex-1 flex-col bg-white dark:bg-zinc-900">
            <ChannelView onBack={() => setView("tree")} onSearch={() => setDlg({ k: "search" })} />
            {/* On a phone the channel view replaces the tree, so keep the voice controls reachable here. */}
            <div className="md:hidden">
              <VoiceBar />
            </div>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center bg-white p-8 text-center text-sm text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
            {guild ? t("guild.shell.selectChannel") : t("guild.shell.noServer")}
          </div>
        )}
      </main>

      {members && activeGuild && (
        <div className="safe-top fixed inset-0 z-30 flex flex-col bg-white lg:static lg:z-auto lg:w-64 lg:shrink-0 lg:border-s lg:border-zinc-200 dark:bg-zinc-900 lg:dark:border-zinc-800">
          <div className="min-h-0 flex-1 overflow-y-auto">
            <MemberPanel onClose={() => setMembers(false)} />
          </div>
        </div>
      )}

      <SearchIndexer />
      <Suspense fallback={null}>
        <ProfileCardHost />
      </Suspense>
      {dlg?.k === "nick" && (
        <Suspense fallback={null}>
          <NicknameDialog userId={me.id} self onClose={close} />
        </Suspense>
      )}
      {dlg?.k === "notify" && guild && (
        <Suspense fallback={null}>
          <NotifyDialog
            guildId={guild.id}
            channelId={dlg.channelId}
            title={dlg.channelId ? (structure?.channels.find((c) => c.id === dlg.channelId)?.name ?? "") : guild.name}
            onClose={close}
          />
        </Suspense>
      )}
      <VoiceRuntime />
      {dlg?.k === "search" && (
        <Suspense fallback={null}>
          <SearchPanel onClose={close} onPicked={() => setView("channel")} />
        </Suspense>
      )}
      {dlg?.k === "create" && <CreateGuildDialog onClose={close} onCreated={entered} />}
      {dlg?.k === "join" && <JoinGuildDialog code={dlg.code} onClose={close} onJoined={entered} />}
      {dlg?.k === "invite" && (
        <Suspense fallback={null}>
          <InviteManager onClose={close} />
        </Suspense>
      )}
      {dlg?.k === "settings" && <GuildSettingsDialog onClose={close} />}
      {dlg?.k === "perms" && <ChannelPermissionsDialog channelId={dlg.channelId} onClose={close} />}
      {dlg?.k === "switcher" && structure && (
        <GuildQuickSwitcher channels={structure.channels} onPick={pickChannel} onClose={close} />
      )}
      {dlg?.k === "leave" && guild && (
        <LeaveDialog
          name={guild.name}
          onClose={close}
          onConfirm={async () => {
            await leaveGuild(guild.id);
            close();
            setView("tree");
          }}
        />
      )}
    </div>
  );
}

function Welcome({ loading, onCreate, onJoin }: { loading: boolean; onCreate: () => void; onJoin: () => void }) {
  const t = useDynamicT();
  return (
    <div className="safe-top flex min-w-0 flex-1 flex-col items-center justify-center gap-3 bg-white p-6 text-center dark:bg-zinc-900">
      {loading ? (
        <p role="status" className="flex items-center gap-2 text-sm text-zinc-500">
          <Spinner className="size-4" /> {t("guild.shell.loading")}
        </p>
      ) : (
        <>
          <h2 className="text-lg font-semibold">{t("guild.shell.welcome.title")}</h2>
          <p className="max-w-xs text-sm text-zinc-500 dark:text-zinc-400">{t("guild.shell.welcome.body")}</p>
          <button
            onClick={onCreate}
            className="flex min-h-11 items-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-accent-ink"
          >
            <PlusIcon className="size-4" /> {t("guild.shell.create")}
          </button>
          <button
            onClick={onJoin}
            className="flex min-h-11 items-center gap-2 rounded-xl px-4 text-sm font-medium ring-1 ring-zinc-300 dark:ring-zinc-700"
          >
            <UserPlusIcon className="size-4" /> {t("guild.shell.join")}
          </button>
        </>
      )}
    </div>
  );
}

function LeaveDialog({
  name,
  onClose,
  onConfirm,
}: {
  name: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const t = useDynamicT();
  const dialog = useDialog(onClose);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div
      className="fade-in fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/50 p-3 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        {...dialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="gs-leave"
        onClick={(e) => e.stopPropagation()}
        className="pop-in w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl ring-1 ring-zinc-900/10 dark:bg-zinc-900 dark:ring-white/10"
      >
        <h2 id="gs-leave" className="text-lg font-semibold">
          {t("guild.shell.leave.title", { name })}
        </h2>
        <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">{t("guild.shell.leave.body")}</p>
        {error && (
          <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="min-h-11 rounded-xl px-4 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            {t("guild.shell.cancel")}
          </button>
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } catch (e) {
                setError(e instanceof Error ? e.message : t("guild.shell.error"));
                setBusy(false);
              }
            }}
            className="min-h-11 rounded-xl bg-red-600 px-4 text-sm font-semibold text-white disabled:opacity-50"
          >
            {t("guild.shell.menu.leave")}
          </button>
        </div>
      </div>
    </div>
  );
}

export default GuildShell;
