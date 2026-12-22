/** Mirrors worker/guild-voice.ts `Participant` (kept separate so client code never imports worker files). */
export interface Participant {
  userId: string;
  channelId: string;
  sessionId: string;
  joinedAt: number;
  selfMuted: boolean;
  selfDeafened: boolean;
  /** Muted by a moderator OR because the person lacks the speak permission. */
  srvMuted: boolean;
  srvDeafened: boolean;
  /** Declared camera/screen streams (absent or empty for audio-only). */
  media?: Descriptor[];
}

export type VoiceChannels = Record<string, Participant[]>;

export interface VoiceJoinResult {
  sessionId: string;
  token: string;
  expiresAt: number;
  state: Participant;
  participants: Participant[];
  egress?: Egress;
}

interface SfuDescription {
  type: "offer" | "answer";
  sdp: string;
}

/** One entry of the SFU's answer to tracks/new. `errorCode` is set when that track could not be pulled/pushed. */
interface SfuTrackResult {
  mid?: string;
  trackName?: string;
  sessionId?: string;
  errorCode?: string;
  errorDescription?: string;
}

export interface SfuResponse {
  sessionDescription?: SfuDescription;
  requiresImmediateRenegotiation?: boolean;
  tracks?: SfuTrackResult[];
  errorCode?: string;
  errorDescription?: string;
}

export type TrackRequest =
  { location: "local"; mid: string; trackName: string } | { location: "remote"; sessionId: string; trackName: string };

export type MediaKind = "camera" | "screen" | "screen-audio";
/** A published stream, bound to its SFU track name. `confirm4k` only goes up (set), the server never returns it. */
export interface Descriptor {
  kind: MediaKind;
  trackName: string;
  maxKbps: number;
  confirm4k?: boolean;
}
export type Egress = "ok" | "warn" | "critical" | "full";
