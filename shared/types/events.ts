import { type ScheduledMessage } from "./rooms";
import { type MessageKind, type MediaMeta, type Message } from "./messages";
import { type CallSignal } from "./calls";

/** Browser -> room server over the WebSocket. */
export type ClientEvent =
  | {
      type: "send";
      clientId: string;
      kind: MessageKind;
      body: string;
      mediaId?: string;
      /** Client-measured details; size and type are always taken from the stored file. */
      meta?: Pick<MediaMeta, "width" | "height" | "duration" | "waveform" | "viewOnce" | "call" | "forwarded" | "poll">;
      replyToId?: string;
      /** No alerts or sounds for the people receiving it. */
      silent?: boolean;
    }
  | { type: "vote"; messageId: string; options: number[] }
  | { type: "schedule"; clientId: string; body: string; sendAt: number; replyToId?: string; silent?: boolean }
  | { type: "unschedule"; id: string }
  | { type: "send-now"; id: string }
  | { type: "list-scheduled" }
  | { type: "typing"; isTyping: boolean }
  | { type: "read"; at: number }
  | { type: "react"; messageId: string; emoji: string | null }
  | { type: "edit"; messageId: string; body: string }
  | { type: "delete"; messageId: string }
  | { type: "pin"; messageId: string; pinned: boolean };

/** Room server -> browser. */
export type ServerEvent =
  | { type: "message"; message: Message }
  | { type: "typing"; userId: string; displayName: string; isTyping: boolean }
  | { type: "presence"; online: string[] }
  | { type: "read"; userId: string; at: number }
  | { type: "reaction"; messageId: string; userId: string; emoji: string | null }
  | { type: "edit"; messageId: string; body: string; editedAt: number }
  | { type: "delete"; messageId: string; deletedAt: number }
  | { type: "viewed"; messageId: string; userId: string }
  | { type: "pin"; messageId: string; pinnedAt: number | null }
  | { type: "expired"; messageIds: string[] }
  | { type: "votes"; messageId: string; votes: Record<string, number[]> }
  /** Your scheduled messages in this chat (only ever sent to you). */
  | { type: "scheduled"; items: ScheduledMessage[] }
  | { type: "error"; message: string; clientId?: string };

/** App-wide server -> browser events (sidebar, presence, notifications). */
export type LobbyEvent =
  | { type: "hello"; online: string[] }
  | { type: "presence"; userId: string; online: boolean; lastSeenAt: number | null }
  | {
      type: "activity";
      roomId: string;
      fromUserId: string;
      fromName: string;
      lastMessage: { preview: string; createdAt: number; userId: string };
      /** Sent without sound. */
      silent?: boolean;
      /** People @mentioned in it (they get alerted even in muted chats). */
      mentions?: string[];
    }
  /** Security alert for your other devices ("New sign-in on Chrome · Windows"). */
  | { type: "security"; title: string; text: string }
  /** This device was signed out from another one. */
  | { type: "signed-out" }
  | { type: "rooms-changed" }
  | { type: "site-changed" }
  | { type: "call"; from: string; fromName: string; roomId: string; callId: string; signal: CallSignal };
