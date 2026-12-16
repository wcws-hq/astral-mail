/**
 * What people can do in the Contacts area: manage address books, create, edit, delete, copy, move, export and label cards,
 * and write to them. Updates are applied to the screen first and rolled back when SOGo refuses them.
 */
import { confirmDialog, errorMessage, toast, withPending } from '../../core/ui.js';
import { openAclDialog } from '../dav/acl-dialog.js';
import { openMenu } from '../dav/menu.js';
import { openSubscribeDialog } from '../dav/subscribe-dialog.js';
import { openImportDialog, openNameDialog, openPropertiesDialog, showBookLinks } from './book-dialogs.js';
import { canDeleteBook, copyTargets, moveTargets, profileTarget, validateBookName } from './books.js';
import { openCardEditor } from './card-editor.js';
import { emptyCard } from './card-form.js';
import { recipientsOf } from './cards.js';
import { downloadBlob, downloadUrl } from './download.js';
import { decodeRawSource, exportFileName } from './files.js';
import { openListEditor } from './list-editor.js';
import { emptyList, listRecipients, memberFromSummary } from './lists.js';
import { composeHref } from './markup.js';
import {
  copyCards,
  createBook,
  deleteBook,
  deleteCards,
  exportCards,
  fetchBooks,
  fetchEntry,
  fetchRawCard,
  moveCards,
  removeCertificate,
  saveBook,
  setCategory,
  subscribeBook,
  unsubscribeBook,
} from './requests.js';
import { preferenceCategories, selectedCards } from './state.js';

const PROFILE_FILE_NAME = 'addressbook.mobileconfig';
const SEPARATOR = { separator: true };

/**
 * @param {{state: ReturnType<typeof import('./state.js').createState>, ctx: object, paint: Record<string, () => void>, loader: ReturnType<typeof import('./loader.js').createLoader>}} app
 */
