/**
 * The calendar card: an invitation, an update, a cancellation, a reply or a plain event from an iCalendar part.
 * Pure: it returns markup from the card and the helpers it is given; buttons are marked with data attributes that the
 * container handles. RSVP and the other buttons exist only for what SOGo offers for this message (tools.invitation).
 */
import { html } from '../../../../core/dom.js';
import { loadChanges } from '../changes.js';
import { loadConflicts } from '../conflicts.js';
import { formatWallMinutes } from '../format.js';

export const type = 'calendar';
export const accent = 'blue';
export const icon = 'calendar';

const MAX_GUESTS = 6;
const MAX_CONFLICTS = 3;
const PROVIDERS = { meet: 'Google Meet', zoom: 'Zoom', teams: 'Microsoft Teams', webex: 'Webex' };
const ANSWER_TEXT = { accepted: 'Accepted', declined: 'Declined', tentative: 'Maybe', 'needs-action': 'No reply', delegated: 'Delegated' };
const ANSWER_ICON = { accepted: 'check', declined: 'x', tentative: 'help', 'needs-action': 'clock', delegated: 'arrow-up-right' };
const REPLY_TEXT = { accepted: 'accepted', declined: 'declined', tentative: 'replied maybe', 'needs-action': 'has not answered', delegated: 'delegated this invitation' };
const RSVP = [
  { action: 'accept', label: 'Yes', answer: 'accepted' },
  { action: 'decline', label: 'No', answer: 'declined' },
  { action: 'tentative', label: 'Maybe', answer: 'tentative' },
];
const LINKS = [
  { action: 'addToCalendar', label: 'Add to calendar' },
  { action: 'updateUserStatus', label: 'Update status' },
  { action: 'deleteFromCalendar', label: 'Remove from calendar' },
];

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value) => (typeof value === 'string' ? value : '');

function person(value) {
  if (!isRecord(value)) return null;
  const email = str(value.email);
  const name = str(value.name) || email;
  return name === '' ? null : { name, email, status: str(value.status), self: value.self === true };
}

/** The values of `card.data` this card uses, each checked for its type. */
function read(card) {
  const data = card.data;
  const attendees = (Array.isArray(data.attendees) ? data.attendees : []).map(person).filter(Boolean);
  return {
    method: str(data.method).toUpperCase(),
    sequence: Number.isInteger(data.sequence) ? data.sequence : 0,
    organizer: person(data.organizer),
    attendees,
    attendeeCount: Number.isInteger(data.attendeeCount) && data.attendeeCount >= attendees.length ? data.attendeeCount : attendees.length,
    location: str(data.location),
    provider: isRecord(data.join) ? str(data.join.provider) : '',
    description: str(data.description),
    recurrence: isRecord(data.recurrence) ? data.recurrence : null,
  };
}

const line = (name, content) => html`<li class="ec-line"><span class="ec-ico" data-icon="${name}"></span><span class="ec-line-text">${content}</span></li>`;

function guest(entry) {
  const answer = ANSWER_TEXT[entry.status] ? entry.status : 'needs-action';
  return html`<li class="ec-chip" data-answer="${answer}"><span class="ec-chip-name">${entry.name}${entry.self ? html` <span class="ec-you">You</span>` : ''}</span><span class="ec-resp"><span data-icon="${ANSWER_ICON[answer]}"></span>${ANSWER_TEXT[answer]}</span></li>`;
}

function conflictLine(tools, locale) {
  if (tools.pending('conflicts')) return html`<p class="ec-extra"><span class="ec-ico" data-icon="calendar"></span><span>Checking your calendar</span></p>`;
  const found = tools.extra('conflicts');
  if (!Array.isArray(found)) return '';
  if (found.length === 0) return html`<p class="ec-extra"><span class="ec-ico" data-icon="check"></span><span>No events at this time</span></p>`;
  const when = (event) => (event.allDay ? 'all day' : `${formatWallMinutes(event.start, { locale })} to ${formatWallMinutes(event.end, { locale })}`);
  const named = found.slice(0, MAX_CONFLICTS).map((event) => `${event.title || 'No title'} (${when(event)})`);
  const rest = found.length - named.length;
  return html`<p class="ec-extra ec-clash"><span class="ec-ico" data-icon="alert-triangle"></span><span>Conflicts with: ${named.join(', ')}${rest > 0 ? ` and ${rest} more` : ''}</span></p>`;
}

function changeBlock(card, view, tools) {
  if (card.status !== 'updated') return '';
  const changes = tools.extra('changes');
  return html`${view.sequence > 0 ? html`<p class="ec-extra"><span class="ec-ico" data-icon="edit"></span><span>Revision ${view.sequence}</span></p>` : ''}${Array.isArray(changes) && changes.length > 0 ? html`<div class="ec-changes"><p class="ec-label">What changed</p><ul>${changes.map((change) => html`<li>${change}</li>`)}</ul></div>` : ''}`;
}

