import { must } from './test-support';
import {
  addressLabel,
  formatAddress,
  intersectViews,
  isValidEmail,
  parseAddress,
  parseHeaderRows,
  parseLabels,
  parseUidList,
  splitAddressList,
  visibleEntries,
} from './messages';

describe('message list parsing', () => {
  const rows = [
    [
      'To',
      'hasAttachment',
      'isFlagged',
      'Subject',
      'From',
      'isRead',
      'Priority',
      'RelativeDate',
      'Size',
      'Flags',
      'uid',
      'isAnswered',
      'isForwarded',
    ],
    [
      '',
      1,
      0,
      'Hello',
      [{ name: 'Ann', email: 'ann@example.com' }],
      0,
      { level: 1, name: 'highest' },
      '10:42 AM',
      '3 KB',
      ['$label1', 'junk'],
      7,
      1,
      0,
    ],
    [
      [{ name: 'Bob', email: 'bob@example.com' }],
      0,
      1,
      'Re: Hi',
      '',
      1,
      { level: 3, name: 'normal' },
      'Yesterday',
      '1 KB',
      [],
      8,
      0,
      1,
    ],
  ];

  it('zips header rows into messages', () => {
    const parsed = parseHeaderRows(rows);
    const first = must(parsed[0], 'first');
    const second = must(parsed[1], 'second');
    expect(first.uid).toBe(7);
    expect(first.read).toBe(false);
    expect(first.hasAttachment).toBe(true);
    expect(first.answered).toBe(true);
    expect(first.from).toStrictEqual([{ name: 'Ann', email: 'ann@example.com' }]);
    expect(first.to).toStrictEqual([]);
    expect(first.priority.level).toBe(1);
    expect(first.labels).toStrictEqual(['$label1', 'junk']);
    expect(second.flagged).toBe(true);
    expect(second.forwarded).toBe(true);
    expect(second.from).toStrictEqual([]);
  });

  it('tolerates empty or malformed tables', () => {
    expect(parseHeaderRows(undefined)).toStrictEqual([]);
    expect(parseHeaderRows([['uid']])).toStrictEqual([]);
    expect(parseHeaderRows([['uid'], 'x'])).toStrictEqual([]);
  });

  it('parses plain and threaded uid lists', () => {
    expect(parseUidList([5, 4], false).map((entry) => entry.uid)).toStrictEqual([5, 4]);
    const threaded = parseUidList(
      [
        ['uid', 'level', 'first'],
        [10, 0, 1],
        [11, 1, 0],
        [12, 2, 0],
        [20, -1, 0],
        [30, 0, 1],
        [31, 1, 0],
      ],
      true,
    );
    expect(threaded.map((entry) => [entry.uid, entry.first, entry.count])).toStrictEqual([
      [10, true, 3],
      [11, false, 1],
      [12, false, 1],
      [20, false, 1],
      [30, true, 2],
      [31, false, 1],
    ]);
  });

  it('narrows a view answer to the messages a second answer has too', () => {
    const search = { uids: [9, 7, 5, 3], threaded: false, unseenCount: 4, syncToken: 't', headers: [['uid']] };
    expect(intersectViews(search, { uids: [3, 4, 9] })).toStrictEqual({ ...search, uids: [9, 3] });
    expect(intersectViews(search, { uids: [] }).uids).toStrictEqual([]);
    // A threaded answer keeps its order and comes out flat.
    const threaded = {
      uids: [
        ['uid', 'level', 'first'],
        [10, 0, 1],
        [11, 1, 0],
        [20, -1, 0],
      ],
      threaded: 1,
    };
    expect(
      intersectViews(threaded, {
        uids: [
          ['uid', 'level', 'first'],
          [20, -1, 0],
          [11, -1, 0],
        ],
        threaded: 1,
      }),
    ).toStrictEqual({ uids: [11, 20], threaded: false });
  });

  it('hides replies of collapsed threads', () => {
    const entries = parseUidList(
      [
        ['uid', 'level', 'first'],
        [10, 0, 1],
        [11, 1, 0],
        [20, -1, 0],
        [30, 0, 1],
        [31, 1, 0],
      ],
      true,
    );
    expect(visibleEntries(entries, new Set(['10'])).map((entry) => entry.uid)).toStrictEqual([10, 20, 30, 31]);
    expect(visibleEntries(entries, new Set()).map((entry) => entry.uid)).toStrictEqual([10, 11, 20, 30, 31]);
  });

  it('parses label definitions', () => {
    expect(parseLabels({ $label1: ['Important', '#F00'], bad: 'x' })).toStrictEqual([
      { id: '$label1', name: 'Important', color: '#F00' },
    ]);
    expect(parseLabels(undefined)).toStrictEqual([]);
  });
});

describe('addresses', () => {
  it('splits lists outside quotes and brackets', () => {
    expect(splitAddressList('A <a@x.com>, b@y.com; "C, D" <c@z.com>')).toStrictEqual([
      'A <a@x.com>',
      'b@y.com',
      '"C, D" <c@z.com>',
    ]);
    expect(splitAddressList('')).toStrictEqual([]);
  });

  it('parses and formats single addresses', () => {
    expect(parseAddress('Ann Lee <ann@x.com>')).toStrictEqual({ name: 'Ann Lee', email: 'ann@x.com' });
    expect(parseAddress('"Lee, Ann" <ann@x.com>')).toStrictEqual({ name: 'Lee, Ann', email: 'ann@x.com' });
    expect(parseAddress('<ann@x.com>')).toStrictEqual({ name: '', email: 'ann@x.com' });
    expect(parseAddress('ann@x.com')).toStrictEqual({ name: '', email: 'ann@x.com' });
    expect(parseAddress('not an address')).toStrictEqual({ name: 'not an address', email: '' });
    expect(formatAddress({ name: 'Lee, Ann', email: 'ann@x.com' })).toBe('"Lee, Ann" <ann@x.com>');
    expect(formatAddress({ name: '', email: 'ann@x.com' })).toBe('ann@x.com');
    expect(addressLabel({ name: '', email: 'ann@x.com' })).toBe('ann@x.com');
  });

  it('validates e-mail addresses', () => {
    expect(isValidEmail('a@b.co')).toBe(true);
    expect(isValidEmail('a@b')).toBe(false);
    expect(isValidEmail('a b@c.de')).toBe(false);
  });
});
