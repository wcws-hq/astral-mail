import { ApiError } from '@/core/errors';
import { fingerprint } from '../core/canon';
import { SyncError } from '../feature';
import { EMPTY_CONTACT, type CanonContact } from './canon';
import { FakeContactsApi, address } from './fakes';
import { cardKey, createContactsRemote, type ContactsApi, type ContactsRemoteOptions, type KnownCard } from './remote';

/** What the id map would hold for a card whose last sync left this signature and this content. */
const knownAs = (remoteSig: string, base: CanonContact = EMPTY_CONTACT): KnownCard => ({
  remoteSig,
  base,
  baseHash: fingerprint(base),
});

function server(): FakeContactsApi {
  const api = new FakeContactsApi();
  api.addBook('personal', 'Personal');
  api.addBook('team', 'Team', { owner: 'bob', rights: { create: false, edit: false, erase: false } });
  api.addBook('gal', 'Directory', { owner: 'ada', isRemote: true });
  return api;
}

function remoteFor(api: ContactsApi, over: Partial<ContactsRemoteOptions> = {}) {
  return createContactsRemote({ api, login: 'ada', deep: false, known: () => undefined, concurrency: 2, ...over });
}

const override = (api: FakeContactsApi, over: Partial<ContactsApi>): ContactsApi => ({
  fetchBooks: (login) => api.fetchBooks(login),
  queryBook: (book, query) => api.queryBook(book, query),
  fetchHeaders: (bookId, ids) => api.fetchHeaders(bookId, ids),
  fetchEntry: (bookId, entryId) => api.fetchEntry(bookId, entryId),
  newCardId: (bookId) => api.newCardId(bookId),
  saveCard: (bookId, cardId, payload) => api.saveCard(bookId, cardId, payload),
  deleteCards: (bookId, ids) => api.deleteCards(bookId, ids),
  ...over,
});

describe('listing', () => {
  it('lists own and shared books, skips the directory, and marks a book without rights read only', async () => {
    const api = server();
    const { collections } = await remoteFor(api).list();
    expect(collections).toEqual([
      { id: 'personal', name: 'Personal', writable: true },
      { id: 'team', name: 'Team', writable: false },
    ]);
  });

  it('lists every card across the header pages and skips contact lists', async () => {
    const api = server();
    api.firstPage = 2;
    const keys = [1, 2, 3, 4, 5].map((n) =>
      api.add('personal', { id: `c${n}.vcf`, givenName: `Name${n}`, fullName: `Name${n}` }),
    );
    api.add('personal', { id: 'list.vcf', component: 'vlist', fullName: 'Friends' });
    api.add('team', { id: 't1.vcf', givenName: 'Team', fullName: 'Team' });
    const { items } = await remoteFor(api).list();
    expect(items.map((row) => row.key).sort()).toEqual([...keys, 'team/t1.vcf'].sort());
    expect(items.every((row) => row.collection === row.key.split('/')[0])).toBe(true);
    expect(api.calls.fetchHeaders).toBe(1);
    expect(api.calls.fetchEntry).toEqual([]);
  });

  it('pages through a large book a hundred cards at a time', async () => {
    const api = server();
    const keys = Array.from({ length: 230 }, (_unused, n) =>
      api.add('personal', { id: `c${n}.vcf`, givenName: `Name${n}`, fullName: `Name${n}` }),
    );
    const { items } = await remoteFor(api).list();
    expect(items).toHaveLength(keys.length);
    expect(new Set(items.map((row) => row.key)).size).toBe(230);
    expect(api.calls.fetchHeaders).toBe(3);
  });

  it('gives an empty book a collection and no items', async () => {
    const listing = await remoteFor(server()).list();
    expect(listing.items).toEqual([]);
    expect(listing.collections).toHaveLength(2);
  });

  it('builds the key from the book and card ids', () => {
    expect(cardKey('personal', 'a.vcf')).toBe('personal/a.vcf');
  });
});

