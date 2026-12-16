/**
 * Markup of Settings, Sharing and delegation. Pure functions of the page state, so each part can be drawn on its own.
 * Every status is words first (a chip with text and a tooltip); colour only supports it.
 */
import { html } from '../../core/dom.js';
import { avatarColor, initials } from '../../core/format.js';
import { href } from '../../core/router.js';
import { folderSegments } from '../mail/route.js';
import { GUIDE_STATUSES, KIND_LABELS, STATUS, chipFor, exposureChip, mailboxVisibility, plural, shortList, shownEntries, summarizeScan } from './model/sharing.js';
import { relativeTime } from './security-model.js';
import { userSearchBox } from './user-search.js';

/** Folders shown per person before "Show all". */
const FOLDERS_SHOWN = 6;
const KIND_ICONS = { mail: 'mail', calendar: 'calendar', contact: 'book' };
const KIND_NOUNS = { mail: 'folder', calendar: 'calendar', contact: 'address book' };

const chipMarkup = (chip) => html`<span class="shr-chip is-${chip.tone}" title="${chip.help}">${chip.label}</span>`;
const chips = (list) => html`<span class="shr-chips">${list.map(chipMarkup)}</span>`;
const spinner = (label) => html`<div class="state-inline" role="status"><span class="spinner" aria-hidden="true"></span> ${label}</div>`;
const unavailable = (what, error, source) => html`<div class="shr-problem" role="alert"><span data-icon="alert-triangle" class="sm"></span><div><b>${what} could not be loaded</b><p>${error}</p></div><button type="button" class="btn small" data-act="retry" data-source="${source}">Try again</button></div>`;
const avatar = (name, seed = name) => html`<span class="avatar ${avatarColor(seed)}" aria-hidden="true">${initials(name)}</span>`;

/* ---------- At a glance ---------- */

function tile(label, value, detail, tone = 'neutral') {
  return html`<div class="shr-tile is-${tone}"><span class="shr-tile-label">${label}</span><b>${value}</b><small>${detail}</small></div>`;
}

function withMeWords(state) {
  const parts = [];
  if (state.mail.status === 'ready') parts.push(plural(state.mail.groups.reduce((total, group) => total + group.folders.length, 0), 'mail folder'));
  if (state.calendars.status === 'ready') parts.push(plural(state.calendars.shared.length, 'calendar'));
  if (state.books.status === 'ready') parts.push(plural(state.books.shared.length, 'address book'));
  const loading = [state.mail, state.calendars, state.books].some((source) => source.status === 'loading');
  const failed = [state.mail, state.calendars, state.books].filter((source) => source.status === 'error').length;
  const pending = state.mail.status === 'ready' ? state.mail.groups.reduce((total, group) => total + group.pending, 0) : 0;
  return {
    value: parts.length === 0 ? (loading ? 'Loading' : 'Not available') : parts.join(', '),
    detail: [pending > 0 ? `${plural(pending, 'folder')} waiting for you to subscribe` : '', failed > 0 ? `${plural(failed, 'list')} could not be loaded` : ''].filter(Boolean).join('. ') || 'Shared with you by other people.',
    tone: pending > 0 ? 'pending' : 'neutral',
  };
}

export function overviewMarkup(state) {
  const me = withMeWords(state);
  const scanned = state.scan.records.length > 0;
  const summary = scanned ? summarizeScan(state.scan.records) : null;
  const delegation = state.delegation.status === 'ready' ? state.delegation.data : null;
  return html`<div class="shr-tiles" role="group" aria-label="At a glance">
    ${tile('Shared with me', me.value, me.detail, me.tone)}
    ${summary
      ? tile('Shared by me', plural(summary.shared.length, 'folder'), summary.people.length === 0 ? 'No named person has access.' : `With ${plural(summary.people.length, 'person', 'people')}.`)
      : tile('Shared by me', 'Not scanned', 'Press Scan my folders to find out.')}
    ${delegation
      ? tile('Delegates', `${delegation.delegates.length} can send as you`, delegation.delegators.length === 0 ? 'You are not a delegate for anyone.' : `You can send as ${plural(delegation.delegators.length, 'person', 'people')}.`)
      : tile('Delegates', state.delegation.status === 'loading' ? 'Loading' : 'Not available', 'Who can send as you.')}
    ${summary
      ? tile('Open to many people', summary.warnings.length === 0 ? 'Nothing found' : plural(summary.warnings.length, 'grant'), summary.warnings.length === 0 ? 'No folder is open to all users or the internet.' : 'Review these under Shared by me.', summary.warnings.length === 0 ? 'ok' : 'risk')
      : tile('Open to many people', 'Not scanned', 'Needs the scan.')}
  </div>`;
}

