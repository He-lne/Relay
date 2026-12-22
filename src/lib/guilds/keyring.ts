import { fromB64url } from "../../../shared/crypto/bytes";
import {
  decryptMessage,
  keyCheck,
  encryptMessage,
  newEpochKey,
  openEpochKey,
  sealEpochKey,
  signSeal,
  verifySeal,
} from "../../../shared/crypto/channelKeys";
import type { SessionIdentity } from "../../../shared/crypto/keys";
import type { GuildMessage, MemberEntry, MemberUser, SealRow } from "../../../shared/types/guilds";
import { isIntegrationAuthor } from "../../../shared/bots";
import { trust } from "./pins";

/** The parts of the server API the keyring needs (so tests can stand in for it). */
export interface KeyringApi {
  keys(guildId: string, channelId: string): Promise<{ epoch: number; keys: SealRow[] }>;
  members(guildId: string): Promise<{ members: MemberEntry[]; users: MemberUser[] }>;
  keyless(guildId: string, channelId: string): Promise<{ users: string[] }>;
  viewers(guildId: string, channelId: string): Promise<{ users: string[] }>;
  putKeys(
    guildId: string,
    channelId: string,
    epoch: number,
    seals: SealBody[],
    keyCheck?: string,
  ): Promise<{ inserted: number }>;
  rotate(
    guildId: string,
    channelId: string,
    expectedEpoch: number,
    seals: SealBody[],
    keyCheck?: string,
  ): Promise<{ epoch: number }>;
  /** Tells the server a seal sent to me failed its key check (drops it and asks someone to seal again). Optional so old fakes still fit. */
  reject?(guildId: string, channelId: string, b: { epoch: number; uploader: string }): Promise<unknown>;
}
export interface SealBody {
  recipient: string;
  sealed: string;
  sig: string;
}

/**
 * Holds the channel keys this person can open, in memory only, and does everything key related for one guild:
 * unseal and verify, encrypt and decrypt messages, seal the current key for newcomers, rotate on removal.
 */
export class Keyring {
  private keys = new Map<string, Uint8Array>();
  private current = new Map<string, number>();
  private users = new Map<string, MemberUser>();
  /** Seals that failed the key check on this device (channel:epoch:uploader), so they are not reported twice. */
  readonly poisoned = new Set<string>();

  constructor(
    readonly guildId: string,
    private me: { userId: string; identity: SessionIdentity },
    private api: KeyringApi,
  ) {}

  async refreshMembers(): Promise<MemberUser[]> {
    const { users } = await this.api.members(this.guildId);
    this.users = new Map(users.map((u) => [u.id, u]));
    return users;
  }

  /** Fetches and opens every key sealed to me for this channel. Seals whose signature does not check out are ignored. */
  async load(channelId: string): Promise<number> {
    if (!this.users.size) await this.refreshMembers();
    const { epoch, keys } = await this.api.keys(this.guildId, channelId);
    this.current.set(channelId, epoch);
    const myPub = fromB64url(this.me.identity.x25519Public);
    for (const row of keys) {
      if (this.keys.has(this.slot(channelId, row.epoch))) continue;
      if (this.poisoned.has(`${channelId}:${row.epoch}:${row.uploader}`)) continue;
      const uploader = this.users.get(row.uploader);
      if (!uploader) continue;
      let pinned;
      try {
        pinned = trust(uploader);
      } catch {
        continue; // a changed key: do not trust what they sealed until the change is accepted
      }
      const ctx = {
        guildId: this.guildId,
        channelId,
        epoch: row.epoch,
        recipientId: this.me.userId,
        sealed: row.sealed,
      };
      if (!(await verifySeal(fromB64url(pinned.ed25519), row.sig, ctx))) continue;
      try {
        const key = await openEpochKey(
          row.sealed,
          { guildId: this.guildId, channelId, epoch: row.epoch, recipientId: this.me.userId, recipientPub: myPub },
          this.me.identity.x25519Private,
        );
        // A seal the creator's check does not match is garbage (or hostile): never install it, ask for a fresh one.
        if (row.keyCheck && row.keyCheck !== (await keyCheck(key, channelId, row.epoch))) {
          this.poisoned.add(`${channelId}:${row.epoch}:${row.uploader}`);
          await this.api
            .reject?.(this.guildId, channelId, { epoch: row.epoch, uploader: row.uploader })
            .catch(() => {});
          continue;
        }
        this.keys.set(this.slot(channelId, row.epoch), key);
      } catch {
        /* sealed to some other key */
      }
    }
    return epoch;
  }

  hasCurrentKey(channelId: string): boolean {
    const e = this.current.get(channelId);
    return e !== undefined && this.keys.has(this.slot(channelId, e));
  }

  /** The key attachments are sealed with (the current epoch's), or throws while we wait for it. */
  currentKey(channelId: string): { epoch: number; key: Uint8Array } {
    const epoch = this.current.get(channelId);
    const key = epoch === undefined ? undefined : this.keys.get(this.slot(channelId, epoch));
    if (epoch === undefined || !key) throw new Error("Waiting for the channel key.");
    return { epoch, key };
  }

  /** The key of one epoch, or undefined when this person never received it. */
  keyAt(channelId: string, epoch: number): Uint8Array | undefined {
    return this.keys.get(this.slot(channelId, epoch));
  }

