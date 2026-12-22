import { useEffect, useMemo, useState, type ReactNode } from "react";
import { hasClientRules } from "../../../../shared/automod";
import { can, P } from "../../../../shared/permissions";
import { useDynamicT } from "../../../i18n/core";
import { evaluate, isExempt } from "../../../lib/guilds/automod";
import { guildApi } from "../../../lib/guilds/guildApi";
import { useGuilds } from "../../../lib/guilds/guildStore";
import { settingsStore } from "../../../lib/settingsStore";
import { FOCUS } from "./shared";

/** Messages a moderator's client already reported (one automod report per message, also enforced by the server). */
const reported = new Set<number>();
/** Only fresh messages are auto-reported: opening an old channel must not file a pile of reports. */
const FRESH_MS = 5 * 60_000;

/**
 * Wraps a message's content. ADVISORY (the server cannot read messages): when this server's filter rules match,
 * receivers see a collapsed line with a "Show" button (unless they turned `automodHideMatches` off), and a
 * moderator's client may file an "automod" report. Loaded only for servers that have client-evaluated rules.
 */
export function AutomodGate({
  text,
  authorId,
  channelId,
  messageId,
  createdAt,
  children,
}: {
  text: string;
  authorId: string;
  channelId: string;
  messageId: number;
  createdAt: number;
  children: ReactNode;
}) {
  const t = useDynamicT();
  const cfg = useGuilds((s) => s.structure?.automod);
  const perms = useGuilds((s) => s.structure?.me.perms ?? 0);
  const meId = useGuilds((s) => s.meId);
  const guildId = useGuilds((s) => s.activeGuild);
  const authorRoles = useGuilds((s) => s.members.find((m) => m.userId === authorId)?.roleIds);
  const [open, setOpen] = useState(false);
  const mod = can(perms, P.manageMessages);

  const hit = useMemo(() => {
    if (!cfg || !hasClientRules(cfg) || authorId === meId) return false;
    if (isExempt(cfg, { roleIds: authorRoles ?? [], channelId })) return false;
    return evaluate(cfg, text).hit;
  }, [cfg, text, authorId, meId, authorRoles, channelId]);

  useEffect(() => {
    if (!hit || !cfg?.autoReport || !mod || !guildId || reported.has(messageId)) return;
    if (Date.now() - createdAt > FRESH_MS) return;
    reported.add(messageId);
    void guildApi.report(guildId, channelId, messageId, { reason: "automod" }).catch(() => {});
  }, [hit, cfg?.autoReport, mod, guildId, channelId, messageId, createdAt]);

  const hide =
    hit && !open && cfg?.client !== "block" && (settingsStore().resolved().automodHideMatches?.value ?? true) !== false;
  if (!hide) return <>{children}</>;
  return (
    <p data-automod-hidden className="text-sm text-zinc-600 italic dark:text-zinc-300">
      {t("guild.mod.automod.hidden")}{" "}
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`inline-flex min-h-11 items-center rounded px-2 font-medium not-italic underline ${FOCUS}`}
      >
        {t("guild.mod.automod.show")}
      </button>
    </p>
  );
}