/* ---------- Shared with me ---------- */

function mailRow(folder, busy) {
  const actionable = folder.canSubscribe || folder.canOpen;
  const note = folder.kind === 'readable' ? '' : folder.chips.at(-1)?.help ?? '';
  return html`<li class="shr-row">
    <div class="shr-main"><b>${folder.label}</b>${chips(folder.chips)}${note ? html`<small>${note}</small>` : ''}${folder.inSidebar ? '' : html`<small>Not in your sidebar.</small>`}</div>
    ${actionable
      ? html`<div class="shr-actions">
        ${folder.canSubscribe
          ? html`<button type="button" class="btn small" data-act="${folder.subscribed ? 'mail-unsub' : 'mail-sub'}" data-path="${folder.path}" data-focus-key="mail:${folder.path}" aria-label="${folder.subscribed ? 'Unsubscribe from' : 'Subscribe to'} ${folder.label}" ${busy ? 'disabled aria-busy="true"' : ''}>${folder.subscribed ? 'Unsubscribe' : 'Subscribe'}</button>`
          : ''}
        ${folder.canOpen ? html`<a class="btn small" href="${href('mail', ...folderSegments(folder.accountId, folder.path))}" aria-label="Open ${folder.label}">Open</a>` : ''}
      </div>`
      : ''}
  </li>`;
}

function mailGroup(group, state) {
  const expanded = state.expanded.has(group.id);
  const shown = expanded ? group.folders : group.folders.slice(0, FOLDERS_SHOWN);
  return html`<div class="shr-group">
    <div class="shr-group-head">${avatar(group.label, group.id)}<div class="shr-main"><b>${group.label}</b><small>${plural(group.folders.length, 'folder')}, ${group.subscribed} subscribed${group.pending > 0 ? html`, <span class="shr-pending-count">${group.pending} pending</span>` : ''}</small></div></div>
    <ul class="shr-rows">${shown.map((folder) => mailRow(folder, state.busy.has(`mail:${folder.path}`)))}</ul>
    ${group.folders.length > FOLDERS_SHOWN ? html`<button type="button" class="btn ghost small" data-act="show-more" data-group="${group.id}" aria-expanded="${expanded}">${expanded ? 'Show fewer' : `Show all ${group.folders.length} folders`}</button>` : ''}
  </div>`;
}

export function mailMarkup(state) {
  const { mail } = state;
  if (mail.status === 'loading') return spinner('Loading shared mailboxes');
  if (mail.status === 'error') return unavailable('Shared mailboxes', mail.error, 'mail');
  const names = mail.data.accounts;
  const hidden = mail.showSubscribedOnly;
  return html`
    <p class="section-note">${names === null ? 'The list of your mail accounts could not be loaded.' : `Accounts in your sidebar: ${shortList(names.map((account) => account.name))}.`} Mailboxes that other people share appear inside the main account, under their name.${hidden ? ' Your folder list shows only subscribed folders, so a folder that is pending stays out of the sidebar until you subscribe.' : ' Your folder list shows every folder you may see, so pending folders are in the sidebar too. Subscribing makes the mail server remember them.'}</p>
    ${mail.groups.length === 0
      ? html`<p class="empty-note">Nobody has shared a mailbox or folder with you. When someone does, it appears here. If you expect one, ask the owner to give you the right to see the folder.</p>`
      : html`${mail.groups.map((group) => mailGroup(group, state))}
        <p class="section-note">SOGo does not tell you which rights you hold on a shared mailbox unless you manage it. What it does tell us is whether the mail server lets you read a folder, so the rows say so instead of guessing at Read only or Can edit.</p>`}`;
}

