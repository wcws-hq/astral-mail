/** Seed data and in-memory state for the mail mock (dev only). */
import { cardSamples } from './card-samples.ts';
import { DEEP_WITH_MAIL, deepFolders } from './deep-folders.ts';
import { personName, plainAddress, seededFollowUps } from './reminder-seed.ts';

export interface MockAttachment {
  filename: string;
  mimetype: string;
  size: number;
  /** Inline image referenced from the HTML body as cid:<cid>. */
  cid?: string;
  /** Part number in the message when it is not simply the position (a file inside a forwarded message is "3.2"). */
  part?: string;
}

export interface MockMessage {
  uid: number;
  folder: string;
  subject: string;
  from: { name: string; email: string };
  to: { name: string; email: string }[];
  cc: { name: string; email: string }[];
  /** Only on messages the mock itself stored from a draft (Sent, Drafts): the hidden recipients. */
  bcc?: { name: string; email: string }[];
  date: Date;
  flags: string[];
  size: number;
  html?: string;
  text?: string;
  attachments: MockAttachment[];
  thread?: string;
  invite?: { summary: string; start: string; location: string; organizer: string; status: string; method?: 'REQUEST' | 'CANCEL' | 'REPLY'; organizerEmail?: string };
  askReceipt?: boolean;
  /** Extra raw header lines shown by viewsource (List-Unsubscribe and friends). */
  extraHeaders?: string[];
  /** The whole RFC 822 source, served as is by viewsource and export (the email card samples); without it a small source is made from the fields above. */
  source?: string;
}

export interface MockFolder {
  path: string;
  type: string;
  name: string;
  subscribed: boolean;
  noselect?: boolean;
}

export const ME = { name: 'Demo User', email: 'demo@example.test' };

export const folders: MockFolder[] = [
  { path: 'INBOX', type: 'inbox', name: 'INBOX', subscribed: true },
  { path: 'INBOX/Receipts', type: 'folder', name: 'Receipts', subscribed: true },
  { path: 'Drafts', type: 'draft', name: 'Drafts', subscribed: true },
  { path: 'Sent', type: 'sent', name: 'Sent', subscribed: true },
  { path: 'Junk', type: 'junk', name: 'Junk', subscribed: true },
  { path: 'Trash', type: 'trash', name: 'Trash', subscribed: true },
  { path: 'Archive', type: 'folder', name: 'Archive', subscribed: true },
  { path: 'Archive/2025', type: 'folder', name: '2025', subscribed: true },
  { path: 'Projects', type: 'folder', name: 'Projects', subscribed: true },
  { path: 'Projects/Astral', type: 'folder', name: 'Astral', subscribed: true },
  { path: 'Projects/Clients', type: 'folder', name: 'Clients', subscribed: true },
  { path: 'Newsletters', type: 'folder', name: 'Newsletters', subscribed: false },
];

/**
 * MOCK_SHARING=1 adds what SOGo lists under the "Other users" and "Shared" roots of the main account
 * (SoObjects/Mailer/SOGoMailAccount.m _insertFolder): folders other people shared with the demo user.
 * Person nodes are typed "additional" and noselect; a folder without the IMAP "r" right is noselect, with "i" also typed dropbox.
 */
if (process.env['MOCK_SHARING'] === '1') {
  const shared = (path: string, name: string, extra: Partial<MockFolder> = {}): MockFolder => ({ path, type: 'folder', name, subscribed: false, ...extra });
  folders.push(
    shared('Other Users', 'Other users', { type: 'otherUsers', noselect: true }),
    shared('Other Users/alice@example.test', 'Alice Martin', { type: 'additional', noselect: true }),
    shared('Other Users/alice@example.test/INBOX', 'INBOX', { subscribed: true }),
    shared('Other Users/alice@example.test/Team', 'Team'),
    shared('Other Users/alice@example.test/Team/Plans', 'Plans'),
    shared('Other Users/alice@example.test/Drop', 'Drop', { type: 'dropbox', noselect: true }),
    shared('Other Users/alice@example.test/Hidden', 'Hidden', { noselect: true }),
    shared('Other Users/bob@example.test', 'Bob Keller', { type: 'additional', noselect: true }),
    ...Array.from({ length: 11 }, (_unused, index) => shared(`Other Users/bob@example.test/Archive ${index + 1}`, `Archive ${index + 1}`, { subscribed: index % 4 === 0 })),
    shared('Shared', 'Shared folders', { type: 'shared', noselect: true }),
    shared('Shared/Helpdesk', 'Helpdesk', { subscribed: true }),
  );
}

