/* eslint-disable security/detect-non-literal-fs-filename -- the only path here is the fixed startup file MOBILE_DEVICE_STORE_PATH */
import { randomBytes } from 'node:crypto';
import { chmod, readFile } from 'node:fs/promises';
import { z } from 'zod';
import { ConfigError } from './config.ts';
import type { ScheduleCrypto } from './schedule-crypto.ts';
import { FILE_MODE, removeLeftoverTemps, writeAtomic } from './mobile-file.ts';
import { normalizeOwner } from './schedule-store.ts';

export const MAX_DEVICES_PER_USER = 10;
const MAX_DEVICES_TOTAL = 5000;
/** A phone counts as in use this long after it last told the server so. */
export const ACTIVE_WINDOW_MS = 15 * 60_000;

const FILE_VERSION = 1;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const ID_BYTES = 16;
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const MAX_NAME_CHARS = 60;
const MAX_CAPABILITIES = 16;
/** Writes caused by activity alone (lastSeenAt) are not worth a rewrite of the file more often than this. */
const TOUCH_PERSIST_MS = 5 * 60_000;
const MINUTES_PER_DAY = 1_440;

export type Platform = 'ios' | 'android';
/** What changed: mail, the calendar or the address book. */
export type Hint = 'mail' | 'calendar' | 'contacts';

const platformSchema = z.enum(['ios', 'android']);
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

// eslint-disable-next-line no-control-regex -- control characters are exactly what is being refused
const noControl = /^[^\u0000-\u001f\u007f]+$/;
export const deviceName = z.string().trim().min(1).max(MAX_NAME_CHARS).regex(noControl);
export const appVersion = z.string().regex(/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$/);
// eslint-disable-next-line security/detect-unsafe-regex -- bounded groups of bounded classes; the input is at most 35 characters
export const locale = z.string().max(35).regex(/^[A-Za-z]{2,3}(?:[_-][A-Za-z0-9]{2,8}){0,3}$/);
/** An IANA zone name the runtime knows. It is used to decide when quiet hours are. */
export const timeZone = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9_+/-]+$/)
  .refine((zone) => {
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  });
export const capabilities = z
  .array(z.string().regex(/^[a-z][a-z0-9._-]{0,31}$/))
  .max(MAX_CAPABILITIES)
  .transform((list) => [...new Set(list)]);

/** The token as the platform's push service gives it to the app, checked for the characters and length that service uses. */
export function pushTokenSchema(platform: Platform): z.ZodType<string> {
  return platform === 'ios' ? z.string().regex(/^[0-9a-fA-F]{32,200}$/).transform((token) => token.toLowerCase()) : z.string().regex(/^[A-Za-z0-9_:.-]{20,4096}$/);
}

const quietHours = z
  .strictObject({ enabled: z.boolean(), start: clock, end: clock })
  .refine((hours) => hours.start !== hours.end, 'start and end must differ');
const notificationSettings = z.strictObject({
  /** `alert`: a notification titled New mail (and a silent update). `silent`: only a silent update. `off`: nothing. */
  mail: z.enum(['alert', 'silent', 'off']),
  calendar: z.boolean(),
  contacts: z.boolean(),
  /** Opt in: new mail alerts then carry the sender and the subject through Apple's or Google's servers. */
  showSenderAndSubject: z.boolean(),
  quietHours,
});
export type Notifications = z.infer<typeof notificationSettings>;
export const notificationPatch = z.strictObject({
  mail: z.enum(['alert', 'silent', 'off']).optional(),
  calendar: z.boolean().optional(),
  contacts: z.boolean().optional(),
  showSenderAndSubject: z.boolean().optional(),
  quietHours: z.strictObject({ enabled: z.boolean().optional(), start: clock.optional(), end: clock.optional() }).optional(),
});
export type NotificationPatch = z.infer<typeof notificationPatch>;

export const DEFAULT_NOTIFICATIONS: Notifications = {
  mail: 'alert',
  calendar: true,
  contacts: true,
  showSenderAndSubject: false,
  quietHours: { enabled: false, start: '22:00', end: '07:00' },
};

