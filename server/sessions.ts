import { randomBytes } from 'node:crypto';
import { UNKNOWN_CLIENT, type ClientInfo } from './audit.ts';

const SESSION_ID_BYTES = 32;
const MAX_SESSIONS_PER_USER = 8;

export interface Session {
  readonly id: string;
  /** SOGo user id used in /SOGo/so/<uid>/... */
  readonly username: string;
  readonly displayName: string;
  /** The mailcow session cookies for this login (MCSESSID and any others), replayed on every upstream request. Never a password. */
  readonly cookies: Map<string, string>;
  readonly createdAt: number;
  lastSeenAt: number;
  /** Browser, system and network the sign-in came from, for the "active sessions" list. */
  readonly client: ClientInfo;
  /** The sign-in log entry this session was created by. */
  readonly signInEventId: string | undefined;
  /** The newest new-browser sign-in this session has dismissed the notice for. */
  alertSeenId: string | undefined;
}

export interface SessionInit {
  readonly username: string;
  readonly displayName: string;
  readonly cookies: Map<string, string>;
  readonly client?: ClientInfo;
  readonly signInEventId?: string;
}

export interface SessionStoreOptions {
  readonly idleMs: number;
  readonly maxMs: number;
  readonly now?: () => number;
}

/** In-memory store. A restart signs everyone out; run a single replica. */
export class SessionStore {
  private readonly sessions = new Map<string, Session>();
  private readonly idleMs: number;
  private readonly maxMs: number;
  private readonly now: () => number;

  public constructor(options: SessionStoreOptions) {
    this.idleMs = options.idleMs;
    this.maxMs = options.maxMs;
    this.now = options.now ?? Date.now;
  }

  public get size(): number {
    return this.sessions.size;
  }

  public create(init: SessionInit): Session {
    const now = this.now();
    const session: Session = {
      id: randomBytes(SESSION_ID_BYTES).toString('base64url'),
      username: init.username,
      displayName: init.displayName,
      cookies: init.cookies,
      createdAt: now,
      lastSeenAt: now,
      client: init.client ?? UNKNOWN_CLIENT,
      signInEventId: init.signInEventId,
      alertSeenId: undefined,
    };
    this.evictOldest(init.username);
    this.sessions.set(session.id, session);
    return session;
  }

  /** The user's live sessions, most recently created first. Reading the list does not count as activity. */
  public forUser(username: string): Session[] {
    const owner = username.trim().toLowerCase();
    const now = this.now();
    return [...this.sessions.values()]
      .filter((session) => session.username.trim().toLowerCase() === owner && !this.isExpired(session, now))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Keeps one user from holding unlimited sessions: past the cap, the least recently used ones are dropped. */
  private evictOldest(username: string): void {
    const own = [...this.sessions.values()].filter((session) => session.username === username);
    const excess = own.length - (MAX_SESSIONS_PER_USER - 1);
    if (excess <= 0) return;
    const oldest = own.sort((a, b) => a.lastSeenAt - b.lastSeenAt);
    for (const session of oldest.slice(0, excess)) this.sessions.delete(session.id);
  }

  /** Returns the live session and refreshes its idle timer, or undefined if missing/expired. */
  public get(id: string): Session | undefined {
    const session = this.sessions.get(id);
    if (!session) return undefined;
    const now = this.now();
    if (this.isExpired(session, now)) {
      this.sessions.delete(id);
      return undefined;
    }
    session.lastSeenAt = now;
    return session;
  }

  public destroy(id: string): void {
    this.sessions.delete(id);
  }

  /** Drops expired sessions; returns how many were removed. */
  public sweep(): number {
    const now = this.now();
    let removed = 0;
    for (const [id, session] of this.sessions) {
      if (this.isExpired(session, now)) {
        this.sessions.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  private isExpired(session: Session, now: number): boolean {
    return now - session.lastSeenAt > this.idleMs || now - session.createdAt > this.maxMs;
  }
}
