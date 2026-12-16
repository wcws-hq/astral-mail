const MAX_TRACKED_USERS = 5000;

/** Counts events per user inside a sliding window; the table is bounded. */
export class WindowLimiter {
  private readonly events = new Map<string, number[]>();
  private readonly max: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  public constructor(max: number, windowMs: number, now: () => number) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Records an event and returns true when the user is still inside the allowance. */
  public take(user: string): boolean {
    const now = this.now();
    const recent = (this.events.get(user) ?? []).filter((at) => now - at < this.windowMs);
    if (recent.length >= this.max) {
      this.events.set(user, recent);
      return false;
    }
    recent.push(now);
    this.events.delete(user);
    this.events.set(user, recent);
    if (this.events.size > MAX_TRACKED_USERS) {
      const oldest = this.events.keys().next().value;
      if (oldest !== undefined) this.events.delete(oldest);
    }
    return true;
  }

  /** True when the user has used up the allowance. Records nothing. */
  public spent(user: string): boolean {
    const now = this.now();
    return (this.events.get(user) ?? []).filter((at) => now - at < this.windowMs).length >= this.max;
  }
}
