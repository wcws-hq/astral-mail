import { z } from 'zod';
import { safeContentType, safeFilename, type MessageAttachment } from './schedule-message.ts';
import type { Session } from './sessions.ts';
import type { SogoClient } from './sogo.ts';
import { resolveSogoPath } from './sogo-path.ts';

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_REDIRECT_MIN = 300;
const HTTP_REDIRECT_MAX = 399;
const MAX_VIEW_BYTES = 8 * 1024 * 1024;
const MAX_ATTACHMENTS = 100;
const MAX_TREE_DEPTH = 12;
const MAX_FOLDER_DEPTH = 8;
const ACCOUNT_ID = /^\d{1,3}$/;
const FOLDER_SEGMENT = /^folder\w{1,200}$/;
const MESSAGE_UID = /^\d{1,12}$/;
/** Part viewer types SOGo renders attachments with (UIxMailPartViewer subclasses; see web/js/views/mail/parts.js). */
const ATTACHMENT_PART_TYPES: Readonly<Record<string, true>> = { UIxMailPartImageViewer: true, UIxMailPartLinkViewer: true };

export type SourceProblem = 'session_ended' | 'unavailable' | 'invalid_draft' | 'unsupported_account' | 'attachment_unavailable' | 'too_large';

export class SourceError extends Error {
  public readonly problem: SourceProblem;

  public constructor(problem: SourceProblem) {
    super(problem);
    this.name = 'SourceError';
    this.problem = problem;
  }
}

export type SogoReader = Pick<SogoClient, 'request'>;

export interface AccountInfo {
  /** Every address the user may send from, lower case. */
  readonly addresses: ReadonlySet<string>;
  /** Where SOGo files sent mail for this account (its "Sent" special mailbox). */
  readonly sentFolder: string | undefined;
}

const mailAccounts = z.array(
  z.looseObject({
    identities: z.array(z.looseObject({ email: z.string().optional() })).optional(),
    specialMailboxes: z.looseObject({ Sent: z.string().optional() }).optional(),
  }),
);

async function getJson(sogo: SogoReader, session: Session, upstreamPath: string): Promise<unknown> {
  let response: Response;
  try {
    response = await sogo.request(session, { method: 'GET', path: upstreamPath, headers: { accept: 'application/json' } });
  } catch {
    throw new SourceError('unavailable');
  }
  if (response.status === HTTP_UNAUTHORIZED || (response.status >= HTTP_REDIRECT_MIN && response.status <= HTTP_REDIRECT_MAX)) {
    void response.body?.cancel();
    throw new SourceError('session_ended');
  }
  if (response.status !== HTTP_OK) {
    void response.body?.cancel();
    throw new SourceError('unavailable');
  }
  try {
    return JSON.parse((await readLimited(response, MAX_VIEW_BYTES)).toString('utf8')) as unknown;
  } catch (error) {
    throw error instanceof SourceError ? error : new SourceError('unavailable');
  }
}