describe('light signatures', () => {
  it('are stable between listings and move only with the fields of the list row', async () => {
    const api = server();
    const key = api.add('personal', {
      id: 'a.vcf',
      givenName: 'Ada',
      fullName: 'Ada',
      phones: [{ type: 'cell', value: '1' }],
    });
    const first = (await remoteFor(api).list()).items[0]?.sig;
    expect((await remoteFor(api).list()).items[0]?.sig).toBe(first);

    api.edit(key, {
      notes: ['a note'],
      addresses: [address({ street: '1 Main St' })],
      urls: [{ type: 'home', value: 'https://a.example' }],
    });
    expect((await remoteFor(api).list()).items[0]?.sig).toBe(first);

    api.edit(key, { surname: 'Lovelace' });
    expect((await remoteFor(api).list()).items[0]?.sig).not.toBe(first);
  });

  it('reuse the content part the id map remembers, and say unknown for a card it has not seen', async () => {
    const api = server();
    const key = api.add('personal', { id: 'a.vcf', givenName: 'Ada', fullName: 'Ada' });
    const unknown = (await remoteFor(api).list()).items[0]?.sig ?? '';
    expect(unknown.endsWith('|?')).toBe(true);
    const header = unknown.split('|')[0];
    const known = `${header}|abc123`;
    const row = (await remoteFor(api, { known: (k) => (k === key ? knownAs(known) : undefined) }).list()).items[0];
    expect(row?.sig).toBe(known);
    const moved = (await remoteFor(api, { known: () => knownAs('otherheader|abc123') }).list()).items[0];
    expect(moved?.sig).toBe(unknown);
    expect((await remoteFor(api, { known: () => knownAs('') }).list()).items[0]?.sig).toBe(unknown);
  });
});

describe('deep signatures', () => {
  it('cover the content, with nothing random in them', async () => {
    const api = server();
    const key = api.add('personal', { id: 'a.vcf', givenName: 'Ada', fullName: 'Ada' });
    const first = (await remoteFor(api, { deep: true }).list()).items[0]?.sig;
    expect((await remoteFor(api, { deep: true }).list()).items[0]?.sig).toBe(first);

    api.edit(key, { notes: ['unsynced'], customFields: { '1': 'blue' }, hasPhoto: true });
    expect((await remoteFor(api, { deep: true }).list()).items[0]?.sig).toBe(first);

    api.edit(key, { addresses: [address({ street: '1 Main St' })] });
    const withAddress = (await remoteFor(api, { deep: true }).list()).items[0]?.sig;
    expect(withAddress).not.toBe(first);

    api.edit(key, { birthday: '1815-12-10' });
    expect((await remoteFor(api, { deep: true }).list()).items[0]?.sig).not.toBe(withAddress);
  });

  it('are what the next light pass sees, so a deep pass does not make the light one reload everything', async () => {
    const api = server();
    const key = api.add('personal', { id: 'a.vcf', givenName: 'Ada', fullName: 'Ada' });
    const deep = (await remoteFor(api, { deep: true }).list()).items[0]?.sig ?? '';
    const light = await remoteFor(api, { known: (k) => (k === key ? knownAs(deep) : undefined) }).list();
    expect(light.items[0]?.sig).toBe(deep);
  });

  it('hand the cards they read to load instead of reading them again', async () => {
    const api = server();
    const key = api.add('personal', { id: 'a.vcf', givenName: 'Ada', fullName: 'Ada' });
    const remote = remoteFor(api, { deep: true });
    await remote.list();
    expect(api.calls.fetchEntry).toEqual([key]);
    expect((await remote.load(key))?.givenName).toBe('Ada');
    expect(api.calls.fetchEntry).toEqual([key]);
    await remote.load(key);
    expect(api.calls.fetchEntry).toEqual([key, key]);
  });

  it('do not keep a card whose signature the id map already has', async () => {
    const api = server();
    const key = api.add('personal', { id: 'a.vcf', givenName: 'Ada', fullName: 'Ada' });
    const sig = (await remoteFor(api, { deep: true }).list()).items[0]?.sig;
    const remote = remoteFor(api, { deep: true, known: () => knownAs(sig ?? '') });
    await remote.list();
    api.calls.fetchEntry.length = 0;
    await remote.load(key);
    expect(api.calls.fetchEntry).toEqual([key]);
  });

  it('leave out a card that vanished while it was read, and mark one that failed to read as unknown', async () => {
    const api = server();
    api.add('personal', { id: 'a.vcf', givenName: 'Ada', fullName: 'Ada' });
    api.add('personal', { id: 'b.vcf', givenName: 'Bob', fullName: 'Bob' });
    const flaky = override(api, {
      fetchEntry: (bookId, entryId) =>
        entryId === 'a.vcf'
          ? Promise.reject(new ApiError(500, 'oops', 'Server error'))
          : api.fetchEntry(bookId, entryId),
    });
    const { items } = await remoteFor(flaky, { deep: true }).list();
    expect(items.find((row) => row.key === 'personal/a.vcf')?.sig.endsWith('|?')).toBe(true);
    expect(items.find((row) => row.key === 'personal/b.vcf')?.sig.endsWith('|?')).toBe(false);

    const gone = override(api, { fetchEntry: () => Promise.reject(new ApiError(404, 'not_found', 'Not found')) });
    expect((await remoteFor(gone, { deep: true }).list()).items).toEqual([]);
  });

  it('let a lost session end the listing', async () => {
    const api = server();
    api.add('personal', { id: 'a.vcf', givenName: 'Ada', fullName: 'Ada' });
    const expired = override(api, {
      fetchEntry: () => Promise.reject(new ApiError(401, 'unauthorized', 'Signed out')),
    });
    await expect(remoteFor(expired, { deep: true }).list()).rejects.toMatchObject({ status: 401 });
  });
});