function sharedItemRow(kind, item, busy) {
  const noun = KIND_NOUNS[kind];
  const open = kind === 'calendar' ? href('calendar') : href('contacts', item.id);
  return html`<li class="shr-row">
    ${kind === 'calendar' ? html`<span class="shr-dot" style="--dot:${item.color}" aria-hidden="true"></span>` : html`<span data-icon="book" class="shr-kind"></span>`}
    <div class="shr-main"><b>${item.name}</b><small>Shared by ${item.owner}</small>${chips(item.chips)}</div>
    <div class="shr-actions">
      <button type="button" class="btn small" data-act="${kind}-unsub" data-id="${item.id}" data-focus-key="${kind}:${item.id}" aria-label="Unsubscribe from ${item.name}" ${busy ? 'disabled aria-busy="true"' : ''}>Unsubscribe</button>
      <a class="btn small" href="${open}" aria-label="Open ${noun} ${item.name}">Open</a>
    </div>
  </li>`;
}

function sharedBlock(kind, state) {
  const source = kind === 'calendar' ? state.calendars : state.books;
  const label = kind === 'calendar' ? 'Calendars' : 'Address books';
  const note = kind === 'calendar'
    ? 'SOGo tells subscribers only whether they can add or delete events. Read only here means neither; it does not say whether you may change existing events. Only the owner sees the finer levels.'
    : 'Rights come from the address book list: add, change and delete are reported separately.';
  if (source.status === 'loading') return spinner(`Loading ${label.toLowerCase()}`);
  if (source.status === 'error') return unavailable(label, source.error, kind === 'calendar' ? 'calendars' : 'books');
  if (source.shared.length === 0) return html`<p class="empty-note">No ${label.toLowerCase()} shared with you yet.</p>`;
  return html`<ul class="shr-rows">${source.shared.map((item) => sharedItemRow(kind, item, state.busy.has(`${kind}:${item.id}`)))}</ul><p class="section-note">${note}</p>`;
}

export function calendarsMarkup(state) {
  return sharedBlock('calendar', state);
}

export function booksMarkup(state) {
  return sharedBlock('contact', state);
}

/* ---------- Shared by me ---------- */

export function scanStatusMarkup(state, targetCount) {
  const { scan } = state;
  if (scan.status === 'running') {
    return html`<div class="shr-scan" role="group" aria-label="Scan progress">
      <div class="shr-progress"><div class="shr-bar" role="progressbar" aria-label="Folders checked" aria-valuemin="0" aria-valuemax="${scan.progress.total}" aria-valuenow="${scan.progress.done}"><span data-progress-bar style="width:${scan.progress.total === 0 ? 0 : Math.round((scan.progress.done / scan.progress.total) * 100)}%"></span></div>
      <p data-progress-text aria-live="polite">${progressText(scan.progress)}</p></div>
      <button type="button" class="btn small" data-act="scan-stop" data-focus-key="scan">Stop</button>
    </div>`;
  }
  const done = scan.records.length > 0;
  const sources = [['mail folders', state.mail], ['calendars', state.calendars], ['address books', state.books]];
  const loading = sources.some(([, source]) => source.status === 'loading');
  const missing = sources.filter(([, source]) => source.status === 'error').map(([label]) => label);
  const text = done
    ? `Last scan ${relativeTime(scan.at)}: ${plural(scan.records.filter((record) => record.state !== 'skipped').length, 'item')} checked with ${plural(scan.requests, 'request')}. It does not update by itself.`
    : loading
      ? 'Waiting for your folders, calendars and address books to load.'
      : targetCount === 0
        ? 'Nothing to scan: no folder, calendar or address book could be listed.'
        : `Checks ${plural(targetCount, 'item')} one after another, at least ${plural(targetCount * 2, 'request')} to the server, and stops after a few hundred. It only reads.`;
  return html`<div class="shr-scan">
    <div class="shr-progress"><p>${text}${missing.length > 0 ? ` Your ${shortList(missing)} could not be listed, so they are left out.` : ''}</p></div>
    <button type="button" class="btn small ${done ? '' : 'primary'}" data-act="scan-start" data-focus-key="scan" ${targetCount === 0 || loading ? 'disabled' : ''}>${done ? 'Scan again' : 'Scan my folders'}</button>
  </div>`;
}

export function progressText(progress) {
  return progress.name === '' ? 'Finishing' : `Checking ${progress.name} (${Math.min(progress.done + 1, progress.total)} of ${progress.total})`;
}