const base64 = z.string().min(1).max(8192);
const storedDevice = z.strictObject({
  id: z.string().regex(ID_PATTERN),
  platform: platformSchema,
  name: deviceName,
  appVersion,
  locale,
  timeZone,
  capabilities: z.array(z.string().regex(/^[a-z][a-z0-9._-]{0,31}$/)).max(MAX_CAPABILITIES),
  /** The push token, sealed with the schedule store's key and bound to this device id and owner. */
  sealedToken: base64.nullable(),
  notifications: notificationSettings,
  createdAt: z.number().int().nonnegative(),
  lastSeenAt: z.number().int().nonnegative(),
  /** The one-way label of the sign-in session that last spoke for this phone. Signing that session out removes the phone. */
  session: z.string().regex(/^[A-Za-z0-9_-]{22}$/).nullable(),
});
type StoredDevice = z.infer<typeof storedDevice>;

const userRecord = z.strictObject({
  devices: z.array(storedDevice).max(MAX_DEVICES_PER_USER),
  /** The app password created at this time was refused for calendar and contacts access (DAV): the watcher does not ask again until it changes. */
  davDeniedFor: z.number().int().nonnegative().optional(),
});
const fileSchema = z.strictObject({
  version: z.literal(FILE_VERSION),
  users: z.record(z.string().min(3).max(254), userRecord),
});

export class DeviceStoreError extends ConfigError {}

/** What a phone looks like to its owner. It never contains the push token. */
export interface DeviceView {
  readonly id: string;
  readonly platform: Platform;
  readonly name: string;
  readonly appVersion: string;
  readonly locale: string;
  readonly timeZone: string;
  readonly capabilities: readonly string[];
  readonly createdAt: number;
  readonly lastSeenAt: number;
  readonly push: 'registered' | 'none';
  readonly notifications: Notifications;
}

/** A phone the push dispatcher may send to. The token is a secret: never log it or return it. */
export interface PushTarget {
  readonly id: string;
  readonly platform: Platform;
  readonly token: string;
  readonly notifications: Notifications;
  readonly timeZone: string;
}

export interface RegisterInput {
  readonly platform: Platform;
  readonly pushToken: string | null;
  readonly name: string;
  readonly appVersion: string;
  readonly locale: string;
  readonly timeZone: string;
  readonly capabilities: readonly string[];
  readonly notifications: Notifications;
  readonly session: string | undefined;
}

export type RegisterResult =
  | { readonly ok: true; readonly device: DeviceView; readonly created: boolean }
  | { readonly ok: false; readonly reason: 'user_limit' | 'total_limit' };

export interface DevicePatch {
  readonly name?: string;
  /** A new token, or null to forget it. */
  readonly pushToken?: string | null;
  readonly appVersion?: string;
  readonly locale?: string;
  readonly timeZone?: string;
  readonly capabilities?: readonly string[];
  readonly notifications?: NotificationPatch;
  readonly session?: string | undefined;
}

export interface DeviceStoreOptions {
  readonly path: string;
  readonly crypto: ScheduleCrypto;
  readonly now?: () => number;
}

interface Entry {
  record: StoredDevice;
  /** The decrypted token; undefined when there is none or it cannot be opened (another key, or damage). */
  token: string | undefined;
}

interface UserEntry {
  devices: Map<string, Entry>;
  davDeniedFor: number | undefined;
}

type Listener = (owner: string) => void;

const tokenContext = (id: string, owner: string): string => `mobile-device-token/${id}/${owner}`;

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) return String(error.code);
  return 'unknown';
}

/** Whether a phone wants to hear about this kind of change at all. */
export function wantsHint(notifications: Notifications, hint: Hint): boolean {
  if (hint === 'mail') return notifications.mail !== 'off';
  return hint === 'calendar' ? notifications.calendar : notifications.contacts;
}

/** Whether the phone's quiet hours are on at `now`, by the clock in the phone's own time zone. A window may run past midnight. */
export function inQuietHours(hours: Notifications['quietHours'], zone: string, now: number): boolean {
  if (!hours.enabled) return false;
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now));
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0);
  const minuteOfDay = (hour * 60 + minute) % MINUTES_PER_DAY;
  const minutesOf = (text: string): number => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
  const start = minutesOf(hours.start);
  const end = minutesOf(hours.end);
  return start < end ? minuteOfDay >= start && minuteOfDay < end : minuteOfDay >= start || minuteOfDay < end;
}

