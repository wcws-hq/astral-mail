import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BINDINGS,
  SEQUENCE_TIMEOUT_MS,
  createSequenceMatcher,
  eventKey,
  helpGroups,
  isAlwaysOn,
  isTypingTarget,
  readShortcutsEnabled,
  writeShortcutsEnabled,
} from '../../web/js/core/shortcuts.js';

const memoryStorage = () => {
  const data = new Map();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: (key) => data.delete(key) };
};

describe('binding table', () => {
  it('has no two bindings on the same key sequence', () => {
    const seen = new Set();
    for (const binding of BINDINGS) {
      const text = binding.keys.join(' ');
      assert.ok(!seen.has(text), `duplicate ${text}`);
      seen.add(text);
    }
  });

  it('never binds Ctrl, Cmd or Alt combinations other than the palette', () => {
    for (const binding of BINDINGS) {
      if (binding.action) assert.ok(!binding.keys.includes('Mod'));
    }
  });

  it('covers the single-key set from the brief', () => {
    const actions = new Set(BINDINGS.map((binding) => binding.action));
    for (const action of ['next', 'previous', 'open', 'back', 'select', 'compose', 'reply', 'replyall', 'forward', 'archive', 'delete', 'star', 'read', 'unread', 'go-inbox', 'go-starred', 'go-drafts', 'go-trash', 'search', 'help']) {
      assert.ok(actions.has(action), action);
    }
  });
});

describe('eventKey', () => {
  it('passes plain printable keys and Escape', () => {
    assert.equal(eventKey({ key: 'j' }), 'j');
    assert.equal(eventKey({ key: 'I', shiftKey: true }), 'I');
    assert.equal(eventKey({ key: '#', shiftKey: true }), '#');
    assert.equal(eventKey({ key: 'Escape' }), 'Escape');
  });

  it('leaves browser shortcuts, composition, modifiers and named keys alone', () => {
    assert.equal(eventKey({ key: 'r', ctrlKey: true }), null);
    assert.equal(eventKey({ key: 'r', metaKey: true }), null);
    assert.equal(eventKey({ key: 'r', altKey: true }), null);
    assert.equal(eventKey({ key: 'j', isComposing: true }), null);
    assert.equal(eventKey({ key: 'Shift', shiftKey: true }), null);
    assert.equal(eventKey({ key: 'ArrowDown' }), null);
    assert.equal(eventKey({ key: ' ' }), null);
  });
});

