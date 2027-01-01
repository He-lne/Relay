import { lobby, type Env } from "./env";
import type { Message, MessageKind } from "../shared/types";

type MailEnv = Env & {
  BREVO_API_KEY?: string;
  MAIL_DOMAIN?: string;
  MAIL_FROM?: string;
};

export interface InboundEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream;
  readonly headers?: Headers;
  setReject(reason: string): void;
}

interface MailAttachment {
  name: string;
  mime: string;
  base64: string;
}

interface RawAttachment {
  name: string;
  mime: string;
  bytes: Uint8Array;
}

interface ParsedPart {
  headers: Record<string, string>;
  body: string;
  children?: ParsedPart[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmail(s: string): boolean {
  return EMAIL_RE.test(s.trim());
}

function newId(): string {
  return crypto.randomUUID();
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function sanitizeMailLocalPart(input: string): string {
  const s = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 64);
  return s || "relay";
}

function virtualUsernameFor(email: string): string {
  const cleaned = email
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "_")
    .slice(0, 48);
  return `mail_${cleaned}`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function sendBrevoEmail(
  apiKey: string,
  fromEmail: string,
  fromName: string,
  toEmail: string,
  replyTo: string,
  messageId: string,
  text: string,
  attachment?: MailAttachment,
): Promise<Response> {
  const payload: Record<string, unknown> = {
    sender: { email: fromEmail, name: fromName },
    to: [{ email: toEmail }],
    replyTo: { email: replyTo },
    subject: "Relay chat",
    textContent: text || "(attachment)",
    headers: {
      "Message-ID": messageId,
      "Reply-To": replyTo,
    },
  };

  if (attachment) {
    payload.attachment = [
      {
        name: attachment.name,
        content: attachment.base64,
      },
    ];
  }

  return fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": apiKey,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
}

export async function startMailChat(
  env: Env,
  ownerUserId: string,
  rawEmail: string,
): Promise<{ roomId: string; email: string; token: string; virtualUserId: string }> {
  const email = rawEmail.trim().toLowerCase();
  if (!isEmail(email)) throw new Error("Invalid email address.");

  const db = env.DB;

  const existing = await db
    .prepare(
      `SELECT room_id, token, virtual_user_id
         FROM mail_contacts
        WHERE owner_user_id = ?1
          AND lower(peer_email) = ?2
        LIMIT 1`,
    )
    .bind(ownerUserId, email)
    .first<{ room_id: string; token: string; virtual_user_id: string }>();

  if (existing) {
    return {
      roomId: existing.room_id,
      email,
      token: existing.token,
      virtualUserId: existing.virtual_user_id,
    };
  }

  const username = virtualUsernameFor(email);
  let virtualUserId: string | undefined;

  const existingUser = await db
    .prepare(`SELECT id FROM users WHERE lower(username) = ?1 LIMIT 1`)
    .bind(username.toLowerCase())
    .first<{ id: string }>();

  const now = Date.now();

  if (existingUser) {
    virtualUserId = existingUser.id;
  } else {
    virtualUserId = newId();
    await db
      .prepare(
        `INSERT INTO users (id, username, display_name, created_at)
         VALUES (?1, ?2, ?3, ?4)`,
      )
      .bind(virtualUserId, username, email, now)
      .run();
  }

  const dmKey = [ownerUserId, virtualUserId].sort().join(":");

  let roomId: string | undefined;
  const existingRoom = await db
    .prepare(`SELECT id FROM rooms WHERE dm_key = ?1 LIMIT 1`)
    .bind(dmKey)
    .first<{ id: string }>();

  if (existingRoom) {
    roomId = existingRoom.id;
  } else {
    roomId = newId();
    await db
      .prepare(
        `INSERT INTO rooms (id, type, name, dm_key, created_at, created_by, status)
         VALUES (?1, 'dm', NULL, ?2, ?3, ?4, 'accepted')`,
      )
      .bind(roomId, dmKey, now, ownerUserId)
      .run();
  }

  await db
    .prepare(
      `INSERT OR IGNORE INTO room_members (room_id, user_id, joined_at)
       VALUES (?1, ?2, ?3)`,
    )
    .bind(roomId, ownerUserId, now)
    .run();

  await db
    .prepare(
      `INSERT OR IGNORE INTO room_members (room_id, user_id, joined_at)
       VALUES (?1, ?2, ?3)`,
    )
    .bind(roomId, virtualUserId, now)
    .run();

  const token = newToken();

  await db
    .prepare(
      `INSERT OR REPLACE INTO mail_contacts
        (room_id, owner_user_id, peer_email, virtual_user_id, token, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    )
    .bind(roomId, ownerUserId, email, virtualUserId, token, now)
    .run();

  try {
    await lobby(env).notify([ownerUserId], {
      type: "activity",
      roomId,
      fromUserId: ownerUserId,
      fromName: email,
      lastMessage: { preview: `📧 ${email}`, createdAt: now, userId: ownerUserId },
    });
  } catch (err) {
    console.error("lobby notify failed", err instanceof Error ? err.name : "error");
  }

  return { roomId, email, token, virtualUserId };
}

export async function sendMailForRoom(
  env: Env,
  roomId: string,
  text: string,
  senderUserId?: string,
  attachment?: MailAttachment,
): Promise<boolean> {
  const e = env as MailEnv;
  const rawKey = e.BREVO_API_KEY;
  if (!rawKey) return false;
  const apiKey: string = rawKey;

  const contact = await env.DB.prepare(
    `SELECT mc.peer_email,
            mc.token,
            mc.owner_user_id,
            u.username,
            u.display_name
       FROM mail_contacts mc
       JOIN users u ON u.id = mc.owner_user_id
      WHERE mc.room_id = ?1
      LIMIT 1`,
  )
    .bind(roomId)
    .first<{
      peer_email: string;
      token: string;
      owner_user_id: string;
      username: string;
      display_name: string | null;
    }>();

  if (!contact) return false;
  if (senderUserId && contact.owner_user_id !== senderUserId) return false;

  const peerEmail: string = contact.peer_email;
  const token: string = contact.token;
  const username: string = contact.username || "relay";
  const displayName: string = (contact.display_name || username || "Relay").trim() || "Relay";
  const domain: string = (e.MAIL_DOMAIN || "hchat.cc.cd").trim();
  const fallbackFrom: string = (e.MAIL_FROM || `relay@${domain}`).trim();
  const local = sanitizeMailLocalPart(username);
  const fromEmail: string = `${local}@${domain}`;
  const replyTo: string = `r-${token}@${domain}`;

  const outboundMessageId = `<${crypto.randomUUID()}@${domain}>`;
  const now = Date.now();

  await env.DB.prepare(
    `INSERT OR REPLACE INTO mail_messages (message_id, room_id, created_at)
     VALUES (?1, ?2, ?3)`,
  )
    .bind(outboundMessageId, roomId, now)
    .run();

  let res = await sendBrevoEmail(
    apiKey,
    fromEmail,
    displayName,
    peerEmail,
    replyTo,
    outboundMessageId,
    text,
    attachment,
  );

  if (!res.ok && fromEmail.toLowerCase() !== fallbackFrom.toLowerCase()) {
    res = await sendBrevoEmail(
      apiKey,
      fallbackFrom,
      displayName,
      peerEmail,
      replyTo,
      outboundMessageId,
      text,
      attachment,
    );
  }

  if (!res.ok) {
    console.error("Brevo send failed", res.status);
    return false;
  }

  return true;
}

function extractEmail(value: string): string {
  const m = value.match(/<([^>]+)>/);
  return (m ? m[1] : value).trim().toLowerCase();
}

function extractIds(value: string | null | undefined): string[] {
  if (!value) return [];
  const out: string[] = [];
  const re = /<([^>]+)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value))) out.push(`<${m[1]}>`);
  if (!out.length && value.trim()) out.push(value.trim());
  return out;
}

function parseHeaderBlock(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  const unfolded = block.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx > 0) {
      const k = line.slice(0, idx).trim().toLowerCase();
      const v = line.slice(idx + 1).trim();
      out[k] = v;
    }
  }
  return out;
}

function splitByBoundary(body: string, boundary: string): string[] {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const marker = `--${boundary}`;
  const parts: string[] = [];
  let current: string[] = [];
  let inPart = false;

  for (const line of lines) {
    if (line === marker || line === `${marker}--` || line.startsWith(`${marker} `)) {
      if (inPart && current.length) parts.push(current.join("\n"));
      current = [];
      if (line === `${marker}--`) {
        inPart = false;
        break;
      }
      inPart = true;
    } else if (inPart) {
      current.push(line);
    }
  }

  if (inPart && current.length) parts.push(current.join("\n"));
  return parts;
}

function parseMime(raw: string, inheritedContentType = ""): ParsedPart {
  const normalized = raw.replace(/\r\n/g, "\n");
  const idx = normalized.indexOf("\n\n");
  const headerBlock = idx >= 0 ? normalized.slice(0, idx) : "";
  const body = idx >= 0 ? normalized.slice(idx + 2) : normalized;
  const headers = parseHeaderBlock(headerBlock);
  const ct = headers["content-type"] || inheritedContentType;
  const bm = ct.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);

  if (/^multipart\//i.test(ct) && bm) {
    const boundary = bm[1] || bm[2];
    const parts = splitByBoundary(body, boundary);
    return {
      headers,
      body: "",
      children: parts.map((p) => parseMime(p)),
    };
  }

  return { headers, body };
}

function getCharset(contentType: string | undefined): string {
  const m = contentType?.match(/charset=["']?([^;"'\s]+)/i);
  return m?.[1] || "utf-8";
}

function decodeBody(body: string, encoding: string | undefined): Uint8Array {
  const enc = (encoding || "").toLowerCase().trim();

  if (enc === "base64") {
    const cleaned = body.replace(/[^A-Za-z0-9+/=]/g, "");
    const bin = atob(cleaned);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  if (enc === "quoted-printable") {
    const s = body.replace(/=\r?\n/g, "");
    const bytes: number[] = [];
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
        bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        bytes.push(s.charCodeAt(i));
      }
    }
    return new Uint8Array(bytes);
  }

  return new TextEncoder().encode(body);
}

function decodeBytes(bytes: Uint8Array, charset: string): string {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function extractFilename(headers: Record<string, string>): string {
  const cd = headers["content-disposition"] || "";
  const ct = headers["content-type"] || "";
  const nameStar = cd.match(/filename\*=([^;]+)/i);
  if (nameStar) {
    try {
      const v = decodeURIComponent(nameStar[1].replace(/^[^']*'[^']*'/, ""));
      if (v) return v;
    } catch {
      // ignore
    }
  }
  const cdName = cd.match(/filename="?([^";]+)"?/i);
  if (cdName?.[1]) return cdName[1].trim();
  const ctName = ct.match(/name="?([^";]+)"?/i);
  if (ctName?.[1]) return ctName[1].trim();
  return "";
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"');
}

function cleanReplyText(text: string): string {
  let t = text.replace(/\r\n/g, "\n").replace(/\u200b/g, "").trim();

  const quotePatterns = [
    /\nOn .+ wrote:\s*\n/i,
    /\n.+ 写道：\s*\n/,
    /\n-{2,}\s*Original Message\s*-{2,}/i,
    /\nFrom: .+\nSent: /i,
  ];

  for (const re of quotePatterns) {
    const m = t.search(re);
    if (m > 0) t = t.slice(0, m).trim();
  }

  const lines = t.split("\n");
  const nonQuoted = lines.filter((l) => !/^\s*>/.test(l));
  const candidate = nonQuoted.join("\n").trim();
  if (candidate) t = candidate;

  t = t
    .replace(/^--[A-Za-z0-9_-]+$/gm, "")
    .replace(/^(Content-Type|Content-Transfer-Encoding|Content-Disposition):.*$/gim, "")
    .trim();

  return t.slice(0, 4000);
}

function extractFromPart(part: ParsedPart): { text: string; html: string; attachments: RawAttachment[] } {
  if (part.children) {
    let text = "";
    let html = "";
    const attachments: RawAttachment[] = [];

    for (const child of part.children) {
      const res = extractFromPart(child);
      if (res.text && !text) text = res.text;
      if (res.html && !html) html = res.html;
      attachments.push(...res.attachments);
    }

    return { text, html, attachments };
  }

  const ct = (part.headers["content-type"] || "text/plain").toLowerCase();
  const cte = part.headers["content-transfer-encoding"];
  const disp = part.headers["content-disposition"] || "";
  const filename = extractFilename(part.headers);
  const bytes = decodeBody(part.body, cte);
  const charset = getCharset(part.headers["content-type"]);
  const mime = ct.split(";")[0].trim() || "application/octet-stream";

  const isAttachment = /attachment/i.test(disp) || (!!filename && !/^text\//i.test(mime));

  if (isAttachment) {
    return {
      text: "",
      html: "",
      attachments: [{ name: filename || "attachment", mime, bytes }],
    };
  }

  if (ct.startsWith("text/plain")) {
    return { text: decodeBytes(bytes, charset), html: "", attachments: [] };
  }

  if (ct.startsWith("text/html")) {
    return { text: "", html: decodeBytes(bytes, charset), attachments: [] };
  }

  if (bytes.byteLength > 0) {
    return {
      text: "",
      html: "",
      attachments: [{ name: filename || "attachment", mime, bytes }],
    };
  }

  return { text: "", html: "", attachments: [] };
}

function parseRawEmail(raw: string): ParsedPart {
  let normalized = raw.replace(/\r\n/g, "\n");
  const sep = normalized.indexOf("\n\n");

  if (sep < 0 && normalized.trimStart().startsWith("--")) {
    const m = normalized.match(/^--([^\n]+)/m);
    if (m) {
      normalized = `Content-Type: multipart/mixed; boundary="${m[1]}"\n\n${normalized}`;
    }
  }

  return parseMime(normalized);
}

function extractReadableEmail(raw: string): { text: string; attachments: RawAttachment[] } {
  const parsed = parseRawEmail(raw);
  const extracted = extractFromPart(parsed);
  const textPart = cleanReplyText(extracted.text || "");
  const htmlPart = cleanReplyText(extracted.html ? stripHtml(extracted.html) : "");
  const text = textPart || htmlPart;
  return { text, attachments: extracted.attachments };
}

function kindForMime(mime: string): MessageKind {
  const m = mime.toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("audio/")) return "voice";
  if (m.startsWith("video/")) return "video";
  return "file";
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x2000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function handleInboundEmail(
  message: InboundEmailMessage,
  env: Env,
): Promise<void> {
  const local = message.to.split("@")[0].toLowerCase();
  const token = local.startsWith("r-") ? local.slice(2) : "";

  let roomId: string | undefined;
  let virtualUserId: string | undefined;
  let ownerUserId: string | undefined;
  let peerEmail: string | undefined;

  if (token) {
    const contact = await env.DB.prepare(
      `SELECT mc.room_id,
              mc.virtual_user_id,
              mc.peer_email,
              mc.owner_user_id
         FROM mail_contacts mc
        WHERE mc.token = ?1
        LIMIT 1`,
    )
      .bind(token)
      .first<{
        room_id: string;
        virtual_user_id: string;
        peer_email: string;
        owner_user_id: string;
      }>();

    if (contact) {
      roomId = contact.room_id;
      virtualUserId = contact.virtual_user_id;
      ownerUserId = contact.owner_user_id;
      peerEmail = contact.peer_email;
    }
  }

  if (!roomId) {
    const ids = [
      ...extractIds(message.headers?.get("in-reply-to")),
      ...extractIds(message.headers?.get("references")),
    ];

    for (const id of ids) {
      const row = await env.DB.prepare(
        `SELECT room_id FROM mail_messages WHERE message_id = ?1 LIMIT 1`,
      )
        .bind(id)
        .first<{ room_id: string }>();

      if (row?.room_id) {
        const contact = await env.DB.prepare(
          `SELECT mc.room_id,
                  mc.virtual_user_id,
                  mc.peer_email,
                  mc.owner_user_id
             FROM mail_contacts mc
            WHERE mc.room_id = ?1
            LIMIT 1`,
        )
          .bind(row.room_id)
          .first<{
            room_id: string;
            virtual_user_id: string;
            peer_email: string;
            owner_user_id: string;
          }>();

        if (contact) {
          roomId = contact.room_id;
          virtualUserId = contact.virtual_user_id;
          ownerUserId = contact.owner_user_id;
          peerEmail = contact.peer_email;
          break;
        }
      }
    }
  }

  if (!roomId || !virtualUserId || !ownerUserId || !peerEmail) {
    message.setReject("Unknown relay address.");
    return;
  }

  const from = extractEmail(message.from);
  if (from !== peerEmail.toLowerCase()) {
    message.setReject("Sender does not match this conversation.");
    return;
  }

  const raw = await new Response(message.raw).text();
  const { text, attachments } = extractReadableEmail(raw);

  if (!text && attachments.length === 0) return;

  const virtualRow = await env.DB.prepare(
    `SELECT username, display_name FROM users WHERE id = ?1 LIMIT 1`,
  )
    .bind(virtualUserId)
    .first<{ username: string; display_name: string | null }>();

  const username = virtualRow?.username || virtualUsernameFor(peerEmail);
  const displayName = virtualRow?.display_name || peerEmail;
  const now = Date.now();

  const ns = (env as unknown as { CHAT_ROOM?: DurableObjectNamespace }).CHAT_ROOM;

  async function broadcastMessage(msg: Message): Promise<void> {
    if (!ns || !roomId) return;
    try {
      const stub = ns.get(ns.idFromName(roomId)) as unknown as {
        notifyIncoming(msg: Message): Promise<void>;
      };
      await stub.notifyIncoming(msg);
    } catch (err) {
      console.error("mail notify failed", err instanceof Error ? err.name : "error");
    }
  }

  // 文本部分
  if (text) {
    const messageId = newId();
    await env.DB.prepare(
      `INSERT INTO messages (id, room_id, user_id, body, created_at, kind)
       VALUES (?1, ?2, ?3, ?4, ?5, 'text')`,
    )
      .bind(messageId, roomId, virtualUserId, text, now)
      .run();

    await broadcastMessage({
      id: messageId,
      roomId,
      userId: virtualUserId,
      username,
      displayName,
      kind: "text",
      body: text,
      mediaId: null,
      meta: null,
      replyTo: null,
      reactions: {},
      viewedBy: [],
      editedAt: null,
      deletedAt: null,
      createdAt: now,
      pinnedAt: null,
      expiresAt: null,
    });
  }

  // 邮件附件
  for (let i = 0; i < Math.min(attachments.length, 4); i++) {
    const att = attachments[i];
    if (att.bytes.byteLength > 10 * 1024 * 1024) {
      console.warn("mail attachment too large, skipped");
      continue;
    }

    const kind = kindForMime(att.mime);
    const mediaId = newId();
    const messageId = newId();
    const size = att.bytes.byteLength;
    const meta = { mime: att.mime, size, name: att.name };

    await env.DB.prepare(
      `INSERT INTO messages (id, room_id, user_id, body, created_at, kind, media_id, meta)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    )
      .bind(messageId, roomId, virtualUserId, "", now + i, kind, mediaId, JSON.stringify(meta))
      .run();

    if (ns) {
      try {
        const stub = ns.get(ns.idFromName(roomId)) as unknown as {
          putInboundMedia(
            mediaId: string,
            uploaderId: string,
            mime: string,
            bytes: Uint8Array,
            name: string | null,
          ): Promise<void>;
          notifyIncoming(msg: Message): Promise<void>;
        };
        await stub.putInboundMedia(mediaId, virtualUserId, att.mime, att.bytes, att.name);
        await stub.notifyIncoming({
          id: messageId,
          roomId,
          userId: virtualUserId,
          username,
          displayName,
          kind,
          body: "",
          mediaId,
          meta,
          replyTo: null,
          reactions: {},
          viewedBy: [],
          editedAt: null,
          deletedAt: null,
          createdAt: now + i,
          pinnedAt: null,
          expiresAt: null,
        });
      } catch (err) {
        console.error("mail attachment notify failed", err instanceof Error ? err.name : "error");
      }
    }
  }

  try {
    await lobby(env).notify([ownerUserId], {
      type: "activity",
      roomId,
      fromUserId: virtualUserId,
      fromName: displayName,
      lastMessage: { preview: text.slice(0, 120) || "📎 附件", createdAt: now, userId: virtualUserId },
    });
  } catch (err) {
    console.error("lobby notify failed", err instanceof Error ? err.name : "error");
  }
}
