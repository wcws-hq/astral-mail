/**
 * The contacts adapters wired to the real engine: the SOGo fake behind the remote adapter, the in-memory phone behind the
 * native adapter, a real id map and runSync.
 */
import { kv } from '@/core/kv';
import { runSync } from '../core/engine';
import { IdMap } from '../core/id-map';
import { DEFAULT_PLAN_OPTIONS } from '../core/plan';
import type { FeatureReport } from '../feature';
import { mergeContacts, type CanonContact } from './canon';
import { FakeContactStore, FakeContactsApi, address } from './fakes';
import { GROUP_SUFFIX, createContactsNative } from './native';
import { createContactsRemote } from './remote';

class Harness {
  readonly api = new FakeContactsApi();
  readonly store = new FakeContactStore();
  idMap = new IdMap<CanonContact>();
  private clock = 1000;

  constructor() {
    this.api.addBook('personal', 'Personal');
    this.api.addBook('team', 'Team', { owner: 'bob', rights: { create: false, edit: false, erase: false } });
  }

  async sync(deep = false): Promise<FeatureReport> {
    this.clock += 1000;
    return runSync({
      feature: 'contacts',
      reason: deep ? 'manual' : 'foreground',
      idMap: this.idMap,
      remote: createContactsRemote({
        api: this.api,
        login: 'ada',
        deep,
        known: (key) => this.idMap.get(key),
        concurrency: 2,
      }),
      native: createContactsNative({
        store: this.store,
        tracked: () => this.idMap.records().map(({ nativeId, collection, base }) => ({ nativeId, collection, base })),
      }),
      merge: mergeContacts,
      mapOptions: DEFAULT_PLAN_OPTIONS,
      now: () => this.clock,
      concurrency: 2,
    });
  }

  /** The id map and the saved group mapping are gone, as after a damaged storage. */
  loseMemory(): void {
    this.idMap = new IdMap<CanonContact>();
    kv.clearAll();
  }

  group(book: 'personal' | 'team'): string {
    return this.store.groupId(`${book === 'personal' ? 'Personal' : 'Team'}${GROUP_SUFFIX}`);
  }

  /** The phone contact that belongs to a server card. */
  nativeOf(key: string): string {
    const record = this.idMap.get(key);
    if (!record) throw new Error(`No record for ${key}`);
    return record.nativeId;
  }
}

const NOTHING = {
  createdNative: 0,
  updatedNative: 0,
  deletedNative: 0,
  createdRemote: 0,
  updatedRemote: 0,
  deletedRemote: 0,
  linked: 0,
  reverted: 0,
};

function seed(h: Harness) {
  const ada = h.api.add('personal', {
    id: 'ada.vcf',
    fullName: 'Ada Lovelace',
    givenName: 'Ada',
    surname: 'Lovelace',
    org: 'Engines',
    emails: [{ type: 'internet,pref', value: 'ada@example.com' }],
    phones: [{ type: 'cell,pref', value: '+1 555 0100' }],
    addresses: [address({ type: 'home', postoffice: 'Box 7', street: '1 Main St', locality: 'Town' })],
    notes: ['Met at the fair'],
    categories: ['VIP'],
    hasPhoto: true,
  });
  const bob = h.api.add('personal', {
    id: 'bob.vcf',
    fullName: 'Bob Byron',
    givenName: 'Bob',
    surname: 'Byron',
    birthday: '1788-01-22',
  });
  const cara = h.api.add('personal', { id: 'cara.vcf', fullName: 'Cara', givenName: 'Cara' });
  const team = h.api.add('team', { id: 'team.vcf', fullName: 'Team Lead', givenName: 'Team', surname: 'Lead' });
  return { ada, bob, cara, team };
}

beforeEach(() => {
  kv.clearAll();
});

