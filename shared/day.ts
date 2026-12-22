/** UTC day keys ("2026-12-22") used by the usage meters and the per-day counters. One definition for all of them. */
export const dayKey = (at: number = Date.now()): string => new Date(at).toISOString().slice(0, 10);

/** The day key `days` days before `at`. */
export const daysAgoKey = (days: number, at: number = Date.now()): string => dayKey(at - days * 86_400_000);
