/** Who a message is from: which identities the From picker offers and how the signature follows a change. */
import { swapSignature, type ComposeKind, type Identity, type SignatureDefaults } from '../compose-model';
import { htmlToText } from './html-text';

/** The identities of the draft's account, or all of them when that account has none. */
export function identitiesFor(identities: Identity[], accountId: string): Identity[] {
  const own = identities.filter((identity) => identity.accountId === accountId);
  return own.length > 0 ? own : identities;
}

/** SOGo stores signatures as HTML. The composer edits text, so the signature is read as text too. */
function asText(identity: Identity | undefined): Identity | undefined {
  if (!identity || !/<\/?[a-z][^>]*>/i.test(identity.signature)) return identity;
  return { ...identity, signature: htmlToText(identity.signature).trim() };
}

export interface IdentitySwitch {
  text: string;
  from: string;
  replyTo: string;
}

/**
 * The body, From and Reply-To after switching identity. The old signature is replaced by the new one following the
 * preferences (swapSignature). `simplified` drafts were HTML: their signature is not in the text in a form that can be found,
 * so only the address changes. A draft that was opened for editing (`kind` "draft") keeps its text.
 */
export function switchIdentity(input: {
  text: string;
  current: Identity | undefined;
  next: Identity;
  kind: ComposeKind;
  defaults: SignatureDefaults;
  simplified: boolean;
}): IdentitySwitch {
  const { text, current, next, kind, defaults, simplified } = input;
  const swapped =
    simplified || kind === 'draft'
      ? text
      : swapSignature(text, asText(current), asText(next), { html: false, kind, defaults });
  return { text: swapped, from: next.full, replyTo: next.replyTo };
}
