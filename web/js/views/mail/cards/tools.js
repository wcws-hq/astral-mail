/**
 * The toolbox the container hands to a renderer: the facts about the card's state, the formatters bound to the reader's
 * language and zone, and the helpers that return markup for buttons, links and pictures. Everything returned is built with
 * the escaping html`` tag, and buttons carry data attributes (never an address) that the container turns into actions.
 */
import { html, raw } from '../../../core/dom.js';
import { formatDate, formatDateRange, formatDateTime, formatMoney, relativeHint } from './format.js';
import { currentAnswer } from './invitations.js';
import { safeUrl } from './links.js';
import { describeRecurrence } from './recurrence.js';

/**
 * @param {{item: {card: object, module: {icon: string}, invitation: object|null}, index: number, view: {cancelled: boolean, past: boolean},
 *   specs: {key: string}[], env: {locale: string, timeZone: string, now: Date, ownEmail: string, busy: boolean, delegateOpen: boolean,
 *   imagesAllowed: () => boolean, failedImages: Set<string>, extras: Map<string, {value: unknown}>}}} input
 */
export function createTools({ item, index, view, specs, env }) {
  const { card, module, invitation } = item;
  const { locale, timeZone } = env;
  const options = { locale, timeZone };
  return {
    index,
    locale,
    timeZone,
    invitation,
    answer: currentAnswer(card, invitation, env.ownEmail),
    cancelled: view.cancelled,
    past: view.past,
    busy: env.busy,
    delegateOpen: env.delegateOpen,
    imagesAllowed: env.imagesAllowed,
    /** True while a value that `loaders` promised has not arrived. */
    pending: (key) => specs.some((spec) => spec.key === key) && !env.extras.has(`${card.id}:${key}`),
    /** What a loader resolved to, or null (not arrived, or it failed). */
    extra: (key) => env.extras.get(`${card.id}:${key}`)?.value ?? null,
    dateRange: () => formatDateRange({ start: card.dates.start, end: card.dates.end, allDay: card.allDay }, { ...options, now: env.now }),
    hint: (date) => relativeHint(date, env.now, options),
    money: (amount, currency) => formatMoney(amount, currency, locale),
    date: (date) => formatDate(date, options),
    dateTime: (date) => formatDateTime(date, options),
    recurrence: (rule, startDate) => describeRecurrence(rule, { locale, startDate }),
    /** A button the container acts on: data-card-act is the act, data-arg what it applies to. `pressed` adds aria-pressed. */
    button: ({ act, arg = '', label, kind = '', icon = '', pressed, disabled = false }) => html`<button type="button" class="ec-btn${kind ? ` ${kind}` : ''}" data-card-act="${act}" data-card="${index}" data-arg="${arg}" data-fk="${index}:${act}:${arg}" ${pressed === undefined ? '' : raw(`aria-pressed="${pressed === true}"`)} ${disabled ? raw('disabled') : ''}>${icon ? html`<span data-icon="${icon}" class="ec-btn-icon"></span>` : ''}<span>${label}</span></button>`,
    /** A button for one of the card's own actions; the address is not in the markup, the container looks the action up again. */
    link(action, { primary = false, label = action.label } = {}) {
      const at = card.actions.indexOf(action);
      if (at < 0 || !safeUrl(action.url)) return '';
      return html`<button type="button" class="ec-btn${primary ? ' primary' : ''}" data-card-act="open" data-card="${index}" data-arg="${at}" data-fk="${index}:open:${at}"><span>${label}</span><span data-icon="external-link" class="ec-btn-icon"></span></button>`;
    },
    /** The card's picture in a fixed box when pictures are allowed and it loads, else the type's icon in the same box. */
    imageBlock() {
      if (card.image && env.imagesAllowed() && !env.failedImages.has(card.image)) {
        return html`<span class="ec-media"><img class="ec-img" src="${card.image}" alt="" width="96" height="96" loading="lazy" decoding="async" referrerpolicy="no-referrer"></span>`;
      }
      return html`<span class="ec-media ec-media-empty"><span data-icon="${module.icon}"></span></span>`;
    },
    delegateForm: () => html`<form class="ec-delegate" data-card-form="delegate" data-card="${index}" novalidate><input class="ec-input" type="email" name="delegate" placeholder="Delegate to (email address)" aria-label="Delegate to" autocomplete="off"><button class="ec-btn primary" type="submit" ${env.busy ? raw('disabled') : ''}>Delegate</button></form>`,
  };
}
