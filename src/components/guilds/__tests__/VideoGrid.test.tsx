// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerStrings } from "../../../i18n/core";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../../lib/voice/videoStore", () => ({
  dismissVideoError: vi.fn(),
  setStreamMuted: vi.fn(),
  stopCamera: vi.fn(),
  stopShare: vi.fn(),
  unwatchStream: vi.fn(),
  watchStream: vi.fn(),
}));
vi.mock("../../../lib/voice/voiceStore", () => ({ useVoice: vi.fn(), findParticipant: vi.fn() }));
vi.mock("../../../lib/guilds/guildStore", () => ({ useGuilds: vi.fn() }));
vi.mock("../../../lib/settingsStore", () => ({
  settingsStore: () => ({ subscribe: () => () => {}, getSnapshot: () => 0, resolved: () => ({}) }),
}));

import { VideoLayout, WatchCard, type StageTile } from "../VideoGrid";
import { VideoTile } from "../VideoTile";

const tile = (over: Partial<StageTile> = {}): StageTile => ({
  key: "s1|screen",
  sessionId: "s1",
  kind: "screen",
  name: "Ann",
  state: "unwatched",
  stream: null,
  ...over,
});
const stream = (audio = false) =>
  ({
    getAudioTracks: () => (audio ? [{ kind: "audio" }] : []),
    getVideoTracks: () => [{ kind: "video" }],
    getTracks: () => [],
  }) as unknown as MediaStream;

let host: HTMLDivElement;
let root: Root;
beforeAll(async () => {
  await registerStrings({
    en: () => import("../../../i18n/guilds/video.en"),
    ar: () => import("../../../i18n/guilds/video.ar"),
    fr: () => import("../../../i18n/guilds/video.fr"),
  });
  await registerStrings({
    en: () => import("../../../i18n/guilds/voice.en"),
    ar: () => import("../../../i18n/guilds/voice.ar"),
    fr: () => import("../../../i18n/guilds/voice.fr"),
  });
});
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  HTMLMediaElement.prototype.play = vi.fn(async () => {});
  // happy-dom only accepts a real MediaStream here.
  Object.defineProperty(HTMLMediaElement.prototype, "srcObject", {
    configurable: true,
    get() {
      return (this as { _so?: unknown })._so ?? null;
    },
    set(v) {
      (this as { _so?: unknown })._so = v;
    },
  });
});
afterEach(() => act(() => root.unmount()));

const base = {
  layout: "grid" as const,
  focus: null as string | null,
  setFocus: vi.fn(),
  muted: {},
  local: { camera: null, share: null, mirror: true },
  onWatch: vi.fn(),
  onUnwatch: vi.fn(),
  onMute: vi.fn(),
  onStopCamera: vi.fn(),
  onStopShare: vi.fn(),
};
const render = (ui: React.ReactElement) => act(() => root.render(ui));
const buttons = () => [...host.querySelectorAll("button")];

describe("watch card", () => {
  it("names who and what, shows no video, and has a 44px Watch button", () => {
    const onWatch = vi.fn();
    render(<WatchCard tile={tile()} onWatch={onWatch} />);
    expect(host.textContent).toContain("Ann");
    expect(host.textContent).toContain("screen share");
    expect(host.querySelector("video")).toBeNull();
    const b = buttons().find((x) => x.textContent?.includes("Watch"))!;
    expect(b.className).toContain("min-h-11");
    act(() => b.click());
    expect(onWatch).toHaveBeenCalled();
  });
});

