import { kv } from '@/core/kv';
import type { RemoteCollection } from '../core/types';
import { EMPTY_CONTACT, type CanonContact } from './canon';
import { FakeContactStore } from './fakes';
import { GROUP_SUFFIX, NATIVE_MAPPING_KEY, createContactsNative, type TrackedContact } from './native';

const books: RemoteCollection[] = [
  { id: 'personal', name: 'Personal', writable: true },
  { id: 'team', name: 'Team', writable: false },
];

const ada: CanonContact = {
  ...EMPTY_CONTACT,
  givenName: 'Ada',
  familyName: 'Lovelace',
  emails: [{ label: 'work', value: 'ada@example.com' }],
  phones: [
    { label: 'mobile', value: '+1 555 0100' },
    { label: 'fax', value: '+1 555 0111' },
  ],
  birthday: '1815-12-10',
};

function setup(options: ConstructorParameters<typeof FakeContactStore>[0] = {}) {
  const store = new FakeContactStore(options);
  const tracked: TrackedContact[] = [];
  const native = createContactsNative({ store, tracked: () => tracked });
  return { store, tracked, native };
}

beforeEach(() => {
  kv.clearAll();
});

describe('prepare', () => {
  it('asks for permission, and tells apart limited access', async () => {
    const { store, native } = setup();
    store.access = 'denied';
    await expect(native.prepare(books)).rejects.toMatchObject({ code: 'permission' });
    store.access = 'undetermined';
    await expect(native.prepare(books)).rejects.toMatchObject({ code: 'permission' });
    store.access = 'limited';
    await expect(native.prepare(books)).rejects.toMatchObject({
      code: 'permission',
      message: expect.stringContaining('all contacts'),
    });
    expect(store.groupNames()).toEqual([]);
  });

  it('refuses when the phone has no local container, and says so in plain words', async () => {
    const { native } = setup({ localContainer: null });
    await expect(native.prepare(books)).rejects.toMatchObject({
      code: 'no-local-source',
      message: expect.stringContaining('On My iPhone'),
    });
  });

  it('creates one group per address book in the local container, once', async () => {
    const { store, native } = setup();
    await native.prepare(books);
    await native.prepare(books);
    expect(store.groupNames().sort()).toEqual([`Personal${GROUP_SUFFIX}`, `Team${GROUP_SUFFIX}`]);
    expect([...store.storedGroups.values()].every((group) => group.containerId === 'local')).toBe(true);
  });

  it('renames the group when the address book is renamed', async () => {
    const { store, native } = setup();
    await native.prepare(books);
    const id = store.groupId(`Personal${GROUP_SUFFIX}`);
    await native.prepare([{ id: 'personal', name: 'Friends', writable: true }, books[1] as RemoteCollection]);
    expect(store.storedGroups.get(id)?.name).toBe(`Friends${GROUP_SUFFIX}`);
    expect(store.storedGroups.size).toBe(2);
  });

  it('finds its groups again by name when the saved mapping is lost', async () => {
    const { store, native } = setup();
    await native.prepare(books);
    const id = store.groupId(`Personal${GROUP_SUFFIX}`);
    kv.remove(NATIVE_MAPPING_KEY);
    const again = createContactsNative({ store, tracked: () => [] });
    await again.prepare(books);
    expect(store.storedGroups.size).toBe(2);
    const contact = await again.create('personal', ada);
    expect(store.storedGroups.get(id)?.members.has(contact)).toBe(true);
  });

  it('makes the group again when it was deleted, and puts the contacts it still has back into it', async () => {
    const { store, tracked, native } = setup();
    await native.prepare(books);
    const kept = await native.create('personal', ada);
    tracked.push({ nativeId: kept, collection: 'personal' });
    tracked.push({ nativeId: 'gone', collection: 'personal' });
    const old = store.groupId(`Personal${GROUP_SUFFIX}`);
    await store.groups?.remove(old);
    await native.prepare(books);
    const fresh = store.groupId(`Personal${GROUP_SUFFIX}`);
    expect(fresh).not.toBe(old);
    expect(store.members(fresh).map((contact) => contact.id)).toEqual([kept]);
  });
});