/** The settings with the changes in `patch` applied, or undefined when the result would not be valid (quiet hours that start and end together). */
export function mergeNotifications(current: Notifications, patch: NotificationPatch | undefined): Notifications | undefined {
  if (patch === undefined) return current;
  const hours = patch.quietHours;
  const merged = {
    mail: patch.mail ?? current.mail,
    calendar: patch.calendar ?? current.calendar,
    contacts: patch.contacts ?? current.contacts,
    showSenderAndSubject: patch.showSenderAndSubject ?? current.showSenderAndSubject,
    quietHours: {
      enabled: hours?.enabled ?? current.quietHours.enabled,
      start: hours?.start ?? current.quietHours.start,
      end: hours?.end ?? current.quietHours.end,
    },
  };
  const checked = notificationSettings.safeParse(merged);
  return checked.success ? checked.data : undefined;
}

/**
 * The phones that are registered for notifications, kept in one JSON file so they survive a restart. Everything is held in memory
 * and each change rewrites the whole file: a temp file in the same directory (mode 0600), flushed, then renamed over the old
 * one, so a crash leaves either the old or the new file. Changes run one at a time and one that cannot be written is undone in
 * memory. Push tokens are sealed (AES-256-GCM, the schedule store's key, bound to the owner and the phone's id), so reading the
 * file alone does not give them away. Run a single replica: two processes would overwrite each other's changes.
 *
 * The file is also a record of who has a phone: the mailbox addresses and the phone names are readable in it.
 */
export class DeviceStore {
  private readonly users = new Map<string, UserEntry>();
  /** Which phone holds a token, so one token is never in two places. Built when the file is read and kept in step. */
  private readonly tokenOwners = new Map<string, { owner: string; id: string }>();
  private readonly listeners = new Set<Listener>();
  private readonly path: string;
  private readonly crypto: ScheduleCrypto;
  private readonly now: () => number;
  private queue: Promise<unknown> = Promise.resolve();
  private total = 0;
  private dirtySince: number | undefined;

  private constructor(options: DeviceStoreOptions) {
    this.path = options.path;
    this.crypto = options.crypto;
    this.now = options.now ?? Date.now;
  }

  /**
   * Loads and validates the file, or creates an empty one. Fails, without changing anything, when the directory is not writable
   * or the file is damaged, instead of starting empty and overwriting it on the next change.
   */
  public static async open(options: DeviceStoreOptions): Promise<DeviceStore> {
    const store = new DeviceStore(options);
    await removeDeviceTemps(options.path);
    let text: string | undefined;
    try {
      text = await readFile(options.path, 'utf8');
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw new DeviceStoreError(`MOBILE_DEVICE_STORE_PATH: cannot read the device file (${errorCode(error)})`);
    }
    if (text === undefined) {
      await store.persist().catch((error: unknown) => {
        throw new DeviceStoreError(`MOBILE_DEVICE_STORE_PATH: cannot create the device file, is the directory writable? (${errorCode(error)})`);
      });
      return store;
    }
    if (text.length > MAX_FILE_BYTES) throw new DeviceStoreError('MOBILE_DEVICE_STORE_PATH: the device file is too large');
    store.load(text);
    await chmod(options.path, FILE_MODE).catch((error: unknown) => {
      throw new DeviceStoreError(`MOBILE_DEVICE_STORE_PATH: cannot restrict the device file to its owner (${errorCode(error)})`);
    });
    return store;
  }