describe('first run and quiet runs', () => {
  it('pulls everything into the groups of the phone, then does nothing', async () => {
    const h = new Harness();
    const keys = seed(h);
    const first = await h.sync();
    expect(first.errors).toEqual([]);
    expect(first.fatal).toBeUndefined();
    expect(first.counts).toEqual({ ...NOTHING, createdNative: 4 });
    expect(
      h.store
        .members(h.group('personal'))
        .map((c) => c.givenName)
        .sort(),
    ).toEqual(['Ada', 'Bob', 'Cara']);
    expect(h.store.members(h.group('team')).map((c) => c.givenName)).toEqual(['Team']);
    const phone = h.store.contacts.get(h.nativeOf(keys.ada));
    expect(phone?.phones.map((p) => [p.label, p.value])).toEqual([['mobile', '+1 555 0100']]);
    expect(phone?.emails.map((p) => [p.label, p.value])).toEqual([['other', 'ada@example.com']]);
    expect(phone?.addresses[0]?.street).toBe('1 Main St');
    expect(h.store.contacts.get(h.nativeOf(keys.bob))?.birthday).toEqual({ year: 1788, month: 1, day: 22 });

    h.api.calls.fetchEntry.length = 0;
    const second = await h.sync();
    expect(second.counts).toEqual(NOTHING);
    expect(second.errors).toEqual([]);
    expect(h.api.calls.fetchEntry).toEqual([]);
    expect(h.api.calls.saveCard).toEqual([]);
  });

  it('stays quiet through a deep pass, and the light pass after it reads nothing again', async () => {
    const h = new Harness();
    seed(h);
    await h.sync();
    const deep = await h.sync(true);
    expect(deep.counts).toEqual(NOTHING);
    expect(deep.errors).toEqual([]);
    h.api.calls.fetchEntry.length = 0;
    const light = await h.sync();
    expect(light.counts).toEqual(NOTHING);
    expect(h.api.calls.fetchEntry).toEqual([]);
    expect(h.api.calls.saveCard).toEqual([]);
  });
});

describe('changes on the phone', () => {
  it('pushes an edit to the server, patched onto the full card, and then settles', async () => {
    const h = new Harness();
    const keys = seed(h);
    await h.sync();
    const id = h.nativeOf(keys.ada);
    h.store.editByUser(id, {
      company: 'Analytical Engines',
      phones: [h.store.labeled('iPhone', '+1 555 0100'), h.store.labeled('work', '+1 555 0199')],
    });
    const report = await h.sync();
    expect(report.counts).toEqual({ ...NOTHING, updatedRemote: 1 });
    const card = h.api.card(keys.ada);
    expect(card.org).toBe('Analytical Engines');
    expect(card.phones).toEqual([
      { type: 'cell,pref', value: '+1 555 0100' },
      { type: 'work', value: '+1 555 0199' },
    ]);
    expect(card.notes).toEqual(['Met at the fair']);
    expect(card.categories).toEqual(['VIP']);
    expect(card.hasPhoto).toBe(true);
    expect(card.addresses[0]?.postoffice).toBe('Box 7');
    expect(card.emails).toEqual([{ type: 'internet,pref', value: 'ada@example.com' }]);
    expect(h.store.contacts.get(id)?.phones.map((p) => p.label)).toEqual(['iPhone', 'work']);

    expect((await h.sync()).counts).toEqual(NOTHING);
    expect((await h.sync(true)).counts).toEqual(NOTHING);
    expect((await h.sync()).counts).toEqual(NOTHING);
  });

  it('uploads a contact the person added to the group, and nothing else on the phone', async () => {
    const h = new Harness();
    seed(h);
    await h.sync();
    const mine = h.store.addByUser(
      {
        givenName: 'Dan',
        familyName: 'Defoe',
        phones: [h.store.labeled('Mobile', '555 0123'), h.store.labeled('faxHome', '555 0124')],
      },
      h.group('personal'),
    );
    h.store.addByUser({ givenName: 'Private', phones: [h.store.labeled('mobile', '555 9999')] });
    const report = await h.sync();
    expect(report.counts).toEqual({ ...NOTHING, createdRemote: 1 });
    const created = [...h.api.book('personal').cards.values()].find((card) => card.givenName === 'Dan');
    expect(created?.fullName).toBe('Dan Defoe');
    expect(created?.phones).toEqual([
      { type: 'cell', value: '555 0123' },
      { type: 'fax', value: '555 0124' },
    ]);
    expect([...h.api.book('personal').cards.values()].some((card) => card.givenName === 'Private')).toBe(false);
    expect(h.idMap.getByNativeId(mine)).toBeDefined();
    expect((await h.sync()).counts).toEqual(NOTHING);
    expect((await h.sync(true)).counts).toEqual(NOTHING);
  });

  it('deletes on the server what was deleted on the phone, and what was taken out of the group', async () => {
    const h = new Harness();
    const keys = seed(h);
    await h.sync();
    h.store.deleteByUser(h.nativeOf(keys.bob));
    h.store.storedGroups.get(h.group('personal'))?.members.delete(h.nativeOf(keys.cara));
    const report = await h.sync();
    expect(report.counts).toEqual({ ...NOTHING, deletedRemote: 2 });
    expect([...h.api.book('personal').cards.keys()]).toEqual(['ada.vcf']);
    expect(h.idMap.get(keys.bob)).toBeUndefined();
  });
});

