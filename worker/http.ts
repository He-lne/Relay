export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    /** Optional machine-readable reason, sent as `code` next to `error` (clients branch on it, not on the text). */
    public code?: string,
  ) {
    super(message);
  }
}

export function json(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  return new Response(JSON.stringify(data), { status, headers });
}

/**
 * Reads a body as text but stops (413) once it passes `maxBytes`, so a chunked upload with no Content-Length cannot be
 * buffered whole before a size check.
 */
export async function readTextCapped(request: Request, maxBytes: number): Promise<string> {
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new HttpError(413, "Request is too large.");
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, "Request is too large.");
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

export async function readJson<T>(request: Request, maxChars = 16_000): Promise<T> {
  if (!request.headers.get("Content-Type")?.includes("application/json")) {
    throw new HttpError(415, "Expected a JSON body.");
  }
  // UTF-8 uses at most 3 bytes per UTF-16 unit, so more bytes than that means too many characters.
  const text = await readTextCapped(request, maxChars * 3);
  if (text.length > maxChars) throw new HttpError(413, "Request is too large.");
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
}

/** Blocks cross-site requests (CSRF / cross-site WebSocket hijacking). */
export function assertSameOrigin(request: Request, url: URL): void {
  const origin = request.headers.get("Origin");
  if (origin === null) return; // non-browser clients and same-origin GETs
  if (origin !== url.origin) throw new HttpError(403, "Cross-origin request blocked.");
}

export function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "local";
}
