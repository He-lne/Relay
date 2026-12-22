import { beforeEach, describe, expect, it } from "vitest";
import { captureFromUrl, parseDeepLink, peekDeepLink, setDeepLink, takeDeepLink } from "../deepLink";

const G = "11111111-1111-4111-8111-111111111111";
const C = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  setDeepLink(null);
  history.replaceState(null, "", "/");
});

describe("deep links", () => {
  it("parses server and room targets and rejects anything that is not an id", () => {
    expect(parseDeepLink(`?guild=${G}&channel=${C}`)).toEqual({ kind: "guild", guildId: G, channelId: C });
    expect(parseDeepLink(`?room=${C}`)).toEqual({ kind: "room", roomId: C });
    expect(parseDeepLink(`?guild=${G}`)).toBeNull();
    expect(parseDeepLink(`?room=<script>`)).toBeNull();
    expect(parseDeepLink(`?guild=../x&channel=${C}`)).toBeNull();
    expect(parseDeepLink("")).toBeNull();
  });

  it("a cold start keeps the target in memory (until taken) and cleans the address bar", () => {
    history.replaceState(null, "", `/?guild=${G}&channel=${C}&keep=1`);
    captureFromUrl();
    expect(location.search).toBe("?keep=1");
    expect(peekDeepLink()).toEqual({ kind: "guild", guildId: G, channelId: C });
    // Still pending: a locked app does not consume it. Only an explicit take (after unlock) does.
    expect(peekDeepLink()).not.toBeNull();
    expect(takeDeepLink()).toEqual({ kind: "guild", guildId: G, channelId: C });
    expect(peekDeepLink()).toBeNull();
  });

  it("ignores unrelated or malformed URLs and leaves them alone", () => {
    history.replaceState(null, "", "/?room=x&guild=nope");
    captureFromUrl();
    expect(peekDeepLink()).toBeNull();
    expect(location.search).toBe("?room=x&guild=nope");
  });
});