/**
 * MOCK_DEEPFOLDERS=1 adds a mailbox with very many folders (about 64 directly under the inbox, some six levels deep, awkward
 * names, repeated names, a folder called Archive under the inbox and a branch that is not subscribed) and turns on "show
 * subscribed mailboxes only", the way the SOGo setting that hides folders is. See dev/mock/deep-folders.ts.
 */
if (process.env['MOCK_DEEPFOLDERS'] === '1') folders.push(...deepFolders());

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let nextUid = 100;
const now = Date.now();
const ago = (ms: number): Date => new Date(now - ms);

const person = (name: string, email: string): { name: string; email: string } => ({ name, email });
const me = [person(ME.name, ME.email)];

const REMOTE_HTML = `<style type="text/css"> .SOGoHTMLMail-CSS-Delimiter .hero{background:#f3eefc;padding:22px;border-radius:12px} .SOGoHTMLMail-CSS-Delimiter h2{margin:0 0 8px;color:#3b2a66}</style><div class="SOGoHTMLMail-CSS-Delimiter mailer_htmlcontent"><div class="hero"><h2>Your weekly digest</h2><p>12 issues closed, 3 cycles started and one big milestone reached.</p></div><p>Here is what shipped:</p><ul><li>Faster inbox search</li><li>New keyboard shortcuts</li><li>Calendar sharing improvements</li></ul><p><img unsafe-src="https://cdn.example.net/digest/chart.png" width="360" height="120" alt="Weekly chart"></p><p>Questions? Reply to this message or visit <a href="https://linear.example/team">the team page</a>.</p><div style="background:url(x)" unsafe-style="background:url('https://cdn.example.net/track.gif')">Footer</div></div>`;

const BRAND_HTML = `<div class="SOGoHTMLMail-CSS-Delimiter mailer_htmlcontent"><p>Hey Demo,</p><p>I just reviewed the latest concepts with the team and we are really excited about where this is heading. The <b>violet direction</b> feels fresh, distinct, and exactly right for the next chapter.</p><p><img src="/SOGo/so/demo@example.test/Mail/0/folderINBOX/__UID__/2/moodboard.png" alt="Moodboard" width="420"></p><p>I attached the full brand guidelines so you can see the complete visual system. Would love to walk through the final details together.</p><blockquote>"Design is intelligence made visible."</blockquote><p>Olivia</p></div>`;

const NEWSLETTER_HTML = `<div class="SOGoHTMLMail-CSS-Delimiter mailer_htmlcontent"><table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:auto"><tr><td style="padding:24px;background:#222;color:#fff;font-size:20px">Notion Community</td></tr><tr><td style="padding:24px"><h2 style="margin:0 0 12px">Little things that make a big difference</h2><p>Explore fresh ideas and workflows from creative teams around the world.</p><p><a href="https://notion.example/templates">Browse templates</a></p><p><a href="https://click.list-manage.com/track/click?u=1&amp;id=2&amp;utm_source=newsletter&amp;utm_medium=email&amp;keep=1">Read the story</a></p><img unsafe-src="https://track.list-manage.com/track/open.php?u=1&amp;id=2" width="1" height="1"><img unsafe-src="https://us1.list-manage.com/track/open.php?u=1&amp;id=3" style="display:none"><img unsafe-src="http://tracker.example.net/pixel.gif" width="1" height="1"></td></tr></table></div>`;

export const messages: MockMessage[] = [];

