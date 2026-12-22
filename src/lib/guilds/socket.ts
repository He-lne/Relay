import type { GuildMessage } from "../../../shared/types/guilds";

export type GuildEvent =
  | { type: "structure" }
  | { type: "member-join" | "member-leave"; userId: string }
  | { type: "rotated"; channelId: string; epoch: number }
  | { type: "message" | "edit"; message: GuildMessage }
  | { type: "delete"; channelId: string; id: number }
  | { type: "reactions"; channelId: string; id: number; reactions: unknown }
  | { type: "pins"; channelId: string; messageId: number; pinned: boolean }
  | { type: "typing"; channelId: string; userId: string };

/** One reconnecting socket per open guild. Backs off up to 30 s; `onOpen` fires on every (re)connect so callers can resync. */
export function connectGuild(
  guildId: string,
  handlers: { onEvent: (e: GuildEvent) => void; onOpen?: () => void; onState?: (up: boolean) => void },
): { sendTyping(channelId: string): void; close(): void } {
  let ws: WebSocket | null = null;
  let closed = false;
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const open = () => {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/api/guilds/${guildId}/ws`);
    ws.onopen = () => {
      tries = 0;
      handlers.onState?.(true);
      handlers.onOpen?.();
    };
    ws.onmessage = (ev) => {
      try {
        const data = JSON.parse(String(ev.data)) as GuildEvent;
        if (data && typeof data.type === "string") handlers.onEvent(data);
      } catch {
        /* ignore malformed frames */
      }
    };
    ws.onclose = () => {
      handlers.onState?.(false);
      if (closed) return;
      const delay = Math.min(30_000, 500 * 2 ** tries++) * (0.5 + Math.random() / 2);
      timer = setTimeout(open, delay);
    };
  };
  open();

  return {
    sendTyping(channelId) {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "typing", channelId }));
    },
    close() {
      closed = true;
      clearTimeout(timer);
      ws?.close();
    },
  };
}
