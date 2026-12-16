/**
 * Pure composer logic: identities, signatures, mailto prefill, recipients, validation and the save payload.
 * Derived from UI/WebServerResources/js/Mailer/MessageEditorController.js (setFromIdentity, addRecipient),
 * Message.service.js ($parseMailto, $omit, $send) and UI/MailerUI/UIxMailEditor.m (infoFromRequest).
 */
import { formatAddress, isValidEmail, parseAddress, splitAddressList } from './messages';

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escapes text for HTML: & < > " ' (same output as the web app's esc). */
function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

export interface AccountIdentity {
  email?: unknown;
  fullName?: unknown;
  replyTo?: unknown;
  signature?: unknown;
  isDefault?: unknown;
}

export interface MailAccount {
  id: string | number;
  identities?: AccountIdentity[];
}

export interface Identity {
  accountId: string;
  email: string;
  fullName: string;
  replyTo: string;
  signature: string;
  isDefault: boolean;
  full: string;
}

export type ComposeKind = 'new' | 'reply' | 'replyall' | 'forward' | (string & {});

export interface SignatureDefaults {
  SOGoMailUseSignatureOnNew?: unknown;
  SOGoMailUseSignatureOnForward?: unknown;
  SOGoMailUseSignatureOnReply?: unknown;
  SOGoMailSignaturePlacement?: string;
  SOGoMailReplyPlacement?: string;
}

export interface SignatureContext {
  html: boolean;
  kind: ComposeKind;
  defaults: SignatureDefaults;
}

export interface ComposeModel {
  from: string;
  replyTo?: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  priority: number;
  receipt: boolean;
  isHTML: boolean;
  text: string;
  attachments: { filename: string }[];
}

export const PRIORITIES = [
  { level: 1, label: 'Highest' },
  { level: 2, label: 'High' },
  { level: 3, label: 'Normal' },
  { level: 4, label: 'Low' },
  { level: 5, label: 'Lowest' },
];
export const PRIORITY_NORMAL = 3;
/** Regex fragments (N = blank lines above the signature) that find the start of the quoted text SOGo inserts in replies. */
const QUOTE_MARKER_HTML =
  '<br ?/?>(?:&nbsp;)?[ \\n]?.+?:(?: ?<br ?/?>(?:&nbsp;)?[ \\n]?){N}(?:> |<blockquote type="cite")';
