import { must } from '../test-support';
import { findByType, flattenTree, orderRoots } from '../folders';
import { NO_FILTERS } from '../message-list';
import { emptyCopy, filtersForChip, listChips, resolveList, searchableFolders, usableChip } from './list-model';
import { sampleRoots } from './fixtures';

const LABELS = [{ id: '$label1', name: ' Important ', color: '#f00' }];

describe('chips', () => {
  it('offers All, Unread, Starred and Attachments', () => {
    expect(listChips([]).map((chip) => chip.label)).toEqual(['All', 'Unread', 'Starred', 'Attachments']);
  });

  it('adds Important when a label of that name exists', () => {
    expect(listChips(LABELS).map((chip) => chip.id)).toEqual(['all', 'unread', 'starred', 'attachments', 'important']);
  });

  it('turns a chip into list filters, Important into the label filter', () => {
    expect(filtersForChip('unread', [])).toEqual({ ...NO_FILTERS, chip: 'unread' });
    expect(filtersForChip('important', LABELS)).toEqual({ ...NO_FILTERS, labels: ['$label1'] });
  });

  it('falls back to All for a chip that is gone', () => {
    expect(usableChip('important', [])).toBe('all');
    expect(usableChip('important', LABELS)).toBe('important');
    expect(usableChip('unread', [])).toBe('unread');
  });
});

describe('resolveList', () => {
  const roots = orderRoots(sampleRoots());
  const trees = new Map([['0', roots]]);
  const byId = new Map(flattenTree(roots, true).map((node) => [node.id, node]));

  it('opens the primary inbox when no folder is named', () => {
    const resolved = resolveList(undefined, trees, byId);
    expect(resolved.id).toBe('0/folderINBOX');
    expect(resolved).toMatchObject({ title: 'Inbox', type: 'inbox' });
    expect(resolved.target).toEqual({ kind: 'folder', folder: must(findByType(roots, 'inbox')) });
  });

  it('opens the folder with the given mailbox id', () => {
    const resolved = resolveList(['0/folderProjects/folderAcme'], trees, byId);
    expect(resolved).toMatchObject({ id: '0/folderProjects/folderAcme', title: 'Acme', type: 'folder' });
  });

  it('opens Starred over the folders that hold real mail', () => {
    const resolved = resolveList('starred', trees, byId);
    expect(resolved).toMatchObject({ id: 'starred', title: 'Starred', folder: null });
    const names = resolved.target?.kind === 'starred' ? resolved.target.folders.map((node) => node.name) : [];
    expect(names).toContain('INBOX');
    expect(names).not.toContain('Trash');
    expect(names).not.toContain('Junk');
  });

  it('has no target until the folders are known', () => {
    expect(resolveList(undefined, new Map(), new Map()).target).toBeNull();
    expect(resolveList('0/folderNope', trees, byId).target).toBeNull();
  });

  it('lists the folders a search over All reads, without containers', () => {
    const names = searchableFolders(roots).map((node) => node.name);
    expect(names).toContain('Acme');
    expect(names).not.toContain('Shared');
  });
});

describe('emptyCopy', () => {
  it('speaks for the chip first, then for the folder', () => {
    expect(emptyCopy({ chip: 'unread', folderType: 'inbox', starred: false }).title).toBe('No unread messages');
    expect(emptyCopy({ chip: 'all', folderType: 'inbox', starred: false }).title).toBe('Your inbox is empty');
    expect(emptyCopy({ chip: 'all', folderType: '', starred: true }).title).toBe('No starred messages');
    expect(emptyCopy({ chip: 'all', folderType: 'folder', starred: false }).title).toBe('This folder is empty');
  });

  it('never uses a dash or an exclamation mark', () => {
    for (const chip of ['all', 'unread', 'starred', 'attachments', 'important'] as const) {
      for (const folderType of ['inbox', 'draft', 'sent', 'trash', 'junk', 'folder']) {
        const copy = emptyCopy({ chip, folderType, starred: false });
        expect(`${copy.title} ${copy.text}`).not.toMatch(/[\u2013\u2014!]/);
      }
    }
  });
});