function stoppedNotice(scan, skipped) {
  const text = {
    cancelled: `You stopped the scan. ${plural(skipped, 'item')} ${skipped === 1 ? 'was' : 'were'} not checked.`,
    limit: `One scan stops after a few hundred requests so it never floods the mail server. ${plural(skipped, 'item')} ${skipped === 1 ? 'was' : 'were'} not checked.`,
    errors: `The scan stopped after several requests failed in a row, so ${plural(skipped, 'item')} ${skipped === 1 ? 'was' : 'were'} not checked. Try again in a while.`,
  }[scan.stopped];
  return text ? html`<div class="notice"><span>${text}</span></div>` : '';
}

function entryRow(record, entry) {
  const risky = entry.exposure.risk === 'warning';
  const wide = exposureChip(entry.exposure);
  const detail = entry.inactive
    ? 'This account is no longer in the directory. Its rights cannot be read.'
    : entry.rightsError
      ? `Rights not loaded: ${entry.rightsError}`
      : entry.exposure.text || entry.summary?.text || '';
  return html`<li class="shr-entry${risky ? ' is-risk' : ''}">
    ${entry.principal === 'internet' ? html`<span class="avatar charcoal" aria-hidden="true"><span data-icon="globe" class="sm"></span></span>` : entry.principal === 'everyone' ? html`<span class="avatar charcoal" aria-hidden="true"><span data-icon="users" class="sm"></span></span>` : avatar(entry.name, entry.uid)}
    <div class="shr-main"><b>${entry.name}</b>${entry.email && entry.email !== entry.name ? html`<small>${entry.email}</small>` : ''}
      ${chips([...(entry.summary ? entry.summary.chips : [chipFor('unknown')]), ...(wide ? [wide] : [])])}
      ${detail ? html`<small class="shr-detail">${detail}</small>` : ''}</div>
    <div class="shr-actions"><button type="button" class="btn small danger" data-act="stop-sharing" data-key="${record.key}" data-uid="${entry.uid}" aria-label="Stop sharing ${record.name} with ${entry.name}">Stop sharing</button></div>
  </li>`;
}

function recordCard(record, state) {
  const entries = shownEntries(record);
  const people = entries.filter((entry) => entry.principal === 'person' || entry.principal === 'group').length;
  const wide = entries.filter((entry) => entry.principal === 'internet' || entry.principal === 'everyone');
  const who = [people > 0 ? plural(people, 'person', 'people') : '', ...wide.map((entry) => (entry.principal === 'internet' ? 'the internet' : 'all users'))].filter(Boolean);
  const busy = state.busy.has(record.key);
  return html`<article class="shr-folder" data-key="${record.key}" ${busy ? 'aria-busy="true"' : ''}>
    <header class="shr-folder-head">
      <span data-icon="${KIND_ICONS[record.kind]}" class="shr-kind"></span>
      <div class="shr-main"><b>${record.name}</b><small>Shared with ${shortList(who)}</small></div>
      <div class="shr-actions">
        <button type="button" class="btn small ghost" data-act="refresh-folder" data-key="${record.key}" aria-label="Check ${record.name} again" ${busy ? 'disabled' : ''}><span data-icon="refresh" class="sm"></span>Check again</button>
        <button type="button" class="btn small" data-act="edit-rights" data-key="${record.key}" data-focus-key="edit:${record.key}" aria-label="Edit rights for ${record.name}" ${busy ? 'disabled' : ''}>Edit rights</button>
      </div>
    </header>
    <ul class="shr-entries">${entries.map((entry) => entryRow(record, entry))}</ul>
  </article>`;
}

function warningsMarkup(summary) {
  if (summary.warnings.length === 0) return '';
  return html`<div class="notice warn shr-risks" role="group" aria-label="Grants to review">
    <div><b>${plural(summary.warnings.length, 'grant')} to review</b>
      <ul>${summary.warnings.map(({ record, entry }) => html`<li>${record.name} (${KIND_NOUNS[record.kind]}): ${entry.exposure.text}</li>`)}</ul></div>
  </div>`;
}

function failuresMarkup(summary) {
  if (summary.failed.length === 0) return '';
  return html`<div class="shr-problem" role="group" aria-label="Folders that could not be read">
    <span data-icon="alert-triangle" class="sm"></span>
    <div><b>${plural(summary.failed.length, 'folder')} could not be read</b>
      <ul>${summary.failed.map((record) => html`<li>${record.name}: ${record.error} <button type="button" class="link-button" data-act="refresh-folder" data-key="${record.key}">Try again</button></li>`)}</ul></div>
  </div>`;
}

