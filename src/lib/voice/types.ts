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
}

export type VoiceChannels = Record<string, Participant[]>;

export interface VoiceJoinResult {
  sessionId: string;
  token: string;
  expiresAt: number;
  state: Participant;
  participants: Participant[];
}

export interface SfuDescription {
  type: "offer" | "answer";
  sdp: string;
}

/** One entry of the SFU's answer to tracks/new. `errorCode` is set when that track could not be pulled/pushed. */
export interface SfuTrackResult {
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
