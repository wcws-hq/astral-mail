import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  barModel,
  connectionNote,
  describeCounts,
  describeState,
  elapsedNow,
  elapsedText,
  endedJobs,
  endToast,
  formatBytes,
  formatDuration,
  formatEta,
  formatNumber,
  isActive,
  pillModel,
  summaryItems,
} from '../../web/js/views/import/job-model.js';

const job = (changes = {}) => ({
  id: 'a', provider: 'gmail', providerName: 'Gmail', account: 'me@gmail.com', state: 'running', stage: 'Copying INBOX', startedAt: 0, finishedAt: null,
  elapsedSeconds: 840, progress: 0.25, progressKind: 'estimate', messagesDone: 1204, messagesTotal: 5300, foldersDone: 12, foldersTotal: 40, etaSeconds: null,
  summary: null, problem: null, removeWhenDone: true, connectionSaved: true, skippedFolders: 0, ...changes,
});

describe('formatting', () => {
  it('groups digits', () => {
    assert.equal(formatNumber(1204), '1,204');
  });

  it('reads sizes', () => {
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(1536), '1.5 KB');
    assert.equal(formatBytes(250 * 1024 * 1024), '250 MB');
    assert.equal(formatBytes(3.2 * 1024 ** 3), '3.2 GB');
  });

  it('reads durations as people say them', () => {
    assert.equal(formatDuration(10), 'less than a minute');
    assert.equal(formatDuration(840), '14 min');
    assert.equal(formatDuration(3900), '1 h 05 min');
  });

  it('labels an eta as an estimate and rounds minutes up', () => {
    assert.equal(formatEta(20), 'less than a minute left (estimate)');
    assert.equal(formatEta(11 * 60 + 10), 'about 12 min left (estimate)');
    assert.equal(formatEta(7200), 'about 2 h 00 min left (estimate)');
  });
});

describe('elapsed time', () => {
  it('adds the time since the list arrived while the job is active', () => {
    assert.equal(elapsedNow(job(), 1000, 6000), 845);
    assert.equal(elapsedNow(job({ state: 'finished' }), 1000, 6000), 840);
  });

  it('never runs backwards', () => {
    assert.equal(elapsedNow(job(), 6000, 1000), 840);
  });

  it('says what the clock measures', () => {
    assert.equal(elapsedText(job(), 840), 'Running for 14 min');
    assert.equal(elapsedText(job({ state: 'waiting' }), 5), 'Waiting for less than a minute');
  });
});

describe('describeCounts', () => {
  it('says about when the total is an estimate', () => {
    assert.equal(describeCounts(job()), '1,204 of about 5,300 messages \u00b7 12 of 40 folders');
  });

  it('is exact when the total is final', () => {
    assert.equal(describeCounts(job({ progressKind: 'final', foldersDone: null, foldersTotal: null })), '1,204 of 5,300 messages');
  });

  it('shows what is known and nothing else', () => {
    assert.equal(describeCounts(job({ messagesTotal: null, foldersDone: null, foldersTotal: null })), '1,204 messages copied so far');
    assert.equal(describeCounts(job({ messagesDone: null, messagesTotal: null, foldersDone: null, foldersTotal: null })), '');
    assert.equal(describeCounts(job({ messagesDone: 1, messagesTotal: null, foldersDone: null, foldersTotal: null })), '1 message copied so far');
  });
});

describe('states', () => {
  it('names each state for people', () => {
    assert.deepEqual(['waiting', 'running', 'finished', 'failed', 'cancelled'].map((state) => describeState(state).label), ['Waiting', 'Copying', 'Finished', 'Needs attention', 'Cancelled']);
  });

  it('knows which are still going', () => {
    assert.equal(isActive(job({ state: 'waiting' })), true);
    assert.equal(isActive(job({ state: 'running' })), true);
    assert.equal(isActive(job({ state: 'finished' })), false);
  });
});

