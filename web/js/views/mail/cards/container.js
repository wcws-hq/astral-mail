/**
 * The cards above a message. One controller per open message:
 *
 *   cards.start()     asks the server what the message contains (once; the message view calls it before it loads the
 *                     message, so both run at the same time)
 *   cards.slot()      the empty region the message view puts above the body
 *   cards.attach(host) after every draw of the message view (a draw replaces the whole DOM): paints the current state into
 *                     the new region from a cached string, so nothing flashes
 *   cards.destroy()
 *
 * The container owns everything that is the same for every type: the stack and its "Show more", the loading placeholder,
 * the frame of each card (icon tile, title, status badges, muted look for cancelled and past events), pictures and their
 * fallback, and the click handling. A renderer (types/<type>.js) only returns the markup of the card's body and marks
 * its buttons with the helpers it is given; it never touches the page. Anything that is not text goes through the
 * escaping html`` tag, and a link opens only through links.js.
 *
 * Space is kept calm: when the page already knows a card is likely (an invitation from SOGo, or structured data in the
 * message) the region starts as a placeholder of a card's height; when it is not, the region has no height at all and a
 * card that arrives late slides in with a height transition instead of pushing the text down at once.
 */
import { $, html, on, raw } from '../../../core/dom.js';
import { iconize } from '../../../core/icons.js';
import { toast } from '../../../core/ui.js';
import { userLocale, userTimeZone } from './format.js';
import { fallbackCard, matchInvitations } from './invitations.js';
import { openAction } from './links.js';
import { loadRenderer } from './registry.js';
import { fetchCards } from './service.js';
import { cardImagesEnabled } from './settings.js';
import { skeletonCard } from './skeleton.js';
import { cardState } from './states.js';
import { createTools } from './tools.js';

