/**
 * Pure interpretation of the rendered message tree returned by GET <message>/view (UIxMailView.m view:,
 * UIxMailPartViewer.m renderedPart and its subclasses; walked the same way as Message.service.js $content()).
 */

const HTML_PART = 'UIxMailPartHTMLViewer';
const ALTERNATIVE_PART = 'UIxMailPartAlternativeViewer';
const SIGNED_PART = 'UIxMailPartSignedViewer';
const ENCRYPTED_PART = 'UIxMailPartEncryptedViewer';
const TNEF_PART = 'UIxMailPartTnefViewer';
const TNEF_PART_ALT = 'UIxMailPartTNEFViewer';
const ICAL_PART = 'UIxMailPartICalViewer';
const IMAGE_PART = 'UIxMailPartImageViewer';
const LINK_PART = 'UIxMailPartLinkViewer';
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** One node of the rendered part tree; SOGo adds more keys per viewer class. */
export interface MailPart {
  type?: string;
  content?: unknown;
  contentType?: string;
  preferredPart?: string;
  'supports-smime'?: number;
  valid?: unknown;
  message?: unknown;
  encrypted?: unknown;
  decrypted?: unknown;
  shouldDisplayAttachment?: number;
  filename?: unknown;
  extension?: unknown;
  size?: unknown;
  viewURL?: unknown;
  downloadURL?: unknown;
  participants?: unknown;
  [key: string]: unknown;
}

export interface BodyPart {
  kind: 'html' | 'text';
  html: string;
}

export interface AttachmentPart {
  kind: 'image' | 'file';
  filename: string;
  extension: string;
  size: string;
  contentType: string;
  viewUrl: string;
  downloadUrl: string;
}

export interface Participant {
  name: string;
  email: string;
  status: string;
}

export interface Invitation {
  path: string;
  actions: string[];
  fields: { label: string; value: string }[];
  notes: string[];
  participants: Participant[];
  parseError: boolean;
}

export interface CollectedParts {
  bodies: BodyPart[];
  attachments: AttachmentPart[];
  invitations: Invitation[];
  signed: { valid: boolean; message: string } | null;
  encrypted: { decrypted: boolean } | null;
}

function asPart(value: unknown): MailPart | null {
  return value !== null && typeof value === 'object' ? (value as MailPart) : null;
}

/**
 * Walks the part tree and sorts leaves into body parts, attachments and invitations.
 * `root` is the `parts` value of a view response; `options.attachmentsFirst` is SOGoMailDisplayAttachmentAbove.
 */
export function collectParts(root: unknown, options: { attachmentsFirst?: boolean } = {}): CollectedParts {
  const result: CollectedParts = { bodies: [], attachments: [], invitations: [], signed: null, encrypted: null };
  const visit = (value: unknown): void => {
    const part = asPart(value);
    if (!part) return;
    if (part.type === ALTERNATIVE_PART && Array.isArray(part.content)) {
      const children = part.content as unknown[];
      const preferred = children.find((child) => asPart(child)?.contentType === part.preferredPart) ?? children[0];
      visit(preferred);
      return;
    }
    if (Array.isArray(part.content)) {
      const children = part.content as unknown[];
      if (part.type === SIGNED_PART && part['supports-smime'] === 1) {
        result.signed = { valid: Boolean(part.valid), message: String(part.message ?? '') };
      } else if (part.type === ENCRYPTED_PART && part.encrypted) {
        result.encrypted = { decrypted: Boolean(part.decrypted) };
      }
      const winmail = children.find((child) => {
        const candidate = asPart(child);
        return (
          (candidate?.type === TNEF_PART || candidate?.type === TNEF_PART_ALT) &&
          Array.isArray(candidate.content) &&
          candidate.content.length > 0
        );
      });
      const hasAlternative = children.some((child) => asPart(child)?.type === ALTERNATIVE_PART);
      if (winmail && !hasAlternative) visit(winmail);
      else children.forEach(visit);
      return;
    }
    const content = String(part.content ?? '');
    if (part.type === HTML_PART) {
      result.bodies.push({ kind: 'html', html: content });
    } else if (part.type === ICAL_PART) {
      if (part.shouldDisplayAttachment !== 0) result.invitations.push(parseInvitation(part));
    } else if (part.type === IMAGE_PART || part.type === LINK_PART) {
      if (part.shouldDisplayAttachment !== 0) result.attachments.push(toAttachment(part));
    } else {
      result.bodies.push({ kind: 'text', html: content });
    }
  };
  visit(root);
  if (options.attachmentsFirst)
    result.attachments.sort((a, b) => Number(b.kind === 'image') - Number(a.kind === 'image'));
  return result;
}

/**
 * SOGo leaves extension, size, viewURL and downloadURL out of a part whose media type it knows no extension for, which is
 * everything but a few picture and text types and PDF: UIxMailPartViewer.m renderedPart builds a nil-terminated list, and
 * preferredPathExtension is nil for Word, Excel, PowerPoint, zip and the rest. The same values are in the card SOGo renders
 * into `content` (UIxMailPartLinkViewer.wox, UIxMailPartImageViewer.wox), which is how its own page links the file.
 * The markup is read as text and never rendered; the addresses go through the same checks as viewURL.
 */
