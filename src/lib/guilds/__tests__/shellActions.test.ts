import { describe, expect, it } from "vitest";
import type { ChannelInfo } from "../../../../shared/types/guilds";
import { channelSections, guildInitials, matchChannels } from "../shellActions";

const ch = (id: string, name: string, position: number, categoryId: string | null, unread = 0): ChannelInfo => ({
  id,
  name,
  position,
  categoryId,
  unread,
  type: "text",
  topic: "",
  isPrivate: false,
  epoch: 1,
  lastReadId: 0,
});

describe("shell helpers", () => {
  it("makes initials", () => {
    expect(guildInitials("Game Night")).toBe("GN");
    expect(guildInitials("relay")).toBe("RE");
    expect(guildInitials("  ")).toBe("?");
  });
  it("groups channels and sums unread", () => {
    const s = channelSections({
      categories: [
        { id: "b", name: "B", position: 2 },
        { id: "a", name: "A", position: 1 },
      ],
      channels: [ch("1", "x", 2, "a", 3), ch("2", "y", 1, "a", 2), ch("3", "z", 0, null), ch("4", "w", 0, "gone")],
    });
    expect(s.map((x) => x.id)).toEqual([null, "a", "b"]);
    expect(s[1].channels.map((c) => c.id)).toEqual(["2", "1"]);
    expect(s[1].unread).toBe(5);
    expect(s[0].channels).toHaveLength(2);
  });
  it("matches channels", () => {
    const list = [ch("1", "general", 0, null), ch("2", "random", 1, null, 4), ch("3", "dev-ops", 2, null)];
    expect(matchChannels(list, "").map((c) => c.id)[0]).toBe("2");
    expect(matchChannels(list, "#gen").map((c) => c.id)).toEqual(["1"]);
    expect(matchChannels(list, "dvp").map((c) => c.id)).toEqual(["3"]);
  });
});
