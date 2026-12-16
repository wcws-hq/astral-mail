/** Snoozed messages and follow-ups kept by the server (/api/reminders). */
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { getApi } from '@/core/runtime';
import { FLAG_FLAGGED, FLAG_SEEN } from '@/mail/query';
import { moveMessages, setFlag } from '@/mail/api';
import { PERSIST, mailKeys } from '@/mail/keys';
import { destinationFolder } from '@/mail/paths';
import { serverJobs, type Background, type ReminderJob } from '@/mail/reminders-model';

export interface RemindersPayload {
  jobs: ReminderJob[];
  background: Background | null;
}

interface RawPayload {
  jobs?: unknown;
  background?: Background | null;
}

const ENDPOINT = '/api/reminders';
const PRIMARY_ACCOUNT = '0';
const jobUrl = (job: ReminderJob): string => `${ENDPOINT}/${encodeURIComponent(job.id)}`;

export async function fetchReminders(): Promise<RemindersPayload> {
  const payload = await getApi().request<RawPayload | null>(ENDPOINT);
  return { jobs: serverJobs(payload?.jobs), background: payload?.background ?? null };
}

export function useReminders() {
  return useQuery({
    queryKey: mailKeys.reminders(),
    queryFn: fetchReminders,
    meta: PERSIST,
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
}

const refresh = (client: QueryClient): Promise<void> => client.invalidateQueries({ queryKey: mailKeys.reminders() });

/** Cancels a reminder, dismisses it, or marks a follow-up as replied. A snoozed message stays where it is. */
export function useRemoveReminder() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (job: ReminderJob) => getApi().request(jobUrl(job), { method: 'DELETE' }),
    onSettled: () => refresh(client),
  });
}

/** Sets a new time: snooze again, remind me again, or try again (now). */
export function useRescheduleReminder() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ job, at }: { job: ReminderJob; at: number }) =>
      getApi().request(jobUrl(job), {
        method: 'PATCH',
        json: { action: 'reschedule', dueAt: new Date(at).toISOString() },
      }),
    onSettled: () => refresh(client),
  });
}

/**
 * Brings a snoozed message back now: unread (and starred when it was), into the folder it came from, then forgets the
 * reminder. Resolves to false when the place of the message in the Snoozed folder is not known.
 */
export function useUnsnooze() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (job: ReminderJob): Promise<boolean> => {
      const uid = job.snoozed?.uid;
      if (!job.snoozed || !uid) return false;
      const ref = { accountId: PRIMARY_ACCOUNT, path: job.snoozed.path };
      await setFlag(ref, [uid], FLAG_SEEN, 'remove');
      if (job.flag) await setFlag(ref, [uid], FLAG_FLAGGED, 'add');
      await moveMessages(ref, [uid], destinationFolder(PRIMARY_ACCOUNT, job.folder || 'INBOX'));
      await getApi().request(jobUrl(job), { method: 'DELETE' });
      return true;
    },
    onSettled: () => client.invalidateQueries({ queryKey: mailKeys.all }),
  });
}