describe('barModel', () => {
  it('is indeterminate when the server does not know', () => {
    assert.deepEqual(barModel(job({ progress: null })), { percent: null, tone: 'accent' });
  });

  it('is an empty determinate bar for a waiting job at zero', () => {
    assert.deepEqual(barModel(job({ state: 'waiting', progress: 0 })), { percent: 0, tone: 'accent' });
  });

  it('never slides once the job has ended', () => {
    for (const state of ['finished', 'failed', 'cancelled']) assert.notEqual(barModel(job({ state, progress: null })).percent, null);
  });

  it('shows the percentage while copying, clamped', () => {
    assert.deepEqual(barModel(job()), { percent: 25, tone: 'accent' });
    assert.equal(barModel(job({ progress: 1.4 })).percent, 100);
  });

  it('fills green when finished and goes red when failed', () => {
    assert.deepEqual(barModel(job({ state: 'finished', progress: null })), { percent: 100, tone: 'green' });
    assert.deepEqual(barModel(job({ state: 'failed', progress: 0.4 })), { percent: 40, tone: 'red' });
    assert.deepEqual(barModel(job({ state: 'failed', progress: null, messagesDone: 0 })), { percent: 0, tone: 'red' }, 'a copy that got nothing across shows an empty bar');
    assert.deepEqual(barModel(job({ state: 'failed', progress: null, messagesDone: 90 })), { percent: 100, tone: 'red' });
    assert.deepEqual(barModel(job({ state: 'cancelled', progress: null })), { percent: 0, tone: 'gray' });
  });
});

describe('summaryItems and connectionNote', () => {
  const done = job({ state: 'finished', summary: { transferred: 1204, skipped: 3, errors: 0, durationSeconds: 1500, bytes: 250 * 1024 * 1024 }, skippedFolders: 4 });

  it('lists what happened and leaves out zeros', () => {
    assert.deepEqual(summaryItems(done), ['1,204 messages copied', '3 skipped', '250 MB', 'took 25 min', '4 folders left out']);
  });

  it('shows errors when there are some', () => {
    assert.ok(summaryItems(job({ summary: { transferred: 1, skipped: null, errors: 2, durationSeconds: null, bytes: null } })).includes('2 errors'));
  });

  it('says whether the password is still in mailcow', () => {
    assert.match(connectionNote(done), /still saved in mailcow/);
    assert.match(connectionNote({ ...done, connectionSaved: false }), /has been removed/);
    assert.match(connectionNote(job()), /removed from mailcow when the import ends/);
    assert.match(connectionNote(job({ removeWhenDone: false })), /stays in mailcow/);
  });
});

describe('pillModel', () => {
  it('is null when nothing is active', () => {
    assert.equal(pillModel([job({ state: 'finished' })]), null);
    assert.equal(pillModel([]), null);
  });

  it('names the provider and the percent', () => {
    assert.deepEqual(pillModel([job()]), { text: 'Importing from Gmail', percent: 25 });
  });

  it('has no percent when unknown and counts the others', () => {
    assert.deepEqual(pillModel([job({ progress: null }), job({ id: 'b', providerName: 'Yahoo', state: 'waiting' })]), { text: 'Importing from Gmail and 1 more', percent: null });
  });
});

describe('endedJobs and endToast', () => {
  it('reports nothing on the first look', () => {
    assert.deepEqual(endedJobs(null, [job({ state: 'finished' })]), []);
  });

  it('reports a job that was active and has now ended', () => {
    const finished = job({ state: 'finished' });
    assert.deepEqual(endedJobs([job()], [finished]), [finished]);
    assert.deepEqual(endedJobs([job({ state: 'waiting' })], [job({ state: 'failed' })]).length, 1);
  });

  it('ignores jobs that were already over, still active, cancelled or new', () => {
    assert.deepEqual(endedJobs([job({ state: 'finished' })], [job({ state: 'finished' })]), []);
    assert.deepEqual(endedJobs([job()], [job({ progress: 0.5 })]), []);
    assert.deepEqual(endedJobs([job()], [job({ state: 'cancelled' })]), []);
    assert.deepEqual(endedJobs([], [job({ state: 'finished' })]), []);
  });

  it('words the toast', () => {
    assert.deepEqual(endToast(job({ state: 'finished', summary: { transferred: 1204, skipped: null, errors: null, durationSeconds: null, bytes: null } })), { message: 'Import from Gmail finished: 1,204 messages copied', type: 'success' });
    assert.deepEqual(endToast(job({ state: 'finished' })), { message: 'Import from Gmail finished', type: 'success' });
    assert.deepEqual(endToast(job({ state: 'failed' })), { message: 'Import from Gmail needs attention', type: 'error' });
  });
});