const QUOTE_MARKER_TEXT = '\\n.+?:(?: ?\\n){N}(?:> |<blockquote type="cite")';
const ESCAPE_REGEX = /[-[\]{}()*+?.,\\^$|#\s]/g;
const HTML_WRAPPERS = [
  /<\/?(?:html|body)\b[^>]*>/gi,
  /<(?:meta|link|base)\b[^>]*>/gi,
  /<title\b[^>]*>[\s\S]*?<\/title>/gi,
];

/** Identity as "Full Name <email>" (Account service identity.full). */
function identityFull(identity: AccountIdentity): string {
  if (identity.fullName && identity.email) return `${identity.fullName} <${identity.email}>`;
  return identity.email ? `<${identity.email}>` : '';
}

/**
 * All identities of the signed-in account list, in order, with the default one first among equals.
 * `accounts` are entries of GET Mail/mailAccounts (each has identities[]).
 */
export function collectIdentities(accounts: MailAccount[]): Identity[] {
  const out: Identity[] = [];
  for (const account of accounts) {
    for (const identity of Array.isArray(account.identities) ? account.identities : []) {
      if (!identity.email) continue;
      out.push({
        accountId: String(account.id),
        email: String(identity.email),
        fullName: String(identity.fullName ?? ''),
        replyTo: String(identity.replyTo ?? ''),
        signature: String(identity.signature ?? ''),
        isDefault: Boolean(identity.isDefault),
        full: identityFull(identity),
      });
    }
  }
  return out;
}

/** The identity whose address appears in a From header value, or the first default one. */
export function pickIdentity(identities: Identity[], from: unknown, accountId?: string | number): Identity | undefined {
  const lowered = String(from ?? '').toLowerCase();
  const match = identities.find(
    (identity) =>
      lowered !== '' &&
      lowered.includes(identity.email.toLowerCase()) &&
      (accountId === undefined || identity.accountId === String(accountId)),
  );
  if (match) return match;
  const inAccount = identities.filter(
    (identity) => accountId === undefined || identity.accountId === String(accountId),
  );
  return inAccount.find((identity) => identity.isDefault) ?? inAccount[0] ?? identities[0];
}

/** Whether the signature rules of the preferences apply to this kind of message. */
export function signatureApplies(kind: ComposeKind, defaults: SignatureDefaults): boolean {
  if (kind === 'new') return Number(defaults.SOGoMailUseSignatureOnNew) === 1;
  if (kind === 'forward') return Number(defaults.SOGoMailUseSignatureOnForward) === 1;
  if (kind === 'reply' || kind === 'replyall') return Number(defaults.SOGoMailUseSignatureOnReply) === 1;
  return false;
}

function escapeForRegex(text: string): string {
  return text.replace(ESCAPE_REGEX, '\\$&');
}

function signatureBlock(identity: Identity | undefined, html: boolean, placement: string): string {
  if (!identity?.signature) return '';
  const nl = html ? '<br />' : '\n';
  const space = html ? '&nbsp;' : ' ';
  const lines = placement === 'above' ? 2 : 1;
  return `${nl.repeat(lines)}--${space}${nl}${identity.signature}`;
}

/**
 * Replaces the signature of the previous identity by the one of the new identity (MessageEditorController.setFromIdentity).
 * New signatures are inserted above the quoted text when both the reply and signature placement are "above",
 * otherwise appended. "replyall" follows the reply rule (SOGo's own UI only handles "reply" here; inferred).
 * `text` is the current draft body, `previous` the identity whose signature may be in the text, `next` the identity to
 * switch to.
 */
export function swapSignature(
  text: string,
  previous: Identity | undefined,
  next: Identity | undefined,
  context: SignatureContext,
): string {
  const { html, kind, defaults } = context;
  if (!signatureApplies(kind, defaults)) return text;
  const placement = defaults.SOGoMailSignaturePlacement === 'above' ? 'above' : 'below';
  const replyAbove = defaults.SOGoMailReplyPlacement === 'above';
  const signature = signatureBlock(next, html, placement);
  const lines = placement === 'above' ? 2 : 1;
  if (previous?.signature) {
    const prefix = html
      ? '(?:<p>)?(?:<br ?/?>(?:&nbsp;)?[ \\n]?)?--&nbsp;<br ?/?>(?:&nbsp;)?[ \\n]?(?:</p>)?'
      : '(?:\\n)?-- \\n';
    const pattern = new RegExp(prefix + escapeForRegex(previous.signature));
    if (pattern.test(text)) return text.replace(pattern, () => signature);
  }
  if (signature === '') return text;
  const isReply = kind === 'reply' || kind === 'replyall';
  if (isReply && replyAbove && placement === 'above') {
    const marker = new RegExp((html ? QUOTE_MARKER_HTML : QUOTE_MARKER_TEXT).replace('N', String(lines)));
    const index = text.search(marker);
    return index >= 0 ? text.slice(0, index) + signature + text.slice(index) : signature + text;
  }
  return text + signature;
}

/** Removes the document wrappers SOGo adds around HTML drafts (Message.$newDraft). */
export function stripHtmlWrappers(html: unknown): string {
  return HTML_WRAPPERS.reduce((text, pattern) => text.replace(pattern, ''), String(html));
}

/**
 * Prefill from compose URL parameters (mailto style): to, cc, bcc (comma separated), subject, body.
 * Newlines in the body become <br/> when composing HTML (Message.$parseMailto).
 */
export function mailtoPrefill(
  params: URLSearchParams,
  html: boolean,
): { to: string[]; cc: string[]; bcc: string[]; subject: string; text: string } {
  const list = (key: string): string[] =>
    splitAddressList(params.get(key) ?? '')
      .map(parseAddress)
      .filter((a) => a.email)
      .map(formatAddress);
  const body = params.get('body') ?? '';
  return {
    to: list('to'),
    cc: list('cc'),
    bcc: list('bcc'),
    subject: params.get('subject') ?? '',
    // The body comes from a link anyone can craft, so it is text: markup in it must never reach the editor.
    text: html ? escapeHtml(body).replace(/(\r\n|\n|\r)/g, '<br/>') : body,
  };
}

/**
 * Adds addresses typed or pasted into a recipient field. Duplicates (by e-mail, case-insensitive) are skipped.
 */
export function addRecipients(list: string[], text: unknown): { list: string[]; invalid: string[] } {
  const next = [...list];
  const invalid: string[] = [];
  const seen = new Set(next.map((entry) => parseAddress(entry).email.toLowerCase()));
  for (const part of splitAddressList(text)) {
    const address = parseAddress(part);
    if (!address.email || !isValidEmail(address.email)) {
      invalid.push(part);
      continue;
    }
    const key = address.email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(formatAddress(address));
  }
  return { list: next, invalid };
}

/** Returns an error message when the message cannot be sent, otherwise null. */
export function validateForSend(model: Pick<ComposeModel, 'to' | 'cc' | 'bcc' | 'from'>): string | null {
  const total = model.to.length + model.cc.length + model.bcc.length;
  if (total === 0) return 'Add at least one recipient.';
  const bad = [...model.to, ...model.cc, ...model.bcc].find((entry) => !isValidEmail(parseAddress(entry).email));
  if (bad) return `"${bad}" is not a valid e-mail address.`;
  if (!model.from) return 'Choose who the message is from.';
  return null;
}

/**
 * Where a reply written below the quoted text starts in a plain text body: the line above the signature separator ("-- "
 * on a line of its own; quoted lines start with "> " and never match), or the end of the text when there is no signature.
 */
export function replyCaretOffset(text: string): number {
  const at = text.lastIndexOf('\n-- \n');
  return at >= 0 ? at : text.length;
}

/**
 * Body for POST <draft>/save and <draft>/send. Same fields SOGo's composer sends (the draft's editable object);
 * `text` is the HTML or plain text body, SOGo adds the font-size wrapper itself (UIxMailEditor _saveRequestInfo).
 */
export function savePayload(model: ComposeModel): {
  from: string;
  replyTo: string | undefined;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  priority: number;
  receipt: boolean;
  isHTML: boolean;
  text: string;
  sign: false;
  encrypt: false;
} {
  return {
    from: model.from,
    replyTo: model.replyTo || undefined,
    to: model.to,
    cc: model.cc,
    bcc: model.bcc,
    subject: model.subject,
    priority: model.priority,
    receipt: model.receipt,
    isHTML: model.isHTML,
    text: model.text,
    sign: false,
    encrypt: false,
  };
}

/** A string that changes whenever something the person can edit changes. */
export function fingerprint(model: ComposeModel): string {
  return JSON.stringify([
    model.from,
    model.to,
    model.cc,
    model.bcc,
    model.subject,
    model.priority,
    model.receipt,
    model.text,
    model.attachments.map((a) => a.filename),
  ]);
}
