import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { connectionBody, defaultCopy, emptyFields, missingField, portAfterSecurity, sameConnection, selectionText, selectionTotals, startBody } from '../../web/js/views/import/mail-model.js';

const gmail = { id: 'gmail', usernameLabel: 'Gmail address', passwordLabel: 'App password' };
const custom = { id: 'custom', usernameLabel: 'Email address', passwordLabel: 'Password' };
const folders = [
  { path: 'INBOX', name: 'Inbox', specialUse: null, messages: 1200, skip: false, skipReason: null },
  { path: '[Gmail]/All Mail', name: 'All Mail', specialUse: 'all', messages: 4000, skip: true, skipReason: 'Copy of everything' },
  { path: 'Work', name: 'Work', specialUse: null, messages: 100, skip: false, skipReason: null },
];

describe('connectionBody', () => {
  it('sends only the provider for a known one, with the username trimmed', () => {
    assert.deepEqual(connectionBody(gmail, { ...emptyFields(), username: ' me@gmail.com ', password: 'secret', host: 'ignored' }), { preset: 'gmail', username: 'me@gmail.com', password: 'secret' });
  });

  it('sends the server for a custom one', () => {
    assert.deepEqual(connectionBody(custom, { username: 'a@b.test', password: 'x', host: ' imap.b.test ', port: '143', security: 'starttls' }), { preset: 'custom', username: 'a@b.test', password: 'x', host: 'imap.b.test', port: 143, security: 'starttls' });
  });
});

describe('missingField', () => {
  it('asks for the username, then the password', () => {
    assert.equal(missingField(gmail, emptyFields()), 'Gmail address is required.');
    assert.equal(missingField(gmail, { ...emptyFields(), username: 'a' }), 'App password is required.');
    assert.equal(missingField(gmail, { ...emptyFields(), username: 'a', password: 'b' }), null);
  });

  it('checks the server and the port for a custom provider', () => {
    const fields = { ...emptyFields(), username: 'a', password: 'b', security: 'ssl' };
    assert.equal(missingField(custom, fields), 'Enter the mail server address.');
    assert.match(missingField(custom, { ...fields, host: 'imap.b.test', port: '25' }), /port must be 993/);
    assert.equal(missingField(custom, { ...fields, host: 'imap.b.test', port: '993' }), null);
  });
});

describe('portAfterSecurity', () => {
  it('switches a default port and keeps one the person typed', () => {
    assert.equal(portAfterSecurity('', 'ssl'), '993');
    assert.equal(portAfterSecurity('993', 'starttls'), '143');
    assert.equal(portAfterSecurity('143', 'ssl'), '993');
    assert.equal(portAfterSecurity('1993', 'starttls'), '1993');
  });
});

describe('sameConnection', () => {
  it('only matches the same values', () => {
    const body = connectionBody(gmail, { ...emptyFields(), username: 'a', password: 'b' });
    assert.equal(sameConnection(body, { ...body }), true);
    assert.equal(sameConnection(body, { ...body, password: 'c' }), false);
    assert.equal(sameConnection(null, body), false);
  });
});

describe('folder selection', () => {
  it('starts with the folders the server did not advise skipping', () => {
    assert.deepEqual([...defaultCopy(folders)], ['INBOX', 'Work']);
  });

  it('adds up the ticked folders', () => {
    assert.deepEqual(selectionTotals(folders, defaultCopy(folders)), { folders: 2, messages: 1300 });
    assert.equal(selectionText(folders, defaultCopy(folders)), '1,300 messages in 2 folders will be copied.');
    assert.equal(selectionText(folders, new Set()), 'No folder is selected.');
    assert.equal(selectionText(folders, new Set(['Work'])), '100 messages in 1 folder will be copied.');
  });

  it('sends the folders left out and the options', () => {
    const connection = { preset: 'gmail', username: 'a', password: 'b' };
    assert.deepEqual(startBody(connection, folders, defaultCopy(folders), '', true), { ...connection, skipFolders: ['[Gmail]/All Mail'], maxAgeMonths: null, removeWhenDone: true });
    assert.deepEqual(startBody(connection, folders, new Set(['INBOX']), '12', false), { ...connection, skipFolders: ['[Gmail]/All Mail', 'Work'], maxAgeMonths: 12, removeWhenDone: false });
  });

  it('continues an earlier import instead of using an age limit, and says the count is what is there, not what is new', () => {
    const connection = { preset: 'gmail', username: 'a', password: 'b' };
    assert.deepEqual(startBody(connection, folders, defaultCopy(folders), '12', true, 'earlier-import-id-0001'), { ...connection, skipFolders: ['[Gmail]/All Mail'], maxAgeMonths: null, removeWhenDone: true, sinceImportId: 'earlier-import-id-0001' });
    assert.equal(selectionText(folders, defaultCopy(folders), true), '1,300 messages in 2 folders are there. Only the new ones that are not in your mailbox yet will be copied.');
  });
});
