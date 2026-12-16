/**
 * App-wide entry to the contact card (the drawer with mail, files and meetings shared with one person).
 *
 * Convention for any view: mark the element that names a person with
 *
 *   <button type="button" data-contact-card="olivia@example.com" data-contact-name="Olivia Rhye">Olivia Rhye</button>
 *
 * `data-contact-card` holds the address (a bare address or "Name <address>" both work) and the optional
 * `data-contact-name` the name to show until the address book supplies one. A click on the element, or on anything
 * inside it, opens the card; the click does not reach the element's other handlers, so a chip inside a clickable row
 * does not also open the row. Use a button (or a link that has an href) so the keyboard works: Enter and Space click it.
 *
 * The card itself is loaded on first use, so this module is the only part that is read at start-up.
 */
import { parseAddress } from '../views/mail/messages.js';
import { toast } from './ui.js';

const CARD_ATTRIBUTE = 'data-contact-card';
const NAME_ATTRIBUTE = 'data-contact-name';
const CARD_SELECTOR = `[${CARD_ATTRIBUTE}]`;
const MAX_EMAIL_LENGTH = 254;

/** The lower-case address in "a@b.c" or "Name <a@b.c>", or '' when there is none. */
export function normalizeEmail(value) {
  const { email } = parseAddress(String(value ?? ''));
  const clean = email.trim().toLowerCase();
  return clean.length > 0 && clean.length <= MAX_EMAIL_LENGTH ? clean : '';
}

/**
 * What a marked element asks for, or null when its address is not usable.
 * @param {{getAttribute: (name: string) => string | null}} element
 * @returns {{email: string, name: string} | null}
 */
export function cardTarget(element) {
  const email = normalizeEmail(element.getAttribute(CARD_ATTRIBUTE));
  if (email === '') return null;
  return { email, name: (element.getAttribute(NAME_ATTRIBUTE) ?? '').trim() };
}

/**
 * Opens the contact card for an address.
 * @param {string} email
 * @param {string} [name]
 * @param {{navigate: (target: string) => void, href: (area: string, ...segments: (string | number)[]) => string, session: {username: string}}} ctx
 */
export async function openContactCard(email, name, ctx) {
  const address = normalizeEmail(email);
  if (address === '') return;
  const { showContactCard } = await import('../views/contacts/card/index.js');
  showContactCard({ email: address, name: (name ?? '').trim(), ctx });
}

/**
 * Starts listening for clicks on elements marked with data-contact-card. Called once from app.js.
 * @param {typeof openContactCard} [open] what a click calls; only tests pass their own
 * @returns {() => void} stops listening
 */
export function initContactCards(ctx, open = openContactCard) {
  const onClick = (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const marked = event.target instanceof Element ? event.target.closest(CARD_SELECTOR) : null;
    if (!marked) return;
    const target = cardTarget(marked);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    open(target.email, target.name, ctx).catch(() => {
      toast('The contact card could not be opened. Try again.', 'error');
    });
  };
  // Capture phase, so a marked chip inside a clickable row opens the card and not the row.
  document.addEventListener('click', onClick, true);
  return () => {
    document.removeEventListener('click', onClick, true);
  };
}
