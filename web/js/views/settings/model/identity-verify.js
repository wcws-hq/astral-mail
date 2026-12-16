/**
 * When a new From address has to be proved, and what a proof is worth in the identity dialog. DOM-free.
 *
 * What this decides is only what the page asks of the person. SOGo saves the identity straight from the browser, so
 * nothing here stops an identity from being saved some other way, and mailcow decides who may send as which address.
 * See "Identity verification" in docs/reference.md.
 */
import { isEmail } from './util.js';

export const CODE_LENGTH = 6;
const CODE = /^\d{6}$/;

export const normalizeAddress = (value) => String(value ?? '').trim().toLowerCase();

/**
 * Whether the dialog must see a proof before it lets the identity be saved: the server can check addresses, the person may
 * type any address, it is a valid address that differs from the one the identity had, and the mailbox does not already own it
 * (its own address and its aliases, which SOGo lists as defaultEmailAddresses).
 * @param {{enabled: boolean, customFrom: boolean, email: string, original: string, allowedEmails: string[]}} facts
 */
export function needsVerification({ enabled, customFrom, email, original, allowedEmails }) {
  if (!enabled || !customFrom || !isEmail(email)) return false;
  const address = normalizeAddress(email);
  return address !== normalizeAddress(original) && !allowedEmails.some((own) => normalizeAddress(own) === address);
}

/** Whether the server cannot check addresses but the dialog would have asked: said out loud, so nobody believes it was checked. */
export function unverifiedByServer(facts) {
  return needsVerification({ ...facts, enabled: true }) && !facts.enabled;
}

/**
 * Whether `proof` (what the server handed back: {email, token, expiresAt in milliseconds}) is for this address and has not run out.
 * The server decides in the end (identity-verify.js asks it once more before the dialog saves).
 */
export function proofFits(proof, email, now = Date.now()) {
  return proof !== null && proof !== undefined && proof.email === normalizeAddress(email) && proof.expiresAt > now;
}

/** What is wrong with a code the person typed, or ''. */
export const codeProblem = (code) => (CODE.test(String(code).trim()) ? '' : `Enter the ${CODE_LENGTH}-digit code from the email.`);
