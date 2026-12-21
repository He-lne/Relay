import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { shouldRefreshRooms } from "../roomsSync";

describe("roomsSync", () => {
  it("refreshes on rooms-changed and on (re)connect only", () => {
    expect(shouldRefreshRooms({ type: "rooms-changed" })).toBe(true);
    expect(shouldRefreshRooms({ type: "connected" })).toBe(true);
    expect(shouldRefreshRooms({ type: "site-changed" })).toBe(false);
    expect(shouldRefreshRooms({ type: "hello", online: [] })).toBe(false);
  });

  it("one fake Lobby event triggers exactly one fetch and timers trigger none", () => {
    vi.useFakeTimers();
    const fetchRooms = vi.fn();
    const onEvent = (e: Parameters<typeof shouldRefreshRooms>[0]) => shouldRefreshRooms(e) && fetchRooms();
    onEvent({ type: "rooms-changed" });
    expect(fetchRooms).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10 * 60_000);
    expect(fetchRooms).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("ChatLayout no longer polls the chat list on a timer", () => {
    const src = readFileSync("src/components/ChatLayout.tsx", "utf8");
    expect(src).not.toMatch(/setInterval\(\s*refreshRooms/);
    expect(src).toContain("shouldRefreshRooms");
  });
});