describe('changes on the server', () => {
  it('pulls an edit that shows in the list row', async () => {
    const h = new Harness();
    const keys = seed(h);
    await h.sync();
    h.api.edit(keys.ada, { surname: 'King', fullName: 'Ada King', phones: [{ type: 'work', value: '+1 555 0100' }] });
    const report = await h.sync();
    expect(report.counts).toEqual({ ...NOTHING, updatedNative: 1 });
    const phone = h.store.contacts.get(h.nativeOf(keys.ada));
    expect(phone?.familyName).toBe('King');
    expect(phone?.phones.map((p) => [p.label, p.value])).toEqual([['work', '+1 555 0100']]);
    expect((await h.sync()).counts).toEqual(NOTHING);
  });

  it('only sees an edit of an address in a deep pass', async () => {
    const h = new Harness();
    const keys = seed(h);
    await h.sync();
    h.api.edit(keys.ada, {
      addresses: [address({ type: 'work', street: '9 Side St', locality: 'Village' })],
      urls: [{ type: 'home', value: 'https://ada.example' }],
      birthday: '1815-12-10',
    });
    expect((await h.sync()).counts).toEqual(NOTHING);
    const deep = await h.sync(true);
    expect(deep.counts).toEqual({ ...NOTHING, updatedNative: 1 });
    const phone = h.store.contacts.get(h.nativeOf(keys.ada));
    expect(phone?.addresses.map((a) => [a.label, a.street, a.city])).toEqual([['work', '9 Side St', 'Village']]);
    expect(phone?.urls.map((u) => [u.label, u.value])).toEqual([['homepage', 'https://ada.example']]);
    expect(phone?.birthday).toEqual({ year: 1815, month: 12, day: 10 });
    expect((await h.sync(true)).counts).toEqual(NOTHING);
  });

  it('removes from the phone what was deleted on the server', async () => {
    const h = new Harness();
    const keys = seed(h);
    await h.sync();
    const id = h.nativeOf(keys.cara);
    h.api.delete(keys.cara);
    const report = await h.sync();
    expect(report.counts).toEqual({ ...NOTHING, deletedNative: 1 });
    expect(h.store.contacts.has(id)).toBe(false);
  });

  it('does not delete on the server what only left the listing, and removes the phone copy', async () => {
    const h = new Harness();
    const keys = seed(h);
    await h.sync();
    h.api.edit(keys.bob, { component: 'vlist' });
    h.api.calls.deleteCards.length = 0;
    const report = await h.sync();
    expect(report.counts).toEqual({ ...NOTHING, deletedNative: 1 });
    expect(h.api.calls.deleteCards).toEqual([]);
    expect(h.api.book('personal').cards.has('bob.vcf')).toBe(true);
  });

  it('keeps an edit made on the phone to a card that left the listing, and never deletes it on the server', async () => {
    const h = new Harness();
    const keys = seed(h);
    await h.sync();
    h.api.edit(keys.bob, { component: 'vlist' });
    const id = h.nativeOf(keys.bob);
    h.store.editByUser(id, { givenName: 'Robert' });
    const report = await h.sync();
    expect(h.api.calls.deleteCards).toEqual([]);
    expect(h.store.contacts.get(id)?.givenName).toBe('Robert');
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]?.message).toContain('list');
    expect(h.api.book('personal').cards.has('bob.vcf')).toBe(true);
  });

  it('removes the group and its contacts when an address book disappears from the server', async () => {
    const h = new Harness();
    seed(h);
    await h.sync();
    h.api.books.splice(1, 1);
    const report = await h.sync();
    expect(report.counts.deletedNative).toBe(1);
    expect(h.store.groupNames()).toEqual([`Personal${GROUP_SUFFIX}`]);
    expect(h.store.contacts.size).toBe(3);
    expect(h.api.book('personal').cards.size).toBe(3);
    expect(h.api.calls.deleteCards).toEqual([]);
  });
});

