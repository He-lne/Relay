import {
  blobBytes,
  checkBlobLimits,
  emptyBlob,
  parseBlob,
  resolveAll,
  serializeBlob,
  setValue,
  type Layer,
  type Resolved,
  type Scope,
  type UserBlob,
  type Values,
} from "../../shared/settings";

const CACHE_KEY = "relay:settings:blob:v1";
const DEVICE_KEY = "relay:settings:device:v1";
const WRITE_DELAY_MS = 2000;

export interface Transport {
  get(): Promise<{ blob: string | null; version: number }>;
  put(
    blob: string,
    version: number,
  ): Promise<
    { ok: true; version: number } | { ok: false; blob: string | null; version: number } | { ok: false; tooLarge: true }
  >;
}

const httpTransport: Transport = {
  async get() {
    const res = await fetch("/api/settings");
    if (!res.ok) throw new Error(`settings ${res.status}`);
    return res.json();
  },
  async put(blob, version) {
    const res = await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blob, version }),
    });
    if (res.status === 413) return { ok: false, tooLarge: true }; // never retried
    if (res.status === 409) {
      const body = (await res.json()) as { blob: string | null; version: number };
      return { ok: false, blob: body.blob, version: body.version };
    }
    if (!res.ok) throw new Error(`settings ${res.status}`);
    return { ok: true, version: ((await res.json()) as { version: number }).version };
  },
};

export interface SettingsSnapshot {
  doc: UserBlob;
  device: Values;
  app: Values;
  version: number;
  /** true while a change waits for the 2 s timer or the network. */
  dirty: boolean;
  /** The document is over the size cap (checked before sending, or answered 413). Never retried; editing clears it. */
  tooLarge: boolean;
}

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or unavailable: settings still work for this session
  }
}

/** Keys the server document may hold are re-validated through parseBlob, so a hostile or old blob is harmless. */
export class SettingsStore {
  private state: SettingsSnapshot = {
    doc: emptyBlob(),
    device: {},
    app: {},
    version: 0,
    dirty: false,
    tooLarge: false,
  };
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private saving: Promise<void> | null = null;
  private disposed = false;

  constructor(
    private transport: Transport = httpTransport,
    private delay = WRITE_DELAY_MS,
  ) {
    this.loadLocal();
    if (typeof window !== "undefined") window.addEventListener("storage", this.onStorage);
  }

