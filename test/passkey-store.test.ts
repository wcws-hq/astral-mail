import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  MAX_PASSKEYS_PER_USER,
  MAX_PASSKEYS_TOTAL,
  PasskeyStore,
  PasskeyStoreError,
  newPasskeyId,
  newUserHandle,
  type StoredPasskey,
} from '../server/passkey-store.ts';

const salt = Buffer.alloc(32, 1).toString('base64url');
const wrapped = Buffer.alloc(100, 2).toString('base64url');

function passkey(n: number, overrides: Partial<StoredPasskey> = {}): StoredPasskey {
  return {
    pid: newPasskeyId(),
    credentialId: Buffer.from(`credential-${n}`).toString('base64url'),
    publicKey: Buffer.from(`key-${n}`).toString('base64url'),
    counter: 0,
    transports: ['internal'],
    salt,
    wrapped,
    name: `Key ${n}`,
    createdAt: 1_700_000_000_000,
    lastUsedAt: null,
    ...overrides,
  };
}

async function tempFile(): Promise<string> {
  return path.join(await mkdtemp(path.join(os.tmpdir(), 'passkey-store-')), 'passkeys.json');
}

describe('PasskeyStore', () => {
  it('creates a private, empty file, and keeps what is added across a restart', async () => {
    const file = await tempFile();
    const store = await PasskeyStore.open(file);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const handle = newUserHandle();
    const first = passkey(1);
    assert.equal(await store.add('Alice@Example.test ', first, handle), 'ok');
    assert.equal(await store.add('alice@example.test', passkey(2), 'ignored-for-existing-user'), 'ok');

    const reopened = await PasskeyStore.open(file);
    assert.equal(reopened.size, 2);
    assert.equal(reopened.userHandle('ALICE@example.test'), handle);
    assert.deepEqual(reopened.list('alice@example.test')[0], first);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(await readdir(path.dirname(file)), ['passkeys.json'], 'no temp file is left behind');
  });

  it('tightens a file that was readable by others', async () => {
    const file = await tempFile();
    await PasskeyStore.open(file);
    await chmod(file, 0o644);
    await PasskeyStore.open(file);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  });

  it('enforces the per-user and total limits and refuses duplicate credentials', async () => {
    const store = await PasskeyStore.open(await tempFile());
    const handle = newUserHandle();
    for (let n = 0; n < MAX_PASSKEYS_PER_USER; n += 1) assert.equal(await store.add('a@example.test', passkey(n), handle), 'ok');
    assert.equal(await store.add('a@example.test', passkey(99), handle), 'user_limit');
    assert.equal(await store.add('b@example.test', passkey(3), newUserHandle()), 'duplicate', 'a credential belongs to one account');
    assert.equal(store.size, MAX_PASSKEYS_PER_USER);
  });

  it('replaces a passkey in one write, even when the account is at its limit', async () => {
    const store = await PasskeyStore.open(await tempFile());
    const handle = newUserHandle();
    const old = passkey(0);
    await store.add('a@example.test', old, handle);
    for (let n = 1; n < MAX_PASSKEYS_PER_USER; n += 1) await store.add('a@example.test', passkey(n), handle);
    assert.equal(await store.add('a@example.test', passkey(50), handle), 'user_limit');
    assert.equal(await store.add('a@example.test', passkey(50), handle, old.pid), 'ok');
    assert.equal(store.list('a@example.test').length, MAX_PASSKEYS_PER_USER);
    assert.equal(store.find('a@example.test', old.credentialId), undefined);
  });

  it('renames, records use, and removes the ciphertext with the passkey', async () => {
    const file = await tempFile();
    const store = await PasskeyStore.open(file);
    const entry = passkey(1);
    await store.add('a@example.test', entry, newUserHandle());
    assert.equal(await store.rename('a@example.test', entry.pid, 'Laptop'), true);
    assert.equal(await store.rename('b@example.test', entry.pid, 'Mine now'), false, 'another account cannot touch it');
    await store.recordUse('a@example.test', entry.credentialId, 7, 1_800_000_000_000);
    const [saved] = (await PasskeyStore.open(file)).list('a@example.test');
    assert.equal(saved?.name, 'Laptop');
    assert.equal(saved?.counter, 7);
    assert.equal(saved?.lastUsedAt, 1_800_000_000_000);

    assert.equal(await store.remove('a@example.test', entry.pid), true);
    assert.equal(await store.remove('a@example.test', entry.pid), false);
    assert.equal(store.hasPasskeys('a@example.test'), false);
    assert.ok(!(await readFile(file, 'utf8')).includes(wrapped), 'the wrapped password is gone from disk');
  });

  it('undoes a change that could not be written and keeps working afterwards', async () => {
    // The final rename fails when the target path has become a directory.
    const file = await tempFile();
    const store = await PasskeyStore.open(file);
    await store.add('a@example.test', passkey(1), newUserHandle());
    await rm(file);
    await mkdir(file);
    await assert.rejects(store.add('a@example.test', passkey(2), newUserHandle()));
    assert.equal(store.list('a@example.test').length, 1, 'memory matches what is on disk');
    assert.equal(store.size, 1);
    assert.deepEqual((await readdir(path.dirname(file))).filter((name) => name.endsWith('.tmp')), [], 'temp file cleaned up');
    await rm(file, { recursive: true });
    assert.equal(await store.add('a@example.test', passkey(3), newUserHandle()), 'ok', 'later changes still work');
  });

  it('refuses a damaged or unsafe file and leaves it untouched', async () => {
    const cases: [string, string][] = [
      ['not json', '{nope'],
      ['wrong version', JSON.stringify({ version: 2, users: {} })],
      ['unexpected field', JSON.stringify({ version: 1, users: {}, extra: true })],
      ['unnormalised email', JSON.stringify({ version: 1, users: { 'A@Example.test': { userHandle: newUserHandle(), passkeys: [passkey(1)] } } })],
      ['bad salt', JSON.stringify({ version: 1, users: { 'a@example.test': { userHandle: newUserHandle(), passkeys: [passkey(1, { salt: 'AAAA' })] } } })],
      ['control characters in a name', JSON.stringify({ version: 1, users: { 'a@example.test': { userHandle: newUserHandle(), passkeys: [passkey(1, { name: 'bad\u0007name' })] } } })],
      [
        'duplicate credential',
        JSON.stringify({
          version: 1,
          users: {
            'a@example.test': { userHandle: newUserHandle(), passkeys: [passkey(1)] },
            'b@example.test': { userHandle: newUserHandle(), passkeys: [passkey(1)] },
          },
        }),
      ],
    ];
    for (const [label, content] of cases) {
      const file = await tempFile();
      await writeFile(file, content);
      await assert.rejects(PasskeyStore.open(file), PasskeyStoreError, label);
      assert.equal(await readFile(file, 'utf8'), content, `${label}: file untouched`);
    }
  });

  it('enforces the total limit when adding, and refuses a file that is over it', async () => {
    const usersOf = (count: number) =>
      Object.fromEntries(
        Array.from({ length: Math.ceil(count / MAX_PASSKEYS_PER_USER) }, (_, user) => [
          `user${user}@example.test`,
          {
            userHandle: newUserHandle(),
            passkeys: Array.from({ length: Math.min(MAX_PASSKEYS_PER_USER, count - user * MAX_PASSKEYS_PER_USER) }, (_, n) => passkey(user * 100 + n)),
          },
        ]),
      );
    const full = await tempFile();
    await writeFile(full, JSON.stringify({ version: 1, users: usersOf(MAX_PASSKEYS_TOTAL) }));
    const store = await PasskeyStore.open(full);
    assert.equal(store.size, MAX_PASSKEYS_TOTAL);
    assert.equal(await store.add('new@example.test', passkey(999_999), newUserHandle()), 'total_limit');
    assert.equal(store.size, MAX_PASSKEYS_TOTAL);

    const over = await tempFile();
    await writeFile(over, JSON.stringify({ version: 1, users: usersOf(MAX_PASSKEYS_TOTAL + 1) }));
    await assert.rejects(PasskeyStore.open(over), PasskeyStoreError);
  });

  it('fails clearly when the directory is missing', async () => {
    const file = path.join(await mkdtemp(path.join(os.tmpdir(), 'passkey-store-')), 'missing', 'passkeys.json');
    await assert.rejects(PasskeyStore.open(file), (error: unknown) => error instanceof PasskeyStoreError && /PASSKEY_STORE_PATH/.test(error.message));
  });
});

describe('PasskeyStore robustness', () => {
  it('removes temp files a crash left behind, and nothing else', async () => {
    const file = await tempFile();
    const directory = path.dirname(file);
    await PasskeyStore.open(file);
    const leftover = `${file}.0123456789ab.tmp`;
    const unrelated = path.join(directory, 'notes.tmp');
    await writeFile(leftover, '{}');
    await writeFile(unrelated, 'keep');
    await PasskeyStore.open(file);
    const names = await readdir(directory);
    assert.deepEqual(names.sort(), ['notes.tmp', 'passkeys.json']);
  });

  it('never files an account under __proto__, and a file that names one does not touch Object.prototype', async () => {
    const store = await PasskeyStore.open(await tempFile());
    await assert.rejects(() => store.add('__proto__', passkey(1), newUserHandle()), PasskeyStoreError);
    assert.equal(store.size, 0);
    const file = await tempFile();
    await writeFile(file, `{"version":1,"users":{"__proto__":{"userHandle":"${Buffer.alloc(32, 3).toString('base64url')}","passkeys":[]}}}`);
    const reopened = await PasskeyStore.open(file);
    assert.equal(reopened.size, 0);
    assert.equal(({} as Record<string, unknown>)['passkeys'], undefined);
  });
});
