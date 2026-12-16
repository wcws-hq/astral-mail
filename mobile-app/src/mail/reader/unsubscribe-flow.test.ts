import { must } from '../test-support';
import {
  afterOneClick,
  canUnsubscribe,
  chooseMessage,
  composeParamsFor,
  firstStep,
  methodNote,
  parseOffer,
  stepCopy,
  type UnsubscribeOffer,
} from './unsubscribe-flow';

const MAILTO = { to: ['unsub@list.test'], cc: [], subject: 'unsubscribe', body: '' };
const WEB = { url: 'https://list.test/u/1', host: 'list.test', secure: true };
const offer = (parts: Partial<UnsubscribeOffer>): UnsubscribeOffer => ({
  oneClick: null,
  mailto: null,
  web: null,
  ...parts,
});

describe('parseOffer', () => {
  it('reads what the server says the message offers', () => {
    const found = must(
      parseOffer({ unsubscribe: { oneClick: { host: 'list.test' }, mailto: MAILTO, web: WEB, extra: 1 } }),
    );
    expect(found).toEqual({ oneClick: { host: 'list.test' }, mailto: MAILTO, web: WEB });
  });

  it('is null when the message offers nothing or the answer is not what was promised', () => {
    expect(parseOffer({ unsubscribe: null })).toBeNull();
    expect(parseOffer(null)).toBeNull();
    expect(parseOffer({ unsubscribe: {} })).toBeNull();
    expect(parseOffer({ unsubscribe: { mailto: { to: [] } } })).toBeNull();
    expect(parseOffer({ unsubscribe: { web: { url: 3 } } })).toBeNull();
    expect(parseOffer('oops')).toBeNull();
  });
});

describe('canUnsubscribe', () => {
  it('needs a sender who is not the reader, in a folder of received mail', () => {
    const ok = { senderEmail: 'news@list.test', ownEmail: 'demo@example.test', folderType: 'inbox' };
    expect(canUnsubscribe(ok)).toBe(true);
    expect(canUnsubscribe({ ...ok, senderEmail: '' })).toBe(false);
    expect(canUnsubscribe({ ...ok, senderEmail: 'Demo@Example.test' })).toBe(false);
    for (const folderType of ['sent', 'draft', 'templates']) expect(canUnsubscribe({ ...ok, folderType })).toBe(false);
  });
});

describe('steps', () => {
  it('starts with one-click, which sends nothing from the phone', () => {
    expect(firstStep(offer({ oneClick: { host: 'list.test' }, mailto: MAILTO, web: WEB }))).toBe('one-click');
  });

  it('asks which way to go when there are two, and goes straight to a single one', () => {
    expect(firstStep(offer({ mailto: MAILTO, web: WEB }))).toBe('choose');
    expect(firstStep(offer({ mailto: MAILTO }))).toBe('email');
    expect(firstStep(offer({ web: WEB }))).toBe('web');
  });

  it('falls back to another way when one-click is refused', () => {
    expect(afterOneClick(offer({ oneClick: { host: 'x' }, mailto: MAILTO, web: WEB }))).toBe('choose');
    expect(afterOneClick(offer({ oneClick: { host: 'x' }, web: WEB }))).toBe('web');
    expect(afterOneClick(offer({ oneClick: { host: 'x' } }))).toBeNull();
  });
});

describe('wording', () => {
  it('keeps the confirmations of the web app', () => {
    const all = offer({ oneClick: { host: 'list.test' }, mailto: MAILTO, web: WEB });
    expect(stepCopy('one-click', all, 'Acme News')).toEqual({
      title: 'Unsubscribe from Acme News?',
      message:
        'Astral Mail sends the unsubscribe request to list.test for you. Your phone never visits the sender, and the request carries nothing about you except what the message already contains.',
      confirmLabel: 'Unsubscribe',
    });
    expect(stepCopy('email', all, 'Acme News')).toMatchObject({
      title: 'Unsubscribe by email',
      message: 'This opens a new message to unsub@list.test asking to be taken off the list. You send it yourself.',
      confirmLabel: 'Open message',
    });
    expect(stepCopy('web', all, 'Acme News')).toMatchObject({
      title: "Open the sender's page?",
      confirmLabel: 'Open page',
    });
  });

  it('warns about a page that is not encrypted', () => {
    const plain = offer({ web: { ...WEB, secure: false } });
    expect(stepCopy('web', plain, 'Acme').message).toMatch(/The page is not encrypted\.$/);
    expect(stepCopy('web', offer({ web: WEB }), 'Acme').message).not.toMatch(/not encrypted/);
  });

  it('describes the way a message offers', () => {
    expect(methodNote(offer({ oneClick: { host: 'x' } }))).toMatch(/One tap/);
    expect(methodNote(offer({ mailto: MAILTO }))).toMatch(/Opens a message/);
    expect(methodNote(offer({ web: WEB }))).toMatch(/after you confirm/);
    expect(chooseMessage('list.test')).toMatch(/^list\.test gives two ways/);
  });
});

describe('composeParamsFor', () => {
  it('fills the composer from the mailto the sender gave', () => {
    expect(
      composeParamsFor({ to: ['a@x.test', 'b@x.test'], cc: ['c@x.test'], subject: 'unsubscribe', body: 'please' }),
    ).toEqual({
      mode: 'new',
      to: 'a@x.test,b@x.test',
      cc: 'c@x.test',
      subject: 'unsubscribe',
      body: 'please',
    });
    expect(composeParamsFor(MAILTO)).toEqual({ mode: 'new', to: 'unsub@list.test', subject: 'unsubscribe' });
  });
});
