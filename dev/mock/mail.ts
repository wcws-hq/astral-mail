import { deflateSync, crc32 } from 'node:zlib';
import type { MockHandler } from '../mock-sogo.ts';
import { exposeAction, exposeState } from '../mock-inspect.ts';
import { attachmentBytes } from './attachment-files.ts';
import { buildTree } from './folder-tree.ts';
import { composesHtml, marksReadOnView, saveExpandedFolders, showSubscribedOnly, storedFilters } from './preferences.ts';
import { ME, createMessage, folders, messages, nextMessageUid, removeMessage, type MockFolder, type MockMessage } from './mail-data.ts';

/**
 * Mail endpoints of SOGo 5.12.13 as read from its source (UI/MailerUI/*.m, product.plist). Shapes are inferred from the
 * source, not from a live server.
 */

type Json = Record<string, unknown>;
interface MockDraft {
  accountId: string;
  mailboxPath: string;
  uid: number | null;
  data: { from: string; replyTo?: string; to: string[]; cc: string[]; bcc: string[]; subject: string; text: string; isHTML: boolean; attachmentAttrs: Json[] };
  sourceUid: number | null;
}

/** Reads a string from untyped JSON. */
function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

const CSS_UNESCAPES: [string, string][] = [['_U_', '_'], ['_D_', '.'], ['_H_', '#'], ['_A_', '@'], ['_S_', '*'], ['_C_', ':'], ['_CO_', ','], ['_SP_', ' '], ['_SQ_', "'"], ['_AM_', '&'], ['_P_', '+']];
const IDENTITIES = [
  { fullName: 'Demo User', email: ME.email, isDefault: true, signature: 'Best,<br>Demo User<br><b>Astral Studio</b>' },
  { fullName: 'Demo Support', email: 'support@example.test', signature: '' },
];
const ACCOUNT_ACTIONS = ['addDelegate', 'removeDelegate', 'certificate', 'removeCertificate', 'importCertificate'];
const drafts = new Map<string, MockDraft>();
const acls = new Map<string, { uid: string; cn: string; c_email: string; userClass: string; isSubscribed: number; rights: Record<string, number> }[]>();

if (process.env['MOCK_SHARING'] === '1') {
  const person = (uid: string, cn: string): { uid: string; cn: string; c_email: string; userClass: string; isSubscribed: number } => ({ uid, cn, c_email: uid, userClass: 'normal-user', isSubscribed: 0 });
  acls.set('Projects', [
    { ...person('alice@example.test', 'Alice Martin'), rights: { userCanViewFolder: 1, userCanReadMails: 1, userCanMarkMailsRead: 1 } },
    { ...person('bob@example.test', 'Bob Keller'), rights: { userCanViewFolder: 1, userCanReadMails: 1, userCanWriteMails: 1, userCanInsertMails: 1, userCanEraseMails: 1 } },
  ]);
  acls.set('Archive', [{ uid: 'anyone', cn: 'Any Authenticated User', c_email: '', userClass: 'public-user', isSubscribed: 0, rights: { userCanViewFolder: 1, userCanReadMails: 1 } }]);
  acls.set('Projects/Clients', [{ ...person('alice@example.test', 'Alice Martin'), rights: { userCanViewFolder: 1, userCanReadMails: 1 } }]);
}
const invites = new Map<number, string>();
const readReceipts = new Set<number>();
let draftCounter = 0;

/** Dev only: puts new unread messages in the inbox, flagged by the saved filters' flag actions. */
function deliver(requested: number, name: string, subject: string): number {
  const count = Math.min(30, Math.max(1, requested || 1));
  const email = `${name.toLowerCase().replaceAll(' ', '.')}@example.test`;
  for (let index = 0; index < count; index += 1) {
    createMessage({ folder: 'INBOX', subject, from: { name, email }, to: [ME], date: new Date(), flags: filterFlags(email, subject), text: 'Delivered by the mock server for testing new-mail alerts.' });
  }
  return count;
}

exposeState('mail', () => ({ folders, messages, drafts, invites, readReceipts, acls }));
exposeAction('deliver', (body) => ({ delivered: deliver(Number(body['count']), str(body['name'], 'Jordan Fields'), str(body['subject'], 'Fresh mail from the mock')) }));

function unescapeCss(value: string): string {
  let out = value.startsWith('folder') ? value.slice(6) : value;
  if (out.startsWith('_') && /^_\d/.test(out)) out = out.slice(1);
  for (const [escaped, plain] of CSS_UNESCAPES) out = out.split(escaped).join(plain);
  return out;
}

function pngBytes(width: number, height: number, [red, green, blue]: [number, number, number]): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
      const shade = 1 - (x + y) / (width + height) / 1.6;
      row[1 + x * 3] = Math.round(red * shade);
      row[2 + x * 3] = Math.round(green * shade);
      row[3 + x * 3] = Math.round(blue * shade);
    }
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

function relativeDate(date: Date): string {
  const nowDate = new Date();
  const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const day = (value: Date): number => Math.floor(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()) / 86_400_000);
  const diff = day(nowDate) - day(date);
  if (diff === 0) return time;
  if (diff === 1) return `Yesterday ${time}`;
  if (diff < 7) return `${date.toLocaleDateString('en-US', { weekday: 'short' })} ${time}`;
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