describe('isTypingTarget', () => {
  it('is true for text fields, selects, textareas and editable content', () => {
    assert.equal(isTypingTarget({ tagName: 'INPUT', type: 'text' }), true);
    assert.equal(isTypingTarget({ tagName: 'input', type: 'search' }), true);
    assert.equal(isTypingTarget({ tagName: 'INPUT' }), true);
    assert.equal(isTypingTarget({ tagName: 'TEXTAREA' }), true);
    assert.equal(isTypingTarget({ tagName: 'SELECT' }), true);
    assert.equal(isTypingTarget({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(isTypingTarget({ tagName: 'DIV', getAttribute: (name) => (name === 'contenteditable' ? 'true' : null) }), true);
    assert.equal(isTypingTarget({ tagName: 'DIV', getAttribute: (name) => (name === 'role' ? 'textbox' : null) }), true);
    assert.equal(isTypingTarget({ tagName: 'INPUT', type: 'text', getAttribute: (name) => (name === 'role' ? 'combobox' : null) }), true);
  });

  it('is false for buttons, checkboxes, list rows and nothing', () => {
    assert.equal(isTypingTarget(null), false);
    assert.equal(isTypingTarget(undefined), false);
    assert.equal(isTypingTarget({ tagName: 'BUTTON' }), false);
    assert.equal(isTypingTarget({ tagName: 'INPUT', type: 'checkbox' }), false);
    assert.equal(isTypingTarget({ tagName: 'INPUT', type: 'radio' }), false);
    assert.equal(isTypingTarget({ tagName: 'DIV', getAttribute: (name) => (name === 'role' ? 'option' : name === 'contenteditable' ? 'false' : null) }), false);
    assert.equal(isTypingTarget({ tagName: 'BODY', isContentEditable: false }), false);
  });
});

describe('createSequenceMatcher', () => {
  it('matches single keys', () => {
    const matcher = createSequenceMatcher();
    assert.deepEqual(matcher.feed('j', 0), { status: 'match', action: 'next' });
    assert.deepEqual(matcher.feed('I', 10), { status: 'match', action: 'read' });
    assert.deepEqual(matcher.feed('z', 20), { status: 'none' });
  });

  it('matches two-key sequences, waiting after the first', () => {
    const matcher = createSequenceMatcher();
    assert.deepEqual(matcher.feed('g', 0), { status: 'pending' });
    assert.equal(matcher.isPending(), true);
    assert.deepEqual(matcher.feed('i', 100), { status: 'match', action: 'go-inbox' });
    assert.equal(matcher.isPending(), false);
    assert.deepEqual(matcher.feed('g', 200), { status: 'pending' });
    assert.deepEqual(matcher.feed('t', 300), { status: 'match', action: 'go-trash' });
  });

  it('forgets a first key after the timeout, so the second is read on its own', () => {
    const matcher = createSequenceMatcher();
    matcher.feed('g', 0);
    assert.deepEqual(matcher.feed('s', SEQUENCE_TIMEOUT_MS + 1), { status: 'match', action: 'star' });
    matcher.feed('g', 5000);
    assert.deepEqual(matcher.feed('i', 5000 + SEQUENCE_TIMEOUT_MS), { status: 'match', action: 'go-inbox' });
  });

  it('swallows a second key that completes nothing, then starts clean', () => {
    const matcher = createSequenceMatcher();
    matcher.feed('g', 0);
    assert.deepEqual(matcher.feed('j', 50), { status: 'none' });
    assert.deepEqual(matcher.feed('j', 100), { status: 'match', action: 'next' });
  });

  it('lets a repeated prefix key wait again', () => {
    const matcher = createSequenceMatcher();
    matcher.feed('g', 0);
    assert.deepEqual(matcher.feed('g', 50), { status: 'pending' });
    assert.deepEqual(matcher.feed('d', 100), { status: 'match', action: 'go-drafts' });
  });

  it('reset drops a waiting key', () => {
    const matcher = createSequenceMatcher();
    matcher.feed('g', 0);
    matcher.reset();
    assert.deepEqual(matcher.feed('i', 10), { status: 'none' });
  });

  it('ignores the palette entry, which is handled before the matcher', () => {
    const matcher = createSequenceMatcher([{ keys: ['Mod', 'K'], action: 'palette' }]);
    assert.deepEqual(matcher.feed('K', 0), { status: 'none' });
  });
});

describe('helpGroups', () => {
  const groups = helpGroups();
  const rows = groups.flatMap((group) => group.rows);

  it('groups every binding under a title', () => {
    assert.deepEqual(groups.map((group) => group.title), ['Navigate', 'Act on a message', 'Go to', 'General']);
    assert.equal(rows.length, BINDINGS.length);
  });

  it('shows alternatives and sequences', () => {
    const open = rows.find((row) => row.label === 'Open message');
    assert.deepEqual(open.combos, [['o'], ['Enter']]);
    const del = rows.find((row) => row.label === 'Delete');
    assert.deepEqual(del.combos, [['#'], ['Delete']]);
    const inbox = rows.find((row) => row.label === 'Inbox');
    assert.deepEqual(inbox.combos, [['g', 'i']]);
    assert.equal(inbox.together, false);
  });

  it('names shifted letters and the palette chord', () => {
    assert.deepEqual(rows.find((row) => row.label === 'Mark as unread').combos, [['Shift U']]);
    const palette = rows.find((row) => row.label === 'Open quick actions');
    assert.deepEqual(palette.combos, [['Ctrl or Cmd', 'K']]);
    assert.equal(palette.together, true);
    assert.deepEqual(rows.find((row) => row.label === 'Clear selection').combos, [['Esc']]);
  });
});

describe('the single-key switch', () => {
  it('is on by default and remembers off', () => {
    const storage = memoryStorage();
    assert.equal(readShortcutsEnabled(storage), true);
    writeShortcutsEnabled(false, storage);
    assert.equal(readShortcutsEnabled(storage), false);
    writeShortcutsEnabled(true, storage);
    assert.equal(readShortcutsEnabled(storage), true);
  });

  it('survives storage that throws', () => {
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } };
    assert.equal(readShortcutsEnabled(broken), true);
    assert.doesNotThrow(() => writeShortcutsEnabled(false, broken));
  });

  it('keeps only the help key on when shortcuts are off', () => {
    assert.equal(isAlwaysOn('help'), true);
    assert.equal(isAlwaysOn('compose'), false);
  });
});