describe('load and exists', () => {
  it('loads the canonical contact, and null when the card is gone', async () => {
    const api = server();
    const key = api.add('personal', {
      id: 'a.vcf',
      givenName: 'Ada',
      surname: 'Lovelace',
      org: 'Engines',
      title: 'Count',
      emails: [{ type: 'work', value: 'ada@example.com' }],
      phones: [{ type: 'cell,pref', value: '+1 555 0100' }],
      addresses: [
        address({ type: 'home', street: '1 Main St', street2: 'Apt 2', locality: 'Town', postalcode: '12345' }),
      ],
      birthday: '1815-12-10',
    });
    const remote = remoteFor(api);
    expect(await remote.load(key)).toEqual({
      givenName: 'Ada',
      familyName: 'Lovelace',
      nickname: '',
      company: 'Engines',
      jobTitle: 'Count',
      emails: [{ label: 'work', value: 'ada@example.com' }],
      phones: [{ label: 'mobile', value: '+1 555 0100' }],
      urls: [],
      addresses: [
        { label: 'home', street: '1 Main St\nApt 2', city: 'Town', region: '', postalCode: '12345', country: '' },
      ],
      birthday: '1815-12-10',
    });
    api.delete(key);
    expect(await remote.load(key)).toBeNull();
  });

  it('answers exists true for a card that is there (also a list), false for a missing one, and passes other errors on', async () => {
    const api = server();
    const key = api.add('personal', { id: 'a.vcf', givenName: 'Ada' });
    const list = api.add('personal', { id: 'l.vcf', component: 'vlist' });
    const remote = remoteFor(api);
    expect(await remote.exists(key)).toBe(true);
    expect(await remote.exists(list)).toBe(true);
    expect(await remote.exists('personal/none.vcf')).toBe(false);
    const broken = override(api, { fetchEntry: () => Promise.reject(new ApiError(500, 'oops', 'Server error')) });
    await expect(remoteFor(broken).exists(key)).rejects.toMatchObject({ status: 500 });
  });
});

describe('create', () => {
  const ada = {
    givenName: 'Ada',
    familyName: 'Lovelace',
    nickname: '',
    company: 'Engines',
    jobTitle: '',
    emails: [{ label: 'work', value: 'ada@example.com' }],
    phones: [{ label: 'mobile', value: '+1 555 0100' }],
    urls: [],
    addresses: [],
    birthday: '',
  };

  it('saves a new card under a reserved id, with a derived display name, and returns what reads back', async () => {
    const api = server();
    const created = await remoteFor(api).create('personal', ada);
    expect(created.key).toMatch(/^personal\/new\d+\.vcf$/);
    expect(created.sig).toBe('');
    expect(created.item).toEqual(ada);
    const stored = api.card(created.key);
    expect(stored.fullName).toBe('Ada Lovelace');
    expect(stored.phones).toEqual([{ type: 'cell', value: '+1 555 0100' }]);
    expect(stored.emails).toEqual([{ type: 'work', value: 'ada@example.com' }]);
  });

  it('retries a duplicate with the ignore flag', async () => {
    const api = server();
    api.detectDuplicates = true;
    api.add('personal', { id: 'x.vcf', fullName: 'Ada Lovelace' });
    const created = await remoteFor(api).create('personal', ada);
    expect(api.calls.saveCard.map((call) => call.payload.ignoreDuplicate)).toEqual([undefined, 1]);
    expect(api.card(created.key).givenName).toBe('Ada');
  });

  it('refuses with forbidden in a book where the person may not add cards', async () => {
    const api = server();
    await expect(remoteFor(api).create('team', ada)).rejects.toMatchObject({ code: 'forbidden' });
    expect(api.calls.saveCard).toEqual([]);
  });

  it('turns a 403 of the save into forbidden', async () => {
    const api = server();
    const refusing = override(api, { saveCard: () => Promise.reject(new ApiError(403, 'forbidden', 'Access denied')) });
    await expect(remoteFor(refusing).create('personal', ada)).rejects.toBeInstanceOf(SyncError);
  });
});