export function createActions({ state, ctx, paint, loader }) {
  const fail = (error) => {
    toast(errorMessage(error), 'error');
  };
  const goTo = (bookId, entryId) => {
    ctx.navigate(entryId ? ctx.href('contacts', bookId, entryId) : ctx.href('contacts', bookId));
  };

  async function refreshBooks() {
    state.books = await fetchBooks(state.login);
    state.book = state.books.find((book) => book.id === state.book?.id) ?? state.book;
    paint.books();
  }

  /* ----- address books ----- */

  function newBook() {
    openNameDialog({
      title: 'New address book',
      confirmLabel: 'Create',
      validate: (name) => validateBookName(name, state.books),
      submit: async (name) => {
        const id = await createBook(name);
        await refreshBooks();
        toast('Address book created');
        goTo(id);
      },
    });
  }

  function subscribe() {
    openSubscribeDialog({
      kind: 'contact',
      onSelect: async (folder) => {
        const subscribed = await subscribeBook(folder);
        await refreshBooks();
        goTo(String(subscribed?.id ?? state.book.id));
      },
    });
  }

  function renameBook() {
    const { book } = state;
    openNameDialog({
      title: 'Rename address book',
      value: book.name,
      confirmLabel: 'Rename',
      validate: (name) => validateBookName(name, state.books, book.id),
      submit: async (name) => {
        await saveBook(book.id, { name });
        await refreshBooks();
        toast('Address book renamed');
      },
    });
  }

  function bookProperties() {
    const { book } = state;
    openPropertiesDialog({
      book,
      offersSynchronize: Boolean(state.syncOffered.get(book.id)),
      validate: (name) => validateBookName(name, state.books, book.id),
      submit: async (properties) => {
        await saveBook(book.id, properties);
        await refreshBooks();
        toast('Address book saved');
      },
    });
  }

  async function exportBook() {
    try {
      downloadBlob(await exportCards(state.book.id), exportFileName(state.book.name));
    } catch (error) {
      fail(error);
    }
  }

  async function deleteBookAction() {
    const { book } = state;
    const unsubscribing = book.isSubscription;
    const confirmed = await confirmDialog({
      title: unsubscribing ? 'Unsubscribe' : 'Delete address book',
      message: unsubscribing ? `Stop showing "${book.name}"? The person who shared it keeps their address book.` : `Are you sure you want to delete the address book "${book.name}" and all its contacts?`,
      confirmLabel: unsubscribing ? 'Unsubscribe' : 'Delete',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await (unsubscribing ? unsubscribeBook(book.id) : deleteBook(book.id));
      state.book = null;
      await refreshBooks();
      toast(unsubscribing ? 'Unsubscribed' : 'Address book deleted');
      goTo(state.books.find((entry) => entry.id === 'personal')?.id ?? state.books[0].id);
    } catch (error) {
      fail(error);
    }
  }

  function downloadProfile() {
    const target = profileTarget(state.book);
    if (!target) {
      toast('SOGo did not provide the address of this address book.', 'error');
      return;
    }
    downloadUrl(ctx.api.url(target.path, undefined, target.owner), PROFILE_FILE_NAME);
  }

  function bookMenu(anchor) {
    const { book } = state;
    const items = [{ label: 'Rename', icon: 'edit', onSelect: renameBook }];
    if (state.syncOffered.get(book.id)) items.push({ label: 'Properties', icon: 'sliders', onSelect: bookProperties });
    items.push(SEPARATOR);
    if (book.urls.cardDavURL) items.push({ label: 'Links to this address book', icon: 'link', onSelect: () => showBookLinks(book) });
    if (book.can.create) items.push({ label: 'Import', icon: 'upload', onSelect: () => openImportDialog({ book, onImported: () => void loader.loadList() }) });
    items.push({ label: 'Export', icon: 'download', onSelect: exportBook });
    if (book.isOwned) items.push({ label: 'Sharing', icon: 'share', onSelect: () => openAclDialog({ kind: 'contact', title: book.name, folderPath: ['Contacts', book.id] }) });
    items.push({ label: 'Download iOS and macOS profile', icon: 'smartphone', onSelect: downloadProfile });
    if (canDeleteBook(book)) items.push(SEPARATOR, { label: book.isSubscription ? 'Unsubscribe' : 'Delete', icon: 'trash', danger: true, onSelect: deleteBookAction });
    openMenu(anchor, items);
  }

  /* ----- creating and editing ----- */

  async function afterSave(result) {
    await loader.loadList();
    if (result.pid === state.book.id && `${result.pid}/${result.id}` === state.activeKey) await loader.openEntry(result.pid, result.id);
    else goTo(result.pid, result.id);
  }

  function newCard() {
    openCardEditor({ book: state.book, card: emptyCard(state.book.id), isNew: true, preferenceCategories: preferenceCategories(state), onSaved: afterSave });
  }

  function newList(members = []) {
    openListEditor({ book: state.book, list: emptyList(state.book.id, members), isNew: true, onSaved: afterSave });
  }

  function listFromSelected() {
    const members = selectedCards(state)
      .filter((card) => !card.isList && card.email)
      .map(memberFromSummary);
    if (members.length === 0) {
      toast('None of the selected contacts has an email address.', 'error');
      return;
    }
    newList(members);
  }

  function editEntry() {
    const { detail, book } = state;
    if (detail.card) openCardEditor({ book, card: detail.card, isNew: false, preferenceCategories: preferenceCategories(state), onSaved: afterSave });
    else openListEditor({ book, list: detail.list, isNew: false, onSaved: afterSave });
  }

  /* ----- removing, copying, moving ----- */

  /** Takes cards out of the list on screen and returns what is needed to put them back. */
  function takeOut(cards) {
    const keys = new Set(cards.map((card) => card.key));
    const ids = new Set(cards.map((card) => card.id));
    const snapshot = { list: state.list, selected: state.selected };
    const { list } = state;
    state.list = { ...list, cards: list.cards.filter((card) => !keys.has(card.key)), ids: list.ids?.filter((id) => !ids.has(id)) ?? null, total: Math.max(0, list.total - cards.length) };
    state.selected = new Set([...state.selected].filter((key) => !keys.has(key)));
    paint.list();
    return snapshot;
  }

  function putBack(snapshot) {
    state.list = snapshot.list;
    state.selected = snapshot.selected;
    paint.list();
  }

  async function deleteEntries(cards) {
    if (cards.length === 0) return;
    const one = cards.length === 1;
    const confirmed = await confirmDialog({
      title: one ? 'Delete contact' : 'Delete contacts',
      message: one ? `Are you sure you want to delete "${cards[0].name}"?` : `Are you sure you want to delete the ${cards.length} selected contacts?`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!confirmed) return;
    const closing = cards.some((card) => card.key === state.activeKey);
    const snapshot = takeOut(cards);
    if (closing) goTo(state.book.id);
    try {
      await deleteCards(state.book.id, cards.map((card) => card.id));
      toast(one ? 'Contact deleted' : `${cards.length} contacts deleted`);
    } catch (error) {
      putBack(snapshot);
      fail(error);
    }
  }

  async function transfer(cards, targetId, move) {
    const movable = cards.filter((card) => !card.isList);
    if (movable.length !== cards.length) toast("Lists can't be moved or copied.", 'error');
    if (movable.length === 0) return;
    const target = state.books.find((book) => book.id === targetId);
    const snapshot = move ? takeOut(movable) : null;
    if (move && movable.some((card) => card.key === state.activeKey)) goTo(state.book.id);
    try {
      await (move ? moveCards : copyCards)(state.book.id, movable.map((card) => card.id), targetId);
      toast(`${movable.length} ${movable.length === 1 ? 'contact' : 'contacts'} ${move ? 'moved' : 'copied'} to ${target?.name ?? 'the address book'}`);
    } catch (error) {
      if (snapshot) putBack(snapshot);
      fail(error);
    }
  }

  function targetMenu(anchor, cards, move) {
    const targets = move ? moveTargets(state.books, state.book) : copyTargets(state.books, state.book);
    openMenu(
      anchor,
      targets.length > 0 ? targets.map((book) => ({ label: book.name, icon: 'book', onSelect: () => transfer(cards, book.id, move) })) : [{ label: 'No other address book to use', disabled: true, onSelect: () => undefined }],
    );
  }

  async function exportEntries(cards) {
    try {
      downloadBlob(await exportCards(state.book.id, cards.map((card) => card.id)), exportFileName(cards.length === 1 ? cards[0].name : state.book.name));
    } catch (error) {
      fail(error);
    }
  }

  /* ----- writing to people ----- */

  /** Addresses of cards, with the members of lists. */
  async function addressesOf(cards) {
    const addresses = recipientsOf(cards);
    for (const card of cards.filter((entry) => entry.isList && !entry.isGroup)) {
      const entry = await fetchEntry(state.book.id, card.id);
      if (entry.kind === 'list') addresses.push(...listRecipients(entry.list.members));
    }
    for (const card of cards.filter((entry) => entry.isGroup && entry.email)) addresses.push(card.email);
    return [...new Set(addresses)];
  }

  async function writeTo(cards, field) {
    try {
      const addresses = await addressesOf(cards);
      if (addresses.length === 0) {
        toast('None of the selected contacts has an email address.', 'error');
        return;
      }
      ctx.navigate(composeHref(addresses, field));
    } catch (error) {
      fail(error);
    }
  }

  function writeMenu(anchor) {
    const cards = selectedCards(state);
    openMenu(anchor, [
      { label: 'To', icon: 'mail', onSelect: () => writeTo(cards, 'to') },
      { label: 'Cc', icon: 'mail', onSelect: () => writeTo(cards, 'cc') },
      { label: 'Bcc', icon: 'mail', onSelect: () => writeTo(cards, 'bcc') },
    ]);
  }

  /* ----- the open card ----- */

  /** The open card as a table row: the row itself when loaded, otherwise built from the details (a link to a card on a later page). */
  function openSummary() {
    const { detail, activeKey } = state;
    const row = state.list.cards.find((card) => card.key === activeKey);
    if (row || !detail) return row;
    const entry = detail.card ?? detail.list;
    return { key: activeKey, id: activeKey.slice(detail.bookId.length + 1), bookId: detail.bookId, name: entry.name, isList: Boolean(detail.list), isGroup: detail.isGroup, categories: entry.categories ?? [], email: '' };
  }

  function deleteOpen(button) {
    const summary = openSummary();
    if (summary) void withPending(button, () => deleteEntries([summary]));
  }

  function openCardMenu(anchor) {
    const summary = openSummary();
    if (!summary) return;
    const { book } = state;
    const items = [];
    if (!summary.isList) {
      items.push({ label: 'Copy to...', icon: 'copy', onSelect: () => targetMenu(anchor, [summary], false) });
      if (book.can.erase) items.push({ label: 'Move to...', icon: 'folder', onSelect: () => targetMenu(anchor, [summary], true) });
    }
    if (!book.isRemote) items.push({ label: 'Export', icon: 'download', onSelect: () => exportEntries([summary]) });
    if (!book.isRemote) items.push({ label: state.detail.raw.open ? 'Hide raw source' : 'View raw source', icon: 'file-text', onSelect: toggleRaw });
    openMenu(anchor, items.length > 0 ? items : [{ label: 'No other actions', disabled: true, onSelect: () => undefined }]);
  }

  async function toggleRaw() {
    const { detail } = state;
    detail.raw.open = !detail.raw.open;
    if (detail.raw.open && detail.raw.text === '') {
      detail.raw.status = 'loading';
      paint.detail();
      try {
        const id = state.activeKey.slice(detail.bookId.length + 1);
        detail.raw.text = decodeRawSource(await fetchRawCard(detail.bookId, id));
        detail.raw.status = 'ready';
      } catch {
        detail.raw.status = 'error';
      }
    }
    paint.detail();
  }

  async function changeCategory(name, set) {
    const { detail } = state;
    if (!detail?.card) return;
    const before = detail.card.categories;
    const apply = (categories) => {
      detail.card.categories = categories;
      state.list = { ...state.list, cards: state.list.cards.map((card) => (card.key === state.activeKey ? { ...card, categories } : card)) };
      paint.list();
      paint.detail();
    };
    apply(set ? [...before, name] : before.filter((entry) => entry !== name));
    try {
      await setCategory(detail.bookId, detail.card.id, name, set);
    } catch (error) {
      apply(before);
      fail(error);
    }
  }

  function addCategoryMenu(anchor) {
    const { card, categoryChoices } = state.detail;
    const items = categoryChoices
      .filter((name) => !card.categories.some((entry) => entry.toLowerCase() === name.toLowerCase()))
      .map((name) => ({ label: name, icon: 'tag', onSelect: () => changeCategory(name, true) }));
    openMenu(anchor, items);
  }

  async function uninstallCertificate() {
    const { detail } = state;
    const confirmed = await confirmDialog({ title: 'Uninstall certificate', message: 'Remove the S/MIME certificate from this contact?', confirmLabel: 'Uninstall', danger: true });
    if (!confirmed) return;
    try {
      await removeCertificate(detail.bookId, detail.card.id);
      detail.card.hasCertificate = false;
      detail.certificate = null;
      paint.detail();
      toast('Certificate removed');
    } catch (error) {
      fail(error);
    }
  }

  /** Maps the `data-action` names used in the markup to handlers. They receive the clicked element. */
  return {
    refreshBooks,
    handlers: {
      'new-book': newBook,
      subscribe,
      'book-menu': bookMenu,
      'new-card': newCard,
      'new-list': () => newList(),
      'list-from-selected': listFromSelected,
      'write-selected': writeMenu,
      'copy-selected': (anchor) => targetMenu(anchor, selectedCards(state), false),
      'move-selected': (anchor) => targetMenu(anchor, selectedCards(state), true),
      'export-selected': () => exportEntries(selectedCards(state)),
      'delete-selected': () => deleteEntries(selectedCards(state)),
      'edit-card': editEntry,
      'delete-card': (button) => deleteOpen(button),
      'card-menu': openCardMenu,
      'add-category': addCategoryMenu,
      'remove-certificate': uninstallCertificate,
    },
    changeCategory,
  };
}
