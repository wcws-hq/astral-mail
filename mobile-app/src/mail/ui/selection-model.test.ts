import { row } from './fixtures';
import {
  actionFor,
  allKeys,
  bulkState,
  labelOperation,
  labelState,
  pruneSelection,
  rowActions,
  selectionAnnouncement,
  swipeSpec,
  toggleKey,
  withLabel,
  type SwipeContext,
} from './selection-model';

const context = (patch: Partial<SwipeContext> = {}): SwipeContext => ({
  read: false,
  inTrash: false,
  inArchive: false,
  snoozable: true,
  ...patch,
});

describe('swipe actions', () => {
  it('maps the direction to the preference', () => {
    const prefs = { swipeLeft: 'trash', swipeRight: 'archive' } as const;
    expect(actionFor('right', prefs)).toBe('archive');
    expect(actionFor('left', prefs)).toBe('trash');
  });

  it('describes archive and trash, with the words of the toast', () => {
    expect(swipeSpec('archive', context())).toMatchObject({ label: 'Archive', done: 'Archived', tone: 'accent' });
    expect(swipeSpec('trash', context())).toMatchObject({ label: 'Trash', done: 'Moved to trash', tone: 'danger' });
  });

  it('says Delete in the trash itself, where messages go for good', () => {
    expect(swipeSpec('trash', context({ inTrash: true }))).toMatchObject({ label: 'Delete', done: 'Deleted' });
  });

  it('does not archive from the archive', () => {
    expect(swipeSpec('archive', context({ inArchive: true }))).toBeNull();
  });

  it('toggles read and unread by the state of the message', () => {
    expect(swipeSpec('read', context({ read: false }))).toMatchObject({ label: 'Mark read', icon: 'mail-open' });
    expect(swipeSpec('read', context({ read: true }))).toMatchObject({ label: 'Mark unread', icon: 'mail' });
  });

  it('snoozes only where a message can be snoozed, and does nothing for none', () => {
    expect(swipeSpec('snooze', context())).toMatchObject({ label: 'Snooze' });
    expect(swipeSpec('snooze', context({ snoozable: false }))).toBeNull();
    expect(swipeSpec('none', context())).toBeNull();
  });
});

describe('selection', () => {
  const rows = [row(1), row(2), row(3)];

  it('toggles a key without changing the original set', () => {
    const empty = new Set<string>();
    const one = toggleKey(empty, 'a');
    expect([...one]).toEqual(['a']);
    expect(empty.size).toBe(0);
    expect(toggleKey(one, 'a').size).toBe(0);
  });

  it('selects every row and drops rows that left the list', () => {
    const all = allKeys(rows);
    expect(all.size).toBe(3);
    const pruned = pruneSelection(all, rows.slice(0, 2));
    expect([...pruned]).toEqual(rows.slice(0, 2).map((entry) => entry.key));
  });

  it('announces the count in plain words', () => {
    expect(selectionAnnouncement(0, 5)).toBe('No messages selected');
    expect(selectionAnnouncement(1, 5)).toBe('1 message selected');
    expect(selectionAnnouncement(3, 5)).toBe('3 messages selected');
    expect(selectionAnnouncement(5, 5)).toBe('All 5 messages selected');
  });

  it('offers Mark unread only when every selected message is read', () => {
    expect(bulkState([row(1), row(2)]).allRead).toBe(true);
    expect(bulkState([row(1), row(2, { read: false })]).allRead).toBe(false);
    expect(bulkState([row(1, { flagged: true }), row(2, { flagged: true })]).allStarred).toBe(true);
    expect(bulkState([row(1, { flagged: true }), row(2)]).allStarred).toBe(false);
    expect(bulkState([])).toEqual({ allRead: false, allStarred: false });
  });
});

describe('labels', () => {
  const messages = [row(1, { labels: ['$label1'] }).message, row(2).message, row(3, { labels: ['$label1'] }).message];

  it('tells whether a label is on all, some or none of the messages', () => {
    expect(labelState('$label1', messages)).toBe('some');
    expect(labelState('$label1', [messages[0], messages[2]])).toBe('all');
    expect(labelState('$label2', messages)).toBe('none');
  });

  it('removes a label only when it is on all of them', () => {
    expect(labelOperation('all')).toBe('remove');
    expect(labelOperation('some')).toBe('add');
    expect(labelOperation('none')).toBe('add');
  });

  it('applies the change to a message flag list', () => {
    expect(withLabel(['seen'], '$label1', 'add')).toEqual(['seen', '$label1']);
    expect(withLabel(['$label1', 'seen'], '$label1', 'add')).toEqual(['seen', '$label1']);
    expect(withLabel(['$label1', 'seen'], '$label1', 'remove')).toEqual(['seen']);
  });
});

describe('rowActions', () => {
  it('offers on a row what a swipe or a long press would do', () => {
    const names = (patch: Partial<SwipeContext> & { starred?: boolean } = {}) =>
      rowActions({ ...context(), starred: false, ...patch }).map((action) => action.name);
    expect(names()).toEqual(['select', 'archive', 'trash', 'read', 'star', 'snooze']);
    expect(names({ inArchive: true, snoozable: false })).toEqual(['select', 'trash', 'read', 'star']);
  });

  it('words the actions by the state of the message', () => {
    const labels = rowActions({ ...context({ read: true, inTrash: true }), starred: true }).map(
      (action) => action.label,
    );
    expect(labels).toEqual(['Select', 'Archive', 'Delete', 'Mark unread', 'Remove star', 'Snooze']);
  });
});