describe('list', () => {
  it('reads only the members of its groups and reports them under the address book id', async () => {
    const { store, native } = setup();
    await native.prepare(books);
    const personal = store.groupId(`Personal${GROUP_SUFFIX}`);
    const team = store.groupId(`Team${GROUP_SUFFIX}`);
    const one = store.addByUser({ givenName: 'One', phones: [store.labeled('mobile', '1')] }, personal);
    const two = store.addByUser({ givenName: 'Two' }, team);
    store.addByUser({ givenName: 'Private' });
    store.storedGroups.set('other', {
      name: 'Family',
      containerId: 'local',
      members: new Set([store.addByUser({ givenName: 'Kin' })]),
    });
    store.calls.read = 0;
    const listed = await native.list();
    expect(listed.map((entry) => [entry.nativeId, entry.collection, entry.item.givenName])).toEqual([
      [one, 'personal', 'One'],
      [two, 'team', 'Two'],
    ]);
    expect(store.calls.read).toBe(2);
    expect(listed[0]?.item.phones).toEqual([{ label: 'mobile', value: '1' }]);
  });

  it('lists a contact that is in two groups once', async () => {
    const { store, native } = setup();
    await native.prepare(books);
    const id = store.addByUser({ givenName: 'Both' }, store.groupId(`Personal${GROUP_SUFFIX}`));
    store.storedGroups.get(store.groupId(`Team${GROUP_SUFFIX}`))?.members.add(id);
    expect(await native.list()).toHaveLength(1);
  });
});

describe('create', () => {
  it('creates the contact in the local container and its group, and it reads back as written', async () => {
    const { store, native } = setup();
    await native.prepare(books);
    const id = await native.create('personal', ada);
    expect(store.contacts.get(id)?.containerId).toBe('local');
    expect(store.members(store.groupId(`Personal${GROUP_SUFFIX}`)).map((contact) => contact.id)).toEqual([id]);
    expect(store.members(store.groupId(`Team${GROUP_SUFFIX}`))).toEqual([]);
    expect(await native.list()).toEqual([{ nativeId: id, collection: 'personal', item: ada }]);
  });
});

describe('update', () => {
  async function created() {
    const ctx = setup();
    await ctx.native.prepare(books);
    const id = await ctx.native.create('personal', ada);
    ctx.store.editByUser(id, {
      middleName: 'Augusta',
      note: 'Met at the fair',
      photo: 'photo-bytes',
      relations: ['Byron'],
    });
    return { ...ctx, id };
  }

  it('changes only what differs and keeps what the sync does not carry', async () => {
    const { store, native, id } = await created();
    await native.update(id, {
      ...ada,
      givenName: 'Augusta',
      company: 'Engines',
      phones: [...ada.phones, { label: 'work', value: '+1 555 0122' }],
    });
    const stored = store.contacts.get(id);
    expect(stored?.givenName).toBe('Augusta');
    expect(stored?.company).toBe('Engines');
    expect(stored?.familyName).toBe('Lovelace');
    expect(stored?.middleName).toBe('Augusta');
    expect(stored?.note).toBe('Met at the fair');
    expect(stored?.photo).toBe('photo-bytes');
    expect(stored?.relations).toEqual(['Byron']);
    expect(stored?.phones.map((phone) => [phone.label, phone.value])).toEqual([
      ['mobile', '+1 555 0100'],
      ['faxWork', '+1 555 0111'],
      ['work', '+1 555 0122'],
    ]);
    expect(stored?.emails).toHaveLength(1);
    expect((await native.list())[0]?.item).toEqual({
      ...ada,
      givenName: 'Augusta',
      company: 'Engines',
      phones: [...ada.phones, { label: 'work', value: '+1 555 0122' }],
    });
  });

  it('keeps the entries that stay by id and the phone labels of entries it does not change', async () => {
    const { store, native, id } = await created();
    store.editByUser(id, { phones: [store.labeled('iPhone', '+1 555 0100'), store.labeled('Dad', '+1 555 0133')] });
    await native.update(id, {
      ...ada,
      phones: [
        { label: 'mobile', value: '+1 555 0100' },
        { label: 'other', value: '+1 555 0133' },
        { label: 'work', value: '+1 555 0144' },
      ],
    });
    expect(store.contacts.get(id)?.phones.map((phone) => [phone.label, phone.value])).toEqual([
      ['iPhone', '+1 555 0100'],
      ['Dad', '+1 555 0133'],
      ['work', '+1 555 0144'],
    ]);
  });

  it('does not write when the contact already reads as the item', async () => {
    const { store, native, id } = await created();
    await native.update(id, ada);
    expect(store.calls.patch).toEqual([]);
  });

  it('clears fields and lists', async () => {
    const { store, native, id } = await created();
    await native.update(id, { ...EMPTY_CONTACT, givenName: 'Ada' });
    const stored = store.contacts.get(id);
    expect(stored?.familyName).toBe('');
    expect(stored?.phones).toEqual([]);
    expect(stored?.emails).toEqual([]);
    expect(stored?.birthday).toBeNull();
    expect(stored?.photo).toBe('photo-bytes');
  });

  it('says so when the contact is gone', async () => {
    const { store, native, id } = await created();
    store.deleteByUser(id);
    await expect(native.update(id, ada)).rejects.toMatchObject({
      message: expect.stringContaining('no longer on the phone'),
    });
  });
});

