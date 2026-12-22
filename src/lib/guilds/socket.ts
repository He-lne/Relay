import type { GuildMessage } from "../../../shared/types/guilds";

export type GuildEvent =
  | { type: "structure" }
  | { type: "member-join" | "member-leave"; userId: string }
  | { type: "rotated"; channelId: string; epoch: number }
  | { type: "message" | "edit"; message: GuildMessage }
  | { type: "delete"; channelId: string; id: number }
  | { type: "reactions"; channelId: string; id: number; reactions: unknown }
  | { type: "pins"; channelId: string; messageId: number; pinned: boolean }
  | { type: "typing"; channelId: string; userId: string }
  | { type: "voice"; channelId: string; userId: string; state: VoiceStateWire | null }
  | { type: "voice-ended"; channelId: string; reason?: string }
  | { type: "voice-moved"; channelId: string; fromChannelId?: string };

/** The Participant the server broadcasts (same shape as GET voice/state). */
export type VoiceStateWire = import("../voice/types").Participant;

/** Server limit: 6 voice-self messages per 10 s. We stay under it and keep only the latest flags. */
export const VOICE_SELF_LIMIT = { max: 5, windowMs: 10_000 };

export interface VoiceFlags {
  muted?: boolean;
  deafened?: boolean;
}

/** One reconnecting socket per open guild. Backs off up to 30 s; `onOpen` fires on every (re)connect so callers can resync. */
export function connectGuild(
  guildId: string,
  handlers: { onEvent: (e: GuildEvent) => void; onOpen?: () => void; onState?: (up: boolean) => void },
): { sendTyping(channelId: string): void; sendVoiceSelf(flags: VoiceFlags): void; close(): void } {
  let ws: WebSocket | null = null;
  let closed = false;
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let voiceSent: number[] = [];
  let voicePending: VoiceFlags | null = null;
  let voiceTimer: ReturnType<typeof setTimeout> | undefined;

  const flushVoice = () => {
    voiceTimer = undefined;
    if (!voicePending || ws?.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    voiceSent = voiceSent.filter((t) => now - t < VOICE_SELF_LIMIT.windowMs);
    if (voiceSent.length >= VOICE_SELF_LIMIT.max) {
      // Over budget: keep the newest flags and send them when the oldest send leaves the window.
      voiceTimer = setTimeout(flushVoice, VOICE_SELF_LIMIT.windowMs - (now - voiceSent[0]) + 20);
      return;
    }
    voiceSent.push(now);
    ws.send(JSON.stringify({ type: "voice-self", ...voicePending }));
    voicePending = null;
  };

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
    sendVoiceSelf(flags) {
      voicePending = { ...voicePending, ...flags };
      if (!voiceTimer) flushVoice();
    },
    close() {
      closed = true;
      clearTimeout(timer);
      clearTimeout(voiceTimer);
      ws?.close();
    },
  };
}