  dispose() {
    this.disposed = true;
    if (typeof window !== "undefined") window.removeEventListener("storage", this.onStorage);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // ---- reading ----

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  getSnapshot = () => this.state;

  /** Effective values for the place being looked at (server and channel are optional ids). */
  resolved(ctx: { serverId?: string; channelId?: string } = {}): Record<string, Resolved> {
    // Called for every incoming message (notify resolver) and by every settings reader: reuse the answer until state changes.
    const m = this.memo;
    if (m && m.state === this.state && m.serverId === ctx.serverId && m.channelId === ctx.channelId) return m.value;
    const value = this.resolveNow(ctx);
    this.memo = { state: this.state, serverId: ctx.serverId, channelId: ctx.channelId, value };
    return value;
  }

  private memo: {
    state: SettingsSnapshot;
    serverId?: string;
    channelId?: string;
    value: Record<string, Resolved>;
  } | null = null;

  private resolveNow(ctx: { serverId?: string; channelId?: string }): Record<string, Resolved> {
    const layers: Layer[] = [
      { scope: "app", values: this.state.app },
      { scope: "user", values: this.state.doc.user },
      { scope: "device", values: this.state.device },
    ];
    const s = ctx.serverId && this.state.doc.userServer[ctx.serverId];
    const c = ctx.channelId && this.state.doc.userChannel[ctx.channelId];
    if (s) layers.push({ scope: "userServer", values: s });
    if (c) layers.push({ scope: "userChannel", values: c });
    return resolveAll(layers);
  }

  // ---- writing ----

  /** Sets one value in one of your own scopes. Returns an error reason instead of throwing. */
  set(scope: Scope, key: string, value: unknown, id?: string): { ok: true } | { ok: false; reason: string } {
    if (scope === "device") return this.commitDevice(key, value);
    if (scope !== "user" && scope !== "userServer" && scope !== "userChannel") return { ok: false, reason: "scope" };
    const doc = structuredClone(this.state.doc);
    let target: Values;
    if (scope === "user") target = doc.user;
    else if (!id || !/^[0-9a-f-]{8,64}$/.test(id)) return { ok: false, reason: "id" };
    else target = doc[scope][id] ??= {};
    const next = setValue(target, scope, key, value, "user");
    if (!next.ok) return next;
    if (scope === "user") doc.user = next.values;
    else if (Object.keys(next.values).length) doc[scope][id!] = next.values;
    else delete doc[scope][id!];
    // Refuse a write that would push the document over the cap (never silently drop data); shrinking is always allowed.
    const text = serializeBlob(doc);
    if (!this.within(text) && blobBytes(text) > blobBytes(serializeBlob(this.state.doc)))
      return { ok: false, reason: "blob_too_large" };
    this.state = { ...this.state, doc, dirty: true, tooLarge: false };
    writeLocal(CACHE_KEY, { text, version: this.state.version, dirty: true });
    this.emit();
    this.schedule();
    return { ok: true };
  }

  /** Replaces a whole layer (used by reset and import). */
  replace(scope: "user" | "device", values: Values): void {
    if (scope === "device") {
      this.state = { ...this.state, device: values };
      writeLocal(DEVICE_KEY, values);
      this.emit();
      return;
    }
    const doc = { ...this.state.doc, user: values };
    this.state = { ...this.state, doc, dirty: true };
    writeLocal(CACHE_KEY, { text: serializeBlob(doc), version: this.state.version, dirty: true });
    this.emit();
    this.schedule();
  }

  setApp(values: Values) {
    this.state = { ...this.state, app: values };
    this.emit();
  }

  private commitDevice(key: string, value: unknown) {
    const next = setValue(this.state.device, "device", key, value, "user");
    if (!next.ok) return next;
    this.state = { ...this.state, device: next.values };
    writeLocal(DEVICE_KEY, next.values);
    this.emit();
    return { ok: true } as const;
  }

  // ---- network ----

  /** Pulls the server copy; keeps unsent local changes on top. Call after sign-in and on focus. */
  async refresh(): Promise<void> {
    const remote = await this.transport.get();
    if (remote.version < this.state.version) return;
    if (remote.version === this.state.version && !this.state.dirty) return;
    const theirs = remote.blob ? parseBlob(remote.blob) : emptyBlob();
    if (this.state.dirty) {
      // Unsent local edits go on top of what another device saved, then get sent.
      this.state = { ...this.state, doc: mergeDocs(theirs, this.state.doc), version: remote.version };
      this.emit();
      return this.flush();
    }
    const doc = theirs;
    this.state = { ...this.state, doc, version: remote.version };
    if (!this.disposed) writeLocal(CACHE_KEY, { text: serializeBlob(doc), version: remote.version, dirty: false });
    this.emit();
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.delay);
  }

