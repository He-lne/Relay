import { useMemo, useState } from "react";
import type { BotSummary } from "../../../shared/bots";
import { useGuilds } from "../../lib/guilds/guildStore";
import {
  completion,
  filterCommands,
  parseInvocation,
  slashQuery,
  type Invocation,
  type SlashMatch,
} from "../../lib/guilds/slash";
import { settingsStore } from "../../lib/settingsStore";

/**
 * Slash commands in the composer (Phase 8i). Pure state over the typed text: which commands to suggest, which one is
 * highlighted, what picking it types, and whether the text is a complete valid invocation. Does nothing unless the
 * server has bots with commands and the person holds `useCommands` here.
 */
export function useSlash(text: string, canUse: boolean) {
  const bots: BotSummary[] | undefined = useGuilds((s) => s.structure?.bots);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const hasCommands = canUse && !!bots?.some((b) => b.commands.length > 0);
  const pickerOn = (settingsStore().resolved().commandPickerEnabled?.value ?? true) !== false;

  const options = useMemo<SlashMatch[]>(() => {
    const q = hasCommands ? slashQuery(text) : null;
    return q !== null && pickerOn && dismissed !== text ? filterCommands(bots!, q) : [];
  }, [hasCommands, pickerOn, bots, text, dismissed]);
  const invocation = useMemo<Invocation | null>(
    () => (hasCommands && text.startsWith("/") ? parseInvocation(bots!, text) : null),
    [hasCommands, bots, text],
  );
  const open = options.length > 0;
  const index = Math.min(active, Math.max(0, options.length - 1));
  return {
    options,
    open,
    active: index,
    invocation,
    /** True while a slash command is being typed or is complete: the composer shows the "unencrypted" warning. */
    typing: open || invocation?.ok === true,
    move: (by: 1 | -1) => setActive((index + by + options.length) % options.length),
    reset: () => {
      setActive(0);
      setDismissed(null);
    },
    dismiss: () => setDismissed(text),
    /** The text that picking `m` (default: the highlighted entry) puts in the box. */
    pick: (m: SlashMatch = options[index]) => completion(bots ?? [], m),
  };
}
