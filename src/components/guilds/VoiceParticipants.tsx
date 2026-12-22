import { shownName } from "../../lib/guilds/names";
import { useMemo, useState } from "react";
import { can, P } from "../../../shared/permissions";
import type { Structure } from "../../../shared/types/guilds";
import { useDynamicT } from "../../i18n/core";
import { useGuilds } from "../../lib/guilds/guildStore";
import type { Participant } from "../../lib/voice/types";
import { moderateMember, setUserPref, useVoice, type UserPref } from "../../lib/voice/voiceStore";
import { MicOffIcon, MoreIcon } from "../ui";
import { HeadphonesOffIcon } from "./VoiceIcons";

type UserLite = { displayName?: string; username?: string; nickname?: string | null };

interface ModRights {
  mute: boolean;
  deafen: boolean;
  move: boolean;
}

/** Only hides buttons; the Guild Durable Object checks every action. */
export function modRights(me: Structure["me"] | undefined): ModRights {
  if (!me) return { mute: false, deafen: false, move: false };
  const all = me.isOwner || can(me.perms, P.admin);
  const mute = all || can(me.perms, P.muteOthers);
  return { mute, deafen: all || can(me.perms, P.deafenOthers), move: mute };
}

const btn =
  "flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-start text-sm transition hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 aria-pressed:bg-accent/15 aria-pressed:text-accent-fg dark:hover:bg-zinc-800";

