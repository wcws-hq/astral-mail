import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SessionStore } from '../server/sessions.ts';
import { LoginThrottle } from '../server/throttle.ts';

describe('SessionStore', () => {
  const init = () => ({ username: 'a@example.test', displayName: 'A', cookies: new Map<string, string>() });

  it('expires sessions after the idle period and keeps active ones alive', () => {
    let now = 0;
    const store = new SessionStore({ idleMs: 100, maxMs: 10_000, now: () => now });
    const session = store.create(init());
    now = 90;
    assert.ok(store.get(session.id));
    now = 180;
    assert.ok(store.get(session.id), 'activity at t=90 extends the idle timer');
    now = 400;
    assert.equal(store.get(session.id), undefined);
  });

  it('enforces an absolute lifetime even for active sessions', () => {
    let now = 0;
    const store = new SessionStore({ idleMs: 1_000, maxMs: 2_000, now: () => now });
    const session = store.create(init());
    for (now = 500; now <= 2_000; now += 500) assert.ok(store.get(session.id));
    now = 2_500;
    assert.equal(store.get(session.id), undefined);
  });

  it('sweeps expired sessions and destroys on request', () => {
    let now = 0;
    const store = new SessionStore({ idleMs: 100, maxMs: 10_000, now: () => now });
    const first = store.create(init());
    const second = store.create(init());
    store.destroy(first.id);
    now = 500;
    assert.equal(store.sweep(), 1);
    assert.equal(store.get(second.id), undefined);
    assert.equal(store.size, 0);
  });
});

describe('LoginThrottle', () => {
  const limits = { windowMs: 1_000, maxPerIp: 2, maxPerUser: 3, maxGlobal: 4 };

  it('blocks an IP after repeated failures and reports when to retry', () => {
    let now = 0;
    const throttle = new LoginThrottle(limits, () => now);
    assert.ok(throttle.reserve('1.1.1.1', 'a').allowed);
    assert.ok(throttle.reserve('1.1.1.1', 'b').allowed);
    const blocked = throttle.reserve('1.1.1.1', 'c');
    assert.equal(blocked.allowed, false);
    if (!blocked.allowed) {
      assert.equal(blocked.scope, 'ip');
      assert.equal(blocked.retryAfterSeconds, 1);
    }
    assert.ok(throttle.reserve('2.2.2.2', 'c').allowed, 'other IPs are unaffected');
    now = 1_500;
    assert.ok(throttle.reserve('1.1.1.1', 'c').allowed, 'window has passed');
  });

  it('counts attempts that are still in flight, so parallel guesses cannot all get through', () => {
    const throttle = new LoginThrottle({ ...limits, maxPerIp: 100, maxPerUser: 3 }, () => 0);
    const results = Array.from({ length: 6 }, () => throttle.reserve('9.9.9.9', 'Victim@Example.test'));
    assert.equal(results.filter((r) => r.allowed).length, 3);
    const refused = results.find((r) => !r.allowed);
    assert.ok(refused && !refused.allowed && refused.scope === 'user');
  });

  it('stops everyone once the global failure budget is spent', () => {
    const throttle = new LoginThrottle({ ...limits, maxPerIp: 100, maxPerUser: 100 }, () => 0);
    for (let i = 0; i < 4; i += 1) assert.ok(throttle.reserve(`10.0.0.${i}`, `user${i}`).allowed);
    const next = throttle.reserve('10.0.0.99', 'someone-new');
    assert.equal(next.allowed, false);
    if (!next.allowed) assert.equal(next.scope, 'global');
  });

  it('gives the slot back when an attempt did not fail, and a success does not reset the counters', () => {
    const throttle = new LoginThrottle(limits, () => 0);
    const first = throttle.reserve('1.1.1.1', 'a');
    const second = throttle.reserve('1.1.1.1', 'a');
    assert.ok(first.allowed && second.allowed);
    if (first.allowed) first.release();
    assert.ok(throttle.reserve('1.1.1.1', 'b').allowed, 'one slot was handed back');
    assert.equal(throttle.reserve('1.1.1.1', 'a').allowed, false, 'a success does not clear the IP counter');
  });

  it('counts an IPv6 client by its /64 network', () => {
    const throttle = new LoginThrottle(limits, () => 0);
    assert.ok(throttle.reserve('2001:db8:1:2:aaaa::1', 'a').allowed);
    assert.ok(throttle.reserve('2001:db8:1:2:bbbb:cccc:dddd:2', 'b').allowed);
    const third = throttle.reserve('2001:db8:1:2::9', 'c');
    assert.equal(third.allowed, false);
    assert.ok(throttle.reserve('2001:db8:1:3::9', 'c').allowed, 'a different /64 is separate');
  });

  it('counts an IPv4-mapped IPv6 client as its IPv4 address', () => {
    const throttle = new LoginThrottle(limits, () => 0);
    assert.ok(throttle.reserve('::ffff:1.2.3.4', 'a').allowed);
    assert.ok(throttle.reserve('::ffff:5.6.7.8', 'b').allowed, 'another mapped address is not the same client');
    assert.ok(throttle.reserve('::ffff:1.2.3.4', 'c').allowed);
    assert.equal(throttle.reserve('::ffff:1.2.3.4', 'd').allowed, false);
  });
});

describe('SessionStore per-user cap', () => {
  it('drops the least recently used sessions of a user past the cap, leaving other users alone', () => {
    let now = 0;
    const store = new SessionStore({ idleMs: 10_000, maxMs: 100_000, now: () => now });
    const make = (username: string) => store.create({ username, displayName: username, cookies: new Map<string, string>() });
    const other = make('other@example.test');
    const first = make('a@example.test');
    for (let i = 0; i < 7; i += 1) {
      now += 1;
      make('a@example.test');
    }
    now += 1;
    make('a@example.test');
    assert.equal(store.get(first.id), undefined, 'the oldest session of that user was dropped');
    assert.ok(store.get(other.id));
  });
});
