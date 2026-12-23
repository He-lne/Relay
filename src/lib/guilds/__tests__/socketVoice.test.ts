import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectGuild } from "../socket";

class FakeWs {
  static instances: FakeWs[] = [];
  static OPEN = 1;
  readyState = 1;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    FakeWs.instances.push(this);
  }
  send(d: string) {
    this.sent.push(d);
  }
  close() {}
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWs.instances = [];
  vi.stubGlobal("WebSocket", FakeWs);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("voice-self over the guild socket", () => {
  it("sends flags, never more than 5 per 10 s, and the newest flags win", () => {
    const c = connectGuild("g1", { onEvent: () => {} });
    const ws = FakeWs.instances[0];
    for (let i = 0; i < 12; i++) c.sendVoiceSelf({ muted: i % 2 === 0 });
    expect(ws.sent).toHaveLength(5);
    expect(JSON.parse(ws.sent[0])).toEqual({ type: "voice-self", muted: true });
    vi.advanceTimersByTime(10_100);
    expect(ws.sent).toHaveLength(6);
    expect(JSON.parse(ws.sent[5])).toMatchObject({ type: "voice-self", muted: false }); // i = 11
    c.close();
  });

  it("delivers voice events to the handler", () => {
    const seen: unknown[] = [];
    connectGuild("g1", { onEvent: (e) => seen.push(e) });
    FakeWs.instances[0].onmessage?.({ data: JSON.stringify({ type: "voice-ended", channelId: "c1" }) });
    expect(seen).toEqual([{ type: "voice-ended", channelId: "c1" }]);
  });
});

describe("a closed socket never reports state", () => {
  it("close() then a late onclose must not flip the online flag of whoever replaced it", () => {
    const states: boolean[] = [];
    const c = connectGuild("g1", { onEvent: () => {}, onState: (v) => states.push(v) });
    const ws = FakeWs.instances[0];
    ws.onopen?.();
    c.close();
    states.length = 0;
    ws.onclose?.(); // the browser fires this after close(), possibly after a new guild's socket opened
    expect(states).toEqual([]);
  });
});