describe("grid and focus layouts", () => {
  const tiles = [
    tile(),
    tile({ key: "s2|camera", sessionId: "s2", kind: "camera", name: "Bob", state: "live", stream: stream() }),
  ];
  it("grid: an unwatched card and a live tile side by side", () => {
    render(<VideoLayout {...base} tiles={tiles} />);
    expect(host.querySelector('[data-layout="grid"]')).toBeTruthy();
    expect(host.querySelectorAll('[data-testid="watch-card"]')).toHaveLength(1);
    expect(host.querySelectorAll("video")).toHaveLength(1);
  });
  it("clicking a live tile asks to focus it; focus layout makes it big and keeps the others in a strip", () => {
    const setFocus = vi.fn();
    render(<VideoLayout {...base} tiles={tiles} setFocus={setFocus} />);
    const focusBtn = buttons().find((b) => b.getAttribute("aria-label")?.includes("Bob"))!;
    expect(focusBtn.getAttribute("aria-pressed")).toBe("false");
    act(() => focusBtn.click());
    expect(setFocus).toHaveBeenCalledWith("s2|camera");
    render(<VideoLayout {...base} tiles={tiles} layout="focus" focus="s2|camera" setFocus={setFocus} />);
    expect(host.querySelector('[data-layout="focus"]')).toBeTruthy();
    expect(host.querySelectorAll("video")).toHaveLength(1);
    expect(host.querySelectorAll('[data-testid="watch-card"]')).toHaveLength(1);
    const back = buttons().find(
      (b) => b.getAttribute("aria-pressed") === "true" && b.getAttribute("aria-label")?.includes("Bob"),
    )!;
    act(() => back.click());
    expect(setFocus).toHaveBeenLastCalledWith(null);
  });
  it("focus on something that is gone falls back to the grid", () => {
    render(<VideoLayout {...base} tiles={tiles} layout="focus" focus="nobody|camera" />);
    expect(host.querySelector('[data-layout="grid"]')).toBeTruthy();
  });
  it("my own camera tile is mirrored and filtered; its sound never plays", () => {
    render(
      <VideoLayout
        {...base}
        tiles={[]}
        local={{ camera: stream(true), share: null, mirror: true, filter: "brightness(120%)" }}
      />,
    );
    const v = host.querySelector("video")!;
    expect(v.style.transform).toBe("scaleX(-1)");
    expect(v.style.filter).toBe("brightness(120%)");
    expect(v.muted).toBe(true);
    expect(buttons().some((b) => b.getAttribute("aria-label")?.toLowerCase().includes("mute the sound"))).toBe(false);
  });
  it("unwatch button calls back", () => {
    const onUnwatch = vi.fn();
    render(<VideoLayout {...base} tiles={tiles} onUnwatch={onUnwatch} />);
    act(() =>
      buttons()
        .find((b) => b.getAttribute("aria-label")?.startsWith("Stop watching"))!
        .click(),
    );
    expect(onUnwatch).toHaveBeenCalled();
  });
});

describe("tile controls", () => {
  it("picture in picture is hidden unless the document supports it", () => {
    Object.defineProperty(document, "pictureInPictureEnabled", { value: false, configurable: true });
    render(<VideoTile label="Bob: camera" kind="camera" stream={stream()} />);
    expect(buttons().some((b) => b.getAttribute("aria-label")?.startsWith("Picture in picture"))).toBe(false);
    Object.defineProperty(document, "pictureInPictureEnabled", { value: true, configurable: true });
    render(<VideoTile label="Bob: camera" kind="camera" stream={stream()} />);
    expect(buttons().some((b) => b.getAttribute("aria-label")?.startsWith("Picture in picture"))).toBe(true);
    Object.defineProperty(document, "pictureInPictureEnabled", { value: false, configurable: true });
  });
  it("the stream sound button appears only when there is audio, with aria-pressed and a 44px target", () => {
    const onToggleMute = vi.fn();
    render(<VideoTile label="Ann: screen" kind="screen" stream={stream(false)} onToggleMute={onToggleMute} />);
    expect(buttons().some((b) => b.getAttribute("aria-label")?.includes("sound"))).toBe(false);
    render(<VideoTile label="Ann: screen" kind="screen" stream={stream(true)} onToggleMute={onToggleMute} muted />);
    const b = buttons().find((x) => x.getAttribute("aria-label")?.includes("sound"))!;
    expect(b.getAttribute("aria-pressed")).toBe("true");
    expect(b.className).toContain("size-11");
    expect(host.querySelector("video")!.muted).toBe(true);
    act(() => b.click());
    expect(onToggleMute).toHaveBeenCalled();
  });
  it("every control is a real button of at least 44px", () => {
    render(
      <VideoTile
        label="Ann: screen"
        kind="screen"
        stream={stream(true)}
        onToggleMute={() => {}}
        onFocus={() => {}}
        onClose={() => {}}
        closeLabel="Stop"
      />,
    );
    for (const b of buttons().filter((x) => !x.className.includes("inset-0"))) expect(b.className).toContain("size-11");
  });
});
