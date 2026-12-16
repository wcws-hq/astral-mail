import {
  HOW,
  MAX_UNSUBSCRIBED,
  composeQuery,
  findUnsubscribed,
  looksLikeBulkMail,
  normalizeUnsubscribed,
  rememberUnsubscribed,
  rememberedText,
  UNSUBSCRIBED_PATH,
} from './unsubscribe-model';
import type { UnsubscribedEntry } from './unsubscribe-model';

describe('unsubscribed senders', () => {
  it('remembers a sender once, newest first, lower-cased', () => {
    let list: UnsubscribedEntry[] = [];
    list = rememberUnsubscribed(list, { email: 'News@Sender.Example', how: 'one-click', at: 100 });
    list = rememberUnsubscribed(list, { email: 'other@sender.example', how: 'web', at: 200 });
    list = rememberUnsubscribed(list, { email: 'news@sender.example', how: 'email', at: 300 });
    expect(list).toStrictEqual([
      { email: 'news@sender.example', at: 300, how: 'email' },
      { email: 'other@sender.example', at: 200, how: 'web' },
    ]);
    expect(findUnsubscribed(list, 'NEWS@sender.example')).toStrictEqual({
      email: 'news@sender.example',
      at: 300,
      how: 'email',
    });
    expect(findUnsubscribed(list, 'nobody@sender.example')).toBe(undefined);
    expect(findUnsubscribed(list, '')).toBe(undefined);
    expect(findUnsubscribed(list, undefined)).toBe(undefined);
  });

  it('refuses invalid entries', () => {
    const list: UnsubscribedEntry[] = [];
    expect(rememberUnsubscribed(list, { email: 'not an address', how: 'web', at: 1 })).toBe(list);
    expect(rememberUnsubscribed(list, { email: 'a@b.example', how: 'carrier-pigeon', at: 1 })).toBe(list);
  });

  it('is capped', () => {
    let list: UnsubscribedEntry[] = [];
    for (let index = 0; index < MAX_UNSUBSCRIBED + 50; index += 1)
      list = rememberUnsubscribed(list, { email: `s${index}@x.example`, how: 'web', at: index });
    expect(list.length).toBe(MAX_UNSUBSCRIBED);
    expect(list[0]?.email).toBe(`s${MAX_UNSUBSCRIBED + 49}@x.example`);
    expect(findUnsubscribed(list, 's0@x.example')).toBe(undefined);
  });

  it('cleans a stored list', () => {
    expect(normalizeUnsubscribed(undefined)).toStrictEqual([]);
    expect(normalizeUnsubscribed('x')).toStrictEqual([]);
    const cleaned = normalizeUnsubscribed([
      { email: 'A@b.example', at: 5, how: 'web' },
      { email: 'a@b.example', at: 9, how: 'email' },
      { email: 'bad', at: 1, how: 'web' },
      { email: 'c@d.example', at: 'x', how: 'web' },
      { email: 'c@d.example', at: 3, how: 'nope' },
      null,
      7,
    ]);
    expect(cleaned).toStrictEqual([{ email: 'a@b.example', at: 9, how: 'email' }]);
    expect(HOW).toStrictEqual(['one-click', 'email', 'web']);
  });

  it('words the reminder by what really happened', () => {
    expect(rememberedText({ how: 'one-click' }, 'Linear', '3 Nov 2026')).toMatch(/^You unsubscribed on 3 Nov 2026\./);
    expect(rememberedText({ how: 'email' }, 'Linear', '3 Nov 2026')).toMatch(
      /started unsubscribing from Linear by email on 3 Nov 2026/,
    );
    expect(rememberedText({ how: 'web' }, 'Linear', '3 Nov 2026')).toMatch(
      /opened the unsubscribe page of Linear on 3 Nov 2026/,
    );
  });
});

describe('bulk mail hint and mailto link', () => {
  const none = { pixels: [], clicks: [], extraPixels: 0 };

  it('looks for trackers and for unsubscribe wording in several languages', () => {
    expect(looksLikeBulkMail([{ html: '<p>Hi Sam, lunch?</p>' }], none)).toBe(false);
    expect(looksLikeBulkMail([{ html: '<a>Unsubscribe</a>' }], none)).toBe(true);
    expect(looksLikeBulkMail([{ html: '<a>Click to UNSUBSCRIBE from this list</a>' }], none)).toBe(true);
    expect(looksLikeBulkMail([{ html: 'Pour vous désinscrire' }], none)).toBe(true);
    expect(looksLikeBulkMail([{ html: 'Hier abmelden' }], none)).toBe(true);
    expect(looksLikeBulkMail([{ html: 'Manage your preferences' }], none)).toBe(true);
    expect(looksLikeBulkMail([{ html: 'plain' }], { pixels: [{}], clicks: [], extraPixels: 0 })).toBe(true);
    expect(looksLikeBulkMail([], { pixels: [], clicks: [{}], extraPixels: 0 })).toBe(true);
    expect(looksLikeBulkMail([], none)).toBe(false);
  });

  it('builds the composer link the compose page reads', () => {
    const query = new URLSearchParams(
      composeQuery({
        to: ['a@x.example', 'b@x.example'],
        cc: ['c@x.example'],
        subject: 'Unsubscribe me',
        body: 'Please\nremove me',
      }),
    );
    expect(query.get('to')).toBe('a@x.example,b@x.example');
    expect(query.get('cc')).toBe('c@x.example');
    expect(query.get('subject')).toBe('Unsubscribe me');
    expect(query.get('body')).toBe('Please\nremove me');
    expect(composeQuery({ to: ['a@x.example'], cc: [], subject: '', body: '' })).toBe('to=a%40x.example');
  });
});

describe('settings location', () => {
  it('keeps the list under settings.AstralMail.unsubscribed', () => {
    expect(UNSUBSCRIBED_PATH).toBe('unsubscribed');
  });
});