  /** Sends the pending document now. On a 409 the other device's keys are merged under ours and it retries once. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.saving) return this.saving.then(() => (this.state.dirty ? this.flush() : undefined));
    if (!this.state.dirty) return;
    this.saving = this.send().finally(() => (this.saving = null));
    return this.saving;
  }

  private async send(): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const sent = this.state.doc;
      const text = serializeBlob(sent);
      if (!this.within(text)) return this.tooLarge();
      const res = await this.transport.put(text, this.state.version);
      if (!res.ok && "tooLarge" in res) return this.tooLarge();
      if (res.ok) {
        const unchanged = this.state.doc === sent;
        this.state = { ...this.state, version: res.version, dirty: !unchanged, tooLarge: false };
        if (!this.disposed)
          writeLocal(CACHE_KEY, { text: serializeBlob(this.state.doc), version: res.version, dirty: !unchanged });
        if (!unchanged) this.schedule();
        return;
      }
      const theirs = res.blob ? parseBlob(res.blob) : emptyBlob();
      const doc = mergeDocs(theirs, this.state.doc);
      this.state = { ...this.state, doc, version: res.version };
      this.emit();
    }
    this.schedule(); // two conflicts in a row: try again later
  }

  /** The size policy (shared with the server). A seam so tests can use a small cap. */
  protected within(text: string): boolean {
    return checkBlobLimits(text).ok;
  }

  /** Stop sending until the user edits again (a 413 can never succeed by retrying the same document). */
  private tooLarge() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.state = { ...this.state, tooLarge: true };
    this.emit();
  }

  /** Would this write fit? Lets the UI explain "settings full" before writing anything. */
  fits(scope: "user", key: string, value: unknown): boolean {
    const doc = structuredClone(this.state.doc);
    const next = setValue(doc.user, scope, key, value, "user");
    if (!next.ok) return false;
    doc.user = next.values;
    const text = serializeBlob(doc);
    return this.within(text) || blobBytes(text) <= blobBytes(serializeBlob(this.state.doc));
  }

  // ---- local cache + other tabs ----

  private loadLocal() {
    const device = readJson<Values>(DEVICE_KEY);
    const cached = readJson<{ text: string; version: number; dirty: boolean }>(CACHE_KEY);
    this.state = {
      ...this.state,
      device: device && typeof device === "object" ? parseDevice(device) : {},
      doc: cached ? parseBlob(cached.text) : emptyBlob(),
      version: cached?.version ?? 0,
      dirty: cached?.dirty ?? false,
    };
    if (this.state.dirty) this.schedule();
  }

  private onStorage = (e: StorageEvent) => {
    if (e.key === CACHE_KEY || e.key === DEVICE_KEY || e.key === null) {
      const dirty = this.state.dirty; // our own unsent edits are in memory and in the cache; the other tab wrote last
      this.loadLocal();
      if (!dirty && this.timer) clearTimeout(this.timer);
      this.emit();
    }
  };

  private emit() {
    this.state = { ...this.state }; // new identity for useSyncExternalStore
    for (const fn of this.listeners) fn();
  }
}

/** Only registry device-scope keys with valid values survive. */
function parseDevice(raw: Values): Values {
  const out: Values = {};
  for (const [k, v] of Object.entries(raw)) {
    const r = setValue(out, "device", k, v, "user");
    if (r.ok) Object.assign(out, r.values);
  }
  return out;
}

/** Remote keys first, then ours on top (our unsent edits win, other keys from the other device survive). */
function mergeDocs(theirs: UserBlob, ours: UserBlob): UserBlob {
  const mergeMap = (a: Record<string, Values>, b: Record<string, Values>) => {
    const out: Record<string, Values> = { ...a };
    for (const [id, v] of Object.entries(b)) out[id] = { ...a[id], ...v };
    return out;
  };
  return {
    v: 1,
    user: { ...theirs.user, ...ours.user },
    userServer: mergeMap(theirs.userServer, ours.userServer),
    userChannel: mergeMap(theirs.userChannel, ours.userChannel),
  };
}

let shared: SettingsStore | null = null;
export const settingsStore = () => (shared ??= new SettingsStore());

/** Sign-out (or a revoked session): cancel unsent writes and erase this device's cached copy, so the next account starts clean. */
export function forgetSettings(): void {
  shared?.dispose();
  shared = null;
  try {
    localStorage.removeItem(CACHE_KEY);
    localStorage.removeItem(DEVICE_KEY);
  } catch {
    /* storage blocked: nothing was cached */
  }
}
