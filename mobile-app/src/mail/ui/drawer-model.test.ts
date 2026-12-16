import { must } from '../test-support';
import { findByType, flattenTree, orderRoots } from '../folders';
import { buildDrawer, entryAccessibilityLabel, isActiveEntry, isOpenable, pinnedFolders } from './drawer-model';
import { sampleRoots } from './fixtures';

const roots = () => orderRoots(sampleRoots());
const labels = (entries: { label: string }[]) => entries.map((entry) => entry.label);

describe('pinnedFolders', () => {
  it('lists Inbox, Sent and Trash in that order', () => {
    expect(pinnedFolders(roots()).map((node) => node.type)).toEqual(['inbox', 'sent', 'trash']);
  });

  it('leaves out a folder the account does not have', () => {
    expect(pinnedFolders(roots().filter((node) => node.type !== 'sent')).map((node) => node.type)).toEqual([
      'inbox',
      'trash',
    ]);
  });
});

describe('buildDrawer', () => {
  it('puts the pinned folders first, then the special rows, then the tree of own folders', () => {
    const model = buildDrawer(roots(), { scheduled: true, expanded: new Set(), filter: '' });
    expect(labels(model.system)).toEqual([
      'Inbox',
      'Sent',
      'Trash',
      'Starred',
      'Drafts',
      'Scheduled',
      'Reminders',
      'Archive',
      'Spam',
    ]);
    expect(labels(model.folders)).toEqual(['Projects', 'Shared']);
  });

  it('leaves Scheduled out when the server keeps no scheduled sends', () => {
    const model = buildDrawer(roots(), { scheduled: false, expanded: new Set(), filter: '' });
    expect(labels(model.system)).not.toContain('Scheduled');
  });

  it('lists the subfolders of an open folder right under it, indented', () => {
    const tree = roots();
    const projects = must(tree.find((node) => node.name === 'Projects'));
    const inbox = must(findByType(tree, 'inbox'));
    const model = buildDrawer(tree, { scheduled: false, expanded: new Set([projects.id, inbox.id]), filter: '' });
    expect(model.folders.map((entry) => [entry.label, entry.depth])).toEqual([
      ['Projects', 0],
      ['Acme', 1],
      ['Beta', 1],
      ['Shared', 0],
    ]);
    expect(model.system.slice(0, 2).map((entry) => [entry.label, entry.depth])).toEqual([
      ['Inbox', 0],
      ['Receipts', 1],
    ]);
    expect(model.folders[0]).toMatchObject({ expandable: true, expanded: true });
  });

  it('shows a count only when the server told it and there are unread messages', () => {
    const tree = roots();
    const inbox = must(findByType(tree, 'inbox'));
    inbox.unseen = 12;
    must(findByType(tree, 'sent')).unseen = 0;
    const model = buildDrawer(tree, { scheduled: false, expanded: new Set(), filter: '' });
    expect(model.system.map((entry) => entry.count).slice(0, 3)).toEqual([12, null, null]);
    expect(entryAccessibilityLabel(must(model.system[0]))).toBe('Inbox, 12 unread');
    expect(entryAccessibilityLabel(must(model.system[1]))).toBe('Sent');
  });

  it('offers the filter only for long folder lists and then lists matches with their parents', () => {
    const few = buildDrawer(roots(), { scheduled: false, expanded: new Set(), filter: 'acme' });
    expect(few.showFilter).toBe(false);
    expect(few.matches).toBeNull();

    const many = roots();
    const extra = sampleRoots().slice(0, 1);
    for (let index = 0; index < 20; index += 1) {
      many.push({ ...must(extra[0]), id: `0/folderExtra${index}`, path: `Extra${index}`, name: `Extra${index}` });
    }
    const model = buildDrawer(many, { scheduled: false, expanded: new Set(), filter: 'acme' });
    expect(model.showFilter).toBe(true);
    expect(model.system).toEqual([]);
    expect(model.matches).toBe(1);
    expect(model.folders.map((entry) => [entry.label, entry.depth, entry.expandable])).toEqual([
      ['Projects', 0, false],
      ['Acme', 1, false],
    ]);
  });
});

describe('entries', () => {
  it('knows which row is the open list', () => {
    const model = buildDrawer(roots(), { scheduled: true, expanded: new Set(), filter: '' });
    const inbox = must(model.system.find((entry) => entry.label === 'Inbox'));
    const starred = must(model.system.find((entry) => entry.label === 'Starred'));
    const reminders = must(model.system.find((entry) => entry.label === 'Reminders'));
    expect(isActiveEntry(inbox, '0/folderINBOX')).toBe(true);
    expect(isActiveEntry(inbox, 'starred')).toBe(false);
    expect(isActiveEntry(starred, 'starred')).toBe(true);
    expect(isActiveEntry(reminders, 'starred')).toBe(false);
  });

  it('does not open a container the server marks unselectable', () => {
    const model = buildDrawer(roots(), { scheduled: false, expanded: new Set(), filter: '' });
    expect(isOpenable(must(model.folders.find((entry) => entry.label === 'Shared')))).toBe(false);
    expect(isOpenable(must(model.system.find((entry) => entry.label === 'Starred')))).toBe(true);
    expect(flattenTree(roots(), true).length).toBeGreaterThan(5);
  });
});