function answerRow(tools) {
  const { invitation } = tools;
  // SOGo stops offering the answer already given; it is still shown, pressed, so the reader sees where they stand.
  if (!RSVP.some((entry) => invitation?.actions.includes(entry.action))) return '';
  const offered = RSVP.filter((entry) => invitation.actions.includes(entry.action) || tools.answer === entry.answer);
  const locked = tools.busy || tools.past;
  return html`<div class="ec-actions" role="group" aria-label="Your response">${offered.map((entry) => {
    const chosen = tools.answer === entry.answer;
    return tools.button({ act: 'imip', arg: entry.action, label: entry.label, kind: chosen ? 'chosen' : '', icon: chosen ? 'check' : '', pressed: chosen, disabled: locked || chosen });
  })}</div>`;
}

function secondaryRow(view, tools) {
  const { invitation } = tools;
  if (!invitation) return '';
  const wanted = tools.cancelled ? ['deleteFromCalendar'] : (view.method === 'REPLY' ? ['updateUserStatus'] : LINKS.map((entry) => entry.action));
  const links = LINKS.filter((entry) => wanted.includes(entry.action) && invitation.actions.includes(entry.action)).map((entry) => tools.button({ act: 'imip', arg: entry.action, label: entry.label, kind: 'ghost', disabled: tools.busy }));
  if (!tools.cancelled && view.method !== 'REPLY' && invitation.actions.includes('delegate')) links.push(tools.button({ act: 'delegate', label: 'Delegate', kind: 'ghost', disabled: tools.busy }));
  return links.length > 0 ? html`<div class="ec-actions ec-links">${links}${tools.delegateOpen ? tools.delegateForm() : ''}</div>` : '';
}

/** The body of a calendar card. */
export function render(card, tools) {
  const view = read(card);
  const upcoming = !tools.cancelled && !tools.past;
  const when = card.dates.start ? tools.dateRange() : '';
  const hint = card.dates.start && !tools.cancelled ? tools.hint(card.dates.start) : null;
  const recurrence = view.recurrence ? tools.recurrence(view.recurrence, card.dates.start) : '';
  const join = tools.cancelled ? undefined : card.actions.find((entry) => entry.type === 'join');
  const joinLabel = PROVIDERS[view.provider] ? `Join with ${PROVIDERS[view.provider]}` : 'Join meeting';
  // The message says what the reader had answered when it was sent; SOGo knows what they answered since (tools.answer).
  const guests = view.attendees.slice(0, MAX_GUESTS).map((entry) => (entry.self && tools.answer ? { ...entry, status: tools.answer } : entry));
  const more = view.attendeeCount - guests.length;
  const reply = view.method === 'REPLY' ? view.attendees[0] : null;
  const fields = when === '' ? card.fields : [];
  return html`
    ${when || recurrence || view.location || view.organizer ? html`<ul class="ec-lines">
      ${when ? line('clock', html`${hint ? html`<span class="ec-hint">${hint}</span>, ` : ''}<span class="ec-date">${when}</span>`) : ''}
      ${recurrence ? line('repeat', recurrence) : ''}
      ${view.location ? line('map-pin', view.location) : ''}
      ${view.organizer ? line('user', `Organized by ${view.organizer.name}`) : ''}
    </ul>` : ''}
    ${fields.length > 0 ? html`<dl class="ec-fields">${fields.map((entry) => html`<dt>${entry.label}</dt><dd>${entry.value}</dd>`)}</dl>` : ''}
    ${join ? html`<div class="ec-actions">${tools.link(join, { primary: upcoming, label: joinLabel })}</div>` : ''}
    ${reply ? html`<p class="ec-reply"><span class="ec-ico" data-icon="${ANSWER_ICON[reply.status] ?? 'clock'}"></span><span>${reply.name} ${REPLY_TEXT[reply.status] ?? REPLY_TEXT['needs-action']}</span></p>` : ''}
    ${!reply && guests.length > 0 ? html`<div class="ec-people"><p class="ec-label">Guests</p><ul class="ec-chips">${guests.map(guest)}</ul>${more > 0 ? html`<p class="ec-muted">and ${more} more</p>` : ''}</div>` : ''}
    ${view.description ? html`<p class="ec-desc">${view.description}</p>` : ''}
    ${changeBlock(card, view, tools)}
    ${upcoming && view.method !== 'REPLY' ? conflictLine(tools, tools.locale) : ''}
    ${tools.cancelled ? html`<p class="ec-extra"><span class="ec-ico" data-icon="info"></span><span>This event was cancelled</span></p>` : ''}
    ${view.method === 'REPLY' || tools.cancelled ? '' : answerRow(tools)}
    ${secondaryRow(view, tools)}`;
}

/** The values that arrive after the card is on screen: clashes with the reader's calendar, and what an update changed. */
export function loaders(card, { timeZone, past, cancelled }) {
  if (!card.dates.start) return [];
  const found = [];
  if (!cancelled && !past && read(card).method !== 'REPLY') found.push({ key: 'conflicts', run: () => loadConflicts(card, { timeZone }) });
  if (card.status === 'updated' && !cancelled) found.push({ key: 'changes', run: () => loadChanges(card, { timeZone }) });
  return found;
}
