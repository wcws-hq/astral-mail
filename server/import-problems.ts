import type { ProblemCode } from './import-log.ts';

/** What a person is told when something goes wrong, in plain words and without anything the provider or mailcow printed. */
export interface Problem {
  readonly code: ProblemCode;
  readonly title: string;
  readonly detail: string;
}

interface Wording {
  readonly title: string;
  readonly detail: string;
}

/** The sentence about the password that fits the provider; every provider that needs an app password says so. */
const PASSWORD_HELP: Readonly<Record<string, string>> = {
  gmail: 'Google only accepts an app password here, and only with 2-Step Verification turned on. Make a new one at myaccount.google.com/apppasswords and paste it without spaces.',
  yahoo: 'Yahoo only accepts an app password here. Create one on your Yahoo Account Security page, under External connections.',
  icloud: 'Apple only accepts an app-specific password here. Generate one at account.apple.com, under Sign-In and Security.',
  fastmail: 'Fastmail only accepts an app password with mail access here, never your normal password. Basic plans have no IMAP at all.',
};

const WORDING: Readonly<Record<ProblemCode, Wording>> = {
  wrong_password: {
    title: 'The provider did not accept the sign-in',
    detail: 'The address or password was refused. Check both and try again.',
  },
  app_password_required: {
    title: 'An app password is needed',
    detail: 'The provider refuses your normal password for programs like this one.',
  },
  imap_disabled: {
    title: 'IMAP is switched off for this account',
    detail: "Turn IMAP on in the provider's mail settings, or ask the administrator of the account to allow it, then try again.",
  },
  too_many_connections: {
    title: 'The provider says too many programs are connected',
    detail: 'Close mail programs and phones that are signed in to this account, wait a few minutes and try again.',
  },
  provider_limit: {
    title: 'The provider has paused downloads for this account',
    detail: 'Large downloads are capped per day. Wait an hour, or up to a day, then start the import again. Mail that was already copied is not copied twice.',
  },
  cannot_connect: {
    title: "The provider's mail server could not be reached",
    detail: 'The server did not answer. Check the server name and port, or try again in a few minutes.',
  },
  tls_failed: {
    title: 'The secure connection could not be set up',
    detail: "The server's security certificate was not accepted, or it does not support the secure connection chosen. Check the server name, the port and the security setting.",
  },
  quota: {
    title: 'Your mailbox here is full',
    detail: 'Free some space, or ask your administrator for a larger quota, then start the import again. Mail that was already copied stays.',
  },
  partial: {
    title: 'Most of your mail was copied, but not all of it',
    detail: 'Some messages could not be copied, for example because they were too large. Starting the import again copies only what is missing.',
  },
  interrupted: {
    title: 'The copy was stopped before it finished',
    detail: 'The mail server may have restarted. Start the import again: it carries on where it stopped.',
  },
  destination_problem: {
    title: 'Your mailbox on this server could not be opened for the copy',
    detail: 'This is a problem on the mail server side, not with your provider. Ask your administrator.',
  },
  unknown: {
    title: 'The copy ended with an error',
    detail: 'The cause is not one this page recognises. The technical details may help your administrator.',
  },
};

/** The words for a problem. `provider` is the id of the preset the import uses (or 'custom'); it adds the right advice about passwords. */
export function describeProblem(code: ProblemCode, provider: string): Problem {
  const base = WORDING[code];
  const help = code === 'wrong_password' || code === 'app_password_required' ? PASSWORD_HELP[provider] : undefined;
  return { code, title: base.title, detail: help === undefined ? base.detail : `${base.detail} ${help}` };
}