function cardValues(part: MailPart): { view: string; download: string; size: string } {
  const content = String(part.content ?? '').replace(/<!--[\s\S]*?-->/g, '');
  const addresses = [...content.matchAll(/<(?:md-button|img)\b[^>]*\s(?:href|src)="([^"]*)"/g)].map((match) =>
    decodeEntities(match[1] ?? ''),
  );
  const size = /<div class="[^"]*sg-attachment-size[^"]*">([^<]*)</.exec(content);
  return {
    view: addresses.find((address) => !address.includes('/asAttachment/')) ?? '',
    download: addresses.find((address) => address.includes('/asAttachment/')) ?? '',
    size: size ? decodeEntities(size[1] ?? '').trim() : '',
  };
}

function toAttachment(part: MailPart): AttachmentPart {
  const card = part.viewURL && part.downloadURL && part.size ? null : cardValues(part);
  return {
    kind: part.type === IMAGE_PART ? 'image' : 'file',
    filename: String(part.filename ?? ''),
    extension: String(part.extension ?? ''),
    size: String(part.size || card?.size || ''),
    contentType: String(part.contentType ?? ''),
    viewUrl: String(part.viewURL || card?.view || ''),
    downloadUrl: String(part.downloadURL || card?.download || ''),
  };
}

/** Decodes the few entities SOGo's templates produce, plus numeric references. */
function decodeEntities(text: string): string {
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole: string, name: string) => {
    if (name.startsWith('#')) {
      const code =
        name.charAt(1).toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function textOf(markup: string): string {
  return decodeEntities(
    markup
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
      .replace(/[ \t\r\f]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .trim(),
  );
}

/**
 * Reads an invitation from the iCalendar part. SOGo renders it as an AngularJS template, so the available actions
 * (accept, decline, tentative, delegate, addToCalendar, updateUserStatus, deleteFromCalendar) are read from its
 * ng-click="iCalendarAction('...')" attributes, which are exactly the buttons SOGo's own UI would show.
 */
export function parseInvitation(part: MailPart): Invitation {
  const content = String(part.content ?? '').replace(/<!--[\s\S]*?-->/g, '');
  const actions: string[] = [];
  for (const match of content.matchAll(/iCalendarAction\('(\w+)'\)/g)) {
    const action = match[1] ?? '';
    if (!actions.includes(action)) actions.push(action);
  }
  const pathMatch = /sg-imip-path="([^"]*)"/.exec(content);
  const fields: { label: string; value: string }[] = [];
  for (const match of content.matchAll(
    /<label class="pseudo-input-label">([\s\S]*?)<\/label>\s*<div[^>]*>([\s\S]*?)<\/div>/g,
  )) {
    const label = textOf(match[1] ?? '');
    const value = textOf(match[2] ?? '');
    if (label && value) fields.push({ label, value });
  }
  const notes: string[] = [];
  for (const match of content.matchAll(/<p>([\s\S]*?)<\/p>/g)) {
    const note = textOf(match[1] ?? '');
    if (note) notes.push(note);
  }
  const participants = (Array.isArray(part.participants) ? (part.participants as unknown[]) : []).map((entry) => {
    const person = (asPart(entry) ?? {}) as Record<string, unknown>;
    return {
      name: String(person.name ?? ''),
      email: String(person.email ?? ''),
      status: String(person.partstat ?? ''),
    };
  });
  return {
    path: pathMatch ? decodeEntities(pathMatch[1] ?? '') : '',
    actions,
    fields,
    notes,
    participants,
    parseError: !pathMatch,
  };
}

/** Path segments below the message for an iMIP action: "2/invite.ics" + "accept" -> ['2', 'invite.ics', 'accept']. */
export function imipSegments(invitation: Pick<Invitation, 'path'>, action: string): string[] {
  return [...invitation.path.split('/').filter(Boolean), action];
}

/** Body of an iMIP action. Only delegation carries data (Message.$imipAction via sgImip.directive.js). */
export function imipBody(
  action: string,
  delegatedTo?: string,
): { receiveUpdates: boolean; delegatedTo: string | undefined } | undefined {
  return action === 'delegate' ? { receiveUpdates: false, delegatedTo } : undefined;
}

export interface HeaderAddresses {
  from: { name: string; email: string }[];
  to: { name: string; email: string }[];
  cc: { name: string; email: string }[];
  bcc: { name: string; email: string }[];
  replyTo: { name: string; email: string }[];
}

/** Normalises the address objects of a view response into a header model. */
export function headerAddresses(view: Record<string, unknown> | null | undefined): HeaderAddresses {
  const list = (key: string): { name: string; email: string }[] => {
    const value = view?.[key];
    return Array.isArray(value)
      ? (value as unknown[]).map((entry) => {
          const record = (asPart(entry) ?? {}) as Record<string, unknown>;
          return { name: String(record.name ?? ''), email: String(record.email ?? '') };
        })
      : [];
  };
  return { from: list('from'), to: list('to'), cc: list('cc'), bcc: list('bcc'), replyTo: list('reply-to') };
}
