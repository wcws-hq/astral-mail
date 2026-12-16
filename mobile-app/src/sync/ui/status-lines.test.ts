import { FATAL_CANCELLED, FATAL_SESSION, blankReport, type FeatureCounts, type FeatureReport } from '../feature';
import { describeFeatureStatus, relativeTime } from './status-lines';

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;

function report(
  feature: 'calendar' | 'contacts',
  patch: Omit<Partial<FeatureReport>, 'counts'> & { counts?: Partial<FeatureCounts> } = {},
): FeatureReport {
  const base = blankReport(feature, 'manual', NOW);
  const { counts, ...rest } = patch;
  return { ...base, ...rest, counts: { ...base.counts, ...counts } };
}

describe('relativeTime', () => {
  it.each([
    [0, 'just now'],
    [59_000, 'just now'],
    [-5_000, 'just now'],
    [MINUTE, '1 minute ago'],
    [5 * MINUTE, '5 minutes ago'],
    [59 * MINUTE, '59 minutes ago'],
    [60 * MINUTE, '1 hour ago'],
    [3 * 60 * MINUTE, '3 hours ago'],
    [24 * 60 * MINUTE, '1 day ago'],
    [9 * 24 * 60 * MINUTE, '9 days ago'],
  ])('%d ms ago is %s', (ago, words) => {
    expect(relativeTime(NOW - ago, NOW)).toBe(words);
  });
});

describe('describeFeatureStatus', () => {
  const at = (ago: number, patch: Parameters<typeof report>[1] = {}, feature: 'calendar' | 'contacts' = 'calendar') =>
    describeFeatureStatus(report(feature, { finishedAt: NOW - ago, ...patch }), { running: false, now: NOW });

  it('says it has not synced yet, and that it is syncing', () => {
    expect(describeFeatureStatus(undefined, { running: false, now: NOW }).headline).toBe('Not synced yet');
    expect(describeFeatureStatus(report('calendar'), { running: true, now: NOW })).toEqual({
      headline: 'Syncing now',
      tone: 'quiet',
      details: [],
    });
  });

  it('words a clean run', () => {
    expect(at(0)).toEqual({
      headline: 'Synced just now',
      tone: 'quiet',
      details: [{ text: 'Everything was already up to date.', tone: 'quiet' }],
    });
    expect(at(5 * MINUTE).headline).toBe('Synced 5 minutes ago');
  });

  it('counts both directions in words', () => {
    const status = at(0, { counts: { createdNative: 10, updatedNative: 2, createdRemote: 1, updatedRemote: 2 } });
    expect(status.details).toEqual([{ text: '12 events copied to the phone, 3 to the server.', tone: 'quiet' }]);
  });

  it.each([
    [{ createdNative: 1 }, 'calendar', '1 event copied to the phone.'],
    [{ updatedRemote: 4 }, 'calendar', '4 events copied to the server.'],
    [{ createdRemote: 1 }, 'contacts', '1 contact copied to the server.'],
    [{ createdNative: 7 }, 'contacts', '7 contacts copied to the phone.'],
    [{ deletedNative: 2, deletedRemote: 1 }, 'contacts', '2 contacts removed from the phone, 1 from the server.'],
    [{ deletedRemote: 3 }, 'calendar', '3 events removed from the server.'],
  ] as const)('words %j for %s', (counts, feature, text) => {
    expect(at(0, { counts }, feature).details).toEqual([{ text, tone: 'quiet' }]);
  });

  it('words matched items and undone changes', () => {
    const status = at(0, { counts: { linked: 1, reverted: 2 } });
    expect(status.details.map((line) => line.text)).toEqual([
      '1 event already on the phone was matched with the server copy instead of being added twice.',
      '2 changes made on the phone were undone because the server does not allow them.',
    ]);
    expect(at(0, { counts: { linked: 3, reverted: 1 } }, 'contacts').details.map((line) => line.text)).toEqual([
      '3 contacts already on the phone were matched with the server copy instead of being added twice.',
      '1 change made on the phone was undone because the server does not allow it.',
    ]);
  });

  it('words conflicts', () => {
    expect(at(0, { conflicts: 2 }).details).toEqual([
      { text: '2 items were changed on both sides; the server version was kept.', tone: 'quiet' },
    ]);
    expect(at(0, { conflicts: 1 }).details[0]?.text).toBe(
      '1 item was changed on both sides; the server version was kept.',
    );
  });

  it('words a delete that was held back', () => {
    expect(at(0, { guarded: 40 }).details).toEqual([
      { text: 'Deleting 40 events on the phone was not copied to the server. They were restored.', tone: 'warn' },
    ]);
    expect(at(0, { guarded: 1 }, 'contacts').details[0]?.text).toBe(
      'Deleting 1 contact on the phone was not copied to the server. It was restored.',
    );
  });

  it('lists the first three errors and counts the rest', () => {
    const errors = ['One failed', 'Two failed.', 'Three failed', 'Four failed', 'Five failed'].map((message) => ({
      message,
    }));
    const status = at(2 * MINUTE, { ok: false, errors });
    expect(status.headline).toBe('Synced 2 minutes ago, with problems');
    expect(status.tone).toBe('warn');
    expect(status.details).toEqual([
      { text: 'One failed.', tone: 'error' },
      { text: 'Two failed.', tone: 'error' },
      { text: 'Three failed.', tone: 'error' },
      { text: 'and 2 more', tone: 'error' },
    ]);
  });

  it('shows exactly three errors without a tail', () => {
    const status = at(0, { ok: false, errors: [{ message: 'a' }, { message: 'b' }, { message: 'c' }] });
    expect(status.details).toHaveLength(3);
  });

  it('words a run that stopped', () => {
    expect(at(0, { ok: false, fatal: FATAL_SESSION })).toMatchObject({
      headline: 'Sync stopped because the server no longer accepts this sign-in. Open the app and sign in again.',
      tone: 'error',
    });
    expect(at(0, { ok: false, fatal: FATAL_CANCELLED })).toMatchObject({
      headline: 'The last sync was interrupted.',
      tone: 'quiet',
    });
    expect(at(0, { ok: false, fatal: 'The server did not answer' })).toMatchObject({
      headline: 'Sync stopped. The server did not answer.',
      tone: 'error',
    });
  });

  it('keeps what the run did before it stopped', () => {
    const status = at(0, { ok: false, fatal: 'The server did not answer.', counts: { createdNative: 2 } });
    expect(status.headline).toBe('Sync stopped. The server did not answer.');
    expect(status.details).toEqual([{ text: '2 events copied to the phone.', tone: 'quiet' }]);
  });
});

describe('wording', () => {
  it('uses no dashes in any line', () => {
    const rich = report('calendar', {
      ok: false,
      conflicts: 3,
      guarded: 5,
      errors: [{ message: 'a' }, { message: 'b' }, { message: 'c' }, { message: 'd' }],
      counts: { createdNative: 1, createdRemote: 2, deletedNative: 3, deletedRemote: 4, linked: 5, reverted: 6 },
    });
    const texts = [
      describeFeatureStatus(rich, { running: false, now: NOW }),
      describeFeatureStatus({ ...rich, fatal: FATAL_SESSION }, { running: false, now: NOW }),
      describeFeatureStatus({ ...rich, fatal: FATAL_CANCELLED }, { running: false, now: NOW }),
      describeFeatureStatus(undefined, { running: false, now: NOW }),
    ].flatMap((status) => [status.headline, ...status.details.map((line) => line.text)]);
    expect(texts.length).toBeGreaterThan(10);
    for (const text of texts) expect(text).not.toMatch(/[\u2012-\u2015\u2212]/);
  });
});
