import type { ReminderJob } from '@/mail/reminders-model';
import type { ScheduledJob } from '@/mail/scheduled-model';
import {
  messageHref,
  nudgeHref,
  openDraftHref,
  reminderMessageHref,
  scheduledDraft,
  snoozedFolderHref,
} from './jobs-links';

const scheduled = (draft: unknown): ScheduledJob => ({
  id: 'j1',
  status: 'pending',
  sendAt: '2030-01-01T10:00:00.000Z',
  summary: { to: ['a@x.test'] },
  draft,
});

const followUp = (extra: Partial<ReminderJob> = {}): ReminderJob => ({
  id: 'r1',
  origin: 'server',
  kind: 'followup',
  status: 'due',
  dueAt: '2030-01-01T10:00:00.000Z',
  createdAt: '2029-12-30T10:00:00.000Z',
  subject: 'Contract',
  to: ['bob@x.test', 'carol@x.test'],
  days: 3,
  ...extra,
});

describe('scheduled drafts', () => {
  it('builds the draft route from where the server kept the draft', () => {
    const job = scheduled({ accountId: '0', folder: 'Drafts', uid: 7 });
    expect(scheduledDraft(job)).toEqual({ folder: '0/folderDrafts', uid: 7 });
    expect(openDraftHref(job)).toBe('/compose?mode=draft&folder=0%2FfolderDrafts&uid=7');
  });

  it('has no route without a usable draft', () => {
    expect(openDraftHref(scheduled(undefined))).toBeNull();
    expect(openDraftHref(scheduled({ folder: 'Drafts' }))).toBeNull();
  });
});

describe('reminder links', () => {
  it('opens the message of a follow-up through its sent copy', () => {
    expect(reminderMessageHref(followUp({ sent: { path: 'Sent', uid: 12 } }))).toBe(messageHref('Sent', 12));
    expect(reminderMessageHref(followUp())).toBeNull();
  });

  it('opens a snoozed message when its place is known', () => {
    const snoozed = followUp({ kind: 'snooze', snoozed: { path: 'Snoozed', uid: 4 } });
    expect(reminderMessageHref(snoozed)).toBe('/message?folder=0%2FfolderSnoozed&uid=4');
    expect(reminderMessageHref(followUp({ kind: 'snooze', snoozed: { path: 'Snoozed' } }))).toBeNull();
  });

  it('points at the Snoozed folder', () => {
    expect(snoozedFolderHref()).toBe('/?folder=0%2FfolderSnoozed');
  });

  it('nudges by replying to the sent message, or by a new message to the recipients', () => {
    expect(nudgeHref(followUp({ sent: { path: 'Sent', uid: 12 } }))).toMatch(
      /^\/compose\?mode=reply&folder=0%2FfolderSent&uid=12&body=/,
    );
    const fresh = nudgeHref(followUp());
    expect(fresh).toContain('mode=new');
    expect(fresh).toContain('to=bob%40x.test%2Ccarol%40x.test');
    expect(fresh).toContain('subject=Re%3A%20Contract');
    expect(nudgeHref(followUp({ subject: 'Re: Contract' }))).toContain('subject=Re%3A%20Contract&');
  });
});