  private load(text: string): void {
    let parsed: z.infer<typeof fileSchema>;
    try {
      parsed = fileSchema.parse(JSON.parse(text));
    } catch {
      throw new DeviceStoreError('MOBILE_DEVICE_STORE_PATH: the device file is not valid. Fix or remove it; it was not changed.');
    }
    const seen = new Set<string>();
    for (const [owner, record] of Object.entries(parsed.users)) {
      if (owner !== normalizeOwner(owner) || owner === '__proto__') throw new DeviceStoreError('MOBILE_DEVICE_STORE_PATH: the device file has an owner that is not normalised');
      const devices = new Map<string, Entry>();
      for (const device of record.devices) {
        if (seen.has(device.id)) throw new DeviceStoreError('MOBILE_DEVICE_STORE_PATH: the device file lists the same phone twice');
        seen.add(device.id);
        const entry: Entry = { record: device, token: this.openToken(device, owner) };
        if (entry.token !== undefined) {
          // A token never belongs to two phones: the later one loses it (it registers again the next time the app starts).
          if (this.tokenOwners.has(entry.token)) entry.token = undefined;
          else this.tokenOwners.set(entry.token, { owner, id: device.id });
        }
        devices.set(device.id, entry);
      }
      this.total += devices.size;
      this.users.set(owner, { devices, davDeniedFor: record.davDeniedFor });
    }
    if (this.total > MAX_DEVICES_TOTAL) throw new DeviceStoreError('MOBILE_DEVICE_STORE_PATH: the device file holds more phones than allowed');
  }

  private openToken(device: StoredDevice, owner: string): string | undefined {
    if (device.sealedToken === null) return undefined;
    try {
      return this.crypto.open(Buffer.from(device.sealedToken, 'base64'), tokenContext(device.id, owner)).toString('utf8');
    } catch {
      return undefined;
    }
  }

  // ---- reads ----------------------------------------------------------------------------------------------------

  /** Everyone who has at least one phone. */
  public owners(): string[] {
    return [...this.users].filter(([, user]) => user.devices.size > 0).map(([owner]) => owner);
  }

  public get deviceCount(): number {
    return this.total;
  }