/** Reads a response body, stopping with `too_large` as soon as it grows past `limit` bytes. */
export async function readLimited(response: Response, limit: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    void response.body?.cancel();
    throw new SourceError('too_large');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  if (!response.body) return Buffer.alloc(0);
  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    // Leaving the loop cancels the rest of the download.
    if (total > limit) throw new SourceError('too_large');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * The signed-in user's mail account as SOGo lists it (Mail/mailAccounts), using the live session: the addresses the user
 * may send from, and the Sent folder. Only the primary account (id 0) is supported, because the app password is for
 * the mailbox itself; other accounts send through their own servers.
 */
export async function loadAccount(sogo: SogoReader, session: Session, accountId: string): Promise<AccountInfo> {
  if (accountId !== '0') throw new SourceError('unsupported_account');
  const resolved = resolveSogoPath('me/Mail/mailAccounts', session.username);
  if (!resolved.ok) throw new SourceError('unavailable');
  const parsed = mailAccounts.safeParse(await getJson(sogo, session, resolved.path));
  const account = parsed.success ? parsed.data[0] : undefined;
  if (!account) throw new SourceError('unavailable');
  const addresses = new Set<string>([session.username.trim().toLowerCase()]);
  for (const identity of account.identities ?? []) if (identity.email) addresses.add(identity.email.trim().toLowerCase());
  const sent = account.specialMailboxes?.Sent;
  return { addresses, sentFolder: sent === undefined || sent === '' ? undefined : sent };
}

export interface DraftLocation {
  readonly accountId: string;
  /** Raw path segments of the saved draft message, as the composer builds them: Mail, account, folder..., uid. */
  readonly segments: readonly string[];
}

/** True when `segments` are exactly Mail/<account>/<folder...>/<uid> for the given account, so only that one saved draft can be read. */
function isDraftLocation(draft: DraftLocation): boolean {
  const [module, account, ...rest] = draft.segments;
  const folders = rest.slice(0, -1);
  const uid = rest.at(-1);
  return (
    module === 'Mail' &&
    account === draft.accountId &&
    ACCOUNT_ID.test(draft.accountId) &&
    uid !== undefined &&
    MESSAGE_UID.test(uid) &&
    folders.length >= 1 &&
    folders.length <= MAX_FOLDER_DEPTH &&
    folders.every((segment) => FOLDER_SEGMENT.test(segment))
  );
}

/** The draft's path as one string, or undefined when it is not exactly Mail/<account>/<folder...>/<uid> of that account. */
export function validDraftPath(draft: DraftLocation): string | undefined {
  return isDraftLocation(draft) ? draft.segments.join('/') : undefined;
}

interface AttachmentLink {
  readonly filename: string;
  readonly contentType: string;
  readonly url: string;
}

/** Attachment parts of a rendered message (the `parts` tree of Mail/.../<uid>/view). */
function collectLinks(node: unknown, found: AttachmentLink[], depth = 0): void {
  if (depth > MAX_TREE_DEPTH || typeof node !== 'object' || node === null) return;
  if (Array.isArray(node)) {
    for (const child of node) collectLinks(child, found, depth + 1);
    return;
  }
  const part = z
    .looseObject({
      type: z.string().optional(),
      filename: z.string().optional(),
      contentType: z.string().optional(),
      downloadURL: z.string().optional(),
      viewURL: z.string().optional(),
      content: z.unknown().optional(),
    })
    .safeParse(node);
  if (!part.success) return;
  const { type, filename, downloadURL, viewURL, contentType, content } = part.data;
  const url = downloadURL ?? viewURL;
  if (type !== undefined && Object.hasOwn(ATTACHMENT_PART_TYPES, type) && filename !== undefined && url !== undefined) {
    found.push({ filename, contentType: contentType ?? '', url });
  }
  collectLinks(content, found, depth + 1);
}

/** The upstream path of a part URL SOGo generated, but only when it lies inside the saved draft message of this user. */
function partPath(url: string, session: Session, draft: DraftLocation): string | undefined {
  let pathname: string;
  try {
    pathname = new URL(url, 'https://sogo.invalid').pathname;
  } catch {
    return undefined;
  }
  const match = /^\/SOGo\/so\/([^/]+)\/(.+)$/.exec(pathname);
  if (!match) return undefined;
  const decoded: string[] = [];
  for (const raw of (match[2] ?? '').split('/')) {
    try {
      decoded.push(decodeURIComponent(raw));
    } catch {
      return undefined;
    }
  }
  let owner: string;
  try {
    owner = decodeURIComponent(match[1] ?? '');
  } catch {
    return undefined;
  }
  const inside = owner === session.username && decoded.length > draft.segments.length && draft.segments.every((segment, index) => decoded[index] === segment);
  if (!inside) return undefined;
  const resolved = resolveSogoPath(['me', ...decoded.map(encodeURIComponent)].join('/'), session.username);
  return resolved.ok ? resolved.path : undefined;
}

/**
 * Downloads the files the composer says are attached to the saved draft, using the live session, so that after
 * scheduling no SOGo session is needed. The composer's own list is authoritative: a file on it that cannot be found or read
 * fails the whole call, never silently dropping an attachment. Every download is limited to the given byte budget.
 */
export async function fetchAttachments(
  sogo: SogoReader,
  session: Session,
  draft: DraftLocation,
  wanted: readonly string[],
  budgetBytes: number,
): Promise<MessageAttachment[]> {
  if (wanted.length === 0) return [];
  if (wanted.length > MAX_ATTACHMENTS || !isDraftLocation(draft)) throw new SourceError('invalid_draft');
  const viewPath = resolveSogoPath(['me', ...draft.segments.map(encodeURIComponent), 'view'].join('/'), session.username);
  if (!viewPath.ok) throw new SourceError('invalid_draft');
  const tree = z.looseObject({ parts: z.unknown().optional() }).safeParse(await getJson(sogo, session, viewPath.path));
  const links: AttachmentLink[] = [];
  if (tree.success) collectLinks(tree.data.parts, links);

  const files: MessageAttachment[] = [];
  let remaining = budgetBytes;
  const used = new Set<AttachmentLink>();
  for (const name of wanted) {
    const link = links.find((candidate) => candidate.filename === name && !used.has(candidate));
    const path = link ? partPath(link.url, session, draft) : undefined;
    const filename = safeFilename(name);
    if (!link || path === undefined || filename === undefined) throw new SourceError('attachment_unavailable');
    used.add(link);
    let response: Response;
    try {
      response = await sogo.request(session, { method: 'GET', path });
    } catch {
      throw new SourceError('unavailable');
    }
    if (response.status === HTTP_UNAUTHORIZED || (response.status >= HTTP_REDIRECT_MIN && response.status <= HTTP_REDIRECT_MAX)) {
      void response.body?.cancel();
      throw new SourceError('session_ended');
    }
    if (response.status !== HTTP_OK) {
      void response.body?.cancel();
      throw new SourceError('attachment_unavailable');
    }
    const content = await readLimited(response, remaining);
    remaining -= content.length;
    const served = (response.headers.get('content-type') ?? '').split(';')[0]?.trim() ?? '';
    files.push({ filename, contentType: safeContentType(link.contentType || served), content });
  }
  return files;
}
