import { isIPv4, isIPv6 } from 'node:net';

export interface ThrottleLimits {
  readonly windowMs: number;
  readonly maxPerIp: number;
  readonly maxPerUser: number;
  readonly maxGlobal: number;
}

type ThrottleScope = 'ip' | 'user' | 'global';

export interface Reservation {
  readonly allowed: true;
  /** The attempt did not fail (it succeeded, or only asked for a 2FA code): hand its slot back. */
  release(): void;
}

export interface Rejection {
  readonly allowed: false;
  readonly scope: ThrottleScope;
  readonly retryAfterSeconds: number;
}

const MAX_TRACKED_KEYS = 10_000;
const MS_PER_SECOND = 1_000;
const IPV6_GROUPS = 8;
const IPV6_NETWORK_GROUPS = 4;

/**
 * Stops wrong-password floods before they reach mailcow. mailcow bans by source IP and only
 * sees this container's IP, so the global limit protects every user of this webmail (and any
 * other app sending mail from the same IP).
 *
 * Every attempt is counted as a failure the moment it starts. That keeps parallel requests
 * from slipping past the limit before the first one has finished. An attempt that did not fail
 * hands its slot back through release(). A success never clears the IP or user counters, so a
 * valid account cannot be used to reset the limit between password guesses.
 *
 * IPv6 clients are counted per /64, because one subscriber normally controls a whole /64.
 */
export class LoginThrottle {
  private readonly limits: ThrottleLimits;
  private readonly now: () => number;
  private readonly perIp = new Map<string, number[]>();
  private readonly perUser = new Map<string, number[]>();
  private globalFailures: number[] = [];

  public constructor(limits: ThrottleLimits, now: () => number = Date.now) {
    this.limits = limits;
    this.now = now;
  }

  public reserve(rawIp: string, username: string): Reservation | Rejection {
    const now = this.now();
    const ip = clientKey(rawIp);
    const user = normalizeUser(username);
    this.globalFailures = this.prune(this.globalFailures, now);
    const scopes: [ThrottleScope, number[], number][] = [
      ['global', this.globalFailures, this.limits.maxGlobal],
      ['ip', this.load(this.perIp, ip, now), this.limits.maxPerIp],
      ['user', this.load(this.perUser, user, now), this.limits.maxPerUser],
    ];
    for (const [scope, failures, max] of scopes) {
      if (failures.length >= max) {
        const retryAfterMs = (failures[0] ?? now) + this.limits.windowMs - now;
        return { allowed: false, scope, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / MS_PER_SECOND)) };
      }
    }
    this.globalFailures.push(now);
    this.push(this.perIp, ip, now);
    this.push(this.perUser, user, now);
    return {
      allowed: true,
      release: () => {
        this.withdraw(this.globalFailures, now);
        this.withdraw(this.perIp.get(ip), now);
        this.withdraw(this.perUser.get(user), now);
      },
    };
  }

  private load(map: Map<string, number[]>, key: string, now: number): number[] {
    const pruned = this.prune(map.get(key) ?? [], now);
    if (pruned.length === 0) map.delete(key);
    else map.set(key, pruned);
    return pruned;
  }

  private push(map: Map<string, number[]>, key: string, now: number): void {
    const failures = map.get(key) ?? [];
    failures.push(now);
    if (!map.has(key) && map.size >= MAX_TRACKED_KEYS) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
    map.set(key, failures);
  }

  private withdraw(failures: number[] | undefined, timestamp: number): void {
    if (failures === undefined) return;
    const index = failures.lastIndexOf(timestamp);
    if (index !== -1) failures.splice(index, 1);
  }

  private prune(failures: number[], now: number): number[] {
    const cutoff = now - this.limits.windowMs;
    return failures.filter((time) => time > cutoff);
  }
}

function normalizeUser(username: string): string {
  return username.trim().toLowerCase();
}

/** The counting key for a client: the address itself for IPv4, the /64 network for IPv6. */
export function clientKey(ip: string): string {
  const mappedTail = ip.toLowerCase().startsWith('::ffff:') ? ip.slice('::ffff:'.length) : '';
  if (isIPv4(mappedTail)) return mappedTail;
  if (!isIPv6(ip)) return ip;
  const [head = '', tail] = ip.split('::');
  const headGroups = head === '' ? [] : head.split(':');
  const tailGroups = tail === undefined || tail === '' ? [] : tail.split(':');
  const missing = Math.max(0, IPV6_GROUPS - headGroups.length - tailGroups.length);
  const groups = [...headGroups, ...Array.from({ length: tail === undefined ? 0 : missing }, () => '0'), ...tailGroups];
  return `${groups
    .slice(0, IPV6_NETWORK_GROUPS)
    .map((group) => group.toLowerCase().replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}
