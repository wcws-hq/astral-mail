import { getApi } from '@/core/runtime';
import { civil } from './dates';
import {
  createCalendar,
  deleteCalendar,
  deleteItem,
  fetchCalendars,
  fetchEventsBlocks,
  fetchEventsList,
  fetchItem,
  newGuid,
  rsvp,
  saveActivation,
  saveCalendarProperties,
  saveItem,
  searchPeople,
  unsubscribeCalendar,
} from './api';
import { buildSavePayload, newEvent } from './event-model';

jest.mock('@/core/runtime', () => ({ getApi: jest.fn() }));

const get = jest.fn();
const post = jest.fn();

beforeEach(() => {
  get.mockReset().mockResolvedValue(null);
  post.mockReset().mockResolvedValue(null);
  jest.mocked(getApi).mockReturnValue({ sogo: { get, post } } as unknown as ReturnType<typeof getApi>);
});

describe('calendar api paths', () => {
  it('reads and changes calendars', async () => {
    await fetchCalendars();
    expect(get).toHaveBeenLastCalledWith(['Calendar', 'calendarslist']);
    await createCalendar('Trips');
    expect(post).toHaveBeenLastCalledWith(['Calendar', 'createFolder'], { name: 'Trips' });
    await saveActivation({ personal: 1, shared: 0 });
    expect(post).toHaveBeenLastCalledWith(['Calendar', 'saveFoldersActivation'], { personal: 1, shared: 0 });
    await saveCalendarProperties('personal', { name: 'Me' });
    expect(post).toHaveBeenLastCalledWith(['Calendar', 'personal', 'save'], { name: 'Me' });
    await deleteCalendar('c1');
    expect(get).toHaveBeenLastCalledWith(['Calendar', 'c1', 'delete']);
    await unsubscribeCalendar('c2');
    expect(get).toHaveBeenLastCalledWith(['Calendar', 'c2', 'unsubscribe']);
  });

  it('lists events', async () => {
    await fetchEventsBlocks('weekview', civil(2026, 11, 8), civil(2026, 11, 14));
    expect(get).toHaveBeenLastCalledWith(['Calendar', 'eventsblocks'], {
      view: 'weekview',
      sd: '20261108',
      ed: '20261114',
    });
    await fetchEventsList({
      filterpopup: 'view_next7',
      sort: 'start',
      asc: 1,
      search: 'title_Category_Location',
      value: 'lunch',
    });
    expect(get).toHaveBeenLastCalledWith(['Calendar', 'eventslist'], {
      filterpopup: 'view_next7',
      sort: 'start',
      asc: 1,
      search: 'title_Category_Location',
      value: 'lunch',
    });
  });

  it('reads, saves, deletes and answers one event', async () => {
    await fetchItem('personal', 'a.ics');
    expect(get).toHaveBeenLastCalledWith(['Calendar', 'personal', 'a.ics', 'view']);
    await fetchItem('personal', 'a.ics', 'occ1');
    expect(get).toHaveBeenLastCalledWith(['Calendar', 'personal', 'a.ics', 'occ1', 'view']);
    await newGuid('personal');
    expect(get).toHaveBeenLastCalledWith(['Calendar', 'personal', 'newguid']);
    await deleteItem('personal', 'a.ics', 'occ1');
    expect(get).toHaveBeenLastCalledWith(['Calendar', 'personal', 'a.ics', 'occ1', 'delete']);
    await deleteItem('personal', 'a.ics', null);
    expect(get).toHaveBeenLastCalledWith(['Calendar', 'personal', 'a.ics', 'delete']);
    await rsvp('personal', 'a.ics', 'occ1', { reply: 1 });
    expect(post).toHaveBeenLastCalledWith(['Calendar', 'personal', 'a.ics', 'occ1', 'rsvpAppointment'], { reply: 1 });

    const model = {
      ...newEvent({ pid: 'personal', day: civil(2026, 11, 13), defaults: {} }),
      id: 'new.ics',
      summary: 'x',
    };
    const payload = buildSavePayload(model);
    await saveItem(model, payload);
    expect(post).toHaveBeenLastCalledWith(['Calendar', 'personal', 'new.ics', 'saveAsAppointment'], payload);
    await saveItem({ ...model, isNew: false, occurrenceId: 'occ1' }, payload);
    expect(post).toHaveBeenLastCalledWith(['Calendar', 'personal', 'new.ics', 'occ1', 'save'], payload);
  });

  it('searches people, leaving out lists and contacts without an address', async () => {
    get.mockResolvedValue({
      contacts: [
        { c_cn: 'Ann', c_uid: 'ann', emails: [{ value: 'ann@x.org' }], containerName: 'Personal' },
        { c_cn: 'List', isgroup: 1, emails: [{ value: 'l@x.org' }] },
        { c_cn: 'No mail', emails: [] },
      ],
    });
    expect(await searchPeople('an')).toEqual([{ name: 'Ann', email: 'ann@x.org', uid: 'ann', container: 'Personal' }]);
    expect(get).toHaveBeenLastCalledWith(['Contacts', 'allContactSearch'], { search: 'an', excludeLists: 1 });
    get.mockResolvedValue(null);
    expect(await searchPeople('zz')).toEqual([]);
  });
});
