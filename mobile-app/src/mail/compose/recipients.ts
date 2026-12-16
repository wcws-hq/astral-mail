/** Address suggestions from SOGo's contact search, as web/js/views/mail/recipients.js reads them. */
import { formatAddress } from '../messages';
import type { ContactHit } from '../api';

export const MAX_SUGGESTIONS = 8;
/** Wait after the last keystroke before asking the server. */
export const SEARCH_DELAY_MS = 250;

export interface Suggestion {
  name: string;
  email: string;
  /** "Name <email>", ready for addRecipients. */
  text: string;
}

type Answer = { contacts?: ContactHit[] } | ContactHit[] | null | undefined;

const contactsOf = (answer: Answer): ContactHit[] => {
  if (Array.isArray(answer)) return answer;
  return Array.isArray(answer?.contacts) ? answer.contacts : [];
};

/**
 * One suggestion per e-mail address of each matching contact, the same address once, at most MAX_SUGGESTIONS. The answer is
 * `{contacts: [...]}` (a list is accepted too); a contact has `c_cn` (or `fn`, or `c_givenname` and `c_sn`) and `emails: [{value}]`
 * (`c_mail` for older address book entries).
 */
export function suggestionsFrom(answer: Answer): Suggestion[] {
  const out: Suggestion[] = [];
  const seen: Record<string, true> = {};
  for (const contact of contactsOf(answer)) {
    const name = (contact.c_cn || contact.fn || [contact.c_givenname, contact.c_sn].filter(Boolean).join(' ')).trim();
    const addresses = Array.isArray(contact.emails)
      ? contact.emails.map((entry) => (entry.value ?? '').trim())
      : [(contact.c_mail ?? '').trim()];
    for (const email of addresses) {
      const key = email.toLowerCase();
      if (email === '' || Object.hasOwn(seen, key)) continue;
      seen[key] = true;
      out.push({ name, email, text: formatAddress({ name, email }) });
      if (out.length === MAX_SUGGESTIONS) return out;
    }
  }
  return out;
}
