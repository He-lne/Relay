/**
 * The page's CSP (`require-trusted-types-for 'script'`) makes the browser refuse to load any script from a plain
 * string. The only two places Relay loads scripts (the service worker and audio worklets) go through this one
 * policy, which accepts same-origin URLs only. Nothing else can create trusted values (`trusted-types relay`).
 */
interface TrustedTypesApi {
  createPolicy(
    name: string,
    rules: { createScriptURL: (input: string) => string },
  ): { createScriptURL(i: string): string };
}

let policy: { createScriptURL(i: string): string } | null | undefined;

/** Allows a script URL if it points at our own origin. Exported for tests. */
export function sameOriginScriptUrl(input: string): string {
  if (new URL(input, location.href).origin !== location.origin) throw new TypeError("Blocked a cross-origin script.");
  return input;
}

/** The URL, wrapped as a TrustedScriptURL where the browser supports Trusted Types (a plain string elsewhere). */
export function scriptUrl(input: string): string {
  if (policy === undefined) {
    const api = (globalThis as { trustedTypes?: TrustedTypesApi }).trustedTypes;
    policy = api ? api.createPolicy("relay", { createScriptURL: sameOriginScriptUrl }) : null;
  }
  return policy ? policy.createScriptURL(input) : sameOriginScriptUrl(input);
}
