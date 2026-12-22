import { request } from "../api";
import type {
  ChannelInfo,
  GuildMessage,
  GuildSummary,
  InvitePreviewInfo,
  InviteRow,
  MemberEntry,
  ServerSettings,
  MessageMentions,
  MemberUser,
  SealRow,
  Structure,
} from "../../../shared/types/guilds";
import type {
  AuditPage,
  BanEntry,
  BanRequest,
  BanResult,
  BulkDeleteResult,
  HandleReportRequest,
  Report,
  ReportRequest,
  TimeoutResult,
} from "../../../shared/types/moderation";
import type { AuditAction, NotifyLevel, ReportStatus } from "../../../shared/moderation";
import type { AutomodConfig } from "../../../shared/automod";
import type { KeyringApi, SealBody } from "./keyring";
import type { BotScope } from "../../../shared/bots";
import type { Egress, Participant, SfuResponse, VoiceChannels, VoiceJoinResult } from "../voice/types";

/** What the invite manager shows: `canManage` is true for holders of manageInvites (they see everyone's invites). */
export interface InviteList {
  invites: InviteRow[];
  paused: boolean;
  canManage: boolean;
}

/** What the webhook and bot managers list (never a token: a token is shown once, when it is made or rotated). */
export interface WebhookRow {
  id: string;
  channelId: string;
  name: string;
  avatarColor: string | null;
  createdBy: string;
  createdAt: number;
}
export interface BotRow {
  id: string;
  name: string;
  avatarColor: string | null;
  createdBy: string;
  createdAt: number;
  scopes: BotScope[];
  commandCount: number;
  online: boolean;
}

const g = (id: string) => `/api/guilds/${id}`;
const body = (method: string, b: unknown) => ({ method, body: b });

