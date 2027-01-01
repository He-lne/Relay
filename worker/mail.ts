import { lobby, type Env } from "./env";
import type { Message } from "../shared/types";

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

async function sendBrevoEmail(
  apiKey: string,
  fromEmail: string,
  fromName: string,
  toEmail: string,
  replyTo: string,
  messageId: string,
  text: string,
): Promise<Response> {
  return fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": apiKey,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      sender: { email: fromEmail, name: fromName },
      to: [{ email: toEmail }],
      replyTo: { email: replyTo },
      subject: "Relay chat",
      textContent: text,
      headers: {
        "Message-ID": messageId,
        "Reply-To": replyTo,
      },
    }),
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

  let res = await sendBrevoEmail(apiKey, fromEmail, displayName, peerEmail, replyTo, outboundMessageId, text);

  if (!res.ok && fromEmail.toLowerCase() !== fallbackFrom.toLowerCase()) {
    res = await sendBrevoEmail(apiKey, fallbackFrom, displayName, peerEmail, replyTo, outboundMessageId, text);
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

function decodeQuotedPrintable(input: string): string {
  const s = input.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "=" && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
      bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(ch.charCodeAt(0));
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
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

function extractReadableText(raw: string): string {
  const normalized = raw.replace(/\r\n/g, "\n");
  const sep = normalized.indexOf("\n\n");
  const headers = sep >= 0 ? normalized.slice(0, sep) : "";
  let body = sep >= 0 ? normalized.slice(sep + 2) : normalized;

  const boundaryMatch = headers.match(/boundary="?([^"\n;]+)"?/i);
  if (boundaryMatch) {
    const boundary = `--${boundaryMatch[1]}`;
    const parts = body.split(boundary);

    for (const part of parts) {
      if (/content-type:\s*text\/plain/i.test(part)) {
        body = part;
        break;
      }
    }

    if (!/content-type:\s*text\/plain/i.test(body)) {
      for (const part of parts) {
        if (/content-type:\s*text\/html/i.test(part)) {
          body = part;
          break;
        }
      }
    }
  }

  const partSep = body.indexOf("\n\n");
  let content = partSep >= 0 ? body.slice(partSep + 2) : body;

  if (/content-transfer-encoding:\s*quoted-printable/i.test(body)) {
    content = decodeQuotedPrintable(content);
  } else if (/content-transfer-encoding:\s*base64/i.test(body)) {
    try {
      const bin = atob(content.replace(/\s+/g, ""));
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      content = new TextDecoder().decode(bytes);
    } catch {
      // ignore decode errors
    }
  }

  if (/<html|<body|<div|<p/i.test(content)) {
    content = stripHtml(content);
  }

  return content.trim().slice(0, 4000);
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
  const text = extractReadableText(raw);
  if (!text) return;

  const virtualRow = await env.DB.prepare(
    `SELECT username, display_name FROM users WHERE id = ?1 LIMIT 1`,
  )
    .bind(virtualUserId)
    .first<{ username: string; display_name: string | null }>();

  const messageId = newId();
  const now = Date.now();

  await env.DB.prepare(
    `INSERT INTO messages (id, room_id, user_id, body, created_at, kind)
     VALUES (?1, ?2, ?3, ?4, ?5, 'text')`,
  )
    .bind(messageId, roomId, virtualUserId, text, now)
    .run();

  const msg: Message = {
    id: messageId,
    roomId,
    userId: virtualUserId,
    username: virtualRow?.username || virtualUsernameFor(peerEmail),
    displayName: virtualRow?.display_name || peerEmail,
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
  };

  const ns = (env as unknown as { CHAT_ROOM?: DurableObjectNamespace }).CHAT_ROOM;
  if (ns) {
    try {
      const stub = ns.get(ns.idFromName(roomId));
      await (stub as unknown as { notifyIncoming(msg: Message): Promise<void> }).notifyIncoming(msg);
    } catch (err) {
      console.error("mail notify failed", err instanceof Error ? err.name : "error");
    }
  }

  try {
    await lobby(env).notify([ownerUserId], {
      type: "activity",
      roomId,
      fromUserId: virtualUserId,
      fromName: msg.displayName,
      lastMessage: { preview: text.slice(0, 120), createdAt: now, userId: virtualUserId },
    });
  } catch (err) {
    console.error("lobby notify failed", err instanceof Error ? err.name : "error");
  }
}
