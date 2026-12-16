/**
 * Opens a draft the way the web composer does (web/js/views/mail/compose.js openDraft): ask SOGo for a draft with the right call
 * (new, reply, reply all, forward, or an existing Drafts message), read its editable form, pick the identity and build the
 * model. SOGo may answer with an HTML body: it is turned into text (see html-text.ts) and the composer says so.
 *
 * A new message can also open without a connection: the server draft is made later, when the first save or send happens.
 */
import { isOfflineError } from '@/core/errors';
import { editDraftMessage, readDraft, startFromMessage, startNewDraft, type DraftContent, type DraftRef } from '../api';
import {
  PRIORITY_NORMAL,
  collectIdentities,
  mailtoPrefill,
  pickIdentity,
  replyCaretOffset,
  swapSignature,
  type ComposeModel,
  type Identity,
  type MailAccount,
  type SignatureDefaults,
} from '../compose-model';
import { existingItem, type AttachmentItem } from './attachments';
import { htmlToText } from './html-text';
import type { OutboxItem } from './outbox-model';
import { parseMailboxId, type ComposeParams } from './route';

export interface OpenContext {
  accounts: MailAccount[];
  defaults: SignatureDefaults;
  /** The outbox item being edited, when the route names one. */
  outbox?: OutboxItem | undefined;
  /** Makes the ids of attachment chips. */
  makeId: () => string;
}

export interface OpenedDraft {
  /** Null while the device is offline and the message is new: the server draft is made on the first save. */
  draft: DraftRef | null;
  model: ComposeModel;
  identities: Identity[];
  identity: Identity | undefined;
  attachments: AttachmentItem[];
  /** SOGo kept this draft as HTML: it is edited as text and the formatting is simplified. */
  simplified: boolean;
  /** Where the caret starts in the body, or null to focus the To field. */
  caret: number | null;
  /** The content is not on the server yet (an outbox item being edited), so it counts as unsaved. */
  unsaved: boolean;
}

const text = (value: unknown): string => String(value);

/** SOGo may answer the parts of a draft reference as numbers: they are used as text everywhere. */
export const asDraftRef = (value: DraftRef): DraftRef => ({
  accountId: text(value.accountId),
  mailboxPath: text(value.mailboxPath),
  draftId: text(value.draftId),
});

function prefillParams(params: ComposeParams): URLSearchParams {
  const out = new URLSearchParams();
  for (const key of ['to', 'cc', 'bcc', 'subject', 'body'] as const) {
    const value = params[key];
    if (value !== undefined) out.set(key, value);
  }
  return out;
}

interface Prefill {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
}

/** The addresses SOGo returned, or the prefill when it returned none. */
function listOr(value: unknown, fallback: string[]): string[] {
  const list = Array.isArray(value) ? (value as unknown[]).map(String) : [];
  return list.length > 0 ? list : fallback;
}

/** Starts the server draft for a mode. Null only for a new message when the device is offline. */
async function startDraft(params: ComposeParams, prefill: Prefill): Promise<DraftRef | null> {
  if (params.mode === 'new') {
    const request: Record<string, string> = {};
    if (prefill.to.length > 0) request.mailto = JSON.stringify(prefill.to);
    if (prefill.subject) request.subject = prefill.subject;
    try {
      const started = await startNewDraft('0', request);
      if (!started) throw new Error('The server did not start a draft.');
      return asDraftRef(started);
    } catch (error) {
      if (isOfflineError(error)) return null;
      throw error;
    }
  }
  const origin = params.folder ? parseMailboxId(params.folder) : null;
  if (!origin || params.uid === undefined) {
    throw new Error(
      params.mode === 'draft' ? 'The draft was not specified.' : 'The message to answer was not specified.',
    );
  }
  const ref = { accountId: origin.accountId, path: origin.path };
  if (params.mode === 'draft') {
    const started = await editDraftMessage(ref, params.uid);
    if (!started) throw new Error('The draft could not be opened.');
    return { accountId: origin.accountId, mailboxPath: origin.path, draftId: text(started.draftId) };
  }
  const started = await startFromMessage(ref, params.uid, params.mode);
  if (!started) throw new Error('The server did not start a draft.');
  return asDraftRef(started);
}

/** The caret: below the quote for a reply, at the top for a forward or a reply written above, at the end of an edited draft. */
function caretFor(params: ComposeParams, text: string, defaults: SignatureDefaults): number | null {
  if (params.mode === 'new') return null;
  if (params.mode === 'draft') return text.length;
  if (params.mode === 'forward' || defaults.SOGoMailReplyPlacement === 'above') return 0;
  return replyCaretOffset(text);
}

function fromOutbox(item: OutboxItem, identities: Identity[], context: OpenContext): OpenedDraft {
  const { payload } = item;
  const identity = pickIdentity(identities, payload.from, item.draft?.accountId);
  return {
    draft: item.draft ?? null,
    model: {
      from: payload.from,
      ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
      to: payload.to,
      cc: payload.cc,
      bcc: payload.bcc,
      subject: payload.subject,
      priority: payload.priority,
      receipt: payload.receipt,
      isHTML: false,
      text: payload.text,
      attachments: item.attachments.map(({ filename }) => ({ filename })),
    },
    identities,
    identity,
    attachments: item.attachments.map((file) => existingItem(context.makeId(), file.filename, file.size)),
    simplified: false,
    caret: null,
    unsaved: true,
  };
}

export async function openDraft(params: ComposeParams, context: OpenContext): Promise<OpenedDraft> {
  const identities = collectIdentities(context.accounts);
  if (context.outbox) return fromOutbox(context.outbox, identities, context);

  const prefill = mailtoPrefill(prefillParams(params), false);
  const draft = await startDraft(params, prefill);
  const data: DraftContent | null = draft ? await readDraft(draft) : null;
  if (draft && !data) throw new Error('The draft could not be read.');

  const identity = pickIdentity(identities, data?.from, draft?.accountId ?? '0');
  const simplified = data?.isHTML === true;
  const serverText = data ? (simplified ? htmlToText(data.text ?? '') : (data.text ?? '')) : '';
  let text = params.mode === 'new' && prefill.text ? `${prefill.text}${serverText}` : serverText;
  // Offline there is no server draft to carry the signature: add the one the preferences ask for.
  if (!data) text = swapSignature(text, undefined, identity, { html: false, kind: 'new', defaults: context.defaults });
  const attachments = (Array.isArray(data?.attachmentAttrs) ? data.attachmentAttrs : []).map((attrs) =>
    existingItem(context.makeId(), attrs.filename ?? '', Number(attrs.size) || 0),
  );

  return {
    draft,
    model: {
      from: identity ? identity.full : (data?.from ?? ''),
      replyTo: identity?.replyTo || (data?.replyTo ?? ''),
      to: listOr(data?.to, prefill.to),
      cc: listOr(data?.cc, prefill.cc),
      bcc: listOr(data?.bcc, prefill.bcc),
      // An empty subject from the server means none was set: the link's subject applies.
      subject: data?.subject || prefill.subject,
      priority: PRIORITY_NORMAL,
      receipt: false,
      isHTML: false,
      text,
      attachments: attachments.map(({ filename }) => ({ filename })),
    },
    identities,
    identity,
    attachments,
    simplified: simplified && params.mode !== 'new',
    caret: caretFor(params, text, context.defaults),
    unsaved: false,
  };
}