describe('remove', () => {
  it('deletes the contact and it leaves the group', async () => {
    const { store, native } = setup();
    await native.prepare(books);
    const id = await native.create('personal', ada);
    await native.remove(id);
    expect(store.contacts.has(id)).toBe(false);
    expect(await native.list()).toEqual([]);
  });
});

describe('removeCollection and clearAll', () => {
  it('deletes the group of one address book and the contacts in it, and nothing else', async () => {
    const { store, native } = setup();
    await native.prepare(books);
    const mine = await native.create('personal', ada);
    const team = await native.create('team', ada);
    const private1 = store.addByUser({ givenName: 'Private' });
    await native.removeCollection('personal');
    expect(store.contacts.has(mine)).toBe(false);
    expect(store.contacts.has(team)).toBe(true);
    expect(store.contacts.has(private1)).toBe(true);
    expect(store.groupNames()).toEqual([`Team${GROUP_SUFFIX}`]);
    expect(JSON.stringify(kv.getJson(NATIVE_MAPPING_KEY, null))).not.toContain('personal');
  });

  it('clears every group of the sync, found by name even without the mapping, and every contact it tracks', async () => {
    const { store, tracked, native } = setup();
    await native.prepare(books);
    const a = await native.create('personal', ada);
    const b = await native.create('team', ada);
    tracked.push({ nativeId: a, collection: 'personal' }, { nativeId: b, collection: 'team' });
    const stray = store.addByUser({ givenName: 'Stray' });
    tracked.push({ nativeId: stray, collection: 'personal' });
    const family = store.addByUser({ givenName: 'Kin' });
    store.storedGroups.set('family', { name: 'Family', containerId: 'local', members: new Set([family]) });
    kv.remove(NATIVE_MAPPING_KEY);
    await createContactsNative({ store, tracked: () => tracked }).clearAll();
    expect(store.groupNames()).toEqual(['Family']);
    expect([...store.contacts.keys()]).toEqual([family]);
    expect(kv.get(NATIVE_MAPPING_KEY)).toBeNull();
  });

  it('cannot clear without permission, unless there is nothing to clear', async () => {
    const { store, native, tracked } = setup();
    store.access = 'denied';
    await expect(native.clearAll()).resolves.toBeUndefined();
    tracked.push({ nativeId: 'c1', collection: 'personal' });
    await expect(native.clearAll()).rejects.toMatchObject({ code: 'permission' });
  });
});

describe('fields the phone cannot carry', () => {
  const withNickname: CanonContact = { ...ada, nickname: 'Countess' };

  it('keeps their value from the id map, never writes them, and does not patch for them alone', async () => {
    const { store, tracked, native } = setup({ groups: false });
    const id = await native.create('personal', withNickname);
    tracked.push({ nativeId: id, collection: 'personal', base: withNickname });
    expect(store.contacts.get(id)?.nickname).toBe('');
    expect(store.contacts.get(id)?.birthday).toBeNull();
    expect((await native.list())[0]?.item).toEqual(withNickname);

    await native.update(id, { ...withNickname, nickname: 'Ada', birthday: '1900-01-01' });
    expect(store.calls.patch).toEqual([]);

    await native.update(id, { ...withNickname, nickname: 'Ada', company: 'Engines' });
    expect(store.calls.patch.map((call) => call.change)).toEqual([{ company: 'Engines' }]);
  });
});

describe('without groups (Android)', () => {
  it('only checks permission, creates contacts without a group and knows only the contacts of the id map', async () => {
    const { store, tracked, native } = setup({ groups: false });
    await native.prepare(books);
    expect(store.groupNames()).toEqual([]);
    const id = await native.create('personal', ada);
    tracked.push({ nativeId: id, collection: 'personal', base: ada });
    store.addByUser({ givenName: 'Not synced' });
    expect(await native.list()).toEqual([{ nativeId: id, collection: 'personal', item: ada }]);
    store.deleteByUser(id);
    expect(await native.list()).toEqual([]);
  });

  it('still refuses without permission', async () => {
    const { store, native } = setup({ groups: false });
    store.access = 'denied';
    await expect(native.prepare(books)).rejects.toMatchObject({ code: 'permission' });
  });

  it('removes the tracked contacts of an address book and of everything', async () => {
    const { store, tracked, native } = setup({ groups: false });
    const a = await native.create('personal', ada);
    const b = await native.create('team', ada);
    tracked.push({ nativeId: a, collection: 'personal' }, { nativeId: b, collection: 'team' });
    await native.removeCollection('personal');
    expect([...store.contacts.keys()]).toEqual([b]);
    await native.clearAll();
    expect(store.contacts.size).toBe(0);
  });
});
