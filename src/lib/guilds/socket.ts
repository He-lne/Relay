import type { GuildMessage } from "../../../shared/types/guilds";
import type { ModFrame } from "../../../shared/types/moderation";
import type { Participant } from "../voice/types";

export type GuildEvent =
  | { type: "structure" }
  | { type: "member-join" | "member-leave"; userId: string }
  | { type: "member-nick"; userId: string; nickname: string | null }
  | { type: "rotated"; channelId: string; epoch: number }
  | { type: "message" | "edit"; message: GuildMessage }
  | { type: "delete"; channelId: string; id: number }
  | { type: "reactions"; channelId: string; id: number; reactions: unknown }
  | { type: "pins"; channelId: string; messageId: number; pinned: boolean }
  | { type: "typing"; channelId: string; userId: string }
  | { type: "voice"; channelId: string; userId: string; state: Participant | null }
  | { type: "voice-ended"; channelId: string; reason?: string }
  | { type: "voice-moved"; channelId: string; fromChannelId?: string }
  | { type: "voice-media-error"; code: string; message?: string; trackName?: string }
  | {
      type: "voice-pull-closed";
      sessionId: string;
      trackName: string;
      reason: "limit" | "withdrawn" | "permission" | "anomaly";
    }
  | { type: "voice-egress"; level: "ok" | "warn" | "critical" | "full" }
  | ModFrame;

/** Frames of `voice-media` (stream descriptors, rate reports). The server accepts up to 600 characters. */
export type VoiceMediaMessage =
  | { type: "voice-media"; op: "set"; media: unknown[] }
  | { type: "voice-media"; op: "rate-report"; sessionId: string; trackName: string; kbps: number };

/** Server limit: 6 voice-media messages per 10 s. */
const VOICE_MEDIA_LIMIT = { max: 5, windowMs: 10_000 };

/** Server limit: 6 voice-self messages per 10 s. We stay under it and keep only the latest flags. */
const VOICE_SELF_LIMIT = { max: 5, windowMs: 10_000 };

export interface VoiceFlags {
  muted?: boolean;
  deafened?: boolean;
}

/** One reconnecting socket per open guild. Backs off up to 30 s; `onOpen` fires on every (re)connect so callers can resync. */
export function connectGuild(
  guildId: string,
  handlers: { onEvent: (e: GuildEvent) => void; onOpen?: () => void; onState?: (up: boolean) => void },
): {
  sendTyping(channelId: string): void;
  sendVoiceSelf(flags: VoiceFlags): void;
  sendVoiceMedia(msg: VoiceMediaMessage): void;
  /** Runs a bot's slash command (the server forwards it to the bot if it is online). Returns false when the socket is down. */
  sendInteract(frame: { botId: string; channelId: string; command: string; options: Record<string, unknown> }): boolean;
  close(): void;
} {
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

  let mediaSent: number[] = [];
  let mediaQueue: VoiceMediaMessage[] = [];
  let mediaTimer: ReturnType<typeof setTimeout> | undefined;
  const flushMedia = () => {
    mediaTimer = undefined;
    if (!mediaQueue.length || ws?.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    mediaSent = mediaSent.filter((t) => now - t < VOICE_MEDIA_LIMIT.windowMs);
    while (mediaQueue.length) {
      if (mediaSent.length >= VOICE_MEDIA_LIMIT.max) {
        mediaTimer = setTimeout(flushMedia, VOICE_MEDIA_LIMIT.windowMs - (now - mediaSent[0]) + 20);
        return;
      }
      mediaSent.push(now);
      ws.send(JSON.stringify(mediaQueue.shift()));
    }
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
      // After close() this event can arrive late, even after another guild's socket reported online: say nothing.
      if (closed) return;
      handlers.onState?.(false);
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
    sendInteract(frame) {
      if (ws?.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify({ type: "interact", ...frame }));
      return true;
    },
    sendVoiceMedia(msg) {
      // A newer `set` replaces an older one still waiting (the declaration is idempotent); rate reports queue (a few).
      if (msg.op === "set") mediaQueue = mediaQueue.filter((m) => m.op !== "set");
      else if (mediaQueue.length >= 4) mediaQueue.shift();
      mediaQueue.push(msg);
      if (!mediaTimer) flushMedia();
    },
    close() {
      closed = true;
      clearTimeout(timer);
      clearTimeout(voiceTimer);
      clearTimeout(mediaTimer);
      ws?.close();
    },
  };
}