const COLLAPSED = 2;
const IMIP_ACTIONS = new Set(['accept', 'decline', 'tentative', 'addToCalendar', 'updateUserStatus', 'deleteFromCalendar']);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MARKUP = /ld\+json|itemtype\s*=\s*["']?https?:\/\/schema\.org/i;
const ANIMATION_MS = 260;
let stacks = 0;

/** Whether the bodies of a message carry structured data (JSON-LD or microdata), which is a good reason to expect a card. */
export function markupHint(bodies) {
  return bodies.some((body) => body.kind === 'html' && MARKUP.test(body.html));
}

const typeLabel = (type) => type.charAt(0).toUpperCase() + type.slice(1).replace(/-/g, ' ');

/**
 * Runs `change` (which swaps the region's content) so the region's height eases from the old to the new value instead of
 * jumping. The browser's scroll anchoring keeps text the reader has scrolled to where it is while the region above grows.
 * An empty region is hidden from the accessibility tree and from layout.
 */
function withHeight(slot, change, animate) {
  clearTimeout(slot.ecTimer);
  slot.hidden = false;
  const before = slot.getBoundingClientRect().height;
  const settle = () => {
    slot.style.height = '';
    slot.style.overflow = '';
    slot.hidden = slot.childElementCount === 0;
  };
  if (!animate) {
    change();
    settle();
    return;
  }
  slot.style.height = `${before}px`;
  slot.style.overflow = 'hidden';
  change();
  const after = slot.scrollHeight;
  if (Math.abs(after - before) < 1) {
    settle();
    return;
  }
  void slot.offsetHeight;
  slot.style.height = `${after}px`;
  slot.ecTimer = setTimeout(settle, ANIMATION_MS + 60);
}

/**
 * @param {{folder: object, uid: number, ctx: object, invitations: () => object[], allowRemote: () => boolean,
 *   imip: (invitation: object, action: string, delegatedTo?: string) => Promise<void>, hint?: () => boolean}} options
 */
export function createCards({ folder, uid, ctx, invitations, allowRemote, imip, hint = () => false }) {
  const locale = userLocale();
  const timeZone = userTimeZone();
  const ownEmail = String(ctx.session.username ?? '');
  const stackId = `ec-stack-${(stacks += 1)}`;
  const state = { phase: 'idle', entries: [], calendar: null, calendarRequested: false, expanded: false, busy: false, delegate: new Set(), failedImages: new Set(), extras: new Map(), started: new Set(), built: null, items: [] };
  let alive = true;
  let promise = null;
  let boundHost = null;
  let painted = null;
  const offs = [];

  const imagesAllowed = () => allowRemote() || cardImagesEnabled();
  const findSlot = () => (boundHost?.isConnected ? $('[data-ec-slot]', boundHost) : null);
  const inputKey = () => JSON.stringify([imagesAllowed(), hint(), invitations().map((entry) => [entry.path, entry.actions, entry.participants.map((person) => [person.email, person.status])])]);

  // ---- what the cards are ----

  function currentItems() {
    const list = invitations();
    const cards = state.entries.map((entry) => entry.card);
    const { forCard, unmatched } = matchInvitations(cards, list);
    const items = state.entries.map((entry, index) => ({ ...entry, invitation: forCard[index] === null ? null : list[forCard[index]], fallback: false }));
    if (unmatched.length > 0 && state.calendar === null) return null;
    if (state.calendar) for (const index of unmatched) items.push({ card: fallbackCard(list[index], index, ownEmail), module: state.calendar, invitation: list[index], fallback: true });
    return items;
  }

  // ---- markup ----

  function articleHtml(item, index, hidden, imagePrompt) {
    const { card, module } = item;
    const now = new Date();
    const view = cardState(card, { timeZone, now });
    const specs = specsFor(item, view);
    let body;
    try {
      body = module.render(card, createTools({ item, index, view, specs, env: { locale, timeZone, now, ownEmail, busy: state.busy, delegateOpen: state.delegate.has(index), imagesAllowed, failedImages: state.failedImages, extras: state.extras } }));
    } catch {
      return null;
    }
    const states = [view.cancelled ? 'cancelled' : '', view.past ? 'past' : ''].filter(Boolean).join(' ');
    const markup = html`<article class="ec-card" data-accent="${module.accent}" data-state="${states}" data-ec-card="${index}" aria-label="${typeLabel(card.type)}: ${card.title}" ${hidden ? raw('hidden') : ''}>
      <div class="ec-head">
        <span class="ec-tile"><span data-icon="${module.icon}"></span></span>
        <div class="ec-titles"><h3 class="ec-title">${card.title}</h3>${card.subtitle ? html`<p class="ec-sub">${card.subtitle}</p>` : ''}</div>
        ${view.badges.length > 0 ? html`<div class="ec-badges">${view.badges.map((badge) => html`<span class="ec-badge" data-tone="${badge.tone}">${badge.text}</span>`)}</div>` : ''}
      </div>
      <div class="ec-body">${body}</div>
      ${imagePrompt ? html`<div class="ec-foot"><span>Pictures in this card are hidden.</span><button type="button" class="ec-link" data-act="remote" data-fk="remote">Load images</button></div>` : ''}
    </article>`;
    return { markup: String(markup), specs, view };
  }

  function specsFor(item, view) {
    const found = item.module.loaders?.(item.card, { timeZone, locale, past: view.past, cancelled: view.cancelled });
    return Array.isArray(found) ? found : [];
  }

  /** What the region should hold now: nothing, the placeholder, or the stack of cards. */
  function build() {
    const key = inputKey();
    const expect = invitations().length > 0 || hint();
    const loading = { key, kind: expect ? 'skeleton' : 'none', shape: expect ? 'skeleton' : 'none', articles: [], tail: '' };
    if (state.phase !== 'ready') return loading;
    const items = currentItems();
    if (items === null) {
      if (!state.calendarRequested) {
        state.calendarRequested = true;
        void loadRenderer('calendar').then((module) => {
          state.calendar = module ?? false;
          if (alive) refresh(true);
        });
      }
      return { ...loading, kind: 'skeleton', shape: 'skeleton' };
    }
    const firstPicture = items.findIndex((item) => item.card.image !== null);
    const articles = [];
    const specs = [];
    items.forEach((item, index) => {
      const hidden = index >= COLLAPSED && !state.expanded;
      const made = articleHtml(item, index, hidden, index === firstPicture && !imagesAllowed());
      if (made) {
        articles.push(made.markup);
        specs.push({ item, index, list: made.specs });
      }
    });
    state.items = items;
    if (articles.length === 0) return { key, kind: 'none', shape: 'none', articles: [], tail: '', specs: [] };
    const more = articles.length - COLLAPSED;
    const toggle = more > 0
      ? html`<button type="button" class="ec-more" data-card-act="more" data-fk="more" aria-expanded="${state.expanded}" aria-controls="${stackId}"><span data-icon="${state.expanded ? 'chevron-up' : 'chevron-down'}"></span><span>${state.expanded ? 'Show less' : `Show ${more} more`}</span></button>`
      : '';
    const note = items.some((item) => !item.fallback) ? html`<p class="ec-note"><span data-icon="info"></span><span>Based on this email</span></p>` : '';
    return { key, kind: 'cards', shape: `cards:${articles.length}`, articles, tail: String(html`${toggle}${note}`), specs };
  }

  // ---- painting ----

  function paint(view, animate) {
    const slot = findSlot();
    if (!slot) return;
    const active = document.activeElement instanceof HTMLElement && slot.contains(document.activeElement) ? document.activeElement.dataset.fk : undefined;
    const reuse = painted && painted.slot === slot && painted.shape === view.shape && view.kind === 'cards';
    withHeight(slot, () => {
      if (view.kind === 'none') {
        slot.replaceChildren();
        // the region is hidden again when its height has settled
      } else if (reuse) {
        const stack = $('[data-ec-stack]', slot);
        view.articles.forEach((markup, index) => {
          if (painted.articles[index] === markup) return;
          const next = document.createElement('template');
          next.innerHTML = markup;
          stack.children[index].replaceWith(next.content);
        });
        if (painted.tail !== view.tail) $('[data-ec-tail]', slot).innerHTML = view.tail;
      } else {
        // a full repaint: the placeholder, or the first paint after the message view drew again
        slot.innerHTML = view.kind === 'skeleton'
          ? `<div class="ec-inner"><div class="ec-stack">${skeletonCard()}</div></div>`
          : `<div class="ec-inner"><div class="ec-stack" id="${stackId}" data-ec-stack>${view.articles.join('')}</div><div class="ec-tail" data-ec-tail>${view.tail}</div></div>`;
      }
      iconize(slot);
    }, animate);
    painted = { slot, shape: view.shape, articles: view.articles, tail: view.tail };
    if (active !== undefined) slot.querySelector(`[data-fk="${CSS.escape(active)}"]`)?.focus();
  }

  /** Builds and paints again (something the view depends on changed). */
  function refresh(animate) {
    if (!alive) return;
    state.built = build();
    paint(state.built, animate);
    startLoaders();
  }

  function startLoaders() {
    const built = state.built;
    if (!built?.specs) return;
    for (const { item, index, list } of built.specs) {
      if (index >= COLLAPSED && !state.expanded) continue;
      for (const spec of list) {
        const id = `${item.card.id}:${spec.key}`;
        if (state.started.has(id)) continue;
        state.started.add(id);
        spec.run().then((value) => ({ value }), () => ({ value: null })).then((result) => {
          state.extras.set(id, result);
          if (alive) refresh(true);
        });
      }
    }
  }

  // ---- behaviour ----

  async function runImip(item, action, delegatedTo) {
    state.busy = true;
    refresh(false);
    try {
      await imip(item.invitation, action, delegatedTo);
    } finally {
      state.busy = false;
      refresh(false);
    }
  }

  function bind(host) {
    if (boundHost === host) return;
    for (const off of offs.splice(0)) off();
    boundHost = host;
    const inSlot = (selector) => `[data-ec-slot] ${selector}`;
    offs.push(
      on(host, 'click', inSlot('[data-card-act]'), (_event, button) => {
        const item = state.items[Number(button.dataset.card)];
        const act = button.dataset.cardAct;
        if (act === 'more') {
          state.expanded = !state.expanded;
          refresh(true);
        } else if (!item) {
          return;
        } else if (act === 'open') {
          void openAction(item.card.actions[Number(button.dataset.arg)], { sender: item.card.sender });
        } else if (act === 'delegate') {
          state.delegate.add(Number(button.dataset.card));
          refresh(true);
          $(`[data-card-form="delegate"][data-card="${button.dataset.card}"] input`, host)?.focus();
        } else if (act === 'imip' && item.invitation && IMIP_ACTIONS.has(button.dataset.arg) && item.invitation.actions.includes(button.dataset.arg) && !state.busy) {
          void runImip(item, button.dataset.arg);
        }
      }),
      on(host, 'submit', inSlot('[data-card-form="delegate"]'), (event, form) => {
        event.preventDefault();
        const item = state.items[Number(form.dataset.card)];
        const email = String($('input', form).value).trim();
        if (!item?.invitation || state.busy) return;
        if (!EMAIL.test(email)) {
          toast('Enter a valid e-mail address to delegate to.', 'error');
          return;
        }
        state.delegate.delete(Number(form.dataset.card));
        void runImip(item, 'delegate', email);
      }),
    );
    // A picture that cannot load (a blocked or dead address) turns into the type's icon tile. `error` does not bubble.
    const onError = (event) => {
      const image = event.target;
      if (image instanceof HTMLImageElement && image.classList.contains('ec-img') && image.closest('[data-ec-slot]')) {
        state.failedImages.add(image.getAttribute('src'));
        refresh(false);
      }
    };
    host.addEventListener('error', onError, true);
    offs.push(() => host.removeEventListener('error', onError, true));
  }

  return {
    /** Asks the server for the cards (once) and resolves when they are in. Never rejects. */
    start() {
      promise ??= (async () => {
        state.phase = 'loading';
        const cards = await fetchCards(folder, uid);
        const modules = await Promise.all(cards.map((card) => loadRenderer(card.type)));
        if (!alive) return;
        state.entries = cards.flatMap((card, index) => (modules[index] ? [{ card, module: modules[index] }] : []));
        state.phase = 'ready';
        refresh(true);
      })();
      return promise;
    },
    /** The region the message view puts above the body. It is painted by attach(). */
    slot: () => html`<section class="ec-slot" data-ec-slot hidden aria-label="Email summary"></section>`,
    /** Paints into the region of the message view's latest draw. */
    attach(host) {
      if (!alive) return;
      bind(host);
      if (!state.built || state.built.key !== inputKey()) state.built = build();
      paint(state.built, false);
      startLoaders();
    },
    destroy() {
      alive = false;
      for (const off of offs.splice(0)) off();
      for (const slot of document.querySelectorAll('[data-ec-slot]')) clearTimeout(slot.ecTimer);
    },
  };
}