  currentEpoch(channelId: string): number | undefined {
    return this.current.get(channelId);
  }

  async encrypt(
    channelId: string,
    text: string,
    kind = "text",
    /** Edits reuse the message's original clientId, because it is bound into the ciphertext. */
    reuseClientId?: string,
  ): Promise<{ body: string; epoch: number; clientId: string }> {
    const { epoch, key } = this.currentKey(channelId);
    const clientId = reuseClientId ?? crypto.randomUUID();
    const body = await encryptMessage(key, text, {
      guildId: this.guildId,
      channelId,
      epoch,
      authorId: this.me.userId,
      kind,
      clientId,
    });
    return { body, epoch, clientId };
  }

  /** The text, or null when this person holds no key for the message's epoch (joined later, or waiting for keys). */
  async decrypt(
    channelId: string,
    m: Pick<GuildMessage, "body" | "epoch" | "authorId" | "clientId">,
    kind = "text",
  ): Promise<string | null> {
    // Webhook and bot posts are plaintext by design (epoch 0, synthetic author): nothing to decrypt, and the UI marks them.
    if (m.epoch === 0) return isIntegrationAuthor(m.authorId) ? m.body : null;
    const key = this.keys.get(this.slot(channelId, m.epoch));
    if (!key) return null;
    try {
      return await decryptMessage(key, m.body, {
        guildId: this.guildId,
        channelId,
        epoch: m.epoch,
        authorId: m.authorId,
        kind,
        clientId: m.clientId,
      });
    } catch {
      return null;
    }
  }

  /** Seals the current key for everyone who can see the channel but has none. Returns how many were sealed. */
  async shareWithKeyless(channelId: string): Promise<number> {
    const epoch = this.current.get(channelId);
    const key = epoch === undefined ? undefined : this.keys.get(this.slot(channelId, epoch));
    if (epoch === undefined || !key) return 0;
    const { users } = await this.api.keyless(this.guildId, channelId);
    if (!users.length) return 0;
    await this.refreshMembers();
    const seals: SealBody[] = [];
    for (const id of users) {
      const u = this.users.get(id);
      if (!u) continue;
      try {
        seals.push(await this.sealTo(channelId, epoch, key, u));
      } catch {
        /* key changed or missing: skipped until accepted */
      }
    }
    if (!seals.length) return 0;
    return (await this.api.putKeys(this.guildId, channelId, epoch, seals, await keyCheck(key, channelId, epoch)))
      .inserted;
  }

  /** New epoch for everyone who can see the channel now (after a removal, a ban, or a permission change). */
  async rotate(channelId: string): Promise<number> {
    const epoch = this.current.get(channelId);
    if (epoch === undefined) throw new Error("Open the channel first.");
    const [{ users: ids }] = await Promise.all([this.api.viewers(this.guildId, channelId), this.refreshMembers()]);
    const next = newEpochKey();
    const seals: SealBody[] = [];
    for (const id of ids) {
      const u = this.users.get(id);
      if (!u) throw new Error("A member's keys are missing.");
      seals.push(await this.sealTo(channelId, epoch + 1, next, u));
    }
    const res = await this.api.rotate(
      this.guildId,
      channelId,
      epoch,
      seals,
      await keyCheck(next, channelId, epoch + 1),
    );
    this.keys.set(this.slot(channelId, res.epoch), next);
    this.current.set(channelId, res.epoch);
    return res.epoch;
  }

  /** A brand-new channel: its id, a first key, and that key sealed (and signed) for everyone who will see it. */
  async newChannelKey(channelId: string, recipients: MemberUser[]): Promise<{ seals: SealBody[]; keyCheck: string }> {
    const key = newEpochKey();
    const seals: SealBody[] = [];
    for (const u of recipients) seals.push(await this.sealTo(channelId, 1, key, u));
    this.keys.set(this.slot(channelId, 1), key);
    this.current.set(channelId, 1);
    return { seals, keyCheck: await keyCheck(key, channelId, 1) };
  }

  /** Decrypts a stored ciphertext row (a report snapshot): loads this channel's keys first if none are held for its epoch. */
  async decryptSnapshot(
    channelId: string,
    m: Pick<GuildMessage, "body" | "epoch" | "authorId" | "clientId">,
  ): Promise<string | null> {
    if (!this.keys.has(this.slot(channelId, m.epoch))) await this.load(channelId).catch(() => {});
    return this.decrypt(channelId, m);
  }

  private async sealTo(channelId: string, epoch: number, key: Uint8Array, user: MemberUser): Promise<SealBody> {
    const pinned = user.id === this.me.userId ? { x25519: this.me.identity.x25519Public } : trust(user);
    const sealed = await sealEpochKey(key, {
      guildId: this.guildId,
      channelId,
      epoch,
      recipientId: user.id,
      recipientPub: fromB64url(pinned.x25519),
    });
    const sig = await signSeal(this.me.identity.ed25519Private, {
      guildId: this.guildId,
      channelId,
      epoch,
      recipientId: user.id,
      sealed,
    });
    return { recipient: user.id, sealed, sig };
  }

  private slot = (channelId: string, epoch: number) => `${channelId}:${epoch}`;
}