export function scanResultsMarkup(state) {
  const { scan } = state;
  if (scan.status === 'running' || scan.records.length === 0) return '';
  const summary = summarizeScan(scan.records);
  const groups = Object.keys(KIND_LABELS).map((kind) => ({ kind, records: summary.shared.filter((record) => record.kind === kind) })).filter((group) => group.records.length > 0);
  const skipped = summary.skipped;
  return html`${stoppedNotice(scan, skipped)}${warningsMarkup(summary)}${failuresMarkup(summary)}
    ${summary.shared.length === 0
      ? html`<p class="empty-note">None of the ${plural(summary.notShared, 'item')} checked ${summary.notShared === 1 ? 'is' : 'are'} shared with anyone.</p>`
      : html`${groups.map((group) => html`<div class="shr-block"><h4 class="shr-h"><span data-icon="${KIND_ICONS[group.kind]}" class="sm"></span>${KIND_LABELS[group.kind]}<small>${group.records.length} shared</small></h4>${group.records.map((record) => recordCard(record, state))}</div>`)}
        <p class="section-note">${plural(summary.notShared, 'other item')} ${summary.notShared === 1 ? 'is' : 'are'} not shared with anyone. Groups are shown as one entry; their members are not listed.</p>`}`;
}

/* ---------- Delegates ---------- */

function personRow(person, action) {
  return html`<li class="shr-row">
    ${avatar(person.name, person.uid)}
    <div class="shr-main"><b>${person.name}</b>${person.email ? html`<small>${person.email}</small>` : ''}</div>
    ${action ?? ''}
  </li>`;
}

export function delegationMarkup(state) {
  const { delegation } = state;
  if (delegation.status === 'loading') return spinner('Loading delegation');
  if (delegation.status === 'error') return unavailable('Delegation', delegation.error, 'delegation');
  const { delegates, delegators, delegatorAddresses } = delegation.data;
  return html`
    <div class="shr-block">
      <h4 class="shr-h"><span data-icon="user" class="sm"></span>People who can send as you</h4>
      ${delegates.length === 0
        ? html`<p class="empty-note">Nobody can send as you.</p>`
        : html`<ul class="shr-rows">${delegates.map((delegate) => personRow(delegate, html`<div class="shr-actions"><button type="button" class="btn small danger" data-act="delegate-remove" data-uid="${delegate.uid}" aria-label="Remove ${delegate.name} as a delegate" ${state.busy.has(`delegate:${delegate.uid}`) ? 'disabled aria-busy="true"' : ''}>Remove</button></div>`))}</ul>`}
    </div>
    <div class="shr-block">
      <h4 class="shr-h"><span data-icon="user" class="sm"></span>People you can send as</h4>
      ${delegators.length === 0
        ? html`<p class="empty-note">Nobody has made you a delegate.</p>`
        : html`<ul class="shr-rows">${delegators.map((uid) => personRow(state.people(uid), ''))}</ul>
          <p class="section-note">Only they can end this: SOGo gives a delegate no way to leave. ${delegatorAddresses.length > 0 ? `Your From list also holds ${shortList(delegatorAddresses.map((address) => address.email))}.` : ''}</p>`}
    </div>`;
}

export function visibilityMarkup(state) {
  const { scan, delegation } = state;
  const delegates = delegation.status === 'ready' ? delegation.data.delegates : [];
  if (scan.records.length === 0) {
    return html`<p class="section-note">Press Scan my folders under Shared by me to see who can read your mail folders. Until then this page only knows about delegates, who can send as you but do not read your mail because of it.</p>`;
  }
  const result = mailboxVisibility(scan.records);
  const partial = scan.records.some((record) => record.kind === 'mail' && record.state === 'skipped') || scan.stopped !== '';
  return html`<ul class="shr-visibility">
    <li>${result.readers.length === 0
      ? 'No other person can read your mail folders.'
      : html`<b>Can read your mail:</b> ${result.readers.map((reader, index) => html`${index > 0 ? ', ' : ''}${reader.name} (${plural(reader.folders.length, 'folder')})`)}`}</li>
    ${result.everyone.length > 0
      ? html`<li class="is-risk"><b>Open to many people:</b> ${result.everyone.map((item, index) => html`${index > 0 ? '; ' : ''}${item.who} ${item.canRead ? 'can read' : 'has access to'} ${item.folder}`)}</li>`
      : ''}
    ${result.unknown.length > 0 ? html`<li><b>Rights not loaded for:</b> ${result.unknown.map((item, index) => html`${index > 0 ? ', ' : ''}${item.who} in ${item.folder}`)}</li>` : ''}
    ${delegates.length > 0 ? html`<li><b>Can send as you, not read your mail:</b> ${delegates.map((delegate) => delegate.name).join(', ')}</li>` : ''}
  </ul>
  <p class="section-note">${partial ? `Based on ${plural(result.scannedFolders, 'folder')} of your mailbox checked ${relativeTime(scan.at)}; the scan did not finish, so others may exist.` : `Based on ${plural(result.scannedFolders, 'folder')} checked ${relativeTime(scan.at)}.`}</p>`;
}