/** The people in one voice channel: speaking ring, status icons, per-person volume and (with rights) moderation. */
export function VoiceParticipantList({
  channelName,
  participants,
  users,
  meId,
  speaking,
  prefs,
  rights,
  moveTargets,
  onPref,
  onModerate,
}: {
  channelName: string;
  participants: Participant[];
  users: Record<string, UserLite>;
  meId: string | null;
  speaking: Record<string, boolean>;
  prefs: Record<string, UserPref>;
  rights: ModRights;
  moveTargets: { id: string; name: string }[];
  onPref(userId: string, patch: Partial<UserPref>): void;
  onModerate(
    userId: string,
    patch: { srvMuted?: boolean; srvDeafened?: boolean; moveTo?: string },
  ): Promise<void> | void;
}) {
  const t = useDynamicT();
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (participants.length === 0) return null;

  const run = async (userId: string, patch: Parameters<typeof onModerate>[1]) => {
    setError(null);
    try {
      await onModerate(userId, patch);
    } catch (e) {
      setError(t("guild.voice.modFailed", { reason: e instanceof Error ? e.message : "" }));
    }
  };

  return (
    <ul aria-label={t("guild.voice.list", { name: channelName })} className="mb-1 ms-6 space-y-0.5">
      {participants.map((p) => {
        const u = users[p.userId];
        const name = shownName(u, t("guild.voice.unknownUser"));
        const mine = p.userId === meId;
        const isOpen = open === p.userId;
        const pref = prefs[p.userId] ?? { volume: 100, muted: false };
        const deaf = p.selfDeafened || p.srvDeafened;
        const muted = p.selfMuted || p.srvMuted;
        const talking = !!speaking[p.userId] && !muted && !deaf;
        const canOpen = !mine;
        return (
          <li key={p.userId}>
            <div className="flex items-center gap-1">
              <span
                data-speaking={talking ? "true" : "false"}
                aria-hidden="true"
                className={`flex size-7 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-xs font-semibold text-zinc-700 ring-2 transition dark:bg-zinc-700 dark:text-zinc-200 ${
                  talking ? "ring-emerald-500" : "ring-transparent"
                }`}
              >
                {[...name][0]?.toUpperCase()}
              </span>
              <span className="min-w-0 flex-1 truncate text-sm">
                {name}
                {mine && <span className="ms-1 text-xs text-zinc-500 dark:text-zinc-400">{t("guild.voice.you")}</span>}
                {talking && <span className="sr-only"> {t("guild.voice.speaking")}</span>}
              </span>
              {p.srvMuted && (
                <span role="img" aria-label={t("guild.voice.serverMuted")} title={t("guild.voice.serverMuted")}>
                  <MicOffIcon className="size-4 text-red-600 dark:text-red-400" />
                </span>
              )}
              {!p.srvMuted && p.selfMuted && (
                <span role="img" aria-label={t("guild.voice.muted")} title={t("guild.voice.muted")}>
                  <MicOffIcon className="size-4 text-zinc-500" />
                </span>
              )}
              {p.srvDeafened && (
                <span role="img" aria-label={t("guild.voice.serverDeafened")} title={t("guild.voice.serverDeafened")}>
                  <HeadphonesOffIcon className="size-4 text-red-600 dark:text-red-400" />
                </span>
              )}
              {!p.srvDeafened && p.selfDeafened && (
                <span role="img" aria-label={t("guild.voice.deafened")} title={t("guild.voice.deafened")}>
                  <HeadphonesOffIcon className="size-4 text-zinc-500" />
                </span>
              )}
              {canOpen && (
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-label={t("guild.voice.options", { name })}
                  title={t("guild.voice.options", { name })}
                  onClick={() => setOpen(isOpen ? null : p.userId)}
                  className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-sky-500 md:size-9 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                >
                  <MoreIcon className="size-4" />
                </button>
              )}
            </div>
            {isOpen && canOpen && (
              <div className="mb-2 rounded-xl bg-zinc-50 p-2 ring-1 ring-zinc-200 dark:bg-zinc-800/60 dark:ring-zinc-700">
                <label className="flex min-h-11 items-center gap-3 px-1 text-sm">
                  <span className="shrink-0">{t("guild.voice.volume", { name })}</span>
                  <input
                    type="range"
                    min={0}
                    max={200}
                    step={5}
                    value={pref.volume}
                    aria-valuetext={t("guild.voice.volumeValue", { value: pref.volume })}
                    onChange={(e) => onPref(p.userId, { volume: Number(e.target.value) })}
                    className="h-11 min-w-0 flex-1 accent-[var(--color-accent,#6366f1)]"
                  />
                  <span className="w-12 shrink-0 text-end text-xs tabular-nums">
                    {t("guild.voice.volumeValue", { value: pref.volume })}
                  </span>
                </label>
                <button
                  type="button"
                  aria-pressed={pref.muted}
                  onClick={() => onPref(p.userId, { muted: !pref.muted })}
                  className={btn}
                >
                  {pref.muted ? t("guild.voice.unmuteLocal") : t("guild.voice.muteLocal")}
                </button>
                {rights.mute && (
                  <button
                    type="button"
                    aria-pressed={p.srvMuted}
                    onClick={() => void run(p.userId, { srvMuted: !p.srvMuted })}
                    className={btn}
                  >
                    {p.srvMuted ? t("guild.voice.serverUnmute") : t("guild.voice.serverMute")}
                  </button>
                )}
                {rights.deafen && (
                  <button
                    type="button"
                    aria-pressed={p.srvDeafened}
                    onClick={() => void run(p.userId, { srvDeafened: !p.srvDeafened })}
                    className={btn}
                  >
                    {p.srvDeafened ? t("guild.voice.serverUndeafen") : t("guild.voice.serverDeafen")}
                  </button>
                )}
                {rights.move && moveTargets.length > 0 && (
                  <label className="mt-1 block px-1 text-sm">
                    {t("guild.voice.moveTo")}
                    <select
                      value=""
                      onChange={(e) => e.target.value && void run(p.userId, { moveTo: e.target.value })}
                      className="mt-1 min-h-11 w-full rounded-xl border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-800"
                    >
                      <option value="">{t("guild.voice.moveChoose")}</option>
                      {moveTargets.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {error && (
                  <p role="alert" className="mt-1 px-1 text-xs text-red-600 dark:text-red-400">
                    {error}
                  </p>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Store-connected list for one channel in the tree. */
export function VoiceParticipants({ channelId, channelName }: { channelId: string; channelName: string }) {
  const participants = useVoice((s) => s.channels[channelId]);
  // A string, so only a change among THIS channel's speakers re-renders (the speaking map changes often).
  const speakingKey = useVoice((s) =>
    (s.channels[channelId] ?? [])
      .filter((p) => s.speaking[p.userId])
      .map((p) => p.userId)
      .join(","),
  );
  const speaking = useMemo(() => Object.fromEntries(speakingKey.split(",").map((id) => [id, true])), [speakingKey]);
  const prefs = useVoice((s) => s.userPrefs);
  const users = useGuilds((s) => s.users);
  const meId = useGuilds((s) => s.meId);
  const structure = useGuilds((s) => s.structure);
  if (!participants?.length) return null;
  const targets = (structure?.channels ?? []).filter((c) => c.type === "voice" && c.id !== channelId);
  return (
    <VoiceParticipantList
      channelName={channelName}
      participants={participants}
      users={users}
      meId={meId}
      speaking={speaking}
      prefs={prefs}
      rights={modRights(structure?.me)}
      moveTargets={targets.map((c) => ({ id: c.id, name: c.name }))}
      onPref={setUserPref}
      onModerate={moderateMember}
    />
  );
}
