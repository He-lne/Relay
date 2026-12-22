import { idb } from "./offline/db";

/**
 * Share target, page side (docs/PHASE9_PLAN.md 9.9). The service worker stored what the OS shared in the temp `share`
 * store (public/sw.js). It is the person's own content, kept in the clear for at most 10 minutes or until used. Sending
 * goes through the normal composer: the picker only prefills a draft, so the usual encrypt path does the rest.
 */
export const SHARE_TTL_MS = 10 * 60 * 1000;

export interface SharedItem {
  id: string;
  createdAt: number;
  title: string;
  text: string;
  url: string;
  files: { name: string; type: string }[];
}

/** The shared item, or null when it is gone or older than 10 minutes (an expired item is deleted on the spot). */
export async function readShare(id: string, now = Date.now()): Promise<SharedItem | null> {
  try {
    const row = await idb().get<SharedItem>("share", id);
    if (!row) return null;
    if (now - row.createdAt > SHARE_TTL_MS) {
      await discardShare(id);
      return null;
    }
    return { ...row, files: (row.files ?? []).map((f) => ({ name: f.name, type: f.type })) };
  } catch {
    return null;
  }
}

export async function discardShare(id: string): Promise<void> {
  await idb()
    .delete("share", [id])
    .catch(() => {});
}

/** The text to put in the composer: title, text and link, one per line, without repeats. */
export function shareDraft(s: Pick<SharedItem, "title" | "text" | "url">): string {
  const parts: string[] = [];
  for (const p of [s.title, s.text, s.url]) {
    const v = p.trim();
    if (v && !parts.some((x) => x.includes(v))) parts.push(v);
  }
  return parts.join("\n").slice(0, 4000);
}

const ID = /^[0-9a-f-]{36}$/;
/** The `?share=<id>` the service worker redirects to (an id only; the content stays in the temp store). */
export function shareIdFromUrl(href = location.href): string | null {
  const id = new URL(href).searchParams.get("share");
  return id && ID.test(id) ? id : null;
}
export function stripShareFromUrl(): void {
  const url = new URL(location.href);
  if (!url.searchParams.has("share")) return;
  url.searchParams.delete("share");
  history.replaceState(null, "", url.pathname + url.search + url.hash);
}
