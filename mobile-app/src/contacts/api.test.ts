import { ApiError } from '@/core/errors';
import { getApi } from '@/core/runtime';
import {
  DuplicateCardError,
  createBook,
  deleteBook,
  deleteCards,
  fetchBooks,
  fetchEntry,
  fetchGroupMembers,
  fetchHeaders,
  newCardId,
  photoSource,
  photoUrl,
  queryBook,
  saveBook,
  saveCard,
  searchAllContacts,
  unsubscribeBook,
} from './api';
import { buildCardPayload, emptyCard } from './card-form';
import { buildViewQuery, DEFAULT_SORT } from './cards';
import { buildListPayload, emptyList } from './lists';

jest.mock('@/core/runtime', () => ({ getApi: jest.fn() }));

const sogo = {
  get: jest.fn(),
  text: jest.fn(),
  post: jest.fn(),
  url: jest.fn((path: string[]) => `/api/sogo/me/${path.join('/')}`),
};
const api = { sogo, url: (path: string) => `https://astral.test${path}`, authHeaders: () => ({ 'X-CSRF-Token': 't' }) };

beforeEach(() => {
  jest.clearAllMocks();
  (getApi as jest.Mock).mockReturnValue(api);
});

describe('contacts api', () => {
  it('lists books and keeps their CardDAV urls', async () => {
    sogo.get.mockResolvedValue({
      addressbooks: [{ id: 'personal', name: 'P', owner: 'me', isEditable: 1, urls: { cardDavURL: 'https://m/dav/' } }],
    });
    const books = await fetchBooks('me');
    expect(sogo.get).toHaveBeenCalledWith(['Contacts', 'addressbooksList']);
    expect(books[0]?.urls.cardDavURL).toBe('https://m/dav/');
  });

  it('creates, saves, deletes and unsubscribes books', async () => {
    sogo.post.mockResolvedValueOnce({ id: 'book1' });
    expect(await createBook('Clients')).toBe('book1');
    expect(sogo.post).toHaveBeenLastCalledWith(['Contacts', 'createFolder'], { name: 'Clients' });
    sogo.post.mockResolvedValue(null);
    await saveBook('book1', { name: 'New', synchronize: true });
    expect(sogo.post).toHaveBeenLastCalledWith(['Contacts', 'book1', 'save'], { name: 'New', synchronize: 1 });
    await saveBook('book1', { name: 'Only' });
    expect(sogo.post).toHaveBeenLastCalledWith(['Contacts', 'book1', 'save'], { name: 'Only' });
    sogo.text.mockResolvedValue('');
    await deleteBook('book1');
    expect(sogo.text).toHaveBeenLastCalledWith(['Contacts', 'book1', 'delete']);
    await unsubscribeBook('alice_shared');
    expect(sogo.text).toHaveBeenLastCalledWith(['Contacts', 'alice_shared', 'unsubscribe']);
  });

  it('queries a book and loads headers for more ids', async () => {
    sogo.post.mockResolvedValueOnce({
      ids: ['a.vcf', 'b.vcf'],
      headers: [
        ['c_name', 'c_cn'],
        ['a.vcf', 'Ann'],
      ],
    });
    const query = buildViewQuery({ sort: DEFAULT_SORT, partial: true });
    const first = await queryBook({ id: 'personal' }, query);
    expect(sogo.post).toHaveBeenLastCalledWith(['Contacts', 'personal', 'view'], {
      value: '',
      sort: 'c_cn',
      asc: 1,
      partial: 1,
    });
    expect(first.total).toBe(2);
    sogo.post.mockResolvedValueOnce([
      ['c_name', 'c_cn'],
      ['b.vcf', 'Bob'],
    ]);
    const more = await fetchHeaders('personal', ['b.vcf']);
    expect(sogo.post).toHaveBeenLastCalledWith(['Contacts', 'personal', 'headers'], { ids: ['b.vcf'] });
    expect(more.map((card) => card.name)).toEqual(['Bob']);
  });

  it('fetches a card, a list and group members', async () => {
    sogo.get.mockResolvedValueOnce({ id: 'a.vcf', pid: 'personal', c_component: 'vcard', c_cn: 'Ann' });
    const card = await fetchEntry('personal', 'a.vcf');
    expect(sogo.get).toHaveBeenLastCalledWith(['Contacts', 'personal', 'a.vcf', 'view']);
    expect(card.kind === 'card' && card.card.name).toBe('Ann');
    sogo.get.mockResolvedValueOnce({ id: 'l.vlf', pid: 'personal', c_component: 'vlist', c_cn: 'Team', refs: [] });
    expect((await fetchEntry('personal', 'l.vlf')).kind).toBe('list');
    sogo.get.mockResolvedValueOnce({ members: [{ c_uid: 'u', c_cn: 'U', emails: [{ value: 'u@x.test' }] }] });
    expect((await fetchGroupMembers('gal', 'g1'))[0]?.email).toBe('u@x.test');
    expect(sogo.get).toHaveBeenLastCalledWith(['Contacts', 'gal', 'g1', 'members']);
  });

  it('reserves ids and saves cards and lists', async () => {
    sogo.get.mockResolvedValueOnce({ id: 'new.vcf', pid: 'personal' });
    expect(await newCardId('shared')).toEqual({ id: 'new.vcf', pid: 'personal' });
    expect(sogo.get).toHaveBeenLastCalledWith(['Contacts', 'shared', 'newguid']);
    sogo.post.mockResolvedValueOnce({ pid: 'personal', id: 'new.vcf' });
    const form = { ...emptyCard('personal'), id: 'new.vcf', fullName: 'Ann' };
    const payload = buildCardPayload(form);
    expect(await saveCard('personal', 'new.vcf', payload)).toEqual({ pid: 'personal', id: 'new.vcf' });
    expect(sogo.post).toHaveBeenLastCalledWith(['Contacts', 'personal', 'new.vcf', 'saveAsContact'], payload);
    sogo.post.mockResolvedValueOnce({ pid: 'personal', id: 'l.vlf' });
    const list = { ...emptyList('personal'), id: 'l.vlf', name: 'Team' };
    await saveCard('personal', 'l.vlf', buildListPayload(list));
    expect(sogo.post).toHaveBeenLastCalledWith(['Contacts', 'personal', 'l.vlf', 'saveAsList'], buildListPayload(list));
  });

  it('turns a 409 on saving a card into a duplicate error carrying the similar card', async () => {
    sogo.post.mockRejectedValueOnce(
      new ApiError(409, 'request_failed', 'exists', undefined, { c_name: 'old.vcf', c_cn: 'Ann', c_mail: 'a@x.test' }),
    );
    const error: unknown = await saveCard('personal', 'n.vcf', buildCardPayload(emptyCard('personal'))).catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(DuplicateCardError);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as DuplicateCardError).similar).toMatchObject({ id: 'old.vcf', name: 'Ann', email: 'a@x.test' });
    sogo.post.mockRejectedValueOnce(new ApiError(500, 'request_failed', 'boom'));
    await expect(saveCard('personal', 'n.vcf', buildCardPayload(emptyCard('personal')))).rejects.not.toBeInstanceOf(
      DuplicateCardError,
    );
  });

  it('deletes cards and searches every book', async () => {
    sogo.post.mockResolvedValue(null);
    await deleteCards('personal', ['a.vcf', 'b.vcf']);
    expect(sogo.post).toHaveBeenLastCalledWith(['Contacts', 'personal', 'batchDelete'], { uids: ['a.vcf', 'b.vcf'] });
    sogo.get.mockResolvedValue({ contacts: [{ id: 'a.vcf', c_cn: 'Ann' }] });
    const found = await searchAllContacts('an', { excludeLists: true });
    expect(sogo.get).toHaveBeenLastCalledWith(['Contacts', 'allContactSearch'], { search: 'an', excludeLists: 1 });
    expect(found[0]?.name).toBe('Ann');
  });

  it('serves photos with the headers an image request needs', () => {
    expect(photoUrl('personal', 'a.vcf')).toBe('https://astral.test/api/sogo/me/Contacts/personal/a.vcf/photo');
    expect(photoSource('personal', 'a.vcf')).toEqual({
      uri: photoUrl('personal', 'a.vcf'),
      headers: { 'X-CSRF-Token': 't' },
    });
  });
});
