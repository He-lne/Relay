/** Decrypted pictures by `guildId/uploadId`. Own module so the store can clear it synchronously without an import cycle. */
export const pictureCache = new Map<string, Promise<string>>();

/** Frees every decrypted picture (blob URLs are never garbage-collected on their own). Called when the server view is left or the account changes. */
export function clearAttachmentCache(): void {
  for (const p of pictureCache.values()) void p.then((u) => URL.revokeObjectURL(u)).catch(() => undefined);
  pictureCache.clear();
}