/** Thin typed wrapper over the guild routes. All payloads are ciphertext or structure; nothing here sees plaintext. */
export const guildApi = {
  list: () => request<{ guilds: GuildSummary[] }>("/api/guilds").then((r) => r.guilds),
  create: (b: {
    id: string;
    name: string;
    channel: { id: string; name: string; type: string; seals: SealBody[]; keyCheck?: string };
  }) => request<{ guild: GuildSummary }>("/api/guilds", body("POST", b)).then((r) => r.guild),
  structure: (id: string) => request<{ structure: Structure }>(`${g(id)}/structure`).then((r) => r.structure),
  patch: (id: string, b: { name?: string; rules?: string }) => request<{ ok: true }>(g(id), body("PATCH", b)),
  leave: (id: string) => request<{ ok: true }>(`${g(id)}/leave`, { method: "POST" }),
  transfer: (id: string, userId: string) => request<{ ok: true }>(`${g(id)}/owner`, body("POST", { userId })),

  members: (id: string) => request<{ members: MemberEntry[]; users: MemberUser[] }>(`${g(id)}/members`),
  /** Self always; others need manageRoles and rank. 409 code "nickname_taken", 429 when rate limited. */
  setNickname: (id: string, userId: string, nickname: string | null) =>
    request<{ nickname: string | null }>(`${g(id)}/members/${userId}/nickname`, body("PATCH", { nickname })),
  /** `rotationNeeded` tells the actor's client to rotate the keys of every channel the person could see. */
  kick: (id: string, userId: string, reason?: string) =>
    request<{ rotationNeeded: boolean }>(`${g(id)}/members/${userId}`, {
      method: "DELETE",
      ...(reason ? { body: { reason } } : {}),
    }),
  setRole: (id: string, userId: string, roleId: string, add: boolean) =>
    request<{ ok: true }>(`${g(id)}/members/${userId}/roles/${roleId}`, body("PUT", { add })),
  ban: (id: string, b: BanRequest) => request<BanResult>(`${g(id)}/bans`, body("POST", b)),
  unban: (id: string, userId: string) => request<{ ok: true }>(`${g(id)}/bans/${userId}`, { method: "DELETE" }),
  bans: (id: string) => request<{ bans: BanEntry[] }>(`${g(id)}/bans`).then((r) => r.bans),
  timeout: (id: string, userId: string, b: { minutes: number; reason?: string }) =>
    request<TimeoutResult>(`${g(id)}/members/${userId}/timeout`, body("POST", b)),
  untimeout: (id: string, userId: string) =>
    request<{ userId: string }>(`${g(id)}/members/${userId}/timeout`, { method: "DELETE" }),
  audit: (id: string, q: { before?: number | null; actor?: string; action?: AuditAction | "" } = {}) => {
    const p = new URLSearchParams();
    if (q.before) p.set("before", String(q.before));
    if (q.actor) p.set("actor", q.actor);
    if (q.action) p.set("action", q.action);
    const qs = p.toString();
    return request<AuditPage>(`${g(id)}/audit${qs ? `?${qs}` : ""}`);
  },
  reports: (id: string, status: ReportStatus | "all" = "open", before?: number | null, limit?: number) =>
    request<{ reports: Report[]; open: number; next: number | null }>(
      `${g(id)}/reports?status=${status}${before ? `&before=${before}` : ""}${limit ? `&limit=${limit}` : ""}`,
    ),
  report: (id: string, channelId: string, messageId: number, b: ReportRequest) =>
    request<{ id: number }>(`${g(id)}/channels/${channelId}/messages/${messageId}/report`, body("POST", b)),
  handleReport: (id: string, reportId: number, b: HandleReportRequest) =>
    request<{ ok: true; open: number }>(`${g(id)}/reports/${reportId}`, body("POST", b)),
  bulkDelete: (id: string, channelId: string, ids: number[], reason?: string) =>
    request<BulkDeleteResult>(
      `${g(id)}/channels/${channelId}/messages/bulk-delete`,
      body("POST", { ids, ...(reason ? { reason } : {}) }),
    ),

  inviteState: (id: string) => request<InviteList>(`${g(id)}/invites`),
  invites: (id: string) => guildApi.inviteState(id).then((r) => r.invites),
  /** Needs manageInvites. Returns how many were removed. */
  revokeAllInvites: (id: string) => request<{ revoked: number }>(`${g(id)}/invites/revoke-all`, { method: "POST" }),
  pauseInvites: (id: string, paused: boolean) =>
    request<{ paused: boolean }>(`${g(id)}/invites/pause`, body("PUT", { paused })),
  /** Needs manageServer. The rules are plaintext config that every member's client reads. */
  setAutomod: (id: string, cfg: AutomodConfig) =>
    request<{ automod: AutomodConfig }>(`${g(id)}/automod`, body("PUT", cfg)).then((r) => r.automod),
  setServerSettings: (id: string, b: { defaultNotifyLevel?: NotifyLevel; auditRetentionDays?: number }) =>
    request<{ settings: ServerSettings }>(`${g(id)}/settings`, body("PATCH", b)).then((r) => r.settings),
  webhooks: (id: string) => request<{ webhooks: WebhookRow[] }>(`${g(id)}/webhooks`).then((r) => r.webhooks),
  createWebhook: (id: string, b: { channelId: string; name: string; avatarColor?: string }) =>
    request<{ webhook: WebhookRow; token: string; path: string }>(`${g(id)}/webhooks`, body("POST", b)),
  rotateWebhook: (id: string, hookId: string) =>
    request<{ token: string; path: string }>(`${g(id)}/webhooks/${hookId}/rotate`, { method: "POST" }),
  deleteWebhook: (id: string, hookId: string) =>
    request<{ ok: true }>(`${g(id)}/webhooks/${hookId}`, { method: "DELETE" }),
  bots: (id: string) => request<{ bots: BotRow[] }>(`${g(id)}/bots`).then((r) => r.bots),
  createBot: (id: string, b: { name: string; scopes: BotScope[]; avatarColor?: string }) =>
    request<{ bot: BotRow; token: string }>(`${g(id)}/bots`, body("POST", b)),
  rotateBot: (id: string, botId: string) =>
    request<{ token: string }>(`${g(id)}/bots/${botId}/rotate`, { method: "POST" }),
  deleteBot: (id: string, botId: string) => request<{ ok: true }>(`${g(id)}/bots/${botId}`, { method: "DELETE" }),
  createInvite: (id: string, b: { maxUses?: number; expiresInHours?: number }) =>
    request<{ invite: { code: string; expiresAt: number; maxUses: number } }>(`${g(id)}/invites`, body("POST", b)).then(
      (r) => r.invite,
    ),
  revokeInvite: (id: string, code: string) => request<{ ok: true }>(`${g(id)}/invites/${code}`, { method: "DELETE" }),
  preview: (code: string) => request<{ invite: InvitePreviewInfo }>(`/api/guilds/invite/${code}`).then((r) => r.invite),
  join: (code: string) =>
    request<{ guildId: string }>(`/api/guilds/invite/${code}/join`, body("POST", { accept: true })),

  createRole: (id: string, b: { name: string; color?: string | null; perms: number }) =>
    request<{ role: Structure["roles"][number] }>(`${g(id)}/roles`, body("POST", b)).then((r) => r.role),
  editRole: (
    id: string,
    roleId: string,
    b: { name?: string; color?: string | null; perms?: number; position?: number },
  ) => request<{ ok: true; rotationNeeded?: boolean }>(`${g(id)}/roles/${roleId}`, body("PATCH", b)),
  deleteRole: (id: string, roleId: string) =>
    request<{ ok: true; rotationNeeded?: boolean }>(`${g(id)}/roles/${roleId}`, { method: "DELETE" }),
  createCategory: (id: string, name: string) =>
    request<{ category: Structure["categories"][number] }>(`${g(id)}/categories`, body("POST", { name })).then(
      (r) => r.category,
    ),

  createChannel: (
    id: string,
    b: {
      id: string;
      name: string;
      type: string;
      categoryId?: string | null;
      topic?: string;
      isPrivate?: boolean;
      seals: SealBody[];
      keyCheck?: string;
    },
  ) => request<{ channel: ChannelInfo }>(`${g(id)}/channels`, body("POST", b)).then((r) => r.channel),
  editChannel: (id: string, channelId: string, b: Record<string, unknown>) =>
    request<{ ok: true }>(`${g(id)}/channels/${channelId}`, body("PATCH", b)),
  deleteChannel: (id: string, channelId: string) =>
    request<{ ok: true }>(`${g(id)}/channels/${channelId}`, { method: "DELETE" }),
  overrides: (id: string, channelId: string) =>
    request<{ overrides: { kind: "role" | "user"; target: string; allow: number; deny: number }[] }>(
      `${g(id)}/channels/${channelId}/overrides`,
    ).then((r) => r.overrides),
  setOverride: (
    id: string,
    channelId: string,
    b: { kind: "role" | "user"; target: string; allow?: number; deny?: number; clear?: boolean },
  ) => request<unknown>(`${g(id)}/channels/${channelId}/overrides`, body("PUT", b)),

  messages: (id: string, channelId: string, before?: number | null) =>
    request<{ messages: GuildMessage[] }>(
      `${g(id)}/channels/${channelId}/messages${before ? `?before=${before}` : ""}`,
    ).then((r) => r.messages),
  send: (
    id: string,
    channelId: string,
    b: {
      body: string;
      epoch: number;
      clientId: string;
      replyTo?: number | null;
      mentions?: MessageMentions;
      ttl?: number;
    },
  ) =>
    request<{ message: GuildMessage }>(`${g(id)}/channels/${channelId}/messages`, body("POST", b)).then(
      (r) => r.message,
    ),
  edit: (id: string, channelId: string, messageId: number, b: { body: string; epoch: number }) =>
    request<{ message: GuildMessage }>(`${g(id)}/channels/${channelId}/messages/${messageId}`, body("PATCH", b)).then(
      (r) => r.message,
    ),
  remove: (id: string, channelId: string, messageId: number, reason?: string) =>
    request<{ ok: true }>(`${g(id)}/channels/${channelId}/messages/${messageId}`, {
      method: "DELETE",
      ...(reason ? { body: { reason } } : {}),
    }),
  react: (id: string, channelId: string, messageId: number, emoji: string) =>
    request<{ reactions: GuildMessage["reactions"] }>(
      `${g(id)}/channels/${channelId}/messages/${messageId}/reactions`,
      body("POST", { emoji }),
    ).then((r) => r.reactions),
  pin: (id: string, channelId: string, messageId: number) =>
    request<{ ok: true }>(`${g(id)}/channels/${channelId}/pins/${messageId}`, { method: "POST" }),
  unpin: (id: string, channelId: string, messageId: number) =>
    request<{ ok: true }>(`${g(id)}/channels/${channelId}/pins/${messageId}`, { method: "DELETE" }),
  listPins: (id: string, channelId: string) =>
    request<{ messages: GuildMessage[] }>(`${g(id)}/channels/${channelId}/pins`).then((r) => r.messages),
  markRead: (id: string, channelId: string, messageId: number) =>
    request<{ lastReadId: number }>(`${g(id)}/channels/${channelId}/read`, body("POST", { messageId })),

  // key plumbing, used by the Keyring
  keys: (id: string, channelId: string) =>
    request<{ epoch: number; keys: SealRow[] }>(`${g(id)}/channels/${channelId}/keys`),
  keyless: (id: string, channelId: string) => request<{ users: string[] }>(`${g(id)}/channels/${channelId}/keyless`),
  viewers: (id: string, channelId: string) => request<{ users: string[] }>(`${g(id)}/channels/${channelId}/viewers`),
  putKeys: (id: string, channelId: string, epoch: number, seals: SealBody[], keyCheck?: string) =>
    request<{ inserted: number }>(
      `${g(id)}/channels/${channelId}/keys`,
      body("POST", { epoch, seals, ...(keyCheck ? { keyCheck } : {}) }),
    ),
  rotate: (id: string, channelId: string, expectedEpoch: number, seals: SealBody[], keyCheck?: string) =>
    request<{ epoch: number }>(
      `${g(id)}/channels/${channelId}/rotate`,
      body("POST", { expectedEpoch, seals, ...(keyCheck ? { keyCheck } : {}) }),
    ),
  /** My seal from `uploader` failed its key check: drop it and ask for a fresh one (`seal-wanted` goes to the viewers). */
  rejectSeal: (id: string, channelId: string, b: { epoch: number; uploader: string }) =>
    request<{ ok: true }>(`${g(id)}/channels/${channelId}/keys/reject`, body("POST", b)),

  // voice (Cloudflare Realtime SFU behind the Worker)
  voiceJoin: (id: string, channelId: string) =>
    request<VoiceJoinResult>(`${g(id)}/voice/join`, body("POST", { channelId })),
  voiceLeave: (id: string) => request<{ ok: true }>(`${g(id)}/voice/leave`, { method: "POST" }),
  voiceState: (id: string) =>
    request<{ channels: VoiceChannels; maxParticipants: number; egress?: Egress }>(`${g(id)}/voice/state`),
  voiceTracks: (
    id: string,
    b: { op: "new" | "renegotiate" | "close"; channelId: string; sessionId: string; token: string; body: unknown },
  ) => request<SfuResponse>(`${g(id)}/voice/tracks`, body("POST", b)),
  voiceModerate: (id: string, userId: string, b: { srvMuted?: boolean; srvDeafened?: boolean; moveTo?: string }) =>
    request<{ participant: Participant | null }>(`${g(id)}/voice/members/${userId}`, body("PATCH", b)),
} satisfies Record<string, unknown>;

export const keyringApi: KeyringApi = {
  keys: guildApi.keys,
  members: guildApi.members,
  keyless: guildApi.keyless,
  viewers: guildApi.viewers,
  putKeys: guildApi.putKeys,
  rotate: guildApi.rotate,
  reject: guildApi.rejectSeal,
};
