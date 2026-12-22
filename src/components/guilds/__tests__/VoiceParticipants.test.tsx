// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { P } from "../../../../shared/permissions";
import { registerStrings } from "../../../i18n/core";
import type { Participant } from "../../../lib/voice/types";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../../lib/voice/voiceStore", () => ({
  moderateMember: vi.fn(),
  setUserPref: vi.fn(),
  useVoice: vi.fn(),
}));
vi.mock("../../../lib/guilds/guildStore", () => ({ useGuilds: vi.fn() }));

import { modRights, VoiceParticipantList } from "../VoiceParticipants";

const p = (userId: string, over: Partial<Participant> = {}): Participant => ({
  userId,
  channelId: "v1",
  sessionId: `s-${userId}`,
  joinedAt: 1,
  selfMuted: false,
  selfDeafened: false,
  srvMuted: false,
  srvDeafened: false,
  ...over,
});
const users = { me: { displayName: "Me" }, ann: { displayName: "Ann" }, bob: { username: "bob" } };

let host: HTMLDivElement;
let root: Root;
beforeAll(async () => {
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
});
afterEach(() => act(() => root.unmount()));

const onPref = vi.fn();
const onModerate = vi.fn(async () => {});
const mount = (over: Partial<Parameters<typeof VoiceParticipantList>[0]> = {}) =>
  act(() =>
    root.render(
      <VoiceParticipantList
        channelName="Lounge"
        participants={[p("me"), p("ann", { selfMuted: true }), p("bob", { selfDeafened: true })]}
        users={users}
        meId="me"
        speaking={{ ann: true, bob: true }}
        prefs={{}}
        rights={{ mute: false, deafen: false, move: false }}
        moveTargets={[{ id: "v2", name: "Other" }]}
        onPref={onPref}
        onModerate={onModerate}
        {...over}
      />,
    ),
  );
const click = (el: Element) => act(() => (el as HTMLElement).click());

describe("VoiceParticipantList", () => {
  beforeEach(() => {
    onPref.mockClear();
    onModerate.mockClear();
  });

  it("lists names, marks me, and shows muted and deafened icons", () => {
    mount();
    expect(host.querySelector("ul")!.getAttribute("aria-label")).toBe("People in Lounge");
    expect(host.textContent).toContain("Ann");
    expect(host.textContent).toContain("bob");
    expect(host.textContent).toContain("(you)");
    expect(host.querySelector('[role="img"][aria-label="Muted"]')).toBeTruthy();
    expect(host.querySelector('[role="img"][aria-label="Deafened"]')).toBeTruthy();
  });

  it("shows a speaking ring only for people who are heard", () => {
    mount({ speaking: { me: true, ann: true, bob: true } });
    const ring = (name: string) =>
      [...host.querySelectorAll("li")]
        .find((li) => li.textContent?.includes(name))!
        .querySelector("[data-speaking]")!
        .getAttribute("data-speaking");
    expect(ring("Me")).toBe("true");
    expect(ring("Ann")).toBe("false"); // muted: not speaking
    expect(ring("bob")).toBe("false"); // deafened
  });

  it("per-person volume slider is 0 to 200 and writes through", () => {
    mount({ speaking: {} });
    click(host.querySelector('button[aria-label="Options for Ann"]')!);
    const range = host.querySelector<HTMLInputElement>('input[type="range"]')!;
    expect(range.min).toBe("0");
    expect(range.max).toBe("200");
    expect(range.getAttribute("aria-valuetext")).toBe("100%");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(range, "150");
      range.dispatchEvent(new Event("input", { bubbles: true }));
      range.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onPref).toHaveBeenCalledWith("ann", { volume: 150 });
    const mute = [...host.querySelectorAll("button")].find((b) => b.textContent === "Mute for me")!;
    expect(mute.getAttribute("aria-pressed")).toBe("false");
    click(mute);
    expect(onPref).toHaveBeenCalledWith("ann", { muted: true });
  });

  it("has no options button on my own row and no moderation without rights", () => {
    mount();
    expect(host.querySelector('button[aria-label="Options for Me"]')).toBeNull();
    click(host.querySelector('button[aria-label="Options for Ann"]')!);
    expect(host.textContent).not.toContain("Mute for everyone");
    expect(host.textContent).not.toContain("Move to another channel");
  });

  it("offers server mute, deafen and move only with rights, and calls the server action", () => {
    mount({ rights: { mute: true, deafen: true, move: true } });
    click(host.querySelector('button[aria-label="Options for Ann"]')!);
    const mute = [...host.querySelectorAll("button")].find((b) => b.textContent === "Mute for everyone")!;
    click(mute);
    expect(onModerate).toHaveBeenCalledWith("ann", { srvMuted: true });
    click([...host.querySelectorAll("button")].find((b) => b.textContent === "Deafen for everyone")!);
    expect(onModerate).toHaveBeenCalledWith("ann", { srvDeafened: true });
    const select = host.querySelector("select")!;
    expect([...select.options].map((o) => o.value)).toEqual(["", "v2"]);
  });

  it("every control is at least 44px tall on phones", () => {
    mount({ rights: { mute: true, deafen: true, move: true } });
    click(host.querySelector('button[aria-label="Options for Ann"]')!);
    for (const b of host.querySelectorAll("button")) expect(b.className).toMatch(/min-h-11|size-11/);
  });
});

describe("modRights", () => {
  it("reads the permission bits", () => {
    expect(modRights(undefined)).toEqual({ mute: false, deafen: false, move: false });
    expect(modRights({ perms: P.view, roleIds: [], isOwner: false })).toEqual({
      mute: false,
      deafen: false,
      move: false,
    });
    expect(modRights({ perms: P.muteOthers, roleIds: [], isOwner: false })).toEqual({
      mute: true,
      deafen: false,
      move: true,
    });
    expect(modRights({ perms: P.deafenOthers, roleIds: [], isOwner: false })).toEqual({
      mute: false,
      deafen: true,
      move: false,
    });
    expect(modRights({ perms: 0, roleIds: [], isOwner: true })).toEqual({ mute: true, deafen: true, move: true });
  });
});
