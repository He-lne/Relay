/**
 * Casting a poll vote. A poll is a set of reactions, so a single-answer change of mind is two toggles (take back the
 * old answer, add the new one). If the second fails the person must not lose their old vote: put it back.
 */
export async function castVote(
  toggle: (emoji: string) => Promise<unknown>,
  opts: { multi: boolean; mine: string[]; pick: string },
): Promise<void> {
  const takenBack: string[] = [];
  try {
    if (!opts.multi && !opts.mine.includes(opts.pick)) {
      for (const old of opts.mine) {
        await toggle(old);
        takenBack.push(old);
      }
    }
    await toggle(opts.pick);
  } catch (e) {
    for (const old of takenBack) await toggle(old).catch(() => undefined);
    throw e;
  }
}