describe('update', () => {
  function seeded() {
    const api = server();
    const key = api.add('personal', {
      id: 'a.vcf',
      fullName: 'Ada Lovelace',
      givenName: 'Ada',
      surname: 'Lovelace',
      org: 'Engines',
      orgs: ['Research'],
      role: 'Lead',
      screenName: 'ada_l',
      notes: ['Met at the fair'],
      categories: ['VIP'],
      customFields: { '1': 'blue' },
      hasPhoto: true,
      emails: [{ type: 'internet,pref', value: 'ada@example.com' }],
      phones: [{ type: 'cell,pref', value: '+1 555 0100' }],
      addresses: [address({ type: 'home', postoffice: 'Box 7', street: '1 Main St', locality: 'Town' })],
    });
    return { api, key };
  }

  it('patches the canonical fields onto the full card and loses nothing else', async () => {
    const { api, key } = seeded();
    const remote = remoteFor(api);
    const current = await remote.load(key);
    if (!current) throw new Error('card missing');
    const result = await remote.update(key, {
      ...current,
      givenName: 'Augusta',
      phones: [...current.phones, { label: 'work', value: '+1 555 0111' }],
    });
    const stored = api.card(key);
    expect(stored.givenName).toBe('Augusta');
    expect(stored.fullName).toBe('Augusta Lovelace');
    expect(stored.orgs).toEqual(['Research']);
    expect(stored.role).toBe('Lead');
    expect(stored.screenName).toBe('ada_l');
    expect(stored.notes).toEqual(['Met at the fair']);
    expect(stored.categories).toEqual(['VIP']);
    expect(stored.customFields).toEqual({ '1': 'blue' });
    expect(stored.hasPhoto).toBe(true);
    expect(stored.addresses[0]?.postoffice).toBe('Box 7');
    expect(stored.emails).toEqual([{ type: 'internet,pref', value: 'ada@example.com' }]);
    expect(stored.phones).toEqual([
      { type: 'cell,pref', value: '+1 555 0100' },
      { type: 'work', value: '+1 555 0111' },
    ]);
    expect(result.sig).toBe('');
    expect(result.item.givenName).toBe('Augusta');
    expect(api.calls.saveCard.at(-1)?.payload.ignoreDuplicate).toBe(1);
  });

  it('keeps a display name that somebody typed', async () => {
    const { api, key } = seeded();
    api.edit(key, { fullName: 'Countess of Lovelace' });
    const remote = remoteFor(api);
    const current = await remote.load(key);
    if (!current) throw new Error('card missing');
    await remote.update(key, { ...current, givenName: 'Augusta' });
    expect(api.card(key).fullName).toBe('Countess of Lovelace');
  });

  it('merges with the card as it is now when it changed in a way the listing did not show', async () => {
    const { api, key } = seeded();
    const base = await remoteFor(api).load(key);
    if (!base) throw new Error('card missing');
    api.edit(key, {
      phones: [...api.card(key).phones, { type: 'work', value: '+1 555 0111' }],
      birthday: '1815-12-10',
    });
    const remote = remoteFor(api, { known: () => knownAs('x|?', base) });
    const result = await remote.update(key, {
      ...base,
      phones: [...base.phones, { label: 'home', value: '+1 555 0122' }],
      company: 'Analytical Engines',
    });
    expect(result.item.phones.map((phone) => phone.value)).toEqual(['+1 555 0100', '+1 555 0111', '+1 555 0122']);
    expect(result.item.birthday).toBe('1815-12-10');
    expect(result.item.company).toBe('Analytical Engines');
    expect(api.card(key).birthday).toBe('1815-12-10');
  });

  it('writes the item as it is when the card is what the last sync left', async () => {
    const { api, key } = seeded();
    const base = await remoteFor(api).load(key);
    if (!base) throw new Error('card missing');
    const remote = remoteFor(api, { known: () => knownAs('x|?', base) });
    const result = await remote.update(key, { ...base, jobTitle: 'Countess' });
    expect(result.item).toEqual({ ...base, jobTitle: 'Countess' });
  });

  it('turns a refused save into forbidden', async () => {
    const api = server();
    const key = api.add('team', { id: 't.vcf', givenName: 'Team' });
    const remote = remoteFor(api);
    const current = await remote.load(key);
    if (!current) throw new Error('card missing');
    await expect(remote.update(key, { ...current, givenName: 'Changed' })).rejects.toMatchObject({ code: 'forbidden' });
    expect(api.card(key).givenName).toBe('Team');
  });
});

describe('remove', () => {
  it('deletes the card, and treats a refusal as forbidden', async () => {
    const api = server();
    const key = api.add('personal', { id: 'a.vcf' });
    const shared = api.add('team', { id: 't.vcf' });
    const remote = remoteFor(api);
    await remote.remove(key);
    expect(api.book('personal').cards.size).toBe(0);
    await expect(remote.remove(shared)).rejects.toMatchObject({ code: 'forbidden' });
    expect(api.book('team').cards.size).toBe(1);
  });

  it('does not mind a card that is gone already', async () => {
    const api = server();
    const gone = override(api, { deleteCards: () => Promise.reject(new ApiError(404, 'not_found', 'Not found')) });
    await expect(remoteFor(gone).remove('personal/none.vcf')).resolves.toBeUndefined();
  });
});