describe('both sides', () => {
  it('merges edits of different fields', async () => {
    const h = new Harness();
    const keys = seed(h);
    await h.sync();
    h.store.editByUser(h.nativeOf(keys.ada), { jobTitle: 'Countess' });
    h.api.edit(keys.ada, { surname: 'King', fullName: 'Ada King' });
    const report = await h.sync();
    expect(report.counts).toEqual({ ...NOTHING, updatedRemote: 1, updatedNative: 1 });
    expect(report.conflicts).toBe(0);
    expect(h.api.card(keys.ada).title).toBe('Countess');
    expect(h.api.card(keys.ada).surname).toBe('King');
    const phone = h.store.contacts.get(h.nativeOf(keys.ada));
    expect(phone?.jobTitle).toBe('Countess');
    expect(phone?.familyName).toBe('King');
    expect((await h.sync()).counts).toEqual(NOTHING);
  });

  it('keeps a phone number added on each side', async () => {
    const h = new Harness();
    const keys = seed(h);
    await h.sync();
    const id = h.nativeOf(keys.ada);
    const mine = h.store.contacts.get(id)?.phones ?? [];
    h.store.editByUser(id, { phones: [...mine, h.store.labeled('home', '+1 555 0122')] });
    h.api.edit(keys.ada, {
      phones: [
        { type: 'cell,pref', value: '+1 555 0100' },
        { type: 'work', value: '+1 555 0111' },
      ],
    });
    await h.sync();
    const wanted = ['+1 555 0100', '+1 555 0111', '+1 555 0122'];
    expect(h.api.card(keys.ada).phones.map((p) => p.value)).toEqual(wanted);
    expect(h.store.contacts.get(id)?.phones.map((p) => p.value)).toEqual(wanted);
    expect((await h.sync()).counts).toEqual(NOTHING);
  });

  it('lets the server win a field both sides changed, and reports it', async () => {
    const h = new Harness();
    const keys = seed(h);
    await h.sync();
    h.store.editByUser(h.nativeOf(keys.ada), { givenName: 'Countess' });
    h.api.edit(keys.ada, { givenName: 'Augusta', fullName: 'Augusta Lovelace' });
    const report = await h.sync();
    expect(report.conflicts).toBe(1);
    expect(h.api.card(keys.ada).givenName).toBe('Augusta');
    expect(h.store.contacts.get(h.nativeOf(keys.ada))?.givenName).toBe('Augusta');
    expect((await h.sync()).counts).toEqual(NOTHING);
  });

  it('keeps a contact edited on the phone when the server deleted it', async () => {
    const h = new Harness();
    const keys = seed(h);
    await h.sync();
    h.api.delete(keys.cara);
    h.store.editByUser(h.nativeOf(keys.cara), { givenName: 'Clara' });
    const report = await h.sync();
    expect(report.counts).toEqual({ ...NOTHING, createdRemote: 1 });
    expect([...h.api.book('personal').cards.values()].some((card) => card.givenName === 'Clara')).toBe(true);
  });
});

describe('a book the person may only read', () => {
  it('puts back what is edited, deleted or added on the phone', async () => {
    const h = new Harness();
    const keys = seed(h);
    await h.sync();
    const id = h.nativeOf(keys.team);
    h.store.editByUser(id, { givenName: 'Hacked' });
    const intruder = h.store.addByUser({ givenName: 'Intruder' }, h.group('team'));
    const edited = await h.sync();
    expect(edited.counts).toEqual({ ...NOTHING, reverted: 2 });
    expect(h.store.contacts.get(id)?.givenName).toBe('Team');
    expect(h.store.contacts.has(intruder)).toBe(false);
    expect(h.api.card(keys.team).givenName).toBe('Team');
    expect(h.api.calls.saveCard).toEqual([]);
    expect(h.api.calls.deleteCards).toEqual([]);

    h.store.deleteByUser(id);
    const deleted = await h.sync();
    expect(deleted.counts).toEqual({ ...NOTHING, reverted: 1 });
    expect(h.api.book('team').cards.size).toBe(1);
    expect(h.store.members(h.group('team')).map((c) => c.givenName)).toEqual(['Team']);
    expect((await h.sync()).counts).toEqual(NOTHING);
  });

  it('turns a refusal of the server in a book that looks writable into a revert', async () => {
    const h = new Harness();
    const keys = seed(h);
    h.api.book('team').rights = { create: true, edit: false, erase: false };
    await h.sync();
    h.store.editByUser(h.nativeOf(keys.team), { givenName: 'Hacked' });
    const report = await h.sync();
    expect(report.errors).toEqual([]);
    expect(report.counts.reverted).toBe(1);
    expect(h.store.contacts.get(h.nativeOf(keys.team))?.givenName).toBe('Team');
  });
});

describe('a lost id map', () => {
  it('links identical contacts again instead of duplicating them, and finds its groups by name', async () => {
    const h = new Harness();
    seed(h);
    await h.sync();
    h.loseMemory();
    const report = await h.sync();
    expect(report.errors).toEqual([]);
    expect(report.counts).toEqual({ ...NOTHING, linked: 4 });
    expect(h.store.contacts.size).toBe(4);
    expect(h.store.storedGroups.size).toBe(2);
    expect((await h.sync()).counts).toEqual(NOTHING);
  });
});
