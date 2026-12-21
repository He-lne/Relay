export interface IceCandidate {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
}

export type CallSignal =
  | { type: "invite"; sdp: string; video: boolean }
  | { type: "accept"; sdp: string }
  | { type: "ice"; candidate: IceCandidate }
  | { type: "media"; audio: boolean; video: boolean }
  | { type: "decline" }
  | { type: "busy" }
  | { type: "cancel" }
  | { type: "end" }
  /** Sent by the server: the person you're calling has no app open. */
  | { type: "unavailable" }
  /** Sent by the server to your other tabs when you answer/decline on one device. */
  | { type: "handled" };

export const CALL_SIGNAL_TYPES = ["invite", "accept", "ice", "media", "decline", "busy", "cancel", "end"] as const;

/** Browser -> Lobby. */
export interface CallEnvelope {
  type: "call";
  to: string;
  roomId: string;
  callId: string;
  signal: CallSignal;
}
