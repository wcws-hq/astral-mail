import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checklist, describeAction, describeSignIn, deviceIcon, methodLabel, phoneSyncTitle, phoneTitle, pushStatus, relativeTime, retentionNote } from '../../web/js/views/settings/security-model.js';

describe('describeSignIn', () => {
  it('words successes, new browsers, wrong passwords and blocked attempts', () => {
    assert.deepEqual(describeSignIn({ result: 'success', newBrowser: false, count: 1 }), { tone: 'ok', title: 'Signed in' });
    assert.deepEqual(describeSignIn({ result: 'success', newBrowser: true, count: 1 }), { tone: 'ok', title: 'Signed in from a new browser' });
    assert.deepEqual(describeSignIn({ result: 'failure', count: 1 }), { tone: 'warn', title: 'Wrong password or code' });
    assert.deepEqual(describeSignIn({ result: 'failure', count: 4 }), { tone: 'warn', title: 'Wrong password or code, 4 times' });
    assert.equal(describeSignIn({ result: 'blocked', count: 1 }).title, 'Sign-in blocked by the attempt limits (once)');
    assert.equal(describeSignIn({ result: 'blocked', count: 3 }).tone, 'warn');
  });

  it('writes no em-dashes', () => {
    for (const event of [{ result: 'success' }, { result: 'failure', count: 2 }, { result: 'blocked', count: 2 }]) {
      assert.ok(!describeSignIn(event).title.includes('\u2014'));
    }
    assert.ok(!retentionNote(true).includes('\u2014') && !retentionNote(false).includes('\u2014'));
  });
});

describe('small helpers', () => {
  it('labels methods and picks a device icon', () => {
    assert.equal(methodLabel('passkey'), 'Passkey');
    assert.equal(methodLabel('password'), 'Password');
    assert.equal(methodLabel('anything'), 'Password');
    assert.equal(deviceIcon('iOS'), 'smartphone');
    assert.equal(deviceIcon('Android'), 'smartphone');
    assert.equal(deviceIcon('Windows'), 'monitor');
    assert.equal(deviceIcon('Unknown system'), 'monitor');
  });

  it('says how long ago in plain words', () => {
    const now = 10_000_000_000;
    assert.equal(relativeTime(now - 5_000, now), 'just now');
    assert.equal(relativeTime(now + 5_000, now), 'just now', 'a clock a little ahead is still just now');
    assert.equal(relativeTime(now - 60_000, now), '1 minute ago');
    assert.equal(relativeTime(now - 5 * 60_000, now), '5 minutes ago');
    assert.equal(relativeTime(now - 3_600_000, now), '1 hour ago');
    assert.equal(relativeTime(now - 7 * 3_600_000, now), '7 hours ago');
    assert.equal(relativeTime(now - 86_400_000, now), '1 day ago');
    assert.equal(relativeTime(now - 9 * 86_400_000, now), '9 days ago');
  });

  it('says where the list is kept', () => {
    assert.match(retentionNote(false), /memory only/);
    assert.doesNotMatch(retentionNote(true), /memory only/);
    for (const persistent of [true, false]) assert.match(retentionNote(persistent), /never keeps passwords or codes/);
  });
});

describe('checklist', () => {
  const base = { passkeysAvailable: true, passkeyCount: 0, scheduledAvailable: true, credential: null };
  const byId = (items) => Object.fromEntries(items.map((item) => [item.id, item]));

  it('always says two-step verification is managed elsewhere and not checked', () => {
    const item = byId(checklist(base))['two-step'];
    assert.equal(item.status, 'unknown');
    assert.match(item.text, /Managed on the mail server/);
    assert.match(item.text, /cannot tell/);
  });

  it('reports passkeys honestly: not on, none, some', () => {
    assert.equal(byId(checklist({ ...base, passkeysAvailable: false })).passkey.status, 'off');
    assert.equal(byId(checklist(base)).passkey.status, 'no');
    const one = byId(checklist({ ...base, passkeyCount: 1 })).passkey;
    assert.equal(one.status, 'yes');
    assert.match(one.text, /^1 passkey /);
    assert.match(byId(checklist({ ...base, passkeyCount: 3 })).passkey.text, /^3 passkeys /);
  });

  it('reports the app password: not on, none, stored, stored but not working', () => {
    assert.equal(byId(checklist({ ...base, scheduledAvailable: false }))['app-password'].status, 'off');
    assert.equal(byId(checklist(base))['app-password'].status, 'no');
    assert.equal(byId(checklist({ ...base, credential: { configured: false } }))['app-password'].status, 'no');
    const stored = byId(checklist({ ...base, credential: { configured: true, state: 'ok' } }))['app-password'];
    assert.equal(stored.status, 'yes');
    assert.match(stored.text, /encrypted/);
    const broken = byId(checklist({ ...base, credential: { configured: true, state: 'rejected' } }))['app-password'];
    assert.equal(broken.status, 'yes');
    assert.match(broken.text, /not working/);
  });
});

