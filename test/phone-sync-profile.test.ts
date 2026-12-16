import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPhoneSyncProfile, type PhoneSyncProfileInput } from '../server/phone-sync-profile.ts';

type Plist = string | number | boolean | Plist[] | { [key: string]: Plist };

const INPUT: PhoneSyncProfileInput = { mailbox: 'alice@example.test', host: 'mail.example.test', ssl: true, password: 'Abc-123_def.XYZ' };
const UUID = /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/;

/** The string at a key of the parsed profile, which the test then compares as text. */
const textOf = (value: Plist | undefined): string => {
  assert.equal(typeof value, 'string');
  return value as string;
};

const unescapeXml = (text: string): string =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&');

/** A reader for the small part of the property list format the profile uses (dict, array, string, integer, true, false), strict about its shape. */
function parsePlist(xml: string): { [key: string]: Plist } {
  const body = /<plist version="1.0">([\s\S]*)<\/plist>\s*$/.exec(xml)?.[1];
  assert.ok(body, 'a plist element');
  const tokens = [...body.matchAll(/<(\/?)(dict|array)>|<(key|string|integer)>([^<]*)<\/\3>|<(true|false)\/>/g)];
  assert.equal(tokens.map((token) => token[0]).join(''), body.replace(/>\s+</g, '><').trim(), 'nothing but these tokens');
  let position = 0;
  const value = (): Plist => {
    const token = tokens[position];
    assert.ok(token, 'a value');
    position += 1;
    if (token[5] !== undefined) return token[5] === 'true';
    if (token[3] === 'string') return unescapeXml(token[4] ?? '');
    if (token[3] === 'integer') return Number(token[4]);
    if (token[2] === 'array') {
      const items: Plist[] = [];
      while (tokens[position]?.[0] !== '</array>') items.push(value());
      position += 1;
      return items;
    }
    assert.equal(token[0], '<dict>');
    const entries: { [key: string]: Plist } = {};
    while (tokens[position]?.[0] !== '</dict>') {
      const key = tokens[position];
      assert.equal(key?.[3], 'key');
      position += 1;
      entries[unescapeXml(key?.[4] ?? '')] = value();
    }
    position += 1;
    return entries;
  };
  const root = value();
  assert.ok(typeof root === 'object' && !Array.isArray(root));
  assert.equal(position, tokens.length);
  return root;
}

function accountOf(xml: string): { [key: string]: Plist } {
  const content = parsePlist(xml)['PayloadContent'];
  assert.ok(Array.isArray(content));
  assert.equal(content.length, 1);
  const [account] = content;
  assert.ok(typeof account === 'object' && !Array.isArray(account));
  return account;
}

