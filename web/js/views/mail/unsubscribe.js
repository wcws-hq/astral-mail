/**
 * Unsubscribe from a mailing list, from the message view. The server reads the message's List-Unsubscribe headers
 * (server/unsubscribe.ts) and says what the message offers:
 *   one-click  the server sends the RFC 8058 POST itself, so this browser never visits the sender;
 *   mailto     the composer opens prefilled and the person sends the message;
 *   web page   opened in a new tab after a confirmation that it leaves the app.
 * Senders that were unsubscribed from are remembered in settings.AstralMail.unsubscribed (unsubscribe-model.js).
 * One controller per open message; the message view draws banner() and routes clicks to act().
 */
import { request } from '../../core/api.js';
import { getAstralSetting, setAstralSetting } from '../../core/astral-settings.js';
import { html } from '../../core/dom.js';
import { confirmDialog, errorMessage, openModal, toast } from '../../core/ui.js';
import { moveItems } from './actions.js';
import { openQuickFilter, sieveSupport } from './filter-from-message.js';
import { parseUidList } from './messages.js';
import { messageSegments } from './paths.js';
import { pickFolder } from './pickers.js';
import { searchFilters, viewBody } from './query.js';
import { viewFolder } from './service.js';
import { UNSUBSCRIBED_PATH, composeQuery, findUnsubscribed, normalizeUnsubscribed, rememberUnsubscribed, rememberedText } from './unsubscribe-model.js';

const ENDPOINT = '/api/unsubscribe';
const MAX_MOVE = 1000;
const NO_MAIL_FOLDERS = new Set(['sent', 'draft', 'templates']);

const call = (action, folder, uid) => request(`${ENDPOINT}/${action}`, { method: 'POST', json: { segments: messageSegments(folder.accountId, folder.path, uid) } });

const readList = () => normalizeUnsubscribed(getAstralSetting(UNSUBSCRIBED_PATH, []));
const dateText = (time) => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** Asks which of two ways to unsubscribe to use. Resolves to 'email', 'web' or null. */
function chooseMethod(options) {
  return new Promise((resolve) => {
    let chosen = null;
    openModal({
      title: 'Unsubscribe',
      body: html`<p class="modal-message">${options.web.host} gives two ways to unsubscribe. Sending an email does not open the sender's website; the page opens in a new tab and the sender sees your visit.</p>`,
      actions: [
        { label: 'Cancel' },
        { label: 'Open the page', onClick: () => { chosen = 'web'; } },
        { label: 'Write the email', kind: 'primary', onClick: () => { chosen = 'email'; } },
      ],
      onClose: () => resolve(chosen),
    });
  });
}

/**
 * @param {{folder: object, uid: number, ctx: object, sender: () => {name: string, email: string}, redraw: () => void,
 *   onRemoved: () => void}} deps
 */
