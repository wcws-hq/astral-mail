/** Markup of the side card: the open book's summary, or the details of the selected card or list. */
import { html } from '../../core/dom.js';
import { addressLines, safeHref, typeLabel } from './card-form.js';
import { listRecipients } from './lists.js';
import { avatarMarkup, composeHref } from './markup.js';

const CUSTOM_LABELS = { 1: 'Custom 1', 2: 'Custom 2', 3: 'Custom 3', 4: 'Custom 4' };

function rightsText(book) {
  if (book.isRemote) return 'This is a directory. You can search it, write to people in it and copy them to your own books.';
  if (book.can.create && book.can.edit && book.can.erase) return 'You can add, change and delete contacts here.';
  const allowed = [book.can.create && 'add', book.can.edit && 'change', book.can.erase && 'delete'].filter(Boolean);
  return allowed.length > 0 ? `You can ${allowed.join(' and ')} contacts here.` : 'You can view the contacts here.';
}

/**
 * What the side card shows before a contact is opened.
 * @param {{book: object, total: number}} state
 */
export function heroMarkup({ book, total }) {
  const owner = book.isSubscription ? `Shared by ${book.owner}.` : '';
  return html`<div class="contact-hero-icon"><span data-icon="users" class="lg"></span></div>
    <h3>Contact details</h3>
    <p>Select a contact in the list to see its details.</p>
    <div class="nav-label side-label">This address book</div>
    <div class="contact-recent"><span class="avatar sage"><span class="icon" data-icon="book"></span></span><span><b>${book.name}</b><small>${total} ${total === 1 ? 'contact' : 'contacts'}</small></span></div>
    <p class="side-note">${owner} ${rightsText(book)}</p>`;
}

function section(label, rows) {
  return html`<section class="detail-section"><div class="nav-label side-label">${label}</div>${rows}</section>`;
}

function valueRow(type, content) {
  return html`<div class="detail-row">${type ? html`<small>${typeLabel(type)}</small>` : ''}<div>${content}</div></div>`;
}