/* ---------- Status guide ---------- */

const LIMITS = [
  'Rights on mailboxes shared with you are not reported by SOGo to anyone who does not manage them. The page shows whether the folder is subscribed and readable, and nothing it would have to guess.',
  'For calendars, SOGo reports only whether you can add and delete events to the people who subscribe. Finer levels are visible to the owner only.',
  'The people you can send as are listed by login name. Names are looked up in the directory when it answers.',
  'Whether the mail server accepts mail sent as someone else is decided by its own sender rules in mailcow, which this page cannot see.',
  'Groups are listed as one entry. Their members are not expanded.',
];

const COMPARE = html`<div class="shr-compare">
  <div><h4>Delegate</h4><p>Can send mail as you: SOGo adds your address to their From list. It does not let them read your messages. Whether the mail server accepts mail sent as you is decided by its own sender rules in mailcow, not here.</p></div>
  <div><h4>Shared folder</h4><p>Lets a person read, and if you allow it change, the messages in a folder you choose, from their own folder list. It never lets them send as you.</p></div>
</div>`;

const section = (id, title, intro, body) => html`<section class="settings-subgroup" aria-labelledby="shr-${id}">
  <h3 class="subgroup-title" id="shr-${id}">${title}</h3>
  <p class="section-note">${intro}</p>
  ${body}
</section>`;

const block = (icon, title, part) => html`<div class="shr-block"><h4 class="shr-h"><span data-icon="${icon}" class="sm"></span>${title}</h4><div data-part="${part}"></div></div>`;

/** The empty frame of the page: every data-part is filled in on its own as its source answers. */
export function pageMarkup() {
  return html`<div class="shr">
    <div data-part="overview"></div>
    ${section('with-me', 'Shared with me', 'Mailboxes, folders, calendars and address books that other people made available to you.', html`
      ${block('mail', 'Mailboxes and folders', 'mail')}${block('calendar', 'Calendars', 'calendars')}${block('book', 'Address books', 'books')}
      <div class="list-actions start"><button type="button" class="btn small" data-act="find-calendar">Subscribe to a shared calendar</button><button type="button" class="btn small" data-act="find-book">Subscribe to a shared address book</button></div>`)}
    ${section('by-me', 'Shared by me', 'The folders, calendars and address books of yours that other people can use, and what each person may do. Nothing here changes until you choose Edit rights or Stop sharing, and each of those asks you first.', html`<div data-part="scan-status"></div><div data-part="scan-results"></div>`)}
    ${section('delegates', 'Delegates', 'A delegate is someone who can send mail as you. That is different from sharing a folder.', html`
      ${COMPARE}
      ${userSearchBox('delegates', 'Add a delegate')}
      <div data-part="delegation"></div>
      <div class="shr-block"><h4 class="shr-h"><span data-icon="eye" class="sm"></span>Who can see my mailbox</h4><div data-part="visibility"></div></div>`)}
    ${section('guide', 'Status guide', 'What each status chip on this page means.', guideMarkup())}
  </div>`;
}

function guideMarkup() {
  return html`<dl class="shr-guide">${GUIDE_STATUSES.map((id) => html`<div><dt>${chipMarkup(chipFor(id))}</dt><dd>${STATUS[id].help}</dd></div>`)}</dl>
    <h4 class="shr-h">What this page cannot see</h4>
    <ul class="shr-limits">${LIMITS.map((text) => html`<li>${text}</li>`)}</ul>`;
}