export function createUnsubscribe({ folder, uid, ctx, sender, redraw, onRemoved }) {
  const state = { phase: 'idle', options: null, busy: false };
  let alive = true;

  const senderName = () => sender().name || sender().email;
  const remembered = () => findUnsubscribed(readList(), sender().email);
  const remember = (how) => setAstralSetting(UNSUBSCRIBED_PATH, rememberUnsubscribed(readList(), { email: sender().email, how, at: Date.now() }));

  /** Whether this message could be unsubscribed from at all: it has a sender who is not the reader, in a folder of received mail. */
  const eligible = () => {
    const { email } = sender();
    return email !== '' && email.toLowerCase() !== String(ctx.session.username).toLowerCase() && !NO_MAIL_FOLDERS.has(folder.type);
  };

  /** Asks the server what the message offers. Quiet: a failure only means the banner does not appear. */
  async function inspect() {
    if (!eligible() || (state.phase !== 'idle' && state.phase !== 'error')) return;
    state.phase = 'checking';
    try {
      const found = await call('inspect', folder, uid);
      state.options = found?.unsubscribe ?? null;
      state.phase = state.options ? 'ready' : 'none';
    } catch {
      state.phase = 'error';
    }
    if (alive) redraw();
  }

  async function oneClick(options) {
    const ok = await confirmDialog({
      title: `Unsubscribe from ${senderName()}?`,
      message: `Astral Mail sends the unsubscribe request to ${options.oneClick.host} for you. Your browser never visits the sender, and the request carries nothing about you except what the message already contains.`,
      confirmLabel: 'Unsubscribe',
    });
    if (!ok) return 'cancelled';
    try {
      await call('perform', folder, uid);
    } catch (error) {
      toast(error?.status === 502 ? 'The sender did not accept the request.' : errorMessage(error), 'error');
      return 'failed';
    }
    remember('one-click');
    toast('Unsubscribed (the sender may take a few days to stop)');
    return 'done';
  }

  async function writeEmail(mailto) {
    const ok = await confirmDialog({
      title: 'Unsubscribe by email',
      message: `This opens a new message to ${mailto.to.join(', ')} asking to be taken off the list. You send it yourself.`,
      confirmLabel: 'Open message',
    });
    if (!ok) return;
    remember('email');
    ctx.navigate(`${ctx.href('compose')}?${composeQuery(mailto)}`);
  }

  async function openPage(web) {
    const ok = await confirmDialog({
      title: 'Open the sender\u2019s page?',
      message: `This leaves Astral Mail and opens ${web.host} in a new tab. The sender will see your visit.${web.secure ? '' : ' The page is not encrypted.'}`,
      confirmLabel: 'Open page',
    });
    if (!ok) return;
    window.open(web.url, '_blank', 'noopener,noreferrer');
    remember('web');
  }

  async function start() {
    if (state.busy) return;
    state.busy = true;
    redraw();
    try {
      await inspect();
      const options = state.options;
      if (!options) {
        toast('This message does not offer a way to unsubscribe.', 'error');
        return;
      }
      if (options.oneClick) {
        const result = await oneClick(options);
        if (result !== 'failed' || (!options.mailto && !options.web)) return;
      }
      const method = options.mailto && options.web ? await chooseMethod(options) : options.mailto ? 'email' : 'web';
      if (method === 'email') await writeEmail(options.mailto);
      else if (method === 'web') await openPage(options.web);
    } finally {
      state.busy = false;
      if (alive) redraw();
    }
  }

  /** Moves the other mail from this sender in this folder to a folder the person picks. */
  async function moveOlder() {
    const { email } = sender();
    try {
      const data = await viewFolder(folder, viewBody({ sort: 'arrival', asc: false }, { ...searchFilters('from', email), dry: true }));
      const uids = parseUidList(data?.uids, Array.isArray(data?.uids?.[0])).map((entry) => entry.uid).slice(0, MAX_MOVE);
      if (uids.length === 0) {
        toast(`There is no other mail from ${senderName()} in this folder.`);
        return;
      }
      const target = await pickFolder({ title: `Move ${uids.length} ${uids.length === 1 ? 'message' : 'messages'} from ${senderName()}`, confirm: 'Move', accountId: folder.accountId, excludeId: folder.id });
      if (!target) return;
      await moveItems(uids.map((id) => ({ folder, uid: id })), target);
      toast(`Moved ${uids.length} ${uids.length === 1 ? 'message' : 'messages'}`);
      onRemoved();
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  }

  const methodNote = (options) => (options.oneClick ? 'One click. Nothing opens in your browser.' : options.mailto ? 'Opens a message to the sender for you to send.' : 'Opens the sender\u2019s page after you confirm.');

  return {
    /** Checks the message for a List-Unsubscribe header. Called for mail that looks like a mailing. */
    inspect,
    /** Whether the More menu should offer Unsubscribe. */
    eligible,
    start,
    /** The banner, or an empty string. */
    banner() {
      const entry = remembered();
      const name = senderName();
      if (entry && eligible()) {
        return html`<div class="banner unsub-banner" role="status"><span data-icon="check-circle"></span><span>${rememberedText(entry, name, dateText(entry.at))}</span><span class="banner-actions"><button type="button" class="btn small" data-act="unsub-move">Move their mail</button>${sieveSupport() === true ? html`<button type="button" class="btn small" data-act="unsub-filter">Create filter</button>` : ''}</span></div>`;
      }
      if (state.phase !== 'ready' || !state.options) return '';
      return html`<div class="banner unsub-banner" role="status"><span data-icon="bell-off"></span><span>Stop getting mail from <b>${name}</b>? <small>${methodNote(state.options)}</small></span><span class="banner-actions"><button type="button" class="btn small" data-act="unsub-start" ${state.busy ? 'disabled' : ''}>Unsubscribe</button></span></div>`;
    },
    /** Handles the banner's buttons. */
    act(name) {
      if (name === 'unsub-start') void start();
      else if (name === 'unsub-move') void moveOlder();
      else if (name === 'unsub-filter') void openQuickFilter({ from: sender().email, subject: '' }, { only: 'from' });
    },
    destroy() {
      alive = false;
    },
  };
}