  public list(owner: string): DeviceView[] {
    return [...(this.users.get(normalizeOwner(owner))?.devices.values() ?? [])].map(view).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  public get(owner: string, id: string): DeviceView | undefined {
    const entry = this.users.get(normalizeOwner(owner))?.devices.get(id);
    return entry ? view(entry) : undefined;
  }

  /** Phones of this person that have a usable push token. */
  public pushTargets(owner: string): PushTarget[] {
    const targets: PushTarget[] = [];
    for (const { record, token } of this.users.get(normalizeOwner(owner))?.devices.values() ?? []) {
      // eslint-disable-next-line security/detect-possible-timing-attacks -- checks that a token exists; it is not compared with another secret
      if (token !== undefined) targets.push({ id: record.id, platform: record.platform, token, notifications: record.notifications, timeZone: record.timeZone });
    }
    return targets;
  }

  /** The one phone, as a push target (with its token), if it has one. */
  public pushTarget(owner: string, id: string): PushTarget | undefined {
    return this.pushTargets(owner).find((target) => target.id === id);
  }

  public davDeniedFor(owner: string): number | undefined {
    return this.users.get(normalizeOwner(owner))?.davDeniedFor;
  }

  /** Calls `listener` with the owner after any change to their phones (including a phone speaking up). Returns a function that stops it. */
  public onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // ---- changes --------------------------------------------------------------------------------------------------

  /**
   * Registers a phone, or refreshes it when this person already registered the same push token (the app lost its id): then the
   * details are replaced and nothing new is added. A token that another phone, or another person, holds moves here: the phone
   * is now used by this account.
   */
  public register(ownerName: string, input: RegisterInput): Promise<RegisterResult> {
    const owner = normalizeOwner(ownerName);
    if (owner === '__proto__') return Promise.reject(new DeviceStoreError('MOBILE_DEVICE_STORE_PATH: that account name cannot be stored'));
    return this.mutate(owner, () => {
      const user = this.users.get(owner) ?? { devices: new Map<string, Entry>(), davDeniedFor: undefined };
      const held = input.pushToken === null ? undefined : this.tokenOwners.get(input.pushToken);
      const existing = held?.owner === owner ? user.devices.get(held.id) : undefined;
      if (!existing) {
        if (user.devices.size >= MAX_DEVICES_PER_USER) return { ok: false, reason: 'user_limit' } as const;
        if (this.total >= MAX_DEVICES_TOTAL) return { ok: false, reason: 'total_limit' } as const;
      }
      const id = existing?.record.id ?? randomBytes(ID_BYTES).toString('base64url');
      const now = this.now();
      if (held && !existing) this.clearToken(held.owner, held.id);
      const entry: Entry = {
        record: {
          id,
          platform: input.platform,
          name: input.name,
          appVersion: input.appVersion,
          locale: input.locale,
          timeZone: input.timeZone,
          capabilities: [...input.capabilities],
          sealedToken: input.pushToken === null ? null : this.seal(input.pushToken, id, owner),
          notifications: input.notifications,
          createdAt: existing?.record.createdAt ?? now,
          lastSeenAt: now,
          session: input.session ?? null,
        },
        token: input.pushToken ?? undefined,
      };
      if (input.pushToken !== null) this.tokenOwners.set(input.pushToken, { owner, id });
      user.devices.set(id, entry);
      this.users.set(owner, user);
      if (!existing) this.total += 1;
      return { ok: true, device: view(entry), created: existing === undefined } as const;
    });
  }

  /** Changes what this person's phone says about itself. Undefined when there is no such phone, or when the notification settings would not be valid. */
  public update(ownerName: string, id: string, patch: DevicePatch): Promise<DeviceView | undefined> {
    const owner = normalizeOwner(ownerName);
    return this.mutate(owner, () => {
      const entry = this.users.get(owner)?.devices.get(id);
      if (!entry) return undefined;
      const notifications = mergeNotifications(entry.record.notifications, patch.notifications);
      if (!notifications) return undefined;
      let { sealedToken } = entry.record;
      let { token } = entry;
      if (patch.pushToken !== undefined) {
        // eslint-disable-next-line security/detect-possible-timing-attacks -- checks that a token exists; it is not compared with another secret
        if (token !== undefined) this.tokenOwners.delete(token);
        if (patch.pushToken === null) {
          sealedToken = null;
          token = undefined;
        } else {
          const held = this.tokenOwners.get(patch.pushToken);
          if (held && (held.owner !== owner || held.id !== id)) this.clearToken(held.owner, held.id);
          sealedToken = this.seal(patch.pushToken, id, owner);
          token = patch.pushToken;
          this.tokenOwners.set(token, { owner, id });
        }
      }
      const next: Entry = {
        record: {
          ...entry.record,
          name: patch.name ?? entry.record.name,
          appVersion: patch.appVersion ?? entry.record.appVersion,
          locale: patch.locale ?? entry.record.locale,
          timeZone: patch.timeZone ?? entry.record.timeZone,
          capabilities: patch.capabilities === undefined ? entry.record.capabilities : [...patch.capabilities],
          sealedToken,
          notifications,
          lastSeenAt: this.now(),
          session: 'session' in patch ? (patch.session ?? null) : entry.record.session,
        },
        token,
      };
      this.users.get(owner)?.devices.set(id, next);
      return view(next);
    });
  }

  public remove(ownerName: string, id: string): Promise<boolean> {
    const owner = normalizeOwner(ownerName);
    return this.mutate(owner, () => this.delete(owner, id));
  }

  /** Removes the phones that spoke through this sign-in session, and with them their tokens. Returns how many. */
  public removeForSession(ownerName: string, session: string): Promise<number> {
    const owner = normalizeOwner(ownerName);
    return this.mutate(owner, () => {
      const doomed = [...(this.users.get(owner)?.devices.values() ?? [])].filter((entry) => entry.record.session === session);
      for (const { record } of doomed) this.delete(owner, record.id);
      return doomed.length;
    });
  }

  /** Forgets the push token of one phone (the push service said it is no longer valid). The phone stays listed. */
  public dropToken(ownerName: string, id: string): Promise<boolean> {
    const owner = normalizeOwner(ownerName);
    return this.mutate(owner, () => this.clearToken(owner, id));
  }

  public markDavDenied(ownerName: string, credentialStamp: number): Promise<void> {
    const owner = normalizeOwner(ownerName);
    return this.mutate(owner, () => {
      const user = this.users.get(owner) ?? { devices: new Map<string, Entry>(), davDeniedFor: undefined };
      user.davDeniedFor = credentialStamp;
      this.users.set(owner, user);
    });
  }

  /**
   * Notes that a phone is in use now. Kept in memory and written with the next change or when the store closes, at the earliest
   * after a few minutes, so a phone that checks in often does not rewrite the file each time. Returns false for an unknown phone.
   */
  public touch(ownerName: string, id: string): boolean {
    const owner = normalizeOwner(ownerName);
    const entry = this.users.get(owner)?.devices.get(id);
    if (!entry) return false;
    const now = this.now();
    entry.record = { ...entry.record, lastSeenAt: now };
    this.dirtySince ??= now;
    this.announce(owner);
    if (now - this.dirtySince >= TOUCH_PERSIST_MS) void this.run(() => this.persist()).catch(() => undefined);
    return true;
  }

  /** Writes what is still only in memory. */
  public async close(): Promise<void> {
    this.listeners.clear();
    if (this.dirtySince !== undefined) await this.run(() => this.persist()).catch(() => undefined);
  }

  // ---- internals ------------------------------------------------------------------------------------------------

  private seal(token: string, id: string, owner: string): string {
    return this.crypto.seal(token, tokenContext(id, owner)).toString('base64');
  }

  private delete(owner: string, id: string): boolean {
    const user = this.users.get(owner);
    const entry = user?.devices.get(id);
    if (!user || !entry) return false;
    if (entry.token !== undefined) this.tokenOwners.delete(entry.token);
    user.devices.delete(id);
    this.total -= 1;
    if (user.devices.size === 0 && user.davDeniedFor === undefined) this.users.delete(owner);
    return true;
  }

  private clearToken(owner: string, id: string): boolean {
    const entry = this.users.get(owner)?.devices.get(id);
    if (!entry) return false;
    if (entry.token !== undefined) this.tokenOwners.delete(entry.token);
    entry.record = { ...entry.record, sealedToken: null };
    entry.token = undefined;
    return true;
  }

  private announce(owner: string): void {
    for (const listener of this.listeners) {
      try {
        listener(owner);
      } catch {
        // A listener that fails must not turn a change that was written into an error for the person who made it.
      }
    }
  }

  private checkpoint(): { users: Map<string, UserEntry>; owners: Map<string, { owner: string; id: string }>; total: number } {
    return {
      users: new Map([...this.users].map(([owner, user]) => [owner, { devices: new Map([...user.devices].map(([id, entry]) => [id, { ...entry }])), davDeniedFor: user.davDeniedFor }])),
      owners: new Map(this.tokenOwners),
      total: this.total,
    };
  }

  /** Applies a change in memory and writes the file; undoes the change when it cannot be written. Listeners hear about it once it is written. */
  private mutate<T>(owner: string, change: () => T): Promise<T> {
    return this.run(async () => {
      const before = this.checkpoint();
      let result: T;
      try {
        result = change();
        await this.persist();
      } catch (error) {
        this.users.clear();
        for (const [name, user] of before.users) this.users.set(name, user);
        this.tokenOwners.clear();
        for (const [token, holder] of before.owners) this.tokenOwners.set(token, holder);
        this.total = before.total;
        throw error;
      }
      this.announce(owner);
      return result;
    });
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async persist(): Promise<void> {
    const users: z.infer<typeof fileSchema>['users'] = {};
    for (const [owner, user] of this.users) {
      if (user.devices.size === 0 && user.davDeniedFor === undefined) continue;
      users[owner] = { devices: [...user.devices.values()].map((entry) => entry.record), ...(user.davDeniedFor === undefined ? {} : { davDeniedFor: user.davDeniedFor }) };
    }
    const file: z.infer<typeof fileSchema> = { version: FILE_VERSION, users };
    await writeAtomic(this.path, Buffer.from(JSON.stringify(file)));
    this.dirtySince = undefined;
  }
}

function view({ record, token }: Entry): DeviceView {
  return {
    id: record.id,
    platform: record.platform,
    name: record.name,
    appVersion: record.appVersion,
    locale: record.locale,
    timeZone: record.timeZone,
    capabilities: record.capabilities,
    createdAt: record.createdAt,
    lastSeenAt: record.lastSeenAt,
    push: token === undefined ? 'none' : 'registered',
    notifications: record.notifications,
  };
}

/** Temp files a crash left behind next to the device file. */
async function removeDeviceTemps(path: string): Promise<void> {
  try {
    await removeLeftoverTemps(path);
  } catch (error) {
    throw new DeviceStoreError(`MOBILE_DEVICE_STORE_PATH: cannot use the directory, is it writable? (${errorCode(error)})`);
  }
}