describe('the phone sync profile', () => {
  it('is a property list with the declared type, a version and the identity of the account', () => {
    const xml = buildPhoneSyncProfile(INPUT);
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">'));
    const profile = parsePlist(xml);
    assert.equal(profile['PayloadType'], 'Configuration');
    assert.equal(profile['PayloadVersion'], 1);
    assert.equal(profile['PayloadDisplayName'], 'Astral Mail calendar and contacts');
    assert.equal(profile['PayloadOrganization'], 'Astral Mail');
    assert.equal(profile['PayloadRemovalDisallowed'], false);
    assert.match(textOf(profile['PayloadUUID']), UUID);
    assert.match(textOf(profile['PayloadIdentifier']), /^app\.astralmail\.phone-sync\.[0-9a-f]{12}$/);
    assert.match(textOf(profile['PayloadDescription']), /calendar and contacts of alice@example\.test/);
    assert.match(textOf(profile['PayloadDescription']), /does not add mail/);
  });

  it('holds one Exchange account with the mailbox, the host, TLS and the password, and with Mail, Reminders and Notes off', () => {
    const account = accountOf(buildPhoneSyncProfile(INPUT));
    assert.deepEqual(
      { ...account, PayloadUUID: undefined, PayloadIdentifier: undefined },
      {
        PayloadType: 'com.apple.eas.account',
        PayloadVersion: 1,
        PayloadIdentifier: undefined,
        PayloadUUID: undefined,
        PayloadDisplayName: 'Astral Mail calendar and contacts',
        PayloadDescription: 'Adds the calendar and contacts of alice@example.test to this iPhone. It does not add mail, reminders or notes.',
        PayloadOrganization: 'Astral Mail',
        EmailAddress: 'alice@example.test',
        UserName: 'alice@example.test',
        Host: 'mail.example.test',
        SSL: true,
        Password: 'Abc-123_def.XYZ',
        EnableMail: false,
        EnableMailUserOverridable: false,
        EnableContacts: true,
        EnableCalendars: true,
        EnableReminders: false,
        EnableRemindersUserOverridable: false,
        EnableNotes: false,
        EnableNotesUserOverridable: false,
        PreventAppSheet: true,
      },
    );
    assert.match(textOf(account['PayloadUUID']), UUID);
    assert.match(textOf(account['PayloadIdentifier']), /^app\.astralmail\.phone-sync\.[0-9a-f]{12}\.account$/);
  });

  it('never turns Mail on, and keeps at least one service on', () => {
    const account = accountOf(buildPhoneSyncProfile(INPUT));
    assert.equal(account['EnableMail'], false);
    assert.equal(account['EnableMailUserOverridable'], false);
    assert.ok(account['EnableContacts'] === true || account['EnableCalendars'] === true);
  });

  it('says SSL false for a plain http endpoint', () => {
    assert.equal(accountOf(buildPhoneSyncProfile({ ...INPUT, ssl: false }))['SSL'], false);
  });

  it('gives every profile its own UUIDs, and one mailbox the same identifiers each time', () => {
    const first = parsePlist(buildPhoneSyncProfile(INPUT));
    const second = parsePlist(buildPhoneSyncProfile(INPUT));
    assert.notEqual(first['PayloadUUID'], second['PayloadUUID']);
    assert.equal(first['PayloadIdentifier'], second['PayloadIdentifier']);
    const other = parsePlist(buildPhoneSyncProfile({ ...INPUT, mailbox: 'bob@example.test' }));
    assert.notEqual(other['PayloadIdentifier'], first['PayloadIdentifier']);
    assert.notEqual(accountOf(buildPhoneSyncProfile(INPUT))['PayloadUUID'], first['PayloadUUID']);
  });

  it('escapes every value, so a password cannot add or close an element', () => {
    const password = `</string><key>EnableMail</key><true/>&"'<![CDATA[x]]>`;
    const xml = buildPhoneSyncProfile({ ...INPUT, password });
    assert.ok(!xml.includes('</string><key>EnableMail</key><true/>'));
    assert.ok(xml.includes('&lt;/string&gt;&lt;key&gt;EnableMail&lt;/key&gt;&lt;true/&gt;&amp;&quot;&apos;&lt;![CDATA[x]]&gt;'));
    const account = accountOf(xml);
    assert.equal(account['Password'], password);
    assert.equal(account['EnableMail'], false);
  });

  it('refuses a mailbox or a host it cannot carry as given', () => {
    for (const mailbox of ['', 'alice', 'Alice@example.test', 'a b@example.test', 'a@b', '<x>@example.test', 'a@example.test<', `${'a'.repeat(65)}@example.test`, 'a@@example.test']) {
      assert.throws(() => buildPhoneSyncProfile({ ...INPUT, mailbox }), TypeError, mailbox);
    }
    for (const host of ['', 'mail.example.test:8443', '[::1]', 'mail example', 'mail.example.test/path', '-bad.example', 'Mail.Example', `${'a'.repeat(64)}.test`]) {
      assert.throws(() => buildPhoneSyncProfile({ ...INPUT, host }), TypeError, host);
    }
    assert.equal(accountOf(buildPhoneSyncProfile({ ...INPUT, host: '192.0.2.10' }))['Host'], '192.0.2.10');
  });

  it('refuses an empty, oversized or control-character password', () => {
    for (const password of ['', 'x'.repeat(1025), 'a\u0000b', 'a\u001fb']) {
      assert.throws(() => buildPhoneSyncProfile({ ...INPUT, password }), TypeError);
    }
  });
});