function add(partial: Omit<MockMessage, 'uid' | 'attachments' | 'flags' | 'cc' | 'size'> & Partial<Pick<MockMessage, 'attachments' | 'flags' | 'cc' | 'size'>>): MockMessage {
  nextUid += 1;
  const message: MockMessage = { attachments: [], flags: [], cc: [], size: 4200 + nextUid * 37, ...partial, uid: nextUid };
  messages.push(message);
  return message;
}

export function seed(): void {
  messages.length = 0;
  nextUid = 100;
  add({ folder: 'INBOX', subject: 'The new brand direction looks amazing', from: person('Olivia Rhye', 'olivia@studiohorizon.design'), to: me, date: ago(2 * HOUR), flags: ['$label1'], html: BRAND_HTML, attachments: [{ filename: 'moodboard.png', mimetype: 'image/png', size: 18_400, cid: 'moodboard' }, { filename: 'Brand-guidelines.pdf', mimetype: 'application/pdf', size: 2_457_600 }, { filename: 'Palette.pdf', mimetype: 'application/pdf', size: 312_000 }], size: 2_800_000 });
  add({ folder: 'INBOX', subject: 'Your weekly project digest is ready', from: person('Linear Team', 'updates@linear.example'), to: me, date: ago(5 * HOUR), html: REMOTE_HTML, text: 'Your weekly project digest is ready.', extraHeaders: ['List-Unsubscribe: <https://linear.example/unsubscribe?u=1&utm_source=digest>'] });
  add({ folder: 'INBOX', subject: 'Coffee on Thursday?', from: person('Noah Williams', 'noah@atlascreative.co'), to: me, cc: [person('Maya Chen', 'maya@pixelworks.io')], date: ago(DAY + 3 * HOUR), flags: ['seen', '$label3'], text: "Hey Demo,\n\nI'll be in your area on Thursday afternoon. Would you be around for a coffee? I've been working on a new idea and would love your perspective.\n\nDetails here: https://atlascreative.co/ideas?ref=coffee\n\nNoah" });
  add({ folder: 'INBOX', subject: 'Homepage redesign feedback', from: person('Maya Chen', 'maya@pixelworks.io'), to: me, date: ago(4 * DAY), flags: ['seen', 'flagged'], text: 'Thanks for sending everything over. The new layout is looking really sharp.', thread: 'homepage' });
  add({ folder: 'INBOX', subject: 'Re: Homepage redesign feedback', from: me[0] ?? ME, to: [person('Maya Chen', 'maya@pixelworks.io')], date: ago(3 * DAY), flags: ['seen'], text: 'Glad you like it! Any notes on mobile?', thread: 'homepage' });
  add({ folder: 'INBOX', subject: 'Re: Homepage redesign feedback', from: person('Maya Chen', 'maya@pixelworks.io'), to: me, date: ago(2 * DAY), flags: ['seen', 'answered'], text: 'Only small notes about spacing and breakpoints. We are very close.', thread: 'homepage' });
  add({ folder: 'INBOX', subject: 'Little things that make a big difference', from: person('Notion Community', 'hello@notion.example'), to: me, date: ago(5 * DAY), flags: ['seen'], html: NEWSLETTER_HTML, extraHeaders: ['List-Unsubscribe: <https://notion.example/u/abc?x=1&y=2>, <mailto:unsubscribe@notion.example?subject=unsubscribe&body=Please%20remove%20me>', 'List-Unsubscribe-Post: List-Unsubscribe=One-Click'] });
  add({ folder: 'INBOX', subject: 'Quick update on the product launch', from: person('Ethan Carter', 'ethan@northstar.dev'), to: me, date: ago(6 * DAY), flags: ['seen'], text: 'Everything is moving smoothly and we are on track for launch. The updated checklist is attached.', attachments: [{ filename: 'Launch-checklist.pdf', mimetype: 'application/pdf', size: 740_000 }] });
  add({ folder: 'INBOX', subject: 'Invitation: Design review', from: person('Sophie Moore', 'sophie@copperfield.io'), to: me, date: ago(8 * HOUR), text: 'You are invited to the design review.', invite: { summary: 'Design review', start: 'Friday, November 20 2026, 10:00 AM to 11:00 AM', location: 'Meeting room 3', organizer: 'Sophie Moore', status: 'needs-action' } });
  add({ folder: 'INBOX', subject: 'Contract for signature (read receipt requested)', from: person('Oliver Wright', 'oliver@designlab.co'), to: me, date: ago(DAY), text: 'Please confirm that you received the attached contract.', askReceipt: true, attachments: [{ filename: 'Contract.docx', mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 88_000 }] });
  add({
    folder: 'INBOX',
    subject: 'Files for the Lisbon launch (every kind of attachment)',
    from: person('Marta Silva', 'marta@lisbon-studio.example'),
    to: me,
    date: ago(30 * 60_000),
    text: `Hi Demo,\n\nEverything for the launch is attached: photos, the quarterly report, a few notes and the draft contract.\n\n${'Please look through the files before Thursday and tell me what is missing. '.repeat(14)}\n\nMarta`,
    attachments: [
      { filename: 'Launch photo.png', mimetype: 'image/png', size: 184_000 },
      { filename: 'Sunset over the river.jpg', mimetype: 'image/jpeg', size: 5_100 },
      { filename: 'Rapport trimestriel été 2026.pdf', mimetype: 'application/pdf', size: 1_900 },
      { filename: 'Meeting notes.txt', mimetype: 'text/plain', size: 2_100 },
      { filename: 'Revenue by quarter.csv', mimetype: 'text/csv', size: 1_400 },
      { filename: 'Contacts export.csv', mimetype: 'text/csv', size: 330 },
      { filename: 'Budget 2026.xlsx', mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 4_200 },
      { filename: 'Old forecast.xls', mimetype: 'application/vnd.ms-excel', size: 24_000 },
      { filename: 'Contract draft.docx', mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 88_000 },
      { filename: 'Voice memo.wav', mimetype: 'audio/wav', size: 8_000 },
      { filename: 'Product tour.mp4', mimetype: 'video/mp4', size: 44_500 },
      { filename: 'Logo.svg', mimetype: 'image/svg+xml', size: 360 },
      { filename: 'Nested scan.pdf', mimetype: 'application/pdf', size: 1_900, part: '3.2' },
      { filename: 'server.log', mimetype: 'text/plain', size: 2_900_000 },
      { filename: 'All files.zip', mimetype: 'application/zip', size: 120_000 },
      // A workbook the sending program labelled as plain bytes: the mock serves real .xlsx bytes for it under that type.
      { filename: 'Shared numbers.xlsx', mimetype: 'application/octet-stream', size: 4_200 },
    ],
  });
  add({
    folder: 'INBOX',
    subject: 'Office files: Word, Excel, PowerPoint and OpenDocument',
    from: person('Marta Silva', 'marta@lisbon-studio.example'),
    to: me,
    date: ago(45 * 60_000),
    text: 'Hi Demo,\n\nThe plan, the numbers and the deck are attached in the formats people actually send, plus a few that cannot be previewed.\n\nMarta',
    attachments: [
      { filename: 'Launch plan.docx', mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 9_200 },
      { filename: 'Launch deck.pptx', mimetype: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', size: 8_100 },
      { filename: 'Forecast.xls', mimetype: 'application/vnd.ms-excel', size: 24_000 },
      { filename: 'Budget.ods', mimetype: 'application/vnd.oasis.opendocument.spreadsheet', size: 3_300 },
      { filename: 'Minutes.odt', mimetype: 'application/vnd.oasis.opendocument.text', size: 4_700 },
      { filename: 'Pitch.odp', mimetype: 'application/vnd.oasis.opendocument.presentation', size: 4_100 },
      // A document the sending program labelled as plain bytes: the extension decides.
      { filename: 'Labelled octet-stream.docx', mimetype: 'application/octet-stream', size: 9_200 },
      { filename: 'Long report.docx', mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 120_000 },
      { filename: 'Broken.docx', mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 44 },
      { filename: 'Protected.xls', mimetype: 'application/vnd.ms-excel', size: 4_096 },
      { filename: 'Excel 95.xls', mimetype: 'application/vnd.ms-excel', size: 4_096 },
      { filename: 'Old memo.doc', mimetype: 'application/msword', size: 52_000 },
      { filename: 'Old deck.ppt', mimetype: 'application/vnd.ms-powerpoint', size: 91_000 },
      { filename: 'Letter.rtf', mimetype: 'application/rtf', size: 3_000 },
      { filename: 'Report.pages', mimetype: 'application/vnd.apple.pages', size: 210_000 },
      { filename: 'Numbers.numbers', mimetype: 'application/vnd.apple.numbers', size: 180_000 },
      { filename: 'Keynote.key', mimetype: 'application/vnd.apple.keynote', size: 900_000 },
    ],
  });
  for (let index = 0; index < 18; index += 1) {
    add({ folder: 'INBOX', subject: `Weekly report ${18 - index}`, from: person(index % 2 === 0 ? 'Reports Bot' : 'Ava Brooks', index % 2 === 0 ? 'bot@reports.example' : 'ava@formandfunction.co'), to: me, date: ago((9 + index) * DAY), flags: ['seen'], text: `Numbers for week ${18 - index}.` });
  }
  add({ folder: 'Sent', subject: 'Re: Partnership proposal', from: me[0] ?? ME, to: [person('Sophie Moore', 'sophie@copperfield.io')], date: ago(DAY), flags: ['seen'], text: 'Thanks for connecting. Sending the proposal as discussed.' });
  add({ folder: 'Sent', subject: 'Website copy for review', from: me[0] ?? ME, to: [person('Oliver Wright', 'oliver@designlab.co')], date: ago(3 * DAY), flags: ['seen'], text: 'Here is the updated copy for the landing page.' });
  add({ folder: 'Drafts', subject: 'Ideas for our upcoming collaboration', from: me[0] ?? ME, to: [person('Sarah Johnson', 'sarah@framestudio.io')], date: ago(HOUR), flags: ['seen', 'draft'], html: '<p>Hey Sarah,</p><p>I have been thinking about the project and wanted to share a few early ideas.</p>' });
  add({ folder: 'Junk', subject: 'You have won a special reward', from: person('Unknown Sender', 'hello@offers.example'), to: me, date: ago(4 * DAY), text: 'This looks like an unsolicited promotional message.' });
  add({ folder: 'Trash', subject: 'Old product release notes', from: person('Outdated Updates', 'news@old-list.example'), to: me, date: ago(14 * DAY), flags: ['seen'], text: 'An outdated newsletter that is no longer needed.' });
  add({ folder: 'Archive', subject: 'Thanks for the thoughtful feedback', from: person('Ava Brooks', 'ava@formandfunction.co'), to: me, date: ago(30 * DAY), flags: ['seen', 'flagged'], text: 'We incorporated your suggestions into the latest version.' });
  add({ folder: 'Projects/Astral', subject: 'Launch checklist v2', from: person('Ethan Carter', 'ethan@northstar.dev'), to: me, date: ago(7 * DAY), flags: ['flagged'], text: 'Updated checklist for the Astral launch.' });
  add({ folder: 'Projects/Clients', subject: 'Invoice 1042', from: person('Billing', 'billing@clientco.example'), to: me, date: ago(11 * DAY), flags: ['seen'], text: 'Invoice 1042 is due at the end of the month.' });
  for (const sample of cardSamples(now, me)) add(sample);
  if (process.env['MOCK_BIGMAILBOX'] === '1') seedBigMailbox();
  if (process.env['MOCK_DEEPFOLDERS'] === '1') {
    DEEP_WITH_MAIL.forEach((folder, index) => {
      for (let count = 0; count < 2 + (index % 3); count += 1) add({ folder, subject: `Filed message ${count + 1} in ${folder.split('/').at(-1)}`, from: person('Ava Brooks', 'ava@formandfunction.co'), to: me, date: ago((index + count + 1) * DAY), flags: count === 0 ? ['seen'] : [], text: 'Message in a deep folder.' });
    });
  }
  // MOCK_REMINDERS=<count>: the Sent copy of every seeded follow-up reminder (dev/seed-jobs.ts), so Reminders can open it and answer it.
  for (const followUp of seededFollowUps(Number(process.env['MOCK_REMINDERS'] ?? 0), now)) {
    add({ folder: 'Sent', subject: followUp.subject, from: me[0] ?? ME, to: followUp.people.map((index) => person(personName(index), plainAddress(index))), date: new Date(followUp.sentAt), flags: ['seen'], text: 'Could you let me know what you think when you have a moment?' });
  }
  // Fix placeholder uid in the brand message body now that uids exist.
  for (const message of messages) {
    if (message.html?.includes('__UID__')) message.html = message.html.replaceAll('__UID__', String(message.uid));
  }
}

const BIG_SENDERS: [string, string][] = [
  ['Olivia Rhye', 'olivia@studiohorizon.design'], ['Maya Chen', 'maya@pixelworks.io'], ['Noah Williams', 'noah@atlascreative.co'], ['Ethan Carter', 'ethan@northstar.dev'],
  ['Sophie Moore', 'sophie@copperfield.io'], ['Linear Team', 'updates@linear.example'], ['Reports Bot', 'bot@reports.example'], ['Ava Brooks', 'ava@formandfunction.co'],
  ['Oliver Wright', 'oliver@designlab.co'], ['Billing', 'billing@clientco.example'], ['Notion Community', 'hello@notion.example'],
  ['Alexandria Konstantinopoulou-Featherstonehaugh', 'alexandria.k@a-very-long-company-name-for-testing.example'],
];

/**
 * MOCK_BIGMAILBOX=1: about 45 days of inbox traffic with a weekday rhythm, plus bigger Sent, Archive and project folders,
 * so charts and ranked lists can be checked with dense data. Deterministic (fixed seed).
 */
function seedBigMailbox(): void {
  let state = 20_260_713;
  const random = (): number => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
  const pick = (): [string, string] => BIG_SENDERS[Math.floor(random() ** 1.7 * BIG_SENDERS.length)] ?? ['Olivia Rhye', 'olivia@studiohorizon.design'];
  for (let day = 0; day < 45; day += 1) {
    const weekday = new Date(now - day * DAY).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    const count = Math.round((weekend ? 1 + random() * 5 : 7 + random() * 16) * (weekday === 2 ? 1.3 : 1));
    for (let index = 0; index < count; index += 1) {
      const [name, email] = pick();
      const recent = day < 3;
      add({
        folder: 'INBOX',
        subject: `${['Update', 'Question', 'Notes', 'Invoice', 'Schedule', 'Draft', 'Review'][Math.floor(random() * 7)] ?? 'Update'} ${day}-${index}`,
        from: person(name, email),
        to: me,
        date: ago(day * DAY + (3 + random() * 14) * HOUR),
        flags: [...(random() < (recent ? 0.45 : 0.92) ? ['seen'] : []), ...(random() < 0.04 ? ['flagged'] : [])],
        text: 'Generated message for dense chart checks.',
        attachments: random() < 0.18 ? [{ filename: 'file.pdf', mimetype: 'application/pdf', size: 120_000 }] : [],
      });
    }
  }
  const bulk: [string, number][] = [['Sent', 140], ['Archive', 620], ['Projects/Clients', 55], ['Projects/Astral', 38], ['Trash', 24], ['Junk', 9]];
  for (const [folder, total] of bulk) {
    for (let index = 0; index < total; index += 1) {
      const [name, email] = pick();
      add({ folder, subject: `${folder} item ${index}`, from: folder === 'Sent' ? (me[0] ?? ME) : person(name, email), to: folder === 'Sent' ? [person(name, email)] : me, date: ago(random() * 200 * DAY), flags: ['seen'], text: 'Generated.' });
    }
  }
}

seed();

export function createMessage(partial: Parameters<typeof add>[0]): MockMessage {
  return add(partial);
}

export function removeMessage(uid: number): void {
  const index = messages.findIndex((message) => message.uid === uid);
  if (index >= 0) messages.splice(index, 1);
}

export function nextMessageUid(): number {
  nextUid += 1;
  return nextUid;
}