const hasAttachment = (message: MockMessage): boolean => message.attachments.some((attachment) => attachment.cid === undefined) || message.attachments.length > 0;
const isRead = (message: MockMessage): boolean => message.flags.includes('seen');
/** UIxMailPartViewer.m pathExtensionForType:subtype: the only media types SOGo names an extension for. */
const SOGO_EXTENSIONS: Record<string, string> = {
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'text/plain': 'txt',
  'text/xml': 'xml',
  'text/calendar': 'ics',
  'text/x-vcard': 'vcf',
  'message/rfc822': 'eml',
  'message/global': 'eml',
  'application/pdf': 'pdf',
};
const sizeText = (bytes: number): string => (bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

function folderMessages(path: string): MockMessage[] {
  return messages.filter((message) => message.folder === path);
}

/** Gives a folder and everything below it a new path; the mail in them follows. */
function relocateFolder(from: string, to: string): void {
  const moved = (value: string): string => (value === from ? to : value.startsWith(`${from}/`) ? `${to}${value.slice(from.length)}` : value);
  for (const entry of folders) entry.path = moved(entry.path);
  for (const message of messages) message.folder = moved(message.folder);
}

/** Flags SOGo leaves out of the labels column of the list (UIxMailListActions.m); every other flag is a label. */
const SYSTEM_FLAGS = new Set(['answered', 'deleted', 'draft', 'flagged', 'recent', 'seen', '$forwarded']);

interface MockFilter { active?: unknown; match?: string; rules?: { field?: string; operator?: string; value?: string }[]; actions?: { method?: string; argument?: string }[] }

/** What the saved Sieve filters would flag a delivered message with: the addflag actions of every active filter whose from or subject rules match. */
function filterFlags(from: string, subject: string): string[] {
  const filters = (Array.isArray(storedFilters()) ? storedFilters() : []) as MockFilter[];
  const flags: string[] = [];
  for (const filter of filters) {
    if (Number(filter.active) !== 1) continue;
    const tests = (filter.rules ?? []).filter((rule) => rule.field === 'from' || rule.field === 'subject');
    const hit = (rule: { field?: string; value?: string }): boolean => (rule.field === 'from' ? from : subject).toLowerCase().includes((rule.value ?? '').toLowerCase());
    if (tests.length === 0 || (filter.match === 'any' ? !tests.some(hit) : !tests.every(hit))) continue;
    for (const action of filter.actions ?? []) if (action.method === 'addflag' && action.argument) flags.push(action.argument);
  }
  return flags;
}

function headerRow(message: MockMessage): unknown[] {
  const addresses = (list: { name: string; email: string }[]): unknown => (list.length > 0 ? list.map((entry) => ({ name: entry.name, email: entry.email })) : '');
  return [
    addresses(message.to),
    hasAttachment(message),
    message.flags.includes('flagged'),
    message.subject,
    addresses([message.from]),
    isRead(message),
    { level: 3, name: 'Normal' },
    relativeDate(message.date),
    sizeText(message.size),
    message.flags.filter((flag) => !SYSTEM_FLAGS.has(flag)),
    message.uid,
    message.flags.includes('answered'),
    message.flags.includes('$forwarded'),
  ];
}

const HEADER_KEYS = ['To', 'hasAttachment', 'isFlagged', 'Subject', 'From', 'isRead', 'Priority', 'RelativeDate', 'Size', 'Flags', 'uid', 'isAnswered', 'isForwarded'];

interface Filter { searchBy: string; searchInput: string; negative?: number; operator?: string; dateFrom?: string; dateTo?: string }

/** Calendar day of a message in UTC, which is the mock user's SOGoTimeZone. */
const dayOf = (message: MockMessage): string => message.date.toISOString().slice(0, 10);

function matches(message: MockMessage, filter: Filter): boolean {
  const needle = filter.searchInput.toLowerCase();
  const inList = (list: { name: string; email: string }[]): boolean => list.some((entry) => `${entry.name} ${entry.email}`.toLowerCase().includes(needle));
  let found: boolean;
  switch (filter.searchBy) {
    case 'subject': found = message.subject.toLowerCase().includes(needle); break;
    case 'from': found = inList([message.from]); break;
    case 'to': found = inList(message.to); break;
    case 'cc': found = inList(message.cc); break;
    case 'body': found = `${message.text ?? ''} ${message.html ?? ''}`.toLowerCase().includes(needle) || message.subject.toLowerCase().includes(needle); break;
    case 'attachment': found = message.attachments.length > 0; break;
    // js/Mailer/MailboxesController.js newSearchParam('date', day, '>=' | '<') and newSearchDateBetweenParam
    case 'date': found = filter.operator === '<' ? dayOf(message) < filter.searchInput : dayOf(message) >= filter.searchInput; break;
    case 'date_between': found = dayOf(message) >= (filter.dateFrom ?? '') && dayOf(message) <= (filter.dateTo ?? ''); break;
    default: found = true;
  }
  return filter.negative === 1 ? !found : found;
}

function sortMessages(list: MockMessage[], sort: string, asc: boolean): MockMessage[] {
  const key = (message: MockMessage): string | number => {
    if (sort === 'subject') return message.subject.toLowerCase();
    if (sort === 'from') return message.from.name.toLowerCase();
    if (sort === 'to') return (message.to[0]?.name ?? '').toLowerCase();
    if (sort === 'size') return message.size;
    if (sort === 'arrival') return message.date.getTime();
    return message.date.getTime();
  };
  const sorted = [...list].sort((a, b) => {
    const left = key(a);
    const right = key(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return asc ? sorted : sorted.reverse();
}

/** SOGo's threadedUIDs (UIxMailListActions.m): a message that is in no thread has level -1; in a thread the root is level 0 and marked first. */
function threadedRows(list: MockMessage[]): unknown[] {
  const rows: unknown[] = [['uid', 'level', 'first']];
  const done = new Set<number>();
  for (const message of list) {
    if (done.has(message.uid)) continue;
    const group = message.thread ? list.filter((entry) => entry.thread === message.thread) : [message];
    group.forEach((entry, index) => {
      done.add(entry.uid);
      rows.push([entry.uid, group.length > 1 ? index : -1, index === 0 && group.length > 1 ? 1 : 0]);
    });
  }
  return rows;
}

function listBody(path: string, body: Json): Json {
  const attributes = (body['sortingAttributes'] ?? {}) as Json;
  const sort = str(attributes['sort'], 'arrival');
  const asc = Number(attributes['asc'] ?? 0) === 1;
  const filters = (Array.isArray(body['filters']) ? body['filters'] : []) as Filter[];
  const or = attributes['match'] === 'OR';
  let list = folderMessages(path).filter((message) => !message.flags.includes('deleted'));
  if (body['unseenOnly']) list = list.filter((message) => !isRead(message));
  if (body['flaggedOnly']) list = list.filter((message) => message.flags.includes('flagged'));
  const labels = (Array.isArray(body['labels']) ? body['labels'] : []) as string[];
  if (labels.length > 0) list = list.filter((message) => labels.some((label) => message.flags.includes(label)));
  if (filters.length > 0) list = list.filter((message) => (or ? filters.some((filter) => matches(message, filter)) : filters.every((filter) => matches(message, filter))));
  list = sortMessages(list, sort, asc);
  const threaded = process.env['MOCK_THREADS'] === '1';
  const ordered = threaded ? threadedRows(list) : list.map((message) => message.uid);
  const byUid = new Map(list.map((message) => [message.uid, message]));
  const firstUids = (threaded ? (ordered as unknown[][]).slice(1).map((row) => Number(row[0])) : (ordered as number[])).slice(0, 100);
  const data: Json = {
    uids: ordered,
    threaded,
    unseenCount: folderMessages(path).filter((message) => !isRead(message)).length,
    syncToken: `${path}-${folderMessages(path).length}-${folderMessages(path).filter(isRead).length}`,
    quotas: { usedSpace: 3_250_000, maxQuota: 10_485_760 },
    ...(Number(attributes['noHeaders'] ?? 0) === 1 ? {} : { headers: [HEADER_KEYS, ...firstUids.map((uid) => headerRow(byUid.get(uid) as MockMessage))] }),
  };
  return data;
}

function quoteFor(message: MockMessage, html: boolean): string {
  const header = `On ${message.date.toLocaleString('en-US')}, ${message.from.name} wrote:`;
  const bodyText = message.text ?? message.subject;
  if (!html) return `\n\n${header}\n${bodyText.split('\n').map((line) => `> ${line}`).join('\n')}\n\n-- \nBest,\nDemo User`;
  return `<br/><br/>${header}<br/><blockquote type="cite">${message.html ?? bodyText.replace(/\n/g, '<br/>')}</blockquote><br />--&nbsp;<br />Best,<br>Demo User<br><b>Astral Studio</b>`;
}

function partOf(message: MockMessage, requestUid: string): Json {
  const base = `http://127.0.0.1:8031/SOGo/so/${ME.email}/Mail/0/${message.folder.split('/').map((p) => `folder${p}`).join('/')}/${requestUid}`;
  const bodyParts: Json[] = [];
  if (message.html) {
    const html = message.html.replace(/cid:(\w+)/g, (_whole, id: string) => `${base}/2/${id}.png`);
    bodyParts.push({ type: 'UIxMailPartHTMLViewer', contentType: 'text/html', content: html, shouldDisplayAttachment: 1 });
  } else if (message.text) {
    const escaped = message.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br />');
    bodyParts.push({ type: 'UIxMailPartTextViewer', contentType: 'text/plain', content: `<div class="mailer_plaincontent">${escaped}</div>`, shouldDisplayAttachment: 1 });
  }
  if (message.invite) {
    const status = invites.get(message.uid) ?? message.invite.status;
    const method = message.invite.method ?? 'REQUEST';
    const offered = method === 'CANCEL' ? ['deleteFromCalendar'] : method === 'REPLY' ? ['updateUserStatus'] : ['accept', 'decline', 'tentative'].filter((action) => `${action}ed` !== status && !(action === 'tentative' && status === 'tentative'));
    const buttons = offered.map((action) => `<md-button class="md-raised" type="button" ng-click="iCalendarAction('${action}')">${action}</md-button>`).join('');
    const content = `<md-card sg-imip="message" sg-imip-path="3/invite.ics"><md-card-content><div layout="row">${buttons}<md-button ng-click="iCalendarAction('delegate')">Delegate ...</md-button></div><p>Organizer <a href="mailto:sophie@copperfield.io">${message.invite.organizer}</a> has invited you to this event.</p><div class="pseudo-input-container"><label class="pseudo-input-label">Organizer</label><div ng-non-bindable="">${message.invite.organizer}</div></div><div class="pseudo-input-container"><label class="pseudo-input-label">Time</label><div>${message.invite.start}</div></div><div class="pseudo-input-container"><label class="pseudo-input-label">Location</label><div ng-non-bindable="">${message.invite.location}</div></div></md-card-content></md-card>`;
    bodyParts.push({ type: 'UIxMailPartICalViewer', contentType: 'text/calendar', content, filename: 'invite.ics', shouldDisplayAttachment: 1, participants: [{ name: message.invite.organizer, email: message.invite.organizerEmail ?? 'sophie@copperfield.io', partstat: 'accepted' }, { name: ME.name, email: ME.email, partstat: status }] });
  }
  const attachmentParts: Json[] = message.attachments.map((attachment, index) => {
    const part = attachment.part ?? String(index + 2);
    const name = encodeURIComponent(attachment.filename);
    const url = `${base}/${part}/${name}`;
    const image = attachment.mimetype.startsWith('image/');
    const label = attachment.filename.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    // UIxMailPartLinkViewer.wox and UIxMailPartImageViewer.wox: SOGo's own page links the file from this card.
    const view = image ? `<img src="${url}" title="${label}"><!-- image --></img>` : attachment.mimetype.endsWith('xml') ? '' : `<md-button class="sg-icon-button" href="${url}" target="_blank"><md-icon>open_in_new</md-icon></md-button>`;
    const content = `<md-card>${view}<md-card-content><p class="md-caption sg-attachment-name" title="${label}">${label}</p></md-card-content><md-dialog-actions layout="row"><div class="md-flex sg-attachment-size">${sizeText(attachment.size)}</div><md-button class="sg-icon-button" href="${base}/${part}/asAttachment/${name}"><md-icon>file_download</md-icon></md-button></md-dialog-actions></md-card>`;
    const head = { type: image ? 'UIxMailPartImageViewer' : 'UIxMailPartLinkViewer', contentType: attachment.mimetype, content, filename: attachment.filename };
    // UIxMailPartViewer.m renderedPart: the list of keys is nil-terminated and the extension is nil for every type SOGo
    // has none for, so a Word, Excel, PowerPoint or zip part ends after `filename`.
    const extension = SOGO_EXTENSIONS[attachment.mimetype];
    if (extension === undefined) return head;
    return { ...head, extension, size: sizeText(attachment.size), viewURL: url, downloadURL: `${url}?asAttachment=1`, shouldDisplayAttachment: attachment.cid ? 0 : 1 };
  });
  if (message.html && message.text) {
    const first = { type: 'UIxMailPartAlternativeViewer', preferredPart: 'text/html', content: [bodyParts[0], { type: 'UIxMailPartTextViewer', contentType: 'text/plain', content: `<div class="mailer_plaincontent">${message.text}</div>` }] };
    return { type: 'UIxMailPartMixedViewer', contentType: 'multipart/mixed', content: [first, ...attachmentParts] };
  }
  return { type: 'UIxMailPartMixedViewer', contentType: 'multipart/mixed', content: [...bodyParts, ...attachmentParts] };
}

function findMessage(path: string, uid: number): MockMessage | undefined {
  return messages.find((message) => message.folder === path && message.uid === uid);
}

function addressList(list: { name: string; email: string }[]): Json[] {
  return list.map((entry) => ({ name: entry.name, email: entry.email }));
}

function formatPerson(value: { name: string; email: string }): string {
  return `${value.name} <${value.email}>`;
}

function readQuery(url: URL, key: string): string {
  return url.searchParams.get(key) ?? '';
}

function parseDraftAddresses(list: string[]): { name: string; email: string }[] {
  return list.map((entry) => {
    const match = /^(.*?)<([^>]+)>$/.exec(entry.trim());
    return match ? { name: (match[1] ?? '').trim().replace(/^"|"$/g, ''), email: match[2] ?? '' } : { name: '', email: entry.trim() };
  });
}

export const handle: MockHandler = async (req, res, ctx, url) => {
  const [area, ...rest] = ctx.segments;
  const method = req.method ?? 'GET';

  if (area === 'usersSearch') {
    const search = readQuery(url, 'search').toLowerCase();
    const users = [{ uid: 'alice@example.test', cn: 'Alice Archer', c_email: 'alice@example.test', isGroup: 0 }, { uid: 'bob@example.test', cn: 'Bob Baker', c_email: 'bob@example.test', isGroup: 0 }].filter((user) => `${user.cn} ${user.uid}`.toLowerCase().includes(search));
    ctx.json(200, { users });
    return true;
  }
  if (area === 'Contacts' && rest[0] === 'allContactSearch') {
    const search = readQuery(url, 'search').toLowerCase();
    const contacts = [
      { c_cn: 'Olivia Rhye', emails: [{ type: 'work', value: 'olivia@studiohorizon.design' }], c_component: 'vcard' },
      { c_cn: 'Noah Williams', emails: [{ type: 'work', value: 'noah@atlascreative.co' }, { type: 'home', value: 'noah.w@example.net' }], c_component: 'vcard' },
      { c_cn: 'Maya Chen', emails: [{ type: 'work', value: 'maya@pixelworks.io' }], c_component: 'vcard' },
      { c_cn: 'Ethan Carter', emails: [{ type: 'work', value: 'ethan@northstar.dev' }], c_component: 'vcard' },
    ].filter((contact) => `${contact.c_cn} ${contact.emails.map((email) => email.value).join(' ')}`.toLowerCase().includes(search));
    ctx.json(200, { searchText: search, contacts });
    return true;
  }
  if (area === '__mock' && rest[0] === 'deliver' && method === 'GET') {
    // Dev only: GET /SOGo/so/<uid>/__mock/deliver?count=2&name=Ava&subject=Hello (the same as POST /__mock/deliver on the mock's port).
    ctx.json(200, { delivered: deliver(Number(readQuery(url, 'count')), readQuery(url, 'name') || 'Jordan Fields', readQuery(url, 'subject') || 'Fresh mail from the mock') });
    return true;
  }
  if (area !== 'Mail') return false;

  const [first, second, ...more] = rest;
  if (first === 'mailAccounts' && method === 'GET') {
    const primary = { name: ME.email, serverName: 'mail.example.test', identities: IDENTITIES, specialMailboxes: { Drafts: 'Drafts', Sent: 'Sent', Trash: 'Trash', Junk: 'Junk', Templates: 'Templates' }, delegates: [] };
    // MOCK_ACCOUNTS=2 adds an external account (it shares the folder data of the primary account in this mock).
    const external = { name: 'Work account', serverName: 'imap.work.example', identities: [{ fullName: 'Demo Work', email: 'demo@work.example', signature: '' }], specialMailboxes: primary.specialMailboxes, delegates: [] };
    ctx.json(200, process.env['MOCK_ACCOUNTS'] === '2' ? [primary, external] : [primary]);
    return true;
  }
  if (first === 'unseenCount') {
    const body = JSON.parse(await ctx.readBody()) as { mailboxes: string[] };
    const counts: Record<string, number> = {};
    for (const id of body.mailboxes) {
      const path = id.split('/').slice(1).map(unescapeCss).join('/');
      counts[id] = folderMessages(path).filter((message) => !isRead(message)).length;
    }
    ctx.json(200, counts);
    return true;
  }
  if (first === 'saveFoldersState') {
    saveExpandedFolders(JSON.parse((await ctx.readBody()) || '[]') as string[]);
    ctx.empty(204);
    return true;
  }
  if (first === undefined) return false;
  const accountId = first;
  if (second === 'view' || second === 'viewAll') {
    ctx.json(200, { mailboxes: buildTree(folders, second === 'viewAll', showSubscribedOnly()), quotas: { usedSpace: 3_250_000, maxQuota: 10_485_760 } });
    return true;
  }
  if (second === 'compose') {
    const mailto = readQuery(url, 'mailto');
    const id = `newDraft-${(draftCounter += 1)}`;
    const to = mailto ? (JSON.parse(mailto) as string[]) : [];
    const html = composesHtml();
    drafts.set(id, { accountId, mailboxPath: 'Drafts', uid: null, sourceUid: null, data: { from: formatPerson(ME), to, cc: [], bcc: [], subject: readQuery(url, 'subject'), text: html ? '<br /><br />--&nbsp;<br />Best,<br>Demo User<br><b>Astral Studio</b>' : '\n\n-- \nBest,\nDemo User', isHTML: html, attachmentAttrs: [] } });
    ctx.json(201, { accountId, mailboxPath: 'Drafts', draftId: id });
    return true;
  }
  if (second === 'createFolder' && method === 'POST') {
    const body = JSON.parse(await ctx.readBody()) as { name: string };
    folders.push({ path: body.name, type: 'folder', name: body.name, subscribed: true });
    ctx.empty(204);
    return true;
  }
  if (second === undefined) return false;
  // Account-level actions served by the preferences mock.
  if (ACCOUNT_ACTIONS.includes(second)) return false;

  // Mailbox: consecutive folder* segments.
  const segments = [second, ...more];
  const folderSegments: string[] = [];
  while (folderSegments.length < segments.length && (segments[folderSegments.length] ?? '').startsWith('folder')) folderSegments.push(segments[folderSegments.length] ?? '');
  const path = folderSegments.map(unescapeCss).join('/');
  const tail = segments.slice(folderSegments.length);
  const folder = folders.find((entry) => entry.path === path);
  if (!folder && !(tail[0] === 'createFolder')) {
    ctx.json(404, { message: 'Folder not found' });
    return true;
  }
  const action = tail[0];

  if (tail.length === 1 && action !== undefined && !/^\d+$/.test(action) && !action.startsWith('newDraft')) {
    return mailboxAction(action, path, folder, ctx, url);
  }
  const target = tail[0];
  if (target === undefined) return false;

  // Draft object
  if (target.startsWith('newDraft')) {
    const draft = drafts.get(target);
    const draftAction = tail[1];
    if (!draft) {
      ctx.json(404, { message: 'Draft not found' });
      return true;
    }
    if (draftAction === 'edit') {
      ctx.json(200, { locale: 'en-US', ...draft.data });
      return true;
    }
    if (draftAction === 'save') {
      const type = req.headers['content-type'] ?? '';
      if (type.startsWith('multipart/')) {
        const raw = await ctx.readBody();
        const filename = /filename="([^"]+)"/.exec(raw)?.[1] ?? 'file.bin';
        const length = Math.max(1024, raw.length);
        if (draft.data.attachmentAttrs.some((entry) => entry['filename'] === filename)) {
          ctx.json(500, { message: 'A file with that name is already attached.' });
          return true;
        }
        const attrs = { filename, mimetype: 'application/octet-stream', encoding: 'base64', size: length, bodyId: '', url: `${draft.accountId}/${filename}` };
        draft.data.attachmentAttrs.push(attrs);
        draft.uid ??= saveDraftMessage(draft);
        ctx.json(200, { uid: String(draft.uid), lastAttachmentAttrs: [attrs] });
        return true;
      }
      const body = JSON.parse(await ctx.readBody()) as Json;
      draft.data = { ...draft.data, from: str(body['from'], draft.data.from), to: (body['to'] as string[] | undefined) ?? [], cc: (body['cc'] as string[] | undefined) ?? [], bcc: (body['bcc'] as string[] | undefined) ?? [], subject: str(body['subject']), text: str(body['text']), isHTML: Boolean(body['isHTML']) };
      draft.uid = saveDraftMessage(draft);
      ctx.json(200, { uid: String(draft.uid), lastAttachmentAttrs: draft.data.attachmentAttrs });
      return true;
    }
    if (draftAction === 'send') {
      const body = JSON.parse(await ctx.readBody()) as Json;
      const to = (body['to'] as string[] | undefined) ?? [];
      if (to.length + ((body['cc'] as string[] | undefined) ?? []).length === 0) {
        ctx.json(405, { status: 'failure', message: 'Please specify at least one recipient.' });
        return true;
      }
      if (draft.uid !== null) removeMessage(draft.uid);
      if (draft.sourceUid !== null) {
        const source = messages.find((entry) => entry.uid === draft.sourceUid);
        if (source && !source.flags.includes('answered')) source.flags.push('answered');
      }
      createMessage({ folder: 'Sent', subject: str(body['subject']), from: ME, to: parseDraftAddresses(to), cc: parseDraftAddresses((body['cc'] as string[] | undefined) ?? []), bcc: parseDraftAddresses((body['bcc'] as string[] | undefined) ?? []), date: new Date(), flags: ['seen'], attachments: draftAttachments(draft), ...(body['isHTML'] ? { html: str(body['text']) } : { text: str(body['text']) }) });
      drafts.delete(target);
      ctx.json(200, { status: 'success', sourceFolder: 'INBOX', sourceMessageID: 0 });
      return true;
    }
    if (draftAction === 'delete') {
      drafts.delete(target);
      ctx.empty(204);
      return true;
    }
    if (draftAction === 'deleteAttachment') {
      const filename = readQuery(url, 'filename');
      draft.data.attachmentAttrs = draft.data.attachmentAttrs.filter((entry) => entry['filename'] !== filename);
      ctx.empty(204);
      return true;
    }
    return false;
  }

  // Message
  const uid = Number(target);
  const message = findMessage(path, uid);
  if (!message) {
    ctx.json(404, { message: 'Did not find specified message' });
    return true;
  }
  const messageAction = tail[1];
  if (messageAction === 'view' || messageAction === 'viewRaw') {
    // UIxMailView.m viewAction: with a mark-as-read delay of 0 the message gets the seen flag here, before isRead is read.
    if (messageAction === 'view' && marksReadOnView() && !isRead(message)) message.flags.push('seen');
    ctx.json(200, {
      shouldAskReceipt: message.askReceipt && !readReceipts.has(uid) ? 1 : 0,
      isDraft: folder?.type === 'draft',
      isTemplate: false,
      parts: partOf(message, String(uid)),
      date: message.date.toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' }),
      subject: message.subject,
      from: addressList([message.from]),
      to: addressList(message.to),
      cc: addressList(message.cc),
      bcc: addressList(message.bcc ?? []),
      'reply-to': [],
      isRead: isRead(message) ? 1 : 0,
    });
    return true;
  }
  if (messageAction === 'markMessageRead' || messageAction === 'markMessageUnread') {
    message.flags = message.flags.filter((flag) => flag !== 'seen');
    if (messageAction === 'markMessageRead') message.flags.push('seen');
    ctx.empty(204);
    return true;
  }
  if (messageAction === 'sendMDN') {
    readReceipts.add(uid);
    ctx.empty(204);
    return true;
  }
  if (messageAction === 'viewsource' || messageAction === 'export') {
    // A sample with its own RFC 822 source (card samples) is served as written; `export` sends it as is, `viewsource` HTML-escaped like SOGo.
    const raw = message.source;
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(raw !== undefined ? (messageAction === 'viewsource' ? raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') : raw) : `From: ${formatPerson(message.from)}\r\nTo: ${message.to.map(formatPerson).join(', ')}\r\nSubject: ${message.subject}\r\nDate: ${message.date.toUTCString()}\r\n${(message.extraHeaders ?? []).map((line) => `${line}\r\n`).join('')}MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${message.text ?? '(HTML message)'}\r\n`);
    return true;
  }
  if (messageAction === 'archiveAttachments') {
    res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="attachments.zip"' });
    res.end(Buffer.from('PK\u0005\u0006'.padEnd(22, '\u0000'), 'latin1'));
    return true;
  }
  if (messageAction === 'reply' || messageAction === 'replyall' || messageAction === 'forward' || messageAction === 'edit') {
    const id = `newDraft-${(draftCounter += 1)}`;
    if (messageAction === 'edit') {
      // SOGo reads the stored draft back into the editable form, with its other recipients and the files it carries.
      const attachmentAttrs = message.attachments.map((entry) => ({ filename: entry.filename, mimetype: entry.mimetype, encoding: 'base64', size: entry.size, bodyId: '', url: `${accountId}/${entry.filename}` }));
      drafts.set(id, { accountId, mailboxPath: path, uid: message.uid, sourceUid: null, data: { from: formatPerson(ME), to: message.to.map(formatPerson), cc: message.cc.map(formatPerson), bcc: (message.bcc ?? []).map(formatPerson), subject: message.subject, text: message.html ?? message.text ?? '', isHTML: Boolean(message.html), attachmentAttrs } });
      ctx.json(200, { draftId: id });
      return true;
    }
    const subjectPrefix = messageAction === 'forward' ? 'Fwd: ' : 'Re: ';
    // SOGoDraftObject.m _fillInReplyAddresses: a reply to a message in the Sent folder goes to the people it was sent to (without the user's own address), any other reply to its sender.
    const sentTo = folder?.type === 'sent' ? message.to.filter((entry) => entry.email !== ME.email) : [];
    const to = messageAction === 'forward' ? [] : (sentTo.length > 0 ? sentTo : [message.from]).map(formatPerson);
    const cc = messageAction === 'replyall' ? message.cc.map(formatPerson) : [];
    const html = composesHtml();
    drafts.set(id, { accountId, mailboxPath: 'Drafts', uid: null, sourceUid: messageAction === 'forward' ? null : message.uid, data: { from: formatPerson(ME), to, cc, bcc: [], subject: `${subjectPrefix}${message.subject}`, text: quoteFor(message, html), isHTML: html, attachmentAttrs: [] } });
    ctx.json(201, { accountId, mailboxPath: 'Drafts', draftId: id });
    return true;
  }
  // Attachment part: <uid>/<part>/<filename> or <uid>/<part>/<file>/<imip action>
  const part = tail[1];
  const file = tail[2];
  if (part !== undefined && file !== undefined) {
    const imipAction = tail[3];
    if (imipAction !== undefined && method === 'POST') {
      await ctx.readBody();
      const answers: Record<string, string> = { accept: 'accepted', decline: 'declined', tentative: 'tentative' };
      if (Object.hasOwn(answers, imipAction)) invites.set(uid, answers[imipAction] ?? 'needs-action');
      ctx.empty(204);
      return true;
    }
    const attachment = message.attachments.find((entry) => entry.filename === file || entry.cid === file.replace(/\.png$/, ''));
    const download = url.searchParams.has('asAttachment');
    const disposition = `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(file)}`;
    // The mock declares the type the message says; the body comes from the file name (a PNG is drawn, the rest is in attachment-files.ts).
    const sample = attachmentBytes(attachment?.filename ?? file);
    const png = attachment?.mimetype === 'image/png';
    res.writeHead(200, { 'content-type': attachment?.mimetype ?? sample.type, 'content-disposition': disposition });
    res.end(png ? pngBytes(420, 240, [140, 90, 230]) : sample.body);
    return true;
  }
  return false;
};

/** The files a draft carries, as the attachments of the message stored from it (in Drafts, or in Sent once it went out). */
function draftAttachments(draft: MockDraft): MockMessage['attachments'] {
  return draft.data.attachmentAttrs.map((entry) => ({ filename: str(entry['filename']), mimetype: str(entry['mimetype'], 'application/octet-stream'), size: Number(entry['size']) || 0 }));
}

function saveDraftMessage(draft: MockDraft): number {
  const existing = draft.uid === null ? undefined : messages.find((entry) => entry.uid === draft.uid);
  if (existing) removeMessage(existing.uid);
  const uid = nextMessageUid();
  createMessage({ folder: 'Drafts', subject: draft.data.subject, from: ME, to: parseDraftAddresses(draft.data.to), cc: parseDraftAddresses(draft.data.cc), bcc: parseDraftAddresses(draft.data.bcc), date: new Date(), flags: ['seen', 'draft'], attachments: draftAttachments(draft), ...(draft.data.isHTML ? { html: draft.data.text } : { text: draft.data.text }) });
  const created = messages.at(-1);
  if (created) created.uid = uid;
  return uid;
}

type Ctx = Parameters<MockHandler>[2];

function mailboxAction(action: string, path: string, folder: MockFolder | undefined, ctx: Ctx, url: URL): boolean | Promise<boolean> {
  const run = async (): Promise<boolean> => {
    const raw = await ctx.readBody();
    const body = (raw ? JSON.parse(raw) : {}) as Json;
    const uids = (Array.isArray(body['uids']) ? body['uids'] : []) as number[];
    const unseen = (): number => folderMessages(path).filter((message) => !isRead(message)).length;
    switch (action) {
      case 'view': ctx.json(200, listBody(path, body)); return true;
      case 'changes': {
        const current = `${path}-${folderMessages(path).length}-${folderMessages(path).filter(isRead).length}`;
        ctx.json(200, current === body['syncToken'] ? { syncToken: current } : { changed: [], deleted: [1], syncToken: current, unseenCount: unseen(), headers: [HEADER_KEYS] });
        return true;
      }
      case 'headers': ctx.json(200, [HEADER_KEYS, ...uids.map((uid) => findMessage(path, uid)).filter((message): message is MockMessage => message !== undefined).map(headerRow)]); return true;
      case 'addOrRemoveLabel': {
        const flags = str(body['flags']);
        const flag = flags === '\\Flagged' ? 'flagged' : flags;
        for (const uid of (Array.isArray(body['msgUIDs']) ? body['msgUIDs'] : []) as number[]) {
          const message = findMessage(path, uid);
          if (!message) continue;
          message.flags = message.flags.filter((entry) => entry !== flag);
          if (body['operation'] === 'add') message.flags.push(flag);
        }
        ctx.empty(204);
        return true;
      }
      case 'markRead': for (const message of folderMessages(path)) if (!isRead(message)) message.flags.push('seen'); ctx.empty(204); return true;
      case 'moveMessages':
      case 'copyMessages': {
        const destination = str(body['folder']).split('/').slice(2).map(unescapeCss).join('/');
        for (const uid of uids) {
          const message = findMessage(path, uid);
          if (!message) continue;
          createMessage({ folder: destination, subject: message.subject, from: message.from, to: message.to, cc: message.cc, date: message.date, flags: [...message.flags], size: message.size, attachments: message.attachments, ...(message.html ? { html: message.html } : {}), ...(message.text ? { text: message.text } : {}), ...(message.extraHeaders ? { extraHeaders: message.extraHeaders } : {}) });
          if (action === 'moveMessages') removeMessage(uid);
        }
        ctx.json(200, { unseenCount: unseen(), quotas: { usedSpace: 3_250_100, maxQuota: 10_485_760 } });
        return true;
      }
      case 'batchDelete': {
        for (const uid of uids) {
          const message = findMessage(path, uid);
          if (!message) continue;
          if (folder?.type === 'trash' || body['withoutTrash']) removeMessage(uid);
          else {
            createMessage({ folder: 'Trash', subject: message.subject, from: message.from, to: message.to, date: message.date, flags: [...message.flags], ...(message.text ? { text: message.text } : {}), ...(message.html ? { html: message.html } : {}) });
            removeMessage(uid);
          }
        }
        ctx.json(200, { unseenCount: unseen() });
        return true;
      }
      case 'markMessagesAsJunk':
      case 'markMessagesAsNotJunk': ctx.empty(204); return true;
      case 'labels': ctx.json(200, [{ imapName: '$label1', name: 'Important', color: '#F00' }, { imapName: '$label2', name: 'Work', color: '#F90' }]); return true;
      case 'expunge': ctx.json(200, { quotas: { usedSpace: 3_250_000, maxQuota: 10_485_760 } }); return true;
      case 'emptyTrash':
      case 'emptyJunk': for (const message of folderMessages(path)) removeMessage(message.uid); ctx.json(200, { quotas: { usedSpace: 3_200_000, maxQuota: 10_485_760 } }); return true;
      case 'cleanMailbox': ctx.json(200, { nbMessageDeleted: 3 }); return true;
      case 'subscribe':
      case 'unsubscribe': if (folder) folder.subscribed = action === 'subscribe'; ctx.empty(204); return true;
      case 'save': {
        const name = str(body['name']);
        if (folder && name) {
          const parent = path.includes('/') ? `${path.split('/').slice(0, -1).join('/')}/` : '';
          relocateFolder(path, `${parent}${name}`);
          folder.name = name;
          ctx.json(200, { path: folder.path, sievePath: folder.path });
        } else ctx.json(500, { message: 'Missing name parameter' });
        return true;
      }
      case 'move': {
        const parent = str(body['parent']);
        if (folder && parent) {
          const next = `${parent}/${folder.name}`;
          relocateFolder(path, next);
          ctx.json(200, { path: next, sievePath: next });
        } else ctx.json(500, { message: 'Missing parent parameter' });
        return true;
      }
      case 'delete': {
        // UIxMailFolderActions.m deleteAction: the folder is renamed into the trash folder with everything below it.
        // Only "withoutTrash", or a folder that already is in the trash, removes it for good.
        const inside = (value: string): boolean => value === path || value.startsWith(`${path}/`);
        const trashed = `Trash/${path.split('/').at(-1) ?? path}`;
        if (body['withoutTrash'] || path.startsWith('Trash/')) {
          for (const message of messages.filter((entry) => inside(entry.folder))) removeMessage(message.uid);
          for (let index = folders.length - 1; index >= 0; index -= 1) if (inside(folders[index]?.path ?? '')) folders.splice(index, 1);
        } else if (folders.some((entry) => entry.path === trashed)) {
          ctx.json(500, { message: 'Unable to move folder.' });
          return true;
        } else relocateFolder(path, trashed);
        ctx.empty(204);
        return true;
      }
      case 'acls': {
        // UIxAclEditor.m aclsAction: "anyone" is never listed as a real entry, but "Any Authenticated User" is always added
        if (process.env['MOCK_SHARING'] === '1' && path === 'Newsletters') {
          ctx.json(403, { message: 'Permission denied: you cannot read the sharing settings of this folder.' });
          return true;
        }
        const list = (acls.get(path) ?? []).filter((user) => user.uid !== 'anyone');
        const users = list.map((user) => ({ uid: user.uid, cn: user.cn, c_email: user.c_email, userClass: user.userClass, isSubscribed: user.isSubscribed }));
        ctx.json(200, { users: [...users, { uid: 'anyone', cn: 'Any Authenticated User', userClass: 'public-user' }] });
        return true;
      }
      case 'addUserInAcls': {
        const uid = readQuery(url, 'uid');
        const list = acls.get(path) ?? [];
        list.push({ uid, cn: uid.split('@')[0] ?? uid, c_email: uid, userClass: 'normal-user', isSubscribed: 0, rights: { userCanViewFolder: 1, userCanReadMails: 1 } });
        acls.set(path, list);
        ctx.empty(204);
        return true;
      }
      case 'removeUserFromAcls': acls.set(path, (acls.get(path) ?? []).filter((user) => user.uid !== readQuery(url, 'uid'))); ctx.empty(204); return true;
      case 'userRights': {
        const user = (acls.get(path) ?? []).find((entry) => entry.uid === readQuery(url, 'uid'));
        ctx.json(200, { userCanViewFolder: 0, userCanReadMails: 0, userCanMarkMailsRead: 0, userCanWriteMails: 0, userCanInsertMails: 0, userCanPostMails: 0, userCanCreateSubfolders: 0, userCanRemoveFolder: 0, userCanEraseMails: 0, userCanExpungeFolder: 0, userIsAdministrator: 0, ...user?.rights });
        return true;
      }
      case 'saveUserRights': {
        const users = (Array.isArray(body) ? body : JSON.parse(raw)) as { uid: string; rights: Record<string, number> }[];
        for (const entry of users) {
          const list = acls.get(path) ?? [];
          const stored = list.find((user) => user.uid === entry.uid);
          if (stored) stored.rights = entry.rights;
          else if (entry.uid === 'anyone') acls.set(path, [...list, { uid: 'anyone', cn: 'Any Authenticated User', c_email: '', userClass: 'public-user', isSubscribed: 0, rights: entry.rights }]);
        }
        ctx.empty(200);
        return true;
      }
      case 'subscribeUsers': ctx.empty(204); return true;
      case 'createFolder': {
        const name = str(body['name']);
        folders.push({ path: `${path}/${name}`, type: 'folder', name, subscribed: true });
        ctx.empty(204);
        return true;
      }
      default: return false;
    }
  };
  return run();
}