describe('describeAction', () => {
  it('words each security change and flags a pending deletion', () => {
    assert.deepEqual(describeAction({ kind: 'app_password_created' }), { tone: 'ok', title: 'App password created for scheduled send' });
    assert.equal(describeAction({ kind: 'app_password_rotated' }).tone, 'ok');
    assert.equal(describeAction({ kind: 'app_password_removed' }).title, 'App password deleted in mailcow');
    assert.equal(describeAction({ kind: 'app_password_removal_pending' }).tone, 'warn');
    assert.equal(describeAction({ kind: 'something_new' }).title, 'Security setting changed');
  });

  it('words the phone registry changes', () => {
    assert.deepEqual(describeAction({ kind: 'device_added' }), { tone: 'ok', title: 'Phone added for notifications' });
    assert.deepEqual(describeAction({ kind: 'device_removed' }), { tone: 'ok', title: 'Phone removed' });
    const dropped = describeAction({ kind: 'device_token_dropped' });
    assert.equal(dropped.tone, 'warn');
    assert.ok(!dropped.title.includes('\u2014'));
  });

  it('words the phone sync password changes', () => {
    assert.deepEqual(describeAction({ kind: 'phone_sync_created' }), { tone: 'ok', title: 'Calendar and contacts sync password created for a phone' });
    assert.deepEqual(describeAction({ kind: 'phone_sync_revoked' }), { tone: 'ok', title: 'Calendar and contacts sync password for a phone revoked' });
  });

  it('words a phone that stays signed in, and a sign-in token used twice', () => {
    assert.equal(describeAction({ kind: 'device_resume_enabled' }).tone, 'ok');
    const reused = describeAction({ kind: 'device_resume_reuse' });
    assert.equal(reused.tone, 'warn');
    assert.match(reused.title, /used twice/);
  });

  it('words the mail import changes without dashes, and warns about a failed one', () => {
    assert.equal(describeAction({ kind: 'import_started' }).tone, 'ok');
    assert.match(describeAction({ kind: 'import_started' }).title, /mailcow sync job/);
    assert.equal(describeAction({ kind: 'import_finished' }).title, 'Mail import finished');
    assert.equal(describeAction({ kind: 'import_failed' }).tone, 'warn');
    assert.match(describeAction({ kind: 'import_cancelled' }).title, /saved connection removed/);
    for (const kind of ['import_started', 'import_finished', 'import_failed', 'import_cancelled']) assert.ok(!describeAction({ kind }).title.includes('\u2014'));
  });
});

describe('phones', () => {
  it('titles a phone by kind and name', () => {
    assert.equal(phoneTitle({ platform: 'ios', name: 'Sam' }), 'iPhone: Sam');
    assert.equal(phoneTitle({ platform: 'android', name: 'Pixel 9' }), 'Android phone: Pixel 9');
    assert.equal(phoneTitle({ platform: 'android', name: '' }), 'Android phone');
    assert.equal(phoneTitle({ platform: 'other', name: 'X' }), 'Phone: X');
  });

  it('says whether notifications are on', () => {
    assert.deepEqual(pushStatus({ push: 'registered' }), { on: true, label: 'Notifications on' });
    assert.deepEqual(pushStatus({ push: 'none' }), { on: false, label: 'Notifications off' });
  });

  it('titles a phone sync password by the day it was made, whatever else its name carries', () => {
    assert.equal(phoneSyncTitle({ name: 'astral-mail phone sync 2026-11-16' }), 'Calendar and contacts sync from 2026-11-16');
    assert.equal(phoneSyncTitle({ name: 'astral-mail phone sync 2026-11-16 ab12' }), 'Calendar and contacts sync from 2026-11-16');
    assert.equal(phoneSyncTitle({ name: 'astral-mail phone sync' }), 'Calendar and contacts sync');
  });
});
