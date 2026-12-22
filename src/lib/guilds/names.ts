/** What to call someone in this server: their nickname here, else their display name, else their username. */
export const shownName = (
  u: { nickname?: string | null; displayName?: string | null; username?: string | null } | undefined,
  fallback: string,
): string => u?.nickname?.trim() || u?.displayName?.trim() || u?.username || fallback;