function formatBirthday(value, language) {
  const [year, month, day] = value.split('-').map(Number);
  return new Intl.DateTimeFormat(language, { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(Date.UTC(year, month - 1, day)));
}

function certificateMarkup(detail) {
  const certificate = detail.certificate;
  if (!certificate) return '';
  if (certificate.status === 'loading') return section('SECURITY', html`<div class="state-inline" role="status"><span class="spinner"></span> Loading certificate</div>`);
  if (certificate.status === 'error') return section('SECURITY', html`<p class="side-note">The certificate could not be read.</p>`);
  const rows = (items) => items.map((row) => html`<div class="detail-row"><small>${row.label}</small><div>${row.value}</div></div>`);
  return section(
    'S/MIME CERTIFICATE',
    html`${certificate.emails.map((email) => valueRow('', email))}${rows(certificate.subject)}<div class="detail-subhead">Issuer</div>${rows(certificate.issuer)}
      ${detail.canEdit ? html`<button type="button" class="btn small danger" data-action="remove-certificate">Uninstall certificate</button>` : ''}`,
  );
}

function rawMarkup(detail) {
  const raw = detail.raw;
  if (!raw.open) return '';
  if (raw.status === 'loading') return section('RAW SOURCE', html`<div class="state-inline" role="status"><span class="spinner"></span> Loading</div>`);
  if (raw.status === 'error') return section('RAW SOURCE', html`<p class="side-note">The source could not be loaded.</p>`);
  return section('RAW SOURCE', html`<pre class="raw-source" tabindex="0">${raw.text}</pre>`);
}

function actionsMarkup(detail, writeAddresses, history = null) {
  return html`<div class="detail-actions">
    ${writeAddresses.length > 0 ? html`<a class="btn primary small" href="${composeHref(writeAddresses)}"><span data-icon="mail"></span> Write an email</a>` : ''}
    ${history ? html`<button type="button" class="btn small" data-contact-card="${history.email}" data-contact-name="${history.name}"><span data-icon="clock"></span> History</button>` : ''}
    ${detail.canEdit ? html`<button type="button" class="btn small" data-action="edit-card"><span data-icon="edit"></span> Edit</button>` : ''}
    ${detail.canErase ? html`<button type="button" class="btn small danger" data-action="delete-card"><span data-icon="trash"></span> Delete</button>` : ''}
    <button type="button" class="icon-button outlined" data-action="card-menu" aria-haspopup="menu" aria-label="More actions" title="More actions"><span data-icon="more"></span></button>
  </div>`;
}

function categoriesMarkup(card, detail) {
  const addable = detail.categoryChoices.filter((name) => !card.categories.some((entry) => entry.toLowerCase() === name.toLowerCase()));
  return html`<div class="detail-categories">
    ${card.categories.map(
      (name) => html`<span class="contact-pill removable">${name}${detail.canEdit ? html`<button type="button" data-remove-category="${name}" aria-label="Remove category ${name}"><span data-icon="x" class="xs"></span></button>` : ''}</span>`,
    )}
    ${detail.canEdit && addable.length > 0 ? html`<button type="button" class="filter-chip" data-action="add-category" aria-haspopup="menu"><span data-icon="plus" class="xs"></span> Category</button>` : ''}
  </div>`;
}

function cardBody(card, detail, language) {
  const sub = [card.title, card.role, card.org, ...card.orgUnits].filter(Boolean).join(' · ');
  const customs = Object.entries(card.customFields).filter(([, value]) => value !== '');
  return html`<div class="detail-head">
      ${avatarMarkup({ name: card.name, hasPhoto: card.hasPhoto, bookId: detail.bookId, id: card.id }, 'xlarge')}
      <div class="detail-title"><h3>${card.name}</h3>${sub ? html`<p>${sub}</p>` : ''}${card.nickname ? html`<p>Nickname: ${card.nickname}</p>` : ''}</div>
    </div>
    ${actionsMarkup(detail, card.email ? [card.email] : [], card.email ? { email: card.email, name: card.name } : null)}
    ${card.categories.length > 0 || detail.canEdit ? categoriesMarkup(card, detail) : ''}
    ${card.emails.length > 0 ? section('EMAIL', card.emails.map((entry) => valueRow(entry.type, html`<a href="${composeHref([entry.value])}">${entry.value}</a>`))) : ''}
    ${card.phones.length > 0 ? section('PHONE', card.phones.map((entry) => valueRow(entry.type, html`<a href="tel:${entry.value}">${entry.value}</a>`))) : ''}
    ${card.urls.length > 0 ? section('WEB', card.urls.map((entry) => valueRow(entry.type, safeHref(entry.value) ? html`<a href="${safeHref(entry.value)}" target="_blank" rel="noopener noreferrer">${entry.value}</a>` : entry.value))) : ''}
    ${card.addresses.length > 0 ? section('ADDRESS', card.addresses.map((entry) => valueRow(entry.type, addressLines(entry).map((line) => html`<div>${line}</div>`)))) : ''}
    ${card.birthday ? section('BIRTHDAY', valueRow('', formatBirthday(card.birthday, language))) : ''}
    ${card.screenName ? section('SCREEN NAME', valueRow('', card.screenName)) : ''}
    ${customs.length > 0 ? section('CUSTOM', customs.map(([key, value]) => valueRow('', html`<small class="inline-type">${CUSTOM_LABELS[key]}</small> ${value}`))) : ''}
    ${card.notes.some(Boolean) ? section('NOTE', card.notes.filter(Boolean).map((note) => html`<p class="detail-note">${note}</p>`)) : ''}
    ${card.hasCertificate ? certificateMarkup(detail) : ''}
    ${rawMarkup(detail)}`;
}

function listBody(list, detail) {
  const addresses = listRecipients(list.members);
  return html`<div class="detail-head">
      ${avatarMarkup({ name: list.name, isList: true }, 'xlarge')}
      <div class="detail-title"><h3>${list.name}</h3><p>${detail.isGroup ? 'Directory group' : 'Contact list'} with ${list.members.length} ${list.members.length === 1 ? 'member' : 'members'}</p></div>
    </div>
    ${actionsMarkup(detail, detail.isGroup && addresses.length === 0 ? detail.groupAddress : addresses)}
    ${list.nickname ? section('NICKNAME', valueRow('', list.nickname)) : ''}
    ${list.description ? section('DESCRIPTION', html`<p class="detail-note">${list.description}</p>`) : ''}
    ${section(
      'MEMBERS',
      list.members.length === 0
        ? html`<p class="side-note">${detail.isGroup ? detail.groupNote : 'This list has no members yet.'}</p>`
        : list.members.map(
            (member) => html`<div class="contact-recent">${avatarMarkup({ name: member.name || member.email })}<span><b>${member.name || member.email}</b>${member.email ? html`<small><a href="${composeHref([member.email])}">${member.email}</a></small>` : ''}</span></div>`,
          ),
    )}
    ${rawMarkup(detail)}`;
}

/**
 * The detail panel for the open card.
 * @param {{status: string, error?: Error, card?: object, list?: object, ...}} detail
 * @param {string} language BCP 47 tag for dates
 */
export function detailMarkup(detail, language) {
  const back = html`<button type="button" class="icon-button detail-back" data-action="close-detail" aria-label="Back to the list"><span data-icon="chevron-left"></span></button>`;
  if (detail.status === 'loading') return html`${back}<div class="state-block" role="status"><span class="spinner" aria-hidden="true"></span><p>Loading contact...</p></div>`;
  if (detail.status === 'error') return html`${back}<div class="state-block error" role="alert"><span class="empty-icon"><span data-icon="alert-triangle"></span></span><b>We could not open this contact</b><p>${detail.message}</p><button type="button" class="btn small" data-action="retry-detail">Try again</button></div>`;
  return html`${back}${detail.card ? cardBody(detail.card, detail, language) : listBody(detail.list, detail)}`;
}
